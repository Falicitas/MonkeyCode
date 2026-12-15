package logging

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"
)

// Worker tracks only a dependency that its owning loop actually checks. Task
// retry results remain separate events scoped to the task or transaction.
type Worker struct {
	mu                 sync.Mutex
	module, dependency string
	first              time.Time
	failures           uint64
}

func NewWorker(module, dependency string) *Worker {
	return &Worker{module: module, dependency: dependency}
}

// Check 仅在检查失败或首次恢复时返回对应字段，正常运行和主动取消不产生事件。
func (w *Worker) Check(ctx context.Context, err error) (failure, recovery []slog.Attr) {
	if ctx.Err() != nil && (errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded)) {
		return nil, nil
	}
	w.mu.Lock()
	if err != nil {
		if w.first.IsZero() {
			w.first = time.Now()
		}
		w.failures++
	} else if w.first.IsZero() {
		w.mu.Unlock()
		return nil, nil
	}
	first, count := w.first, w.failures
	if err == nil {
		w.first = time.Time{}
		w.failures = 0
	}
	w.mu.Unlock()
	fields := []slog.Attr{slog.String("module", w.module), slog.String("dependency", w.dependency)}
	if err != nil {
		fields = append(fields, slog.Any("error", err), slog.String("event", "worker.scan.failed"), slog.String("worker_run_id", newObservation().id))
		return fields, nil
	}
	fields = append(fields, slog.String("event", "dependency.recovered"), slog.Uint64("failure_count", count), slog.Int64("duration_ms", time.Since(first).Milliseconds()))
	return nil, fields
}
