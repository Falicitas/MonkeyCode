package model

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/upstream"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/netpolicy"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
)

// AuditText uses the administrator-selected model and its configured network policy.
// 审核失败详情仅用于内部诊断，不向客户端返回上游文案。
func (s *Service) AuditText(ctx context.Context, id, instructions, prompt string) (string, error) {
	item, err := s.repository.Get(ctx, id)
	if errors.Is(err, ErrNotFound) {
		return "", web.Error{Status: 404, Code: "audit_model_unavailable"}.WithCause(err)
	}
	if err != nil {
		logging.Bind(ctx, slog.String("phase", "load_model"))
		return "", web.Internal("internal_error").WithCause(err)
	}
	if item.OwnershipType != "system" || !item.Enabled || item.Kind != KindText {
		return "", web.BadRequest("audit_model_unavailable").WithCause(errors.New("审核要求启用的系统文本模型"))
	}
	payload, err := textRequest(item, instructions, prompt)
	if err != nil {
		slog.With("error", err, "model_id", id).WarnContext(ctx, "构造审核请求失败")
		return "", web.BadRequest("audit_model_unavailable").WithCause(err)
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	transport, err := s.textTransport(ctx, item)
	if err != nil {
		slog.With("error", err, "model_id", id).WarnContext(ctx, "创建审核传输失败")
		return "", web.Error{Status: 502, Code: "audit_upstream_failed"}.WithCause(err)
	}
	defer transport.CloseIdleConnections()
	ctx = netpolicy.WithModelOwner(ctx, item.OwnershipType)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, payload.URL, bytes.NewReader(payload.Body))
	if err != nil {
		slog.With("error", err, "model_id", id).WarnContext(ctx, "创建审核请求失败")
		return "", web.BadRequest("audit_model_unavailable").WithCause(err)
	}
	req.Header = payload.Header
	client := http.Client{Transport: netpolicy.Wrap(transport, s.network), CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return "", auditTransportError(ctx, err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		cause := fmt.Errorf("审核模型返回 HTTP %d", res.StatusCode)
		if slog.Default().Enabled(ctx, slog.LevelWarn) {
			diagnostic := upstream.Response(ctx, res, upstream.BodyAttrs, item.APIKey, prompt, instructions)
			cause = upstream.Cause(diagnostic.Value.Group(), cause)
			slog.With("event", "upstream.failed", "module", "model", diagnostic).WarnContext(ctx, "审核模型请求失败")
		}
		if res.StatusCode == 408 || res.StatusCode == 504 {
			return "", web.Error{Status: 504, Code: "audit_timeout"}.WithCause(cause)
		}
		return "", web.Error{Status: 502, Code: "audit_upstream_failed"}.WithCause(cause)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, probeResponseLimit+1))
	if err != nil {
		return "", auditTransportError(ctx, err)
	}
	var attrs []slog.Attr
	switch {
	case len(body) > probeResponseLimit:
		attrs = append(attrs, slog.String("error", "审核模型响应超过大小限制"), slog.Bool("upstream_body_truncated", true))
	case completedAuditResponse(item.Protocol, body):
		text, ok := probeContent(item.Protocol, body)
		if ok {
			return text, nil
		}
		attrs = append(attrs, slog.String("error", text))
	default:
		attrs = generationFailureAttrs(body, "audit", item.APIKey, prompt, instructions)
	}
	cause := upstream.Cause(attrs, errors.New("审核模型未返回完整的文本结果"))
	slog.With("event", "upstream.failed", "module", "model", "upstream_status", res.StatusCode, slog.GroupAttrs("", append(attrs, slog.String("model_id", id))...)).WarnContext(ctx, "审核模型请求失败")
	return "", web.Error{Status: 502, Code: "audit_invalid_result"}.WithCause(cause)
}

func auditTransportError(ctx context.Context, err error) error {
	slog.With("error", err, "module", "model").WarnContext(ctx, "审核上游传输失败")
	if errors.Is(ctx.Err(), context.Canceled) {
		return ctx.Err()
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) || errors.Is(err, context.DeadlineExceeded) {
		return web.Error{Status: 504, Code: "audit_timeout"}.WithCause(err)
	}
	if errors.Is(err, netpolicy.ErrDenied) {
		return web.Error{Status: 403, Code: "audit_network_denied"}.WithCause(err)
	}
	return web.Error{Status: 502, Code: "audit_upstream_failed"}.WithCause(err)
}

func completedAuditResponse(protocol Protocol, body []byte) bool {
	var reply generationStatus
	if json.Unmarshal(body, &reply) != nil || (len(reply.Error) > 0 && string(reply.Error) != "null") {
		return false
	}
	switch protocol {
	case ProtocolOpenAIChat:
		return len(reply.Choices) == 1 && reply.Choices[0].Message.Refusal == "" && (reply.Choices[0].Finish == "stop" || reply.Choices[0].Finish == "")
	case ProtocolOpenAIResponses:
		if reply.Status != "" && reply.Status != "completed" {
			return false
		}
		for _, out := range reply.Output {
			if out.Status != "" && out.Status != "completed" {
				return false
			}
			for _, p := range out.Content {
				if p.Type == "refusal" {
					return false
				}
			}
		}
		return true
	case ProtocolAnthropic:
		return reply.Stop == "end_turn" || reply.Stop == "stop_sequence" || reply.Stop == ""
	}
	return false
}
