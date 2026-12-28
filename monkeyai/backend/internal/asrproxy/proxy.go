package asrproxy

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/asr"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/billing"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/proxy"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	sessionreporting "github.com/chaitin/MonkeyCode/monkeyai/backend/internal/session"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/go-chi/chi/v5"
)

type keys interface {
	Authenticate(context.Context, string, string) (string, error)
}
type resolver interface {
	ResolveASR(context.Context, string, string) (model.ASRTarget, error)
}
type charges interface {
	Begin(context.Context, billing.Request) (billing.Reservation, error)
	Start(context.Context, string) error
	PrepareASR(context.Context, string, int64, string, string, *int64) error
	EndASR(context.Context, string, string, string, bool) error
}
type Open func(context.Context, model.ASRTarget, string) (asr.Adapter, error)

type Proxy struct {
	keys     keys
	models   resolver
	sessions proxy.SessionResolver
	charges  charges
	open     Open
	slots    chan struct{}
	memory   atomic.Int64
}

func New(k keys, m resolver, s proxy.SessionResolver, b charges, open Open) *Proxy {
	return &Proxy{keys: k, models: m, sessions: s, charges: b, open: open, slots: make(chan struct{}, 256)}
}
func (p *Proxy) Register(r chi.Router) { r.Get(Path, p.ServeHTTP) }

func (p *Proxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	key, ok := proxy.Credential(r)
	if !ok {
		w.WriteHeader(401)
		return
	}
	if p.keys == nil || p.open == nil {
		w.WriteHeader(503)
		return
	}
	user, err := p.keys.Authenticate(r.Context(), key, "model:invoke")
	if err != nil || user == "" {
		w.WriteHeader(401)
		return
	}
	select {
	case p.slots <- struct{}{}:
		defer func() { <-p.slots }()
	default:
		w.WriteHeader(429)
		return
	}
	chat := strings.ToLower(strings.TrimSpace(r.Header.Get("X-MAI-Session-ID")))
	if chat != "" {
		if p.sessions == nil {
			w.WriteHeader(503)
			return
		}
		err = p.sessions.EnsureSession(r.Context(), user, chat, r.Header.Get("X-MAI-Parent-Session-ID"), "")
		if errors.Is(err, sessionreporting.ErrReportingDisabled) {
			chat = ""
		} else if err != nil {
			w.WriteHeader(403)
			return
		}
	}
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(bytesPerSecond)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	s := &session{conn: conn, id: resource.ID(), proxy: p}
	input := make(chan frame, 16)
	go s.read(ctx, cancel, input)
	err = s.run(ctx, input, user, chat)
	if err != nil && ctx.Err() == nil {
		code := errorCode(err)
		slog.With("session_id", s.id, "code", code).WarnContext(ctx, "语音识别未完成")
		_ = s.send(ctx, event{Type: "error", Code: code, Message: messages[code]})
	}
	if ctx.Err() == nil {
		_ = conn.Close(websocket.StatusNormalClosure, "")
	}
}

var messages = map[string]string{
	"invalid_start": "请使用目录中的完整模型标识开始识别", "client_error": "录音消息顺序或发送速率无效", "unsupported_audio": "请提供 16 kHz 单声道 PCM 音频", "unsupported_option": "语音模型不支持指定的参数", "model_unavailable": "模型不可用，请刷新目录", "audio_idle_timeout": "未收到音频，请检查麦克风", "provider_timeout": "语音识别超时", "provider_error": "语音服务识别失败", "realtime_interrupted": "实时识别中断", "provider_auth_error": "上游凭据不可用", "provider_connection_error": "无法连接语音服务", "service_busy": "服务繁忙，请稍后重试", "insufficient_balance": "可用积分不足", "wallet_unavailable": "暂时无法预留积分", "internal_error": "语音服务暂不可用",
}

func errorCode(err error) string {
	if errors.Is(err, model.ErrAmbiguousASR) {
		return "invalid_start"
	}
	if errors.Is(err, model.ErrUnauthorized) {
		return "model_unavailable"
	}
	if errors.Is(err, billing.ErrASRBusy) {
		return "service_busy"
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return "provider_timeout"
	}
	if _, ok := messages[err.Error()]; ok {
		return err.Error()
	}
	return "internal_error"
}

type frame struct {
	kind  websocket.MessageType
	data  []byte
	early bool
}
type session struct {
	proxy *Proxy
	conn  *websocket.Conn
	id    string
	ready atomic.Bool
}

func (s *session) read(ctx context.Context, cancel context.CancelFunc, in chan<- frame) {
	defer cancel()
	for {
		kind, data, err := s.conn.Read(ctx)
		if err != nil {
			return
		}
		f := frame{kind, data, !s.ready.Load()}
		select {
		case in <- f:
		case <-ctx.Done():
			return
		}
	}
}
func (s *session) send(ctx context.Context, e event) error {
	e.SessionID = s.id
	c, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return wsjson.Write(c, s.conn, e)
}
