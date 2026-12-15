// Package logging constructs the shared structured logging pipeline.
package logging

import (
	"context"
	"io"
	"log"
	"log/slog"
	"slices"
)

// New constructs an unbuffered logger without a background worker.
func New(output io.Writer, level slog.Leveler) *slog.Logger {
	return NewWithFormat(output, level, "json")
}

func NewWithFormat(output io.Writer, level slog.Leveler, format string) *slog.Logger {
	opts := &slog.HandlerOptions{Level: level}
	var handler slog.Handler
	if format == "text" {
		handler = slog.NewTextHandler(output, opts)
	} else {
		handler = slog.NewJSONHandler(output, opts)
	}
	return slog.New(&contextHandler{next: handler})
}

type contextHandler struct {
	next   slog.Handler
	attrs  []slog.Attr
	groups []string
}

func (h *contextHandler) Enabled(ctx context.Context, level slog.Level) bool {
	return h.next.Enabled(ctx, level)
}

func grouped(groups []string, a slog.Attr) slog.Attr {
	for i := len(groups) - 1; i >= 0; i-- {
		a = slog.Attr{Key: groups[i], Value: slog.GroupValue(a)}
	}
	return a
}

func mergeAttrs(attrs []slog.Attr) []slog.Attr {
	out := make([]slog.Attr, 0, len(attrs))
	index := make(map[string]int)
	var add func(slog.Attr)
	add = func(a slog.Attr) {
		if a.Equal(slog.Attr{}) {
			return
		}
		// 匿名组与同层属性共享索引，避免输出重复键。
		if a.Key == "" && a.Value.Kind() == slog.KindGroup {
			for _, child := range a.Value.Group() {
				add(child)
			}
			return
		}
		if a.Value.Kind() == slog.KindGroup {
			children := a.Value.Group()
			if i, ok := index[a.Key]; ok && out[i].Value.Kind() == slog.KindGroup {
				children = append(append([]slog.Attr(nil), out[i].Value.Group()...), children...)
			}
			a.Value = slog.GroupValue(mergeAttrs(children)...)
		}
		if i, ok := index[a.Key]; ok {
			out[i] = a
		} else {
			index[a.Key] = len(out)
			out = append(out, a)
		}
	}
	for _, a := range attrs {
		add(a)
	}
	return out
}

func fieldOrder(key string) int {
	switch key {
	case "error":
		return -2
	case "event":
		return -1
	case "request_id":
		return 1
	case "trace_id":
		return 2
	}
	return 0
}

func (h *contextHandler) Handle(ctx context.Context, record slog.Record) error {
	attrs := append([]slog.Attr(nil), h.attrs...)
	record.Attrs(func(a slog.Attr) bool {
		attrs = append(attrs, grouped(h.groups, a))
		return true
	})
	attrs = mergeAttrs(append(attrs, contextAttrs(ctx)...))
	slices.SortStableFunc(attrs, func(a, b slog.Attr) int {
		return fieldOrder(a.Key) - fieldOrder(b.Key)
	})
	out := slog.NewRecord(record.Time, record.Level, record.Message, record.PC)
	out.AddAttrs(attrs...)
	return h.next.Handle(ctx, out)
}

func (h *contextHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	copy := *h
	copy.attrs = append([]slog.Attr(nil), h.attrs...)
	for _, a := range attrs {
		copy.attrs = append(copy.attrs, grouped(h.groups, a))
	}
	return &copy
}
func (h *contextHandler) WithGroup(name string) slog.Handler {
	if name == "" {
		return h
	}
	copy := *h
	copy.groups = append(append([]string(nil), h.groups...), name)
	return &copy
}

func ErrorLog(logger *slog.Logger) *log.Logger { return log.New(runtimeWriter{logger}, "", 0) }

type runtimeWriter struct{ logger *slog.Logger }

func (w runtimeWriter) Write(p []byte) (int, error) {
	w.logger.With("error", string(p), "event", "runtime.http.error").Error("HTTP 运行时错误")
	return len(p), nil
}

// WithRequestFields 在初始化时为宿主传入的 logger 补充请求关联。
func WithRequestFields(logger *slog.Logger) *slog.Logger {
	if _, ok := logger.Handler().(*contextHandler); ok {
		return logger
	}
	return slog.New(&contextHandler{next: logger.Handler()})
}
