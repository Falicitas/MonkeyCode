package model

import (
	"encoding/json"
	"log/slog"
	"strings"
	"unicode/utf8"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/upstream"
)

const ModelErrorLogLimit = 4096

// RequestErrorAttrs 仅提取诊断字段，先遮盖密钥再截断可能回显密钥的正文。
func RequestErrorAttrs(kind string, item Model, status int, body []byte, cause error) []slog.Attr {
	summary := func(value string) (string, bool) {
		oversized := len(value) > ModelErrorLogLimit
		if item.APIKey != "" {
			value = strings.ReplaceAll(value, item.APIKey, "[REDACTED]")
		}
		truncated := len(value) > ModelErrorLogLimit
		if truncated {
			value = value[:ModelErrorLogLimit]
			for !utf8.ValidString(value) && len(value) > 0 {
				value = value[:len(value)-1]
			}
		}
		return value, truncated || oversized
	}
	attrs := []slog.Attr{
		slog.String("module", "model"), slog.String("model_kind", kind), slog.String("model_id", item.ID),
		slog.String("model_name", item.ModelID), slog.String("protocol", string(item.Protocol)),
		slog.Int("upstream_status", status),
	}
	if kind == "vision" && status >= 200 && status < 300 {
		// 本地校验失败时，成功响应可能包含整张图片的 OCR 正文。
		diagnostic := generationFailureAttrs(body, kind, item.APIKey)
		attrs = append(attrs, diagnostic...)
		for _, attr := range diagnostic {
			if attr.Key == "error" {
				return attrs
			}
		}
	} else {
		upstream, truncated := summary(string(body))
		attrs = append(attrs, slog.String("upstream_body", upstream), slog.Bool("upstream_body_truncated", truncated))
	}
	return append(attrs, upstream.TransportAttrs(cause, item.APIKey)...)
}

type generationStatus struct {
	Error   json.RawMessage
	Status  string
	Stop    string `json:"stop_reason"`
	Choices []struct {
		Finish  string `json:"finish_reason"`
		Message struct{ Refusal string }
	}
	Output []struct {
		Type    string
		Status  string
		Content []struct{ Type string }
	}
}

// 只保留模型终止原因及上游错误，不序列化生成的正文。
func generationFailureAttrs(body []byte, kind string, secrets ...string) []slog.Attr {
	var reply struct {
		generationStatus
		ID         string                  `json:"id"`
		Incomplete struct{ Reason string } `json:"incomplete_details"`
	}
	if err := json.Unmarshal(body, &reply); err != nil {
		return []slog.Attr{slog.Any("error", err)}
	}
	attrs := []slog.Attr{
		slog.String("response_id", reply.ID), slog.String("status", reply.Status),
		slog.String("stop_reason", reply.Stop), slog.String("incomplete_reason", reply.Incomplete.Reason),
	}
	if kind == "audit" {
		attrs = append(attrs, upstream.BusinessAttrs(body, secrets...)...)
	} else if len(reply.Error) > 0 && string(reply.Error) != "null" {
		attrs = append(attrs, upstream.BodyAttrs(reply.Error, secrets...)...)
	}
	if len(reply.Choices) > 0 {
		choice := reply.Choices[0]
		attrs = append(attrs, slog.String("finish_reason", choice.Finish))
		if choice.Message.Refusal != "" {
			attrs = append(attrs, slog.Bool("refusal", true))
			if kind == "audit" {
				attrs = append(attrs, upstream.BodyAttrs([]byte(choice.Message.Refusal), secrets...)...)
			}
		}
	}
	for _, out := range reply.Output {
		if out.Status != "" && out.Status != "completed" {
			attrs = append(attrs, slog.String("status", out.Status))
		}
		for _, part := range out.Content {
			if part.Type == "refusal" {
				return append(attrs, slog.Bool("refusal", true))
			}
		}
	}
	return attrs
}
