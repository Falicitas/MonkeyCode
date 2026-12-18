package stats

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberscope"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/stats/sqlc"
	"github.com/jackc/pgx/v5"
)

func (s *Service) overview(w http.ResponseWriter, r *http.Request, scope memberscope.Scope) {
	w.Header().Set("Cache-Control", "private, no-store")
	days, err := overviewDays(r, 30)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	defer rollbackStats(ctx, tx)
	q, now := sqlc.New(tx), s.now().UTC()
	members, err := memberOverviewData(ctx, q, scope, now, days, "activity")
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	models, err := q.ReportingModelsOverview(ctx, sqlc.ReportingModelsOverviewParams{Block: "usage", At: now, VisibleUsers: scope.IDs()})
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	sessions, err := q.ReportingSessionOverview(ctx, sqlc.ReportingSessionOverviewParams{Block: "activity", At: now, VisibleUsers: scope.IDs()})
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	resource.JSON(ctx, w, http.StatusOK, resource.Object{
		"members": members, "models": json.RawMessage(models), "sessions": json.RawMessage(sessions),
	})
}
