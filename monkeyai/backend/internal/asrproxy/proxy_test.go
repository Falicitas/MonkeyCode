package asrproxy

import (
	"context"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/asr"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/billing"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type harness struct {
	batch   bool
	events  chan asr.Result
	outcome chan string
}

func (h *harness) Authenticate(context.Context, string, string) (string, error) { return "user", nil }
func (h *harness) ResolveASR(context.Context, string, string) (model.ASRTarget, error) {
	proto := model.ProtocolRealtime
	if h.batch {
		proto = model.ProtocolBatch
	}
	return model.ASRTarget{Model: model.Model{Protocol: proto, ASRConfig: &model.ASRConfig{MaxSeconds: 1, Language: "auto", Timeout: 2}}}, nil
}
func (h *harness) Begin(context.Context, billing.Request) (billing.Reservation, error) {
	return billing.Reservation{ID: "transaction", AudioSeconds: 1}, nil
}
func (h *harness) Start(context.Context, string) error { return nil }
func (h *harness) PrepareASR(context.Context, string, int64, string, string, *int64) error {
	return nil
}
func (h *harness) EndASR(_ context.Context, _ string, status, _ string, nonempty bool) error {
	if nonempty {
		status += "-text"
	}
	h.outcome <- status
	return nil
}
func (h *harness) Audio(context.Context, []byte) error {
	h.events <- asr.Result{Index: 1, Text: "你"}
	return nil
}
func (h *harness) Results() <-chan asr.Result { return h.events }
func (h *harness) Close()                     {}
func (h *harness) Submit(_ context.Context, wav []byte) error {
	if h.batch && len(wav) != 32044 {
		return errAudio
	}
	h.events <- asr.Result{Index: 1, Text: "你好", Final: true}
	h.events <- asr.Result{Index: 1, Text: "你好", Final: true, Done: true}
	return nil
}
func TestSocket(t *testing.T) {
	for _, tc := range []struct {
		name  string
		batch bool
		out   string
	}{{"manual", false, "written-text"}, {"limit", true, "written-text"}, {"cancel", true, "cancelled"}, {"invalid", false, "failed"}} {
		t.Run(tc.name, func(t *testing.T) {
			h := &harness{batch: tc.batch, events: make(chan asr.Result, 8), outcome: make(chan string, 2)}
			p := New(h, h, nil, h, func(context.Context, model.ASRTarget, string) (asr.Adapter, error) { return h, nil })
			srv := httptest.NewServer(p)
			defer srv.Close()
			ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
			defer cancel()
			conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+Path, &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer test"}}})
			if err != nil {
				t.Fatal(err)
			}
			defer conn.CloseNow()
			read := func(kind string) event {
				t.Helper()
				var e event
				if err := wsjson.Read(ctx, conn, &e); err != nil || e.Type != kind || e.SessionID == "" {
					t.Fatalf("%s: %+v %v", kind, e, err)
				}
				return e
			}
			if err = wsjson.Write(ctx, conn, map[string]string{"type": "session.start", "model": "voice"}); err != nil {
				t.Fatal(err)
			}
			read("session.created")
			switch tc.name {
			case "cancel":
				conn.CloseNow()
			case "invalid":
				_ = conn.Write(ctx, websocket.MessageBinary, []byte{1})
				if read("error").Code != "unsupported_audio" {
					t.Fatal("错误码不匹配")
				}
			default:
				n, reason := 3200, "user_commit"
				if tc.batch {
					n, reason = 32000, "duration_limit"
				}
				if err = conn.Write(ctx, websocket.MessageBinary, make([]byte, n)); err != nil {
					t.Fatal(err)
				}
				if !tc.batch {
					read("transcript.delta")
					if err = wsjson.Write(ctx, conn, map[string]string{"type": "input.commit"}); err != nil {
						t.Fatal(err)
					}
				}
				read("transcript.final")
				e := read("session.completed")
				if *e.Text != "你好" || *e.Duration != int64(n/32) || e.Reason != reason {
					t.Fatal(e)
				}
			}
			select {
			case status := <-h.outcome:
				if status != tc.out {
					t.Fatal(status)
				}
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
		})
	}
}
