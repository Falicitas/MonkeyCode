package logging

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/url"
	"os"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

func TestDynamicLevel(t *testing.T) {
	var output bytes.Buffer
	level := new(slog.LevelVar)
	logger := New(&output, level)
	derived := logger.With("module", "test").WithGroup("worker")
	derived.Debug("hidden")
	level.Set(slog.LevelDebug)
	derived.Debug("visible")
	level.Set(slog.LevelError)
	derived.Info("hidden")
	text := output.String()
	if strings.Contains(text, "hidden") || !strings.Contains(text, "visible") {
		t.Fatal(text)
	}
}

func TestLogFieldsDoNotRequireRegistration(t *testing.T) {
	logger, output := testLogger()
	ctx := JobContext(t.Context(), "job-1", "model-1", "txn-1")
	message := strings.Repeat("模型不支持当前参数 / quality。", 20) + "\n请调整参数"
	Bind(ctx, slog.String("retry_reason", "额度不足，请稍后重试"))
	logger = logger.With("provider_message", message)
	logger.WarnContext(ctx, "失败", "event", "provider.failed",
		"detail", message, "filename", "图片 1.png", "token_count", 12, "credential_id", "credential-1", "empty", "",
		"files", []string{"a", "b"}, "metadata", map[string]any{"状态": "失败"},
		slog.Group("nested", "explanation", message, "cause", errors.New(message)))
	row := records(t, output)[0]
	if row["retry_reason"] != "额度不足，请稍后重试" || row["provider_message"] != message || row["detail"] != message || row["filename"] != "图片 1.png" || row["token_count"] != float64(12) || row["credential_id"] != "credential-1" || row["empty"] != "" {
		t.Fatal(row)
	}
	if row["files"].([]any)[1] != "b" || row["metadata"].(map[string]any)["状态"] != "失败" {
		t.Fatal(row)
	}
	group := row["nested"].(map[string]any)
	if group["explanation"] != message || group["cause"] != message || group["error"] != nil {
		t.Fatal(group)
	}
}

func TestDiagnosticFieldsWithExternalHandler(t *testing.T) {
	var out bytes.Buffer
	logger := WithRequestFields(slog.New(slog.NewJSONHandler(&out, nil)))
	ctx := JobContext(t.Context(), "job-1", "model-1", "transaction-1")
	logger.ErrorContext(ctx, "请求失败", "event", "test.failed", "error", io.ErrUnexpectedEOF, "detail", "上游响应不完整")
	logger.WarnContext(ctx, "重试", "event", "test.retry", "new_field", "正在重试", "cause", io.ErrUnexpectedEOF)
	rows := records(t, &out)
	if rows[0]["error"] != io.ErrUnexpectedEOF.Error() || rows[0]["job_id"] != "job-1" || rows[1]["request_id"] != RequestID(ctx) {
		t.Fatal(rows)
	}
	if rows[0]["detail"] != "上游响应不完整" || rows[1]["new_field"] != "正在重试" || rows[1]["cause"] != io.ErrUnexpectedEOF.Error() || rows[1]["error"] != nil {
		t.Fatal(rows)
	}
}

func TestLoggerPreservesFieldsLikeSlog(t *testing.T) {
	const address = "https://user:example@example.test/path?token=demo&api%5Fkey=value"
	err := &url.Error{Op: "get", URL: address, Err: context.DeadlineExceeded}
	for _, format := range []string{"json", "text"} {
		t.Run(format, func(t *testing.T) {
			var got, want bytes.Buffer
			var handler slog.Handler
			if format == "json" {
				handler = slog.NewJSONHandler(&want, nil)
			} else {
				handler = slog.NewTextHandler(&want, nil)
			}
			logger := NewWithFormat(&got, slog.LevelInfo, format).With("token", "demo", "trace_id", "trace", "event", "test.failed")
			record := slog.NewRecord(time.Unix(1, 0), slog.LevelWarn, "token=example", 0)
			expected := record.Clone()
			group := slog.Group("upstream", "Authorization", "Bearer demo")
			record.Add("url", address, "request_id", "req", "dsn", "password=demo", slog.Group("", "error", err),
				"cause", io.EOF, "error_message", "token=demo", group)
			expected.Add("error", err, "event", "test.failed", "token", "demo", "url", address, "dsn", "password=demo",
				"cause", io.EOF, "error_message", "token=demo", group, "request_id", "req", "trace_id", "trace")
			if err := logger.Handler().Handle(t.Context(), record); err != nil {
				t.Fatal(err)
			}
			if err := handler.Handle(t.Context(), expected); err != nil {
				t.Fatal(err)
			}
			if got.String() != want.String() {
				t.Fatalf("日志字段顺序或内容不正确：%s，期望：%s", got.String(), want.String())
			}
		})
	}
}

func TestRuntimeAdapterPreservesError(t *testing.T) {
	var output bytes.Buffer
	logger := New(&output, slog.LevelInfo)
	ErrorLog(logger).Print("panic secret https://private.test?token=hidden")
	if records(t, &output)[0]["error"] != "panic secret https://private.test?token=hidden\n" || !strings.Contains(output.String(), "runtime.http.error") {
		t.Fatal(output.String())
	}
}

func TestLoggerPreservesErrorMessages(t *testing.T) {
	for _, cause := range []error{syscall.EROFS, syscall.ENOSPC, os.ErrPermission, os.ErrNotExist, context.DeadlineExceeded} {
		var output bytes.Buffer
		logger := New(&output, slog.LevelInfo)
		err := &os.PathError{Op: "private-operation", Path: "private-file", Err: cause}
		logger.With("error", err).ErrorContext(t.Context(), "文件操作失败")
		row := records(t, &output)[0]
		if row["error"] != err.Error() || row["code"] != nil || row["error_code"] != nil || row["error_type"] != nil {
			t.Fatal(row)
		}
	}
}

