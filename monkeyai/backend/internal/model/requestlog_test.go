package model

import (
	"bytes"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
)

func TestModelJSONFailureUsesRequestContext(t *testing.T) {
	var logs bytes.Buffer
	logger := logging.New(&logs, slog.LevelWarn)
	previous := slog.Default()
	slog.SetDefault(logger)
	t.Cleanup(func() { slog.SetDefault(previous) })
	handler := web.New(logger).Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		modelJSON(r.Context(), w, http.StatusOK, make(chan int))
	}))
	r := httptest.NewRequest(http.MethodGet, "/models/42?token=private-token", nil)
	const traceID = "1234567890abcdef1234567890abcdef"
	r.Header.Set("traceparent", "00-"+traceID+"-1234567890abcdef-00")
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	var row map[string]any
	if err := json.Unmarshal(logs.Bytes(), &row); err != nil {
		t.Fatal(err)
	}
	if id := w.Header().Get("X-Request-ID"); id == "" || row["request_id"] != id || row["trace_id"] != traceID || row["path"] != "/models/42" {
		t.Fatalf("模型响应日志缺少请求关联: %s", logs.String())
	}
	if row["module"] != "model" || row["msg"] != "写入模型 HTTP 响应失败" || row["operation"] != nil || row["event"] != nil {
		t.Fatalf("模型响应日志包含冗余字段或缺少文案: %s", logs.String())
	}
	if !strings.Contains(logs.String(), "unsupported type: chan int") || strings.Contains(logs.String(), "private-token") {
		t.Fatalf("响应编码错误丢失或查询参数泄漏: %s", logs.String())
	}
}

func TestVisionValidationLogExcludesGeneratedText(t *testing.T) {
	for _, tc := range []struct{ body, reason string }{
		{`{"choices":[{"finish_reason":"length","message":{"content":"private-ocr"}}]}`, "length"},
		{`{"choices":[{"finish_reason":"stop","message":{"refusal":"private-ocr","content":"private-ocr"}}]}`, `"refusal":true`},
		{`{"status":"completed","output":[{"content":[{"type":"output_text","text":"private-ocr"}]}]}`, "模型未返回有效图片描述"},
		{`{"content":[{"text":"private-ocr"}],"stop_reason":"max_tokens"}`, "max_tokens"},
		{`{"error":{"message":"不支持该图片格式"}}`, "不支持该图片格式"},
		{`{"choices":[{"message":{"content":"private-ocr`, `"error":"unexpected end of JSON input"`},
	} {
		var logs bytes.Buffer
		attrs := RequestErrorAttrs("vision", Model{ID: "vision-1"}, 200, []byte(tc.body), errors.New("模型未返回有效图片描述"))
		logging.New(&logs, slog.LevelWarn).LogAttrs(t.Context(), slog.LevelError, "视觉模型请求失败", attrs...)
		if strings.Contains(logs.String(), "private-ocr") || !strings.Contains(logs.String(), tc.reason) || !strings.Contains(logs.String(), "vision-1") {
			t.Fatalf("视觉诊断不符合预期: %s", logs.String())
		}
	}
}

func TestModelRequestErrorLogIsBoundedAndRedactsKey(t *testing.T) {
	for _, kind := range []string{"embedding", "vision"} {
		t.Run(kind, func(t *testing.T) {
			var logs bytes.Buffer
			logger := logging.New(&logs, slog.LevelWarn)
			attrs := RequestErrorAttrs(kind, Model{ModelID: "example", APIKey: "provider-secret"}, 400,
				[]byte("provider-secret "+strings.Repeat("错", 2000)), errors.New("rejected provider-secret"+strings.Repeat("错", 2000)+"原始原因"))
			logger.LogAttrs(t.Context(), slog.LevelError, "模型请求失败", attrs...)
			var record map[string]any
			if err := json.Unmarshal(logs.Bytes(), &record); err != nil {
				t.Fatal(err)
			}
			body := record["upstream_body"].(string)
			if !strings.HasSuffix(record["error"].(string), "原始原因") {
				t.Fatal("原始错误被截断")
			}
			if strings.Contains(logs.String(), "provider-secret") || !strings.Contains(body, "[REDACTED]") || len(body) > ModelErrorLogLimit || !utf8.ValidString(body) || record["upstream_body_truncated"] != true || record["model_kind"] != kind {
				t.Fatalf("invalid log: %s", logs.String())
			}
		})
	}
}

