// Package upstream 提取上游失败响应的诊断字段，不写日志。
package upstream

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const Limit = 16 << 10

// Cause 复用已脱敏的上游错误，不二次读取响应体。读取或解析失败时保留原始错误链。
func Cause(attrs []slog.Attr, fallback error) error {
	for _, attr := range attrs {
		if attr.Key != "error" {
			continue
		}
		switch value := attr.Value.Any().(type) {
		case error:
			return value
		case string:
			if value != "" {
				fallback = errors.New(value)
			}
		}
	}
	return fallback
}

// BodyAttrs 只接收失败响应或单独提取的错误对象，不接收成功结果、请求或认证头。
func BodyAttrs(body []byte, secrets ...string) []slog.Attr {
	var attrs []slog.Attr
	if len(body) > Limit {
		body = body[:Limit]
		// 截断点可能落在回显的密钥中间，不能把前半段作为普通文本写出。
		for _, secret := range secrets {
			if len(secret) == 0 {
				continue
			}
			start := max(0, len(body)-len(secret)+1)
			tail := string(body[start:])
			for i := range tail {
				if strings.HasPrefix(secret, tail[i:]) {
					body = body[:start+i]
					break
				}
			}
		}
		body = []byte(strings.ToValidUTF8(string(body), ""))
		attrs = append(attrs, slog.Bool("upstream_body_truncated", true))
	}
	clean := func(s string) string {
		return redactDetail(s, secrets...)
	}
	var decoded any
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	if json.Valid(body) && decoder.Decode(&decoded) == nil {
		// JSON 转义会改变密钥的字面表示，必须先清理解码后的值再输出正文。
		if safe, changed := redactJSON(decoded, clean); changed {
			data, err := json.Marshal(safe)
			if err != nil {
				return append(attrs, slog.Any("error", err))
			}
			body = data
		}
	} else {
		body = []byte(clean(string(body)))
	}
	var message string
	if envelope, ok := decoded.(map[string]any); ok {
		fields := envelope
		if nested, ok := fields["error"].(map[string]any); ok {
			fields = nested
		} else if base, ok := fields["base_resp"].(map[string]any); ok {
			fields = base
		}
		first := func(names ...string) string {
			for _, name := range names {
				var value string
				switch v := fields[name].(type) {
				case string:
					value = v
				case json.Number:
					value = v.String()
				}
				if value != "" {
					return value
				}
			}
			return ""
		}
		add := func(key string, names ...string) {
			if value := first(names...); value != "" {
				attrs = append(attrs, slog.String(key, value))
			}
		}
		add("upstream_error_code", "code", "status_code", "error_code")
		if _, ok := fields["error_description"]; ok {
			add("upstream_error_code", "error")
		}
		add("upstream_error_type", "type")
		add("upstream_error_param", "param")
		message = first("message", "error_description", "status_msg", "error_message", "failure_reason", "detail", "msg", "err", "error", "reason")
		if id, ok := envelope["request_id"].(string); ok {
			attrs = append(attrs, slog.String("upstream_request_id", id))
		}
	}
	if message != "" {
		attrs = append(attrs, slog.String("error", message), slog.String("upstream_body", string(body)))
	} else if len(body) > 0 {
		attrs = append(attrs, slog.String("error", string(body)))
	}
	return attrs
}

func redactJSON(value any, clean func(string) string) (any, bool) {
	changed := false
	switch v := value.(type) {
	case string:
		text := clean(v)
		return text, text != v
	case map[string]any:
		for k, item := range v {
			if credentialKey(k) {
				v[k], changed = "[REDACTED]", true
			} else if safe, ok := redactJSON(item, clean); ok {
				v[k], changed = safe, true
			}
		}
	case []any:
		for i, item := range v {
			if safe, ok := redactJSON(item, clean); ok {
				v[i], changed = safe, true
			}
		}
	}
	return value, changed
}

// BusinessAttrs 用于 HTTP 2xx 的业务失败，排除同一响应中的图片、文本和下载链接。
func BusinessAttrs(body []byte, secrets ...string) []slog.Attr {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(body, &fields); err != nil {
		return []slog.Attr{slog.Any("error", err)}
	}
	if raw := fields["task"]; len(raw) > 0 {
		var task map[string]json.RawMessage
		if err := json.Unmarshal(raw, &task); err == nil {
			for k, v := range task {
				fields[k] = v
			}
		}
	}
	for key := range fields {
		switch key {
		case "error", "errors", "err", "code", "message", "error_code", "error_message", "msg", "reason", "failure_reason", "base_resp", "status", "request_id", "error_description", "detail", "incomplete_details", "stop_reason", "param", "type":
		default:
			delete(fields, key)
		}
	}
	if len(fields) == 0 {
		return nil
	}
	data, err := json.Marshal(fields)
	if err != nil {
		return []slog.Attr{slog.Any("error", err)}
	}
	return BodyAttrs(data, secrets...)
}

// AuthAttrs 仅从认证响应中提取错误字段，不记录令牌或用户资料。
func AuthAttrs(body []byte, secrets ...string) []slog.Attr {
	if json.Valid(body) {
		return BusinessAttrs(body, secrets...)
	}
	if form, err := url.ParseQuery(string(body)); err == nil && form.Has("error") {
		return BodyAttrs([]byte(form.Get("error")+": "+form.Get("error_description")), secrets...)
	}
	return BodyAttrs(body, secrets...)
}

// 诊断最多使用剩余时间的四分之一，给状态写入和计费结算留出时间。
func readDiagnostic(ctx context.Context, body io.Reader) ([]byte, error) {
	budget := 250 * time.Millisecond
	if deadline, ok := ctx.Deadline(); ok {
		budget = min(budget, time.Until(deadline)/4)
	}
	ctx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	type result struct {
		data []byte
		err  error
	}
	done := make(chan result, 1)
	go func() {
		data, err := io.ReadAll(io.LimitReader(body, Limit+1))
		done <- result{data, err}
	}()
	select {
	case r := <-done:
		return r.data, r.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// Response 不读取 2xx 正文，即使业务只接受特定成功状态。调用方仍须关闭 Body。
func Response(ctx context.Context, resp *http.Response, extract func([]byte, ...string) []slog.Attr, secrets ...string) slog.Attr {
	var attrs []slog.Attr
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		body, err := readDiagnostic(ctx, resp.Body)
		attrs = extract(body, secrets...)
		if err != nil {
			attrs = append(attrs, slog.Any("error", err))
		}
	}
	if id := resp.Header.Get("X-Request-ID"); id != "" {
		attrs = append(attrs, slog.String("upstream_request_id", id))
	}
	return slog.GroupAttrs("", append(attrs, slog.Int("upstream_status", resp.StatusCode))...)
}
