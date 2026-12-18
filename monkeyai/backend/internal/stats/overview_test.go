package stats

import (
	"testing"
	"time"
)

func TestOverviewSnapshot(t *testing.T) {
	s, _, _ := fixture(t)
	now := time.Date(2026, 12, 16, 15, 59, 59, 0, time.UTC)
	s.now = func() time.Time {
		at := now
		now = now.Add(time.Second)
		return at
	}
	for _, tc := range []struct {
		query string
		last  string
		size  int
	}{
		{"", "2026-12-16", 30}, {"?days=7", "2026-12-17", 7},
		{"?days=1", "2026-12-17 00:00", 25}, {"?days=90", "2026-12-17", 90},
	} {
		out := request(t, s, "/statistics/overview"+tc.query, 200)
		members := out["members"].(map[string]any)
		for _, name := range []string{"members", "models", "sessions"} {
			block := out[name].(map[string]any)
			if block["generated_at"] == nil || block["generated_at"] != members["generated_at"] {
				t.Fatalf("%s 截止时间不一致", name)
			}
			key := "days"
			if tc.query == "?days=1" && name != "members" {
				key = "hours"
			}
			rows := block[key].([]any)
			if len(rows) < tc.size || name == "members" && len(rows) != tc.size || rows[len(rows)-1].(map[string]any)["date"] != tc.last {
				t.Fatalf("%s %s 时间窗口不符：%v", name, tc.query, rows)
			}
		}
	}
	for _, query := range []string{"days=2", "days=7&days=30", "block=activity"} {
		request(t, s, "/statistics/overview?"+query, 400)
	}
}
