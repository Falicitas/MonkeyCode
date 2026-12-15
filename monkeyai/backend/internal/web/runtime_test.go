package web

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

	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"github.com/go-chi/chi/v5"
	"go.opentelemetry.io/otel/trace"
)

func TestWithErrorUsesOriginalCauseAndRequestContext(t *testing.T) {
	var logs bytes.Buffer
	level := new(slog.LevelVar)
	logger := logging.New(&logs, level)
	previous := slog.Default()
	slog.SetDefault(logger)
	t.Cleanup(func() { slog.SetDefault(previous) })
	root := errors.New("连接池已关闭")
	template := Internal("resource_error")
	err := template.WithCause(BadRequest("invalid_request").WithCause(root))
	if !errors.Is(err, root) || errors.Is(template, root) || err.Error() == root.Error() {
		t.Fatal("错误链丢失或共享模板被修改")
	}
	derived := slog.With("error", err)
	h := New(logger).Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		level.Set(slog.LevelError)
		derived.WarnContext(r.Context(), "不应出现")
		level.Set(slog.LevelWarn)
		derived.WarnContext(r.Context(), "读取配置失败")
	}))
	r := httptest.NewRequest(http.MethodGet, "/settings", nil)
	r.Header.Set("traceparent", "00-1234567890abcdef1234567890abcdef-1234567890abcdef-00")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	var row map[string]any
	if err := json.Unmarshal(logs.Bytes(), &row); err != nil {
		t.Fatal(err)
	}
	if row["error"] != root.Error() || row["msg"] != "读取配置失败" || row["request_id"] != w.Header().Get("X-Request-ID") || row["trace_id"] != "1234567890abcdef1234567890abcdef" {
		t.Fatalf("原始错误或请求关联错误：%v", row)
	}
	if _, ok := row["span_id"]; ok {
		t.Fatalf("JSON 日志不应自动输出 span_id：%v", row)
	}
}

func TestTextLoggerKeepsRequestFieldsAndOriginalError(t *testing.T) {
	var logs bytes.Buffer
	level := new(slog.LevelVar)
	logger := logging.NewWithFormat(&logs, level, "text")
	err := Internal("internal_error").WithCause(errors.New("查询失败 token=example"))
	derived := logger.With("error", err)
	h := New(logger).Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		level.Set(slog.LevelError)
		derived.WarnContext(r.Context(), "不应输出")
		level.Set(slog.LevelWarn)
		derived.WarnContext(r.Context(), "加载配置失败")
	}))
	r := httptest.NewRequest(http.MethodGet, "/settings?token=private-token", nil)
	r.Header.Set("traceparent", "00-1234567890abcdef1234567890abcdef-1234567890abcdef-00")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	line := logs.String()
	if strings.Contains(line, "span_id=") {
		t.Fatalf("文本日志不应自动输出 span_id：%s", line)
	}
	if strings.Contains(line, "private-token") || strings.Contains(line, "不应输出") || strings.Count(line, "\n") != 1 {
		t.Fatalf("请求路径包含查询参数或日志级别错误：%s", line)
	}
	for _, want := range []string{"level=WARN", "msg=加载配置失败", `error="查询失败 token=example"`, "path=/settings", "request_id=" + w.Header().Get("X-Request-ID"), "trace_id=1234567890abcdef1234567890abcdef"} {
		if !strings.Contains(line, want) {
			t.Fatalf("文本日志缺少 %q：%s", want, line)
		}
	}
}

