package logging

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

	"github.com/go-chi/chi/v5"
)

func TestHTTPFailureAndBusinessErrorShareRequestID(t *testing.T) {
	var out bytes.Buffer
	logger := New(&out, slog.LevelWarn)
	router := chi.NewRouter()
	router.Use(HTTP(logger))
	router.Get("/items/{id}", func(w http.ResponseWriter, r *http.Request) {
		logger.ErrorContext(r.Context(), "资源操作失败", "module", "resource", "error", errors.New("数据库连接失败"))
		w.Header().Set("X-Request-ID", "upstream-forgery")
		w.WriteHeader(503)
	})
	request := httptest.NewRequest("GET", "/items/42?token=secret", nil)
	request.Header.Set("X-Request-ID", "client-forgery")
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	id := response.Header().Get("X-Request-ID")
	if len(id) != 32 {
		t.Fatalf("无本地 ID: %q", id)
	}
	rows := records(t, &out)
	if len(rows) != 2 || rows[0]["module"] != "resource" || rows[1]["event"] != "http.request.failed" || rows[1]["status"] != float64(503) {
		t.Fatalf("业务错误和 HTTP 失败结果应分别记录: %v", rows)
	}
	for _, row := range rows {
		if row["request_id"] != id || row["level"] != "ERROR" {
			t.Fatalf("请求关联或级别错误: %v", row)
		}
		if row["path"] != "/items/42" || row["route"] != nil {
			t.Fatalf("请求路径不正确: %v", row)
		}
	}
	for _, secret := range []string{"token=", "secret", "forgery"} {
		if strings.Contains(out.String(), secret) {
			t.Fatal("日志泄漏", secret)
		}
	}
	if rows[0]["error"] != "数据库连接失败" {
		t.Fatalf("原始错误丢失: %v", rows)
	}
}
func TestOriginalPathSurvivesRewriteAndAsyncWork(t *testing.T) {
	var out bytes.Buffer
	logger := New(&out, slog.LevelDebug)
	var job context.Context
	handler := HTTP(logger)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		job = context.WithoutCancel(r.Context())
		r.URL.Path = "/changed"
		r.URL.RawPath = ""
		Bind(job, slog.String("route", "/{id}"), slog.String("path", "/wrong"))
		w.WriteHeader(http.StatusNotFound)
	}))
	path := "/unknown/a%2Fb/" + strings.Repeat("x", 300)
	handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", path+"?token=secret", nil))
	logger.ErrorContext(job, "生图任务已结束", "event", "image.job.completed", "path", "/local/file", "job_id", "job-1")
	rows := records(t, &out)
	if len(rows) != 2 || rows[0]["request_id"] != rows[1]["request_id"] {
		t.Fatal(out.String())
	}
	for _, row := range rows {
		if row["path"] != path || row["route"] != nil || row["method"] != "POST" {
			t.Fatal(row)
		}
	}
	if strings.Contains(out.String(), "secret") {
		t.Fatal(out.String())
	}
}

func TestRequestPathSkipsHealthChecks(t *testing.T) {
	for input, want := range map[string]string{
		"/items/42": "/items/42",
		"/healthz":  "", "/readyz": "",
	} {
		var out bytes.Buffer
		logger := New(&out, slog.LevelDebug)
		handler := HTTP(logger)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) }))
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", input+"?key=secret", nil))
		if want == "" {
			if out.Len() != 0 {
				t.Fatal(out.String())
			}
			continue
		}
		if strings.Contains(out.String(), "secret") || records(t, &out)[0]["path"] != want {
			t.Fatal(out.String())
		}
	}
}

func TestHTTPPanicAndAbort(t *testing.T) {
	for _, test := range []struct {
		name               string
		committed, control bool
	}{{"未提交", false, false}, {"已提交", true, false}, {"中止", true, true}} {
		t.Run(test.name, func(t *testing.T) {
			var out bytes.Buffer
			logger := New(&out, slog.LevelDebug)
			handler := HTTP(logger)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if test.committed {
					_, _ = io.WriteString(w, "partial")
				}
				if test.control {
					panic(http.ErrAbortHandler)
				}
				panic("secret-panic-value")
			}))
			response := httptest.NewRecorder()
			func() {
				defer func() {
					p := recover()
					if test.committed && p != http.ErrAbortHandler {
						t.Fatal("未保留中止语义", p)
					}
					if !test.committed && p != nil {
						t.Fatal(p)
					}
				}()
				handler.ServeHTTP(response, httptest.NewRequest("GET", "/", nil))
			}()
			if test.committed && response.Code != 200 || !test.committed && response.Code != 500 {
				t.Fatal("伪造状态", response.Code)
			}
			if !test.committed {
				var body struct {
					Error struct{ Code, Message string }
				}
				if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || body.Error.Code != "internal_error" || body.Error.Message != "服务内部错误" || response.Header().Get("Content-Type") != "application/json; charset=utf-8" {
					t.Fatalf("异常恢复未返回通用 JSON 错误: %s", response.Body.String())
				}
			}
			if strings.Contains(response.Body.String(), "secret-panic-value") {
				t.Fatal("panic 泄漏到响应")
			}
			if !test.control && records(t, &out)[0]["error"] != "secret-panic-value" {
				t.Fatal("panic 原因丢失")
			}
		})
	}
}
func TestHTTPWriterCapabilitiesAndStreaming(t *testing.T) {
	var out bytes.Buffer
	handler := HTTP(New(&out, slog.LevelDebug))(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, ok := w.(http.Hijacker); ok {
			t.Fatal("伪装支持 Hijacker")
		}
		if err := http.NewResponseController(w).Flush(); err != nil {
			t.Fatal(err)
		}
		_, _ = io.WriteString(w, "data: hello\n\n")
	}))
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest("GET", "/", nil))
	if !response.Flushed || response.Body.String() != "data: hello\n\n" || records(t, &out)[0]["status"] != float64(200) {
		t.Fatal("流式行为改变")
	}
}
func TestContextAuthorityAndDuplicateKeys(t *testing.T) {
	var out bytes.Buffer
	state := newObservation()
	ctx := context.WithValue(context.Background(), contextKey{}, state)
	logger := New(&out, slog.LevelDebug).With("request_id", "fake", "module", "first")
	logger.InfoContext(ctx, "测试", "module", "second", "module", "last")
	var row map[string]any
	if err := json.Unmarshal(out.Bytes(), &row); err != nil {
		t.Fatal(err)
	}
	if row["request_id"] != state.id || row["module"] != "last" || strings.Count(out.String(), `"module"`) != 1 || strings.Count(out.String(), `"request_id"`) != 1 {
		t.Fatal("权威字段或重复键错误", out.String())
	}
}
