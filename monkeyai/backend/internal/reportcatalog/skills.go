package reportcatalog

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/reportcatalog/sqlc"
	"github.com/jackc/pgx/v5"
)

type skillKey struct {
	Turn     int32  `json:"turn_index"`
	ID       string `json:"resource_id,omitempty"`
	Reported string `json:"reported_key,omitempty"`
}

type skillUsage struct {
	skillKey
	Uses     int `json:"use_count"`
	Failures int `json:"failed_count"`
}

// 只汇总本批新增的轮次，重发时不重复计数。
type SkillEvents map[skillKey]*skillUsage

func (events SkillEvents) Add(ids Catalog, snapshot map[string]string, turn int32, key *string, ok bool) {
	k := skillKey{Turn: turn}
	if key != nil {
		k.ID = snapshot[*key]
		if k.ID == "" && !NamedSkill(*key) {
			k.ID = ids[Resource{Kind: "skill", Key: *key}]
		}
		if k.ID == "" {
			k.Reported = strings.Trim(*key, " ")
		}
	}
	if events[k] == nil {
		events[k] = &skillUsage{skillKey: k}
	}
	events[k].Uses++
	if !ok {
		events[k].Failures++
	}
}

func (events SkillEvents) Save(ctx context.Context, tx pgx.Tx, sid string) error {
	if len(events) == 0 {
		return nil
	}
	rows := make([]*skillUsage, 0, len(events))
	for _, row := range events {
		rows = append(rows, row)
	}
	data, err := json.Marshal(rows)
	if err != nil {
		return err
	}
	return sqlc.New(tx).InsertUsage(ctx, sqlc.InsertUsageParams{SessionID: sid, Rows: data})
}
