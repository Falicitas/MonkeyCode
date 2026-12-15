package proxy

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/upstream"
)

func (pc *proxyContext) completionAttrs(ctx context.Context, call Call, cause error, diagnostic ...slog.Attr) (slog.Level, []slog.Attr) {
	result := call.Result
	if result == "" {
		result = "succeeded"
	}
	if result == "failed" && call.ErrorCode == "" {
		call.ErrorCode = "upstream_failed"
	}
	if result == "failed" && upstreamTimedOut(ctx, cause) {
		call.ErrorCode = "upstream_timeout"
	}
	level := slog.LevelDebug
	if result == "failed" {
		level = slog.LevelError
		if call.ErrorCode == "output_limit_reached" || (pc.upstreamStatus >= 400 && pc.upstreamStatus < 500) {
			level = slog.LevelWarn
		}
	}
	if errors.Is(context.Cause(ctx), context.Canceled) && result == "failed" && (call.ErrorCode == "stream_interrupted" || call.ErrorCode == "upstream_connection_failed") {
		result, level = "canceled", slog.LevelDebug
	}
	attrs := []slog.Attr{
		slog.String("model_id", pc.target.ModelID), slog.String("transaction_id", pc.reservation.ID),
		slog.String("response_id", call.RequestID), slog.String("result", result), slog.Bool("stream", pc.stream),
		slog.Bool("usage_known", call.Known), slog.String("terminal_event", call.TerminalEvent),
	}
	if !pc.startedAt.IsZero() {
		attrs = append(attrs, slog.Int64("duration_ms", time.Since(pc.startedAt).Milliseconds()))
	}
	if pc.upstreamStatus != 0 {
		attrs = append(attrs, slog.Int("upstream_status", pc.upstreamStatus))
	}
	if pc.upstreamRequestID != "" {
		attrs = append(attrs, slog.String("upstream_request_id", pc.upstreamRequestID))
	}
	attrs = append(attrs, diagnostic...)
	if result == "failed" && cause != nil {
		attrs = append(attrs, upstream.TransportAttrs(cause, pc.target.APIKey)...)
	}
	if call.ErrorCode != "" && !slices.ContainsFunc(attrs, func(a slog.Attr) bool { return a.Key == "code" }) {
		attrs = append(attrs, slog.String("code", call.ErrorCode))
	}
	attrs = append(attrs, slog.String("event", "model.call.completed"))
	return level, attrs
}
