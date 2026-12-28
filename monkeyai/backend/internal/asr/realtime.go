package asr

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/netpolicy"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/proxy"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

func Open(ctx context.Context, t model.ASRTarget, lang string, policy netpolicy.Reader) (Adapter, error) {
	logging.Bind(ctx, slog.String("provider", string(t.Provider)), slog.String("model_id", t.ModelID))
	tr := proxy.DirectTransport()
	if t.ProxyURL != "" {
		var err error
		tr, err = proxy.TransportFor(t.ProxyURL)
		if err != nil {
			logTransport(ctx, t, "proxy", err)
			return nil, ErrConnection
		}
	}
	client := &http.Client{Transport: netpolicy.Wrap(tr, policy), CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if t.Protocol == model.ProtocolBatch {
		if t.Provider != model.ProviderDeepSeek {
			return nil, ErrInvalid
		}
		return &batch{client: client, target: t, results: make(chan Result, 1)}, nil
	}
	return dial(netpolicy.WithModelOwner(ctx, "system"), client, t, lang)
}

type realtime struct {
	conn      *websocket.Conn
	target    model.ASRTarget
	task      string
	cancel    context.CancelFunc
	results   chan Result
	volc      volcState
	index     int
	lastStart *int64
	pending   []byte
}

func dial(ctx context.Context, client *http.Client, t model.ASRTarget, lang string) (Adapter, error) {
	h := http.Header{}
	task := resource.ID()
	if t.Provider == model.ProviderVolcengine {
		if t.APIKey != "" {
			h.Set("X-Api-Key", t.APIKey)
		} else {
			h.Set("X-Api-App-Key", t.AppKey)
			h.Set("X-Api-Access-Key", t.AccessKey)
		}
		h.Set("X-Api-Resource-Id", t.ASROptions.Resource)
		h.Set("X-Api-Request-Id", task)
		h.Set("X-Api-Connect-Id", resource.ID())
		h.Set("X-Api-Sequence", "-1")
	} else {
		h.Set("Authorization", "Bearer "+t.APIKey)
	}
	c, resp, err := websocket.Dial(ctx, t.BaseURL, &websocket.DialOptions{HTTPClient: client, HTTPHeader: h})
	if err != nil {
		logHTTPFailure(ctx, t, "handshake", http.MethodGet, resp, err)
		if resp != nil {
			return nil, &StatusError{Status: resp.StatusCode}
		}
		return nil, ErrConnection
	}
	c.SetReadLimit(4 << 20)
	run, cancel := context.WithCancel(context.WithoutCancel(ctx))
	a := &realtime{conn: c, target: t, task: task, cancel: cancel, results: make(chan Result, 16), index: 1}
	if err = a.start(ctx, lang); err != nil {
		a.Close()
		return nil, err
	}
	go a.receive(run)
	return a, nil
}
func (a *realtime) start(ctx context.Context, lang string) error {
	t := a.target
	if lang == "zh" {
		lang = "zh-CN"
	}
	if lang == "en" {
		lang = "en-US"
	}
	params := map[string]any{}
	cfg := t.ASRConfig
	var request any
	switch t.Provider {
	case model.ProviderVolcengine:
		audio := map[string]any{"format": "pcm", "codec": "raw", "rate": 16000, "bits": 16, "channel": 1}
		if lang != "auto" {
			audio["language"] = lang
		}
		opts := map[string]any{"model_name": t.ModelID, "show_utterances": true, "result_type": "full"}
		if strings.HasSuffix(t.BaseURL, "bigmodel_async") {
			opts["enable_nonstream"] = true
		}
		if cfg.Punctuation != nil {
			opts["enable_punc"] = *cfg.Punctuation
		}
		if cfg.ITN != nil {
			opts["enable_itn"] = *cfg.ITN
		}
		body, err := json.Marshal(map[string]any{"user": map[string]string{"uid": a.task}, "audio": audio, "request": opts})
		if err != nil {
			return err
		}
		packet, err := volcPacket(1, 0, body)
		if err != nil {
			return err
		}
		err = a.conn.Write(ctx, websocket.MessageBinary, packet)
		if err != nil {
			logTransport(ctx, t, "start", err)
		}
		return err
	case model.ProviderBaizhiyun:
		if lang != "auto" {
			params["language"] = lang
		}
		request = map[string]any{"type": "session.start", "task": "speech-to-text", "parameters": params}
	case model.ProviderDashScope:
		params["format"] = "pcm"
		params["sample_rate"] = 16000
		params["heartbeat"] = true
		if lang != "auto" {
			params["language_hints"] = []string{strings.Split(lang, "-")[0]}
		}
		if cfg.Punctuation != nil {
			params["punctuation_prediction_enabled"] = *cfg.Punctuation
		}
		if cfg.ITN != nil {
			params["inverse_text_normalization_enabled"] = *cfg.ITN
		}
		request = a.command("run-task", map[string]any{"model": t.ModelID, "task_group": "audio", "task": "asr", "function": "recognition", "parameters": params})
	default:
		return ErrInvalid
	}
	if err := wsjson.Write(ctx, a.conn, request); err != nil {
		logTransport(ctx, t, "start", err)
		return ErrConnection
	}
	var ack struct {
		Type      string `json:"type"`
		SessionID string `json:"session_id"`
		Header    struct {
			Event string `json:"event"`
			ID    string `json:"task_id"`
		} `json:"header"`
	}
	_, data, err := a.conn.Read(ctx)
	if err != nil {
		logTransport(ctx, t, "start", err)
		return ErrConnection
	}
	if err := json.Unmarshal(data, &ack); err != nil {
		logTransport(ctx, t, "start", err)
		return ErrConnection
	}
	if t.Provider == model.ProviderBaizhiyun && ack.Type == "session.created" {
		a.task = ack.SessionID
	} else if t.Provider != model.ProviderDashScope || ack.Header.Event != "task-started" || ack.Header.ID != a.task {
		return a.logEvent(ctx, "start", data, ErrInvalid)
	}
	return nil
}
func (a *realtime) command(action string, payload map[string]any) any {
	payload["input"] = map[string]any{}
	return map[string]any{"header": map[string]string{"action": action, "task_id": a.task, "streaming": "duplex"}, "payload": payload}
}
func (a *realtime) write(ctx context.Context, data []byte, last bool) error {
	if a.target.Provider == model.ProviderVolcengine {
		flag := byte(0)
		if last {
			flag = 2
		}
		p, err := volcPacket(2, flag, data)
		if err != nil {
			return err
		}
		data = p
	}
	err := a.conn.Write(ctx, websocket.MessageBinary, data)
	if err != nil {
		logTransport(ctx, a.target, "audio", err)
	}
	return err
}
func (a *realtime) Audio(ctx context.Context, data []byte) error {
	a.pending = append(a.pending, data...)
	// 豆包的末帧需要携带结束标记，因此留一帧到提交时发送。
	for len(a.pending) >= 3200 && (a.target.Provider != model.ProviderVolcengine || len(a.pending) > 6400) {
		n := min(6400, len(a.pending))
		if err := a.write(ctx, a.pending[:n], false); err != nil {
			return ErrInterrupted
		}
		a.pending = a.pending[n:]
	}
	return nil
}
func (a *realtime) Submit(ctx context.Context, _ []byte) error {
	if a.target.Provider == model.ProviderVolcengine {
		return a.write(ctx, a.pending, true)
	}
	if len(a.pending) > 0 {
		if err := a.write(ctx, a.pending, false); err != nil {
			return ErrInterrupted
		}
	}
	var command any = map[string]string{"type": "input.commit"}
	if a.target.Provider == model.ProviderDashScope {
		command = a.command("finish-task", map[string]any{})
	}
	err := wsjson.Write(ctx, a.conn, command)
	if err != nil {
		logTransport(ctx, a.target, "submit", err)
	}
	return err
}
func (a *realtime) Close()                 { a.cancel(); _ = a.conn.CloseNow() }
func (a *realtime) Results() <-chan Result { return a.results }
func (a *realtime) receive(ctx context.Context) {
	defer close(a.results)
	for {
		kind, data, err := a.conn.Read(ctx)
		var items []Result
		switch {
		case err != nil:
			if ctx.Err() != nil {
				return
			}
			logTransport(ctx, a.target, "read", err)
			err = ErrInterrupted
		case a.target.Provider == model.ProviderVolcengine && kind == websocket.MessageBinary:
			items, err = a.volc.parse(data)
		case a.target.Provider != model.ProviderVolcengine && kind == websocket.MessageText:
			items, err = a.parse(data)
		default:
			data = nil
			err = ErrInvalid
		}
		if err != nil {
			if err != ErrInterrupted {
				err = a.logEvent(ctx, "receive", data, err)
			}
			items = []Result{{Err: err}}
		}
		for _, item := range items {
			item.TaskID = a.task
			select {
			case a.results <- item:
			case <-ctx.Done():
				return
			}
			if item.Done || item.Err != nil {
				return
			}
		}
	}
}
