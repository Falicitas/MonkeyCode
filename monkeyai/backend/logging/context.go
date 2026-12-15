package logging

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"log/slog"
	"sync"

	"go.opentelemetry.io/otel/trace"
)

type contextKey struct{}

type observation struct {
	mu       sync.Mutex
	id       string
	fields   []slog.Attr
	expected bool
	response responseLog
	logger   *slog.Logger
}

func newObservation() *observation {
	var id [16]byte
	// crypto/rand.Read terminates the process if the system RNG fails.
	_, _ = rand.Read(id[:])
	return &observation{id: hex.EncodeToString(id[:])}
}

// JobContext 为每次后台轮询单独绑定标识，不污染并发任务的父上下文。
func JobContext(ctx context.Context, jobID, modelID, transactionID string) context.Context {
	ctx = context.WithValue(ctx, contextKey{}, newObservation())
	Bind(ctx, slog.String("job_id", jobID), slog.String("model_id", modelID), slog.String("transaction_id", transactionID))
	return ctx
}

func RequestID(ctx context.Context) string {
	if state, ok := ctx.Value(contextKey{}).(*observation); ok {
		return state.id
	}
	return ""
}

// Bind 绑定请求和异步任务的关联字段，不允许覆盖入口路径和链路标识。
func Bind(ctx context.Context, attrs ...slog.Attr) {
	if state, ok := ctx.Value(contextKey{}).(*observation); ok {
		state.mu.Lock()
		defer state.mu.Unlock()
		for _, a := range attrs {
			switch a.Key {
			case "request_id", "trace_id", "span_id", "path", "route":
				continue
			}
			if i := state.fieldIndex(a.Key); i >= 0 {
				state.fields[i] = a
			} else {
				state.fields = append(state.fields, a)
			}
		}
	}
}

func (state *observation) fieldIndex(key string) int {
	for i, a := range state.fields {
		if a.Key == key {
			return i
		}
	}
	return -1
}

func ContextField(ctx context.Context, key string) (slog.Attr, bool) {
	if state, ok := ctx.Value(contextKey{}).(*observation); ok {
		state.mu.Lock()
		defer state.mu.Unlock()
		if i := state.fieldIndex(key); i >= 0 {
			return state.fields[i], true
		}
	}
	return slog.Attr{}, false
}

func Expected(ctx context.Context) {
	if state, ok := ctx.Value(contextKey{}).(*observation); ok {
		state.mu.Lock()
		state.expected = true
		state.mu.Unlock()
	}
}

func IsExpected(ctx context.Context) bool {
	if state, ok := ctx.Value(contextKey{}).(*observation); ok {
		state.mu.Lock()
		defer state.mu.Unlock()
		return state.expected
	}
	return false
}

func FromContext(ctx context.Context) *slog.Logger {
	if state, ok := ctx.Value(contextKey{}).(*observation); ok && state.logger != nil {
		return state.logger
	}
	return slog.Default()
}

func contextAttrs(ctx context.Context) []slog.Attr {
	var attrs []slog.Attr
	if state, ok := ctx.Value(contextKey{}).(*observation); ok {
		state.mu.Lock()
		attrs = make([]slog.Attr, 0, len(state.fields)+2)
		attrs = append(attrs, state.fields...)
		attrs = append(attrs, slog.String("request_id", state.id))
		state.mu.Unlock()
	}
	if span := trace.SpanContextFromContext(ctx); span.IsValid() {
		attrs = append(attrs, slog.String("trace_id", span.TraceID().String()))
	}
	return attrs
}