func TestRequestPathMasksRelayGrants(t *testing.T) {
	for input, want := range map[string]string{
		"/preview/device/secret/doc/1":                         "/preview/device/[REDACTED]/doc/1",
		"/endpoints/device/files/secret/a.png":                 "/endpoints/device/files/[REDACTED]/a.png",
		"/api/v1/endpoints/device/proxy/files/secret/dir/file": "/api/v1/endpoints/device/proxy/files/[REDACTED]/dir/file",
		"/api/v1/endpoints/device/proxy/cap/secret/mcp":        "/api/v1/endpoints/device/proxy/cap/[REDACTED]/mcp",
		"/api/v1/endpoints/device/proxy/uploads/secret/file":   "/api/v1/endpoints/device/proxy/uploads/[REDACTED]/file",
		"/api/v1/endpoints/device/proxy/terminal":              "/api/v1/endpoints/device/proxy/terminal",
	} {
		var out bytes.Buffer
		h := New(logging.New(&out, slog.LevelDebug)).Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != input {
				t.Fatalf("请求路径被改写：%s", r.URL.Path)
			}
			w.WriteHeader(http.StatusOK)
		}))
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, input+"?key=secret", nil))
		var row map[string]any
		if err := json.Unmarshal(out.Bytes(), &row); err != nil || row["path"] != want || strings.Contains(out.String(), "secret") {
			t.Fatalf("中转请求路径不正确：%s", out.String())
		}
	}
}

func TestResponseDetailOnlyAffectsResponseLog(t *testing.T) {
	var logs bytes.Buffer
	logger := logging.NewWithFormat(&logs, slog.LevelWarn, "text")
	h := New(logger).Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		logging.ResponseDetail(ctx, "查询云环境授权状态失败", context.DeadlineExceeded)
		logger.With("event", "test.independent").WarnContext(ctx, "独立事件")
		JSON(ctx, w, 503, map[string]any{"error": Body(ctx, "service_unavailable", "环境状态暂不可用")})
	}))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/settings", nil))
	if strings.Contains(w.Body.String(), "deadline") || strings.Contains(w.Body.String(), "查询云环境授权状态失败") {
		t.Fatal("内部诊断泄露到响应")
	}
	const fields = `level=ERROR msg=查询云环境授权状态失败 error="context deadline exceeded" event=http.response.error status=503 code=service_unavailable method=GET path=/api/v1/settings`
	if !strings.Contains(logs.String(), fields+" request_id="+w.Header().Get("X-Request-ID")+" trace_id=") || strings.Count(logs.String(), "deadline exceeded") != 1 {
		t.Fatal(logs.String())
	}
}

func TestHTTPStatusDoesNotInventBusinessCode(t *testing.T) {
	var out bytes.Buffer
	h := New(logging.New(&out, slog.LevelWarn)).Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
	}))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil))
	var row map[string]any
	if err := json.Unmarshal(out.Bytes(), &row); err != nil || row["status"] != float64(403) || row["code"] != nil {
		t.Fatalf("无业务码时只应记录 HTTP 状态：%s", out.String())
	}
}

func TestRuntimeErrorsHaveSearchableCorrelation(t *testing.T) {
	for _, status := range []int{200, 400, 503} {
		for _, locale := range []string{"zh-CN", "en-US"} {
			var logs bytes.Buffer
			logger := slog.New(slog.NewJSONHandler(&logs, &slog.HandlerOptions{Level: slog.LevelWarn}))
			runtime := New(logger)
			var span trace.SpanContext
			handler := runtime.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				span = trace.SpanContextFromContext(r.Context())
				logging.Expected(r.Context())
				JSON(r.Context(), w, status, map[string]any{"error": Body(r.Context(), "invalid_request", "名称必须为字符串")})
			}))
			request := httptest.NewRequest("GET", "/private?token=private-token", nil)
			request.Header.Set("Accept-Language", locale)
			request.Header.Set("traceparent", "00-1234567890abcdef1234567890abcdef-1234567890abcdef-00")
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			var record map[string]any
			if json.Unmarshal(logs.Bytes(), &record) != nil {
				t.Fatalf("错误摘要未唯一记录: %s", logs.String())
			}
			id := "1234567890abcdef1234567890abcdef"
			if !span.IsValid() || span.IsRemote() || span.IsSampled() || span.SpanID().String() == "1234567890abcdef" {
				t.Fatal("未创建本地未采样server span")
			}
			if record["correlation_id"] != nil || record["trace_id"] != id || record["event"] != "http.response.error" || record["code"] != "invalid_request" {
				t.Fatalf("日志关联不完整: %s", logs.String())
			}
			if !strings.Contains(response.Body.String(), "[trace_id: "+id+"]") || response.Header().Get("Content-Language") != locale {
				t.Fatalf("回包无法关联: %s", response.Body.String())
			}
			if record["request_id"] != response.Header().Get("X-Request-ID") {
				t.Fatal("本地请求编号丢失")
			}
			if record["path"] != "/private" || record["route"] != nil || strings.Contains(logs.String(), "private-token") {
				t.Fatalf("错误摘要未保留请求路径或泄漏查询参数: %s", logs.String())
			}
		}
	}
}

