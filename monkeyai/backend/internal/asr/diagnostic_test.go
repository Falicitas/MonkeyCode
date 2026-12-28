package asr

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/upstream"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"github.com/coder/websocket"
)

func captureLogs(t *testing.T) *bytes.Buffer {
	t.Helper()
	var out bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(logging.New(&out, slog.LevelWarn))
	t.Cleanup(func() { slog.SetDefault(previous) })
	return &out
}

func failureRecord(t *testing.T, logs *bytes.Buffer, stage string, want ...string) map[string]any {
	t.Helper()
	var row map[string]any
	if err := json.Unmarshal(logs.Bytes(), &row); err != nil || row["event"] != "upstream.failed" || row["module"] != "asr" || row["stage"] != stage {
		t.Fatalf("缺少唯一的上游失败日志 %s：%s", stage, logs)
	}
	for _, value := range want {
		if !strings.Contains(logs.String(), value) {
			t.Errorf("缺少上游诊断 %q：%s", value, logs)
		}
	}
	if strings.Contains(logs.String(), "private-") {
		t.Fatal("诊断泄露了凭据、音频、转写结果或签名地址")
	}
	return row
}

func TestBatchHTTPFailureLog(t *testing.T) {
	for _, tc := range []struct {
		status       int
		body, reason string
		cause        error
	}{
		{400, `{"error":{"message":"invalid WAV private-key","code":"bad_audio"},"token":"private-token"}`, "invalid WAV", ErrInvalid},
		{401, "bad Bearer private-key", "bad", ErrAuth},
		{422, `{"message":"unsupported data:audio/wav;base64,asprivate-audio source"}`, "unsupported [REDACTED] source", ErrInvalid},
		{403, `{"message":"access denied","text":"private-transcript","input":{"audio":"private-audio"}}`, "access denied", ErrAuth},
		{429, "rate limited", "rate limited", ErrBusy},
		{503, "overloaded" + strings.Repeat("x", upstream.Limit) + "private-tail", "overloaded", ErrBusy},
	} {
		t.Run(http.StatusText(tc.status), func(t *testing.T) {
			logs := captureLogs(t)
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("X-Request-ID", "req-asr")
				w.WriteHeader(tc.status)
				io.WriteString(w, tc.body)
			}))
			defer srv.Close()
			b := batch{client: srv.Client(), target: model.ASRTarget{Model: model.Model{ModelID: "deepseek-asr", Provider: model.ProviderDeepSeek, BaseURL: srv.URL + "/v1/tools/asr", APIKey: "private-key"}}}
			r := b.deepseek(t.Context(), []byte("private-audio"))
			if !errors.Is(r.Err, tc.cause) || r.Err.Error() != tc.cause.Error() {
				t.Fatal("改变了上游失败的对外错误", r.Err)
			}
			row := failureRecord(t, logs, "submit", tc.reason, "req-asr", "deepseek-asr", "/v1/tools/asr")
			if row["upstream_status"] != float64(tc.status) || row["upstream_method"] != "POST" || (row["upstream_body_truncated"] == true) != (len(tc.body) > upstream.Limit) {
				t.Fatal("上游请求信息不完整")
			}
			if tc.status == 400 && (row["upstream_error_code"] != "bad_audio" || !strings.Contains(row["upstream_body"].(string), "invalid WAV")) {
				t.Fatal("上游原始错误丢失")
			}
		})
	}
}

func TestBatchTransportFailureLog(t *testing.T) {
	logs := captureLogs(t)
	ctx, cancel := context.WithDeadline(t.Context(), time.Now().Add(-time.Second))
	defer cancel()
	b := batch{client: http.DefaultClient, target: model.ASRTarget{Model: model.Model{BaseURL: "https://example.invalid/submit"}}}
	if r := b.deepseek(ctx, []byte("private-audio")); !errors.Is(r.Err, context.DeadlineExceeded) {
		t.Fatal(r.Err)
	}
	failureRecord(t, logs, "submit", "context deadline exceeded")
}

