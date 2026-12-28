package asr

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
)

func TestRejectDashScopeBatch(t *testing.T) {
	target := model.ASRTarget{Model: model.Model{Provider: model.ProviderDashScope, ModelID: "fun-asr-realtime-2026-02-28", Protocol: model.ProtocolBatch}}
	if _, err := Open(t.Context(), target, "auto", nil); err != ErrInvalid {
		t.Fatal("百炼实时模型不应走批量接口", err)
	}
}

func TestBatch(t *testing.T) {
	wav := append([]byte("RIFF"), make([]byte, 3240)...)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/custom" || r.Header.Get("Authorization") != "Bearer fixture" || r.Header.Get("X-DashScope-Async") != "" {
			t.Error("直传请求地址、认证或同步模式错误")
		}
		f, _, err := r.FormFile("file")
		if err != nil {
			t.Error(err)
			return
		}
		defer f.Close()
		data, err := io.ReadAll(f)
		if err != nil || !bytes.Equal(data, wav) {
			t.Error("上传内容不匹配")
		}
		io.WriteString(w, `{"text":"测试","duration_ms":100,"request_id":"test"}`)
	}))
	defer srv.Close()
	target := model.ASRTarget{Model: model.Model{ModelID: "custom-asr", Provider: model.ProviderDeepSeek, Protocol: model.ProtocolBatch, BaseURL: srv.URL + "/custom", APIKey: "fixture"}}
	a, err := Open(t.Context(), target, "auto", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	if err := a.Submit(t.Context(), wav); err != nil {
		t.Fatal(err)
	}
	select {
	case r := <-a.Results():
		if r.Err != nil || !r.Done || !r.Final || r.Text != "测试" || r.TaskID != "test" || r.Duration == nil || *r.Duration != 100 {
			t.Fatal(r)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("识别超时")
	}
}