type domainError struct{}

func (domainError) Error() string          { return "业务错误原文" }
func (domainError) DiagnosticCode() string { return "domain_failure" }
func (domainError) LogCause() error        { return io.EOF }

func TestLoggerDoesNotInterpretErrors(t *testing.T) {
	logger, out := testLogger()
	logger.With("error", domainError{}).WarnContext(t.Context(), "请求失败")
	logger.With("error", domainError{}, "code", "request_failed").WarnContext(t.Context(), "请求失败")
	rows := records(t, out)
	if len(rows) != 2 || rows[0]["error"] != "业务错误原文" || rows[0]["code"] != nil || rows[1]["code"] != "request_failed" || strings.Count(out.String(), `"code":`) != 1 {
		t.Fatal(out.String())
	}
}

func TestLogsOmitAutomaticSource(t *testing.T) {
	logger, out := testLogger()
	logger.ErrorContext(t.Context(), "请求失败", "error", context.DeadlineExceeded)
	logger.With("module", "proxy").WithGroup("call").InfoContext(t.Context(), "测试", "event", "test.event")
	rows := records(t, out)
	if len(rows) != 2 {
		t.Fatalf("根日志和派生日志均应输出：%v", rows)
	}
	for _, row := range rows {
		if _, ok := row[slog.SourceKey]; ok {
			t.Fatalf("不应自动输出源码位置：%v", row)
		}
	}
}

func testLogger() (*slog.Logger, *bytes.Buffer) {
	output := new(bytes.Buffer)
	return New(output, slog.LevelDebug), output
}

func records(t *testing.T, output *bytes.Buffer) []map[string]any {
	t.Helper()
	var result []map[string]any
	decoder := json.NewDecoder(bytes.NewReader(output.Bytes()))
	for {
		var row map[string]any
		err := decoder.Decode(&row)
		if err == io.EOF {
			return result
		}
		if err != nil {
			t.Fatal(err)
		}
		result = append(result, row)
	}
}

func TestRepeatedErrorsPreserveEveryOccurrence(t *testing.T) {
	logger, output := testLogger()
	logger = logger.With("module", "proxy").WithGroup("call")
	var wg sync.WaitGroup
	for i := range 100 {
		wg.Go(func() {
			err := fmt.Errorf("请求 %d: %w", i, io.ErrUnexpectedEOF)
			logger.ErrorContext(t.Context(), "模型调用失败", "event", "model.call.completed",
				"model_id", "m1", "request_id", fmt.Sprintf("r%d", i), "error", err)
		})
	}
	wg.Wait()
	rows := records(t, output)
	if len(rows) != 100 {
		t.Fatalf("错误被合并: %d", len(rows))
	}
	seen := make(map[string]bool)
	for _, row := range rows {
		call := row["call"].(map[string]any)
		id := call["request_id"].(string)
		if seen[id] {
			t.Fatalf("重复请求: %s", id)
		}
		seen[id] = true
		expected := fmt.Sprintf("请求 %s: unexpected EOF", strings.TrimPrefix(id, "r"))
		if call["event"] != "model.call.completed" || call["error"] != expected {
			t.Fatalf("错误详情丢失: %v", row)
		}
	}
}

func TestErrorMessagesSurviveAllEntryPoints(t *testing.T) {
	message := "数据库查询失败：" + strings.Repeat("column does not exist; ", 20) + "\n原始错误"
	for _, test := range []struct {
		name string
		log  func(*slog.Logger)
	}{
		{"诊断", func(logger *slog.Logger) {
			logger.ErrorContext(t.Context(), "资源操作失败", "module", "resource", "error", errors.New(message))
		}},
		{"错误属性", func(logger *slog.Logger) {
			logger.LogAttrs(t.Context(), slog.LevelError, "失败", slog.Any("error", errors.New(message)))
		}},
		{"文本属性", func(logger *slog.Logger) { logger.Error("失败", "error", message) }},
		{"派生属性", func(logger *slog.Logger) { logger.With("error", message).Error("失败") }},
	} {
		t.Run(test.name, func(t *testing.T) {
			logger, output := testLogger()
			test.log(logger)
			row := records(t, output)[0]
			if row["error"] != message || row["error_message"] != nil || row["failure"] != nil {
				t.Fatalf("原始错误未完整保留在 error 内：%v", row)
			}
		})
	}
}

type brokenOutput struct{}

func (brokenOutput) Write([]byte) (int, error) { return 0, io.ErrClosedPipe }

func TestOutputFailureReturnsErrorWithoutFallback(t *testing.T) {
	file, err := os.CreateTemp(t.TempDir(), "stderr")
	if err != nil {
		t.Fatal(err)
	}
	original := os.Stderr
	os.Stderr = file
	t.Cleanup(func() {
		os.Stderr = original
		if err := file.Close(); err != nil {
			t.Error(err)
		}
	})
	for _, logger := range []*slog.Logger{New(brokenOutput{}, slog.LevelDebug), WithRequestFields(slog.New(slog.NewTextHandler(brokenOutput{}, nil)))} {
		if err := logger.Handler().Handle(t.Context(), slog.NewRecord(time.Time{}, slog.LevelError, "业务失败", 0)); !errors.Is(err, io.ErrClosedPipe) {
			t.Fatalf("未返回原始写入错误：%v", err)
		}
	}
	content, err := os.ReadFile(file.Name())
	if err != nil {
		t.Fatal(err)
	}
	if len(content) != 0 {
		t.Fatalf("不应写入备用输出：%s", content)
	}
}