func TestBatchBusinessFailureLog(t *testing.T) {
	logs := captureLogs(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"request_cache":"private-data","request_id":"req-1","code":"InvalidParameter","message":"unsupported encoding private-key","input":{"audio":"private-audio"}}`)
	}))
	defer srv.Close()
	b := batch{client: srv.Client(), target: model.ASRTarget{Model: model.Model{ModelID: "deepseek-asr", BaseURL: srv.URL, APIKey: "private-key"}}}
	if r := b.deepseek(t.Context(), []byte("private-audio")); r.Err != ErrInvalid {
		t.Fatal(r.Err)
	}
	failureRecord(t, logs, "submit", "unsupported encoding", "InvalidParameter")
}

func TestRealtimeFailureLog(t *testing.T) {
	for _, tc := range []struct {
		provider             model.Provider
		stage, frame, reason string
		cause                error
	}{
		{model.ProviderVolcengine, "handshake", `{"message":"invalid resource private-app private-access"}`, "invalid resource", ErrInvalid},
		{model.ProviderDashScope, "start", `{"header":{"event":"task-failed","error_code":"InvalidParameter","error_message":"bad language private-key"}}`, "bad language", ErrInvalid},
		{model.ProviderBaizhiyun, "receive", `{"type":"error","code":"provider_auth_error","message":"permission denied private-key","text":"private-transcript"}`, "permission denied", ErrAuth},
		{model.ProviderVolcengine, "receive", "no capacity private-access", "no capacity", ErrBusy},
		{model.ProviderBaizhiyun, "read", "upstream closed private-key", "upstream closed", ErrInterrupted},
	} {
		t.Run(string(tc.provider)+"/"+tc.stage, func(t *testing.T) {
			logs := captureLogs(t)
			ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
			defer cancel()
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if tc.stage == "handshake" {
					w.WriteHeader(http.StatusBadRequest)
					io.WriteString(w, tc.frame)
					return
				}
				c, err := websocket.Accept(w, r, nil)
				if err != nil {
					t.Error(err)
					return
				}
				defer c.CloseNow()
				if _, _, err = c.Read(ctx); err != nil {
					t.Error(err)
					return
				}
				if tc.provider == model.ProviderBaizhiyun {
					err = c.Write(ctx, websocket.MessageText, []byte(`{"type":"session.created","session_id":"s1"}`))
					if err != nil {
						t.Error(err)
						return
					}
				}
				switch {
				case tc.stage == "read":
					_ = c.Close(websocket.StatusPolicyViolation, tc.frame)
				case tc.provider == model.ProviderVolcengine:
					packet, _ := volcPacket(1, 0, []byte(tc.frame))
					packet[1] = 0xf0
					packet = append(binary.BigEndian.AppendUint32(packet[:4:4], 429), packet[4:]...)
					err = c.Write(ctx, websocket.MessageBinary, packet)
				default:
					err = c.Write(ctx, websocket.MessageText, []byte(tc.frame))
				}
				if err != nil {
					t.Error(err)
				}
			}))
			defer srv.Close()
			target := model.ASRTarget{Model: model.Model{BaseURL: "ws" + strings.TrimPrefix(srv.URL, "http"), Provider: tc.provider, APIKey: "private-key", ASROptions: &model.ASROptions{}, ASRConfig: &model.ASRConfig{}}}
			if tc.provider == model.ProviderVolcengine {
				target.APIKey, target.AppKey, target.AccessKey = "", "private-app", "private-access"
			}
			a, err := dial(ctx, srv.Client(), target, "auto")
			if err == nil {
				defer a.Close()
				select {
				case r := <-a.Results():
					err = r.Err
				case <-ctx.Done():
					t.Fatal(ctx.Err())
				}
			}
			if !errors.Is(err, tc.cause) || err.Error() != tc.cause.Error() {
				t.Fatal("对外错误发生变化", err)
			}
			row := failureRecord(t, logs, tc.stage, tc.reason)
			if tc.stage == "handshake" && row["upstream_status"] != float64(400) {
				t.Fatal(row)
			}
			if tc.cause == ErrBusy && row["upstream_error_code"] != "429" {
				t.Fatal(row)
			}
		})
	}
}
