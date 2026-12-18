package session

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/reportcatalog"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/session/sqlc"
	"github.com/jackc/pgx/v5"
)

type turnResource struct {
	Kind  string `json:"type"`
	ID    string `json:"id"`
	Count int32  `json:"use_count"`
}

func (r turnResource) key() reportcatalog.Resource {
	return reportcatalog.Resource{Kind: r.Kind, Key: strings.ToLower(r.ID)}
}

type usageRow struct {
	turnResource
	TurnIndex int32 `json:"turn_index"`
}

func saveResourceUsage(ctx context.Context, tx pgx.Tx, sid string, rows []usageRow) error {
	if len(rows) == 0 {
		return nil
	}
	data, err := json.Marshal(rows)
	if err != nil {
		return err
	}
	return sqlc.New(tx).SaveActualUsage(ctx, sqlc.SaveActualUsageParams{SessionID: sid, Rows: data})
}
