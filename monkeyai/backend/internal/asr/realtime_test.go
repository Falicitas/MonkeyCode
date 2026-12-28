package asr

import (
	"context"
	"encoding/json"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestRealtimeAdapter(t *testing.T) {
	for _, tc := range []struct {
		provider model.Provider
		id       string
	}{
		{model.ProviderDashScope, "paraformer-realtime-v2"},
		{model.ProviderDashScope, "fun-asr-realtime-2026-02-28"},
		{model.ProviderBaizhiyun, "custom-speech"},
		{model.ProviderVolcengine, "custom-bigmodel"},
	} {
		t.Run(tc.id, func(t *testing.T) {
			provider := tc.provider
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				c, err := websocket.Accept(w, r, nil)
				if err != nil {
					t.Error(err)
					return
				}
				defer c.CloseNow()
				kind, data, err := c.Read(ctx)
				if err != nil {
					t.Error(err)
					return
				}
				if provider == model.ProviderVolcengine {
					if r.Header.Get("X-Api-Key") != "fixture" || kind != websocket.MessageBinary || len(data) < 8 || data[1] != 0x10 {
						t.Error("首帧错误")
						return
					}
					body, err := volcBody(data[2]&15, data[8:])
					if err != nil || !strings.Contains(string(body), `"model_name":"`+tc.id+`"`) {
						t.Error("火山首帧未使用配置的模型名称", err)
					}
					_, last, err := c.Read(ctx)
					if err != nil || len(last) < 8 || last[1] != 0x22 {
						t.Error("末帧错误", err)
						return
					}
					result, err := volcPacket(1, 2, []byte(`{"result":{"text":"你好"}}`))
					if err != nil {
						t.Error(err)
						return
					}
					result[1] = 0x92
					if err = c.Write(ctx, websocket.MessageBinary, result); err != nil {
						t.Error(err)
					}
					return
				}
				if r.Header.Get("Authorization") != "Bearer fixture" || kind != websocket.MessageText {
					t.Error("鉴权错误")
					return
				}
				var input struct {
					Header struct {
						ID string `json:"task_id"`
					} `json:"header"`
					Payload struct {
						Model string `json:"model"`
					} `json:"payload"`
					Type string `json:"type"`
					Task string `json:"task"`
				}
				if err = json.Unmarshal(data, &input); err != nil {
					t.Error(err)
					return
				}
				send := func(raw string) {
					if err := c.Write(ctx, websocket.MessageText, []byte(strings.ReplaceAll(raw, "$id", input.Header.ID))); err != nil {
						t.Error(err)
					}
				}
				if provider == model.ProviderBaizhiyun {
					if input.Type != "session.start" || input.Task != "speech-to-text" {
						t.Error("开始指令错误")
					}
					send(`{"type":"session.created","session_id":"id"}`)
				} else {
					if input.Header.ID == "" || input.Payload.Model != tc.id || !strings.Contains(string(data), `"input":{}`) {
						t.Error("任务 ID、模型名称或 input 错误")
					}
					send(`{"header":{"event":"task-started","task_id":"$id"}}`)
				}
				kind, data, err = c.Read(ctx)
				if err != nil || kind != websocket.MessageBinary || len(data) != 3200 {
					t.Error("音频错误", err)
					return
				}
				var end map[string]any
				if err = wsjson.Read(ctx, c, &end); err != nil {
					t.Error(err)
					return
				}
				if provider == model.ProviderBaizhiyun {
					if end["type"] != "input.commit" {
						t.Error("停止指令错误")
					}
					send(`{"type":"transcript.final","segment_index":1,"text":"你好"}`)
					send(`{"type":"session.completed"}`)
				} else {
					send(`{"header":{"event":"result-generated","task_id":"$id"},"payload":{"output":{"sentence":{"heartbeat":true}}}}`)
					send(`{"header":{"event":"result-generated","task_id":"$id"},"payload":{"output":{"sentence":{"text":"你好","begin_time":0,"sentence_end":true}}}}`)
					send(`{"header":{"event":"task-finished","task_id":"$id"}}`)
				}
			}))
			defer srv.Close()
			target := model.ASRTarget{Model: model.Model{ModelID: tc.id, BaseURL: "ws" + strings.TrimPrefix(srv.URL, "http"), Provider: provider, APIKey: "fixture", ASROptions: &model.ASROptions{Resource: "volc.seedasr.sauc.duration"}, ASRConfig: &model.ASRConfig{}}}
			a, err := dial(ctx, srv.Client(), target, "auto")
			if err != nil {
				t.Fatal(err)
			}
			defer a.Close()
			if err = a.Audio(ctx, make([]byte, 3200)); err != nil {
				t.Fatal(err)
			}
			if err = a.Submit(ctx, nil); err != nil {
				t.Fatal(err)
			}
			var got string
			for {
				select {
				case e, ok := <-a.Results():
					if !ok || e.Err != nil {
						t.Fatal("意外中断", e.Err)
					}
					if e.Final {
						got += e.Text
					}
					if e.Done {
						if got != "你好" {
							t.Fatal(got)
						}
						return
					}
				case <-ctx.Done():
					t.Fatal(ctx.Err())
				}
			}
		})
	}
}