func TestEmbeddingHTTPErrorIncludesModelAndLogsUpstreamBody(t *testing.T) {
	var logs bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(logging.New(&logs, slog.LevelWarn))
	t.Cleanup(func() { slog.SetDefault(previous) })
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":{"message":"unsupported dimension provider-secret"}}`))
	}))
	defer upstream.Close()
	item := Model{ID: "configured-id", ModelID: "embedding-example", Kind: KindEmbedding, Protocol: ProtocolEmbedding, Enabled: true, BaseURL: upstream.URL, APIKey: "provider-secret"}
	_, err := NewService(&repositoryStub{}).EmbedConfiguredText(t.Context(), item, "private-document-input")
	if err == nil || !strings.Contains(err.Error(), "向量模型（embedding-example）") || !strings.Contains(err.Error(), "HTTP 400") {
		t.Fatalf("error=%v", err)
	}
	var record map[string]any
	if err := json.Unmarshal(logs.Bytes(), &record); err != nil {
		t.Fatal(err)
	}
	if record["model_kind"] != "embedding" || record["upstream_status"] != float64(400) || !strings.Contains(record["upstream_body"].(string), "unsupported dimension") || strings.Contains(logs.String(), "provider-secret") || strings.Contains(logs.String(), "private-document-input") {
		t.Fatalf("log=%s", logs.String())
	}
}

func TestEmbeddingResponseValidationLogsOriginalBody(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		valid      bool
	}{
		{name: "error JSON", body: `{"error":{"message":"invalid model provider-secret"}}`},
		{name: "empty vector", body: `{"data":[{"embedding":[]}]}`},
		{name: "inconsistent dimensions", body: `{"data":[{"embedding":[1,2]},{"embedding":[1]}]}`},
		{name: "oversized dimensions", body: `{"data":[{"embedding":[` + strings.Repeat("0,", maxEmbeddingDimensions) + `0]}]}`},
		{name: "invalid JSON", body: `upstream invalid response`},
		{name: "valid vector", body: `{"data":[{"embedding":[1,2,3]}]}`, valid: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var logs bytes.Buffer
			previous := slog.Default()
			slog.SetDefault(logging.New(&logs, slog.LevelWarn))
			t.Cleanup(func() { slog.SetDefault(previous) })
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(tc.body)) }))
			defer upstream.Close()
			item := Model{ID: "configured-id", ModelID: "embedding-example", Kind: KindEmbedding, Protocol: ProtocolEmbedding, Enabled: true, BaseURL: upstream.URL, APIKey: "provider-secret"}
			result, err := NewService(&repositoryStub{}).EmbedConfiguredText(t.Context(), item, "private-document-input")
			if tc.valid {
				if err != nil || len(result.Vector) != 3 || logs.Len() != 0 {
					t.Fatalf("result=%v error=%v log=%s", result, err, logs.String())
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), "向量模型（embedding-example）") {
				t.Fatalf("error=%v", err)
			}
			var record map[string]any
			// A single JSON record also ensures validation does not log the failure twice.
			if err := json.Unmarshal(logs.Bytes(), &record); err != nil {
				t.Fatal(err)
			}
			expected := strings.ReplaceAll(tc.body, item.APIKey, "[REDACTED]")
			truncated := len(expected) > ModelErrorLogLimit
			if truncated {
				expected = expected[:ModelErrorLogLimit]
			}
			if record["upstream_body"] != expected || record["upstream_status"] != float64(200) || record["model_kind"] != "embedding" || record["upstream_body_truncated"] != truncated || strings.Contains(logs.String(), item.APIKey) || strings.Contains(logs.String(), "private-document-input") {
				t.Fatalf("log=%s", logs.String())
			}
		})
	}
}