func TestGenericHandlersOwnDecodeAndErrors(t *testing.T) {
	var logs bytes.Buffer
	router := chi.NewRouter()
	router.Use(New(logging.New(&logs, slog.LevelWarn)).Middleware)
	api := Routes(router)
	type input struct {
		Name string `json:"name"`
	}
	type output struct {
		ID string `json:"id"`
	}
	called := 0
	root := errors.New("private password and response body")
	api.Post("/keys", func(ctx context.Context, in input) (output, error) {
		called++
		return output{}, BadRequest("api_key_name_required").WithCause(root)
	})
	api.Get("/count", func(context.Context) (int, error) { return 7, nil })
	for _, body := range []string{`{"name":""}`, `null`, `[]`, `{"unknown":1}`, `{} {}`} {
		w := httptest.NewRecorder()
		request := httptest.NewRequest("POST", "/keys", strings.NewReader(body))
		request.Header.Set("Accept-Language", "en-US")
		router.ServeHTTP(w, request)
		if w.Code != 400 || !strings.Contains(w.Body.String(), "[trace_id: ") || strings.Contains(w.Body.String(), "private") {
			t.Fatalf("解码或错误回包异常: %d %s", w.Code, w.Body.String())
		}
	}
	if called != 1 {
		t.Fatalf("无效输入进入了业务: %d", called)
	}
	err := BadRequest("api_key_name_required").WithCause(root)
	if !errors.Is(err, root) {
		t.Fatal("错误链丢失")
	}
	w := httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest("GET", "/count", nil))
	if w.Body.String() != "7\n" {
		t.Fatal("成功输出被包装")
	}
	if strings.Contains(logs.String(), "private") {
		t.Fatal("错误摘要泄露底层原文")
	}
}

func TestHandlerFailureLogsCause(t *testing.T) {
	var logs bytes.Buffer
	router := chi.NewRouter()
	router.Use(New(logging.New(&logs, slog.LevelWarn)).Middleware)
	Routes(router).Get("/keys", func(context.Context) (string, error) {
		return "", Internal("api_key_error").WithCause(errors.New("查询密钥超时 api_key=example"))
	})
	w := httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest("GET", "/keys", nil))
	if w.Code != 500 || !strings.Contains(w.Body.String(), "api_key_error") || strings.Contains(w.Body.String(), "查询密钥超时") {
		t.Fatalf("内部错误不应改变响应：%d %s", w.Code, w.Body.String())
	}
	var row map[string]any
	if err := json.NewDecoder(&logs).Decode(&row); err != nil {
		t.Fatal(err)
	}
	if row["event"] != "web.handler.failed" || row["error"] != "查询密钥超时 api_key=example" || row["request_id"] != w.Header().Get("X-Request-ID") {
		t.Fatalf("处理失败日志缺少原始原因或请求关联：%v", row)
	}
}

func TestProtocolFramesAreLoggedIndividually(t *testing.T) {
	var logs bytes.Buffer
	handler := New(logging.New(&logs, slog.LevelWarn)).Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for _, id := range []string{"first", "second"} {
			message := FrameMessage(r.Context(), "target_busy", "目标繁忙", id)
			if !strings.Contains(message, "[trace_id: ") {
				t.Error("错误帧无编号")
			}
		}
		io.WriteString(w, "unchanged upstream message")
	}))
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest("GET", "/stream", nil))
	if strings.Count(logs.String(), `"event":"protocol.response.error"`) != 2 || strings.Contains(logs.String(), "http.response.error") {
		t.Fatalf("消息日志被请求级去重或重复: %s", logs.String())
	}
	if response.Body.String() != "unchanged upstream message" {
		t.Fatal("透传内容被重写")
	}
}
