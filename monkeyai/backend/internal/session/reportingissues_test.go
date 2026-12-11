package session

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestReportingIssuesResumeAndCutover(t *testing.T) {
	s, _, owner, _ := sessionDBFixture(t)
	at := time.Now().UTC()
	sid := turnSeedSession(t, s, owner, at)
	for i := 1; i <= 4; i++ {
		turnSeed(t, s, sid, i, at.Add(time.Duration(i)*time.Second))
	}
	turnCutover(t, s)
	turnExec(t, s, "UPDATE users SET role='admin' WHERE id=$1", owner)
	turnExec(t, s, "INSERT INTO session_turn_content(session_id,turn_index,input_text) VALUES($1,2,'保留已有值')", sid)
	turnExec(t, s, "INSERT INTO session_skill_events(session_id,turn_index,ordinal,skill_id,trigger,ok) VALUES($1,2,0,'未识别测试技能','model',false)", sid)
	turnExec(t, s, "INSERT INTO session_turn_resource_usage(session_id,turn_index,resource_type,reported_key,use_count,failed_count) VALUES($1,3,'skill','保留已有值',3,1)", sid)
	for range 6 {
		if _, err := s.migration.Step(t.Context(), s.pool, "", 1); err != nil {
			t.Fatal(err)
		}
	}
	files, _ := filepath.Glob(filepath.Join(s.migration.Root, "migrations/session-reporting/*/issues-*.json"))
	got := map[string]int{}
	for _, file := range files {
		b, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		var issues []struct{ Reason string }
		if err = json.Unmarshal(b, &issues); err != nil {
			t.Fatal(err)
		}
		for _, i := range issues {
			got[i.Reason]++
		}
	}
	if len(got) != 3 || got["skill_unmapped"] != 1 || got["content_conflict"] != 1 || got["skill_conflict"] != 1 {
		t.Fatal(got)
	}
	var ok bool
	if err := s.pool.QueryRow(t.Context(), "SELECT count(*)=4 AND bool_or(turn_index=2 AND input_text='保留已有值') AND bool_or(turn_index=4 AND input_text='monthly text') FROM session_turn_content").Scan(&ok); err != nil || !ok {
		t.Fatal(ok, err)
	}
}
