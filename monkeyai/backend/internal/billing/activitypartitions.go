package billing

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/billing/sqlc"
	"github.com/jackc/pgx/v5/pgconn"
)

var activityTables = [...]string{"billing_transactions", "model_calls", "mcp_tool_calls", "image_calls", "video_calls"}

// Mutable transaction/call maintenance runs independently of wallet recovery and
// the immutable ledger worker. Database advisory locks coordinate all replicas.
func (s *Service) runActivityPartitions(ctx context.Context) {
	var nextStatsCheck time.Time
	checks := make(map[string]time.Time, len(activityTables))
	query := sqlc.New(s.pool)
	for ctx.Err() == nil {
		delay := time.Minute
		for _, name := range activityTables {
			if ctx.Err() != nil {
				return
			}
			if !s.now().Before(checks[name]) {
				checks[name] = s.now().Add(time.Minute)
				c, cancel := context.WithTimeout(ctx, 45*time.Second)
				ready, err := query.EnsureActivityWeeks(c, sqlc.EnsureActivityWeeksParams{TableName: name, AtTime: s.now()})
				cancel()
				if err != nil {
					if ctx.Err() == nil {
						slog.With("error", err, "table", name).ErrorContext(ctx, "预建交易/调用周分区失败，将重试")
					}
				} else if ready {
					checks[name] = s.now().Add(24 * time.Hour)
				}
			}
			c, cancel := context.WithTimeout(ctx, 30*time.Second)
			copied, err := query.CopyActivityBatch(c, name)
			cancel()
			if err != nil {
				if ctx.Err() == nil {
					slog.With("error", err, "table", name).ErrorContext(ctx, "回填交易/调用周分区失败，保留原表并重试")
				}
				continue
			}
			if copied > 0 {
				delay = 10 * time.Millisecond
			} else if copied == 0 {
				c, cancel = context.WithTimeout(ctx, 10*time.Minute)
				ready, err := query.CutoverActivity(c, name)
				cancel()
				if err != nil && ctx.Err() == nil {
					slog.With("error", err, "table", name).ErrorContext(ctx, "切换交易/调用周分区失败，保留原表并重试")
				} else if ready {
					slog.With("table", name).InfoContext(ctx, "交易/调用周分区回填校验及切换完成，保留旧表镜像")
					delay = 10 * time.Millisecond
				}
			}
		}
		if !s.now().Before(nextStatsCheck) {
			c, cancel := context.WithTimeout(ctx, 45*time.Second)
			err := query.EnsureModelStatsMonths(c, s.now())
			cancel()
			if err == nil {
				nextStatsCheck = s.now().Add(24 * time.Hour)
			} else if ctx.Err() == nil {
				var pgErr *pgconn.PgError
				if errors.As(err, &pgErr) && pgErr.Code == "54000" {
					nextStatsCheck = s.now().Add(24 * time.Hour)
					slog.With("error", err).WarnContext(ctx, "模型统计默认分区超限，暂停自动搬迁，请安排维护窗口")
				} else {
					nextStatsCheck = s.now().Add(time.Minute)
					slog.With("error", err).ErrorContext(ctx, "预建模型统计月分区失败，将重试")
				}
			}
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}
