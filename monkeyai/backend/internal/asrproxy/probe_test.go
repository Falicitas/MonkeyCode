package asrproxy

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/asr"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
)

const probeBody = `{"model_id":"deepseek-asr","provider":"deepseek","protocol":"asr_batch_http","api_key":"fixture-key","asr_config":{"language":"auto","max_duration_seconds":60}}`

func TestASRProbe(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/v1/tools/asr" || r.Header.Get("Authorization") != "Bearer fixture-key" {
			t.Error("测试未使用模型的完整地址和凭据")
		}
		f, _, err := r.FormFile("file")
		if err != nil {
			t.Error(err)
			return
		}
		defer f.Close()
		data, err := io.ReadAll(f)
		if err != nil || len(data) != 181590+wavHeader || string(data[:4]) != "RIFF" || !bytes.Equal(data[wavHeader:], sample) {
			t.Error("测试录音和内置样本不一致")
		}
		io.WriteString(w, `{"text":"生活就像海洋 只有意志坚强的人才能到达彼岸"}`)
	}))
	defer srv.Close()
	h := NewProbe(model.NewService(nil), func(ctx context.Context, target model.ASRTarget) (asr.Adapter, error) {
		if target.BaseURL != "https://api.deepseek.com/v1/tools/asr" {
			t.Fatal("服务默认地址不正确")
		}
		target.BaseURL = srv.URL + "/v1/tools/asr"
		return asr.Open(ctx, target, target.ASRConfig.Language, nil)
	})
	w := httptest.NewRecorder()
	h(w, httptest.NewRequest("POST", "/models/asr/probe", strings.NewReader(probeBody)))
	var result struct {
		Expected, Text string
		Matched        bool
	}
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" || json.Unmarshal(w.Body.Bytes(), &result) != nil || !result.Matched || result.Expected != sampleText || result.Text == result.Expected {
		t.Fatalf("测试响应错误: %d %s", w.Code, w.Body)
	}
}

func TestProbeRealtime(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	a := &sampleAdapter{harness: harness{events: make(chan asr.Result, 4)}}
	text, err := probeSample(ctx, a, false, 2)
	if err != nil || !bytes.Equal(a.pcm.Bytes(), sample) || text != "你好" || normalizeTranscript(text) == normalizeTranscript(sampleText) {
		t.Fatal("实时测试未发送完整原始音频或未返回实际识别结果", err)
	}
	cancel()
	if _, err = probeSample(ctx, a, false, 2); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

type sampleAdapter struct {
	harness
	pcm bytes.Buffer
}

func (a *sampleAdapter) Audio(_ context.Context, data []byte) error {
	_, err := a.pcm.Write(data)
	return err
}

func TestProbeLogsUpstreamError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		io.WriteString(w, `{"error":{"message":"bad audio for fixture-key","code":"invalid_audio"}}`)
	}))
	defer srv.Close()
	probe := NewProbe(model.NewService(nil), func(ctx context.Context, target model.ASRTarget) (asr.Adapter, error) {
		target.BaseURL = srv.URL
		return asr.Open(ctx, target, target.ASRConfig.Language, nil)
	})
	var logs bytes.Buffer
	w := httptest.NewRecorder()
	h := logging.HTTP(logging.New(&logs, slog.LevelWarn))(probe)
	h.ServeHTTP(w, httptest.NewRequest("POST", "/models/asr/probe", strings.NewReader(probeBody)))
	if w.Code != http.StatusBadGateway || !strings.Contains(w.Body.String(), "HTTP 400") || strings.Contains(w.Body.String(), "bad audio") || strings.Contains(w.Body.String()+logs.String(), "fixture-key") {
		t.Fatal("未保留外部提示或泄漏内部详情")
	}
	var row map[string]any
	if err := json.NewDecoder(&logs).Decode(&row); err != nil || row["request_id"] != w.Header().Get("X-Request-ID") || row["upstream_status"] != float64(400) || row["error"] != "bad audio for [REDACTED]" {
		t.Fatalf("测试识别日志缺少请求关联或上游原因：%v %v", err, row)
	}
}

func TestProbeFailure(t *testing.T) {
	calls := 0
	h := NewProbe(model.NewService(nil), func(ctx context.Context, target model.ASRTarget) (asr.Adapter, error) {
		calls++
		return nil, &asr.StatusError{Status: http.StatusNotFound}
	})
	for _, tc := range []struct {
		body   string
		status int
	}{
		{`{"audio":"not-allowed"}`, 400}, {probeBody + "{}", 400}, {probeBody, 502},
	} {
		w := httptest.NewRecorder()
		h(w, httptest.NewRequest("POST", "/models/asr/probe", strings.NewReader(tc.body)))
		if w.Code != tc.status || strings.Contains(w.Body.String(), "fixture-key") || (w.Code == 502 && !strings.Contains(w.Body.String(), "404")) {
			t.Fatal(w.Code, w.Body)
		}
	}
	if calls != 1 {
		t.Fatal("非法请求访问了上游")
	}
}
