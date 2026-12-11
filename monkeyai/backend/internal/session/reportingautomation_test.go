package session

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestReportingFileProgress(t *testing.T) {
	s, _, user, _ := sessionDBFixture(t)
	ctx := t.Context()
	at := time.Now().UTC()
	sid := turnSeedSession(t, s, user, at)
	turnSeed(t, s, sid, 1, at)
	turnSeed(t, s, sid, 2, at)
	step := func(want bool) {
		t.Helper()
		more, err := s.migration.Step(ctx, s.pool, "", 1)
		if err != nil || more != want {
			t.Fatal(more, err)
		}
	}
	step(false)
	turnCutover(t, s)
	step(false)
	turnExec(t, s, "UPDATE users SET role='admin' WHERE id=$1", user)
	step(true)
	files, _ := filepath.Glob(filepath.Join(s.migration.Root, "migrations/session-reporting/*/state.json"))
	if len(files) != 1 {
		t.Fatal(files)
	}
	previous, err := os.ReadFile(files[0])
	if err != nil {
		t.Fatal(err)
	}
	step(true)
	// 模拟数据库已提交但文件仍指向上一批。
	if err = os.WriteFile(files[0], previous, 0600); err != nil {
		t.Fatal(err)
	}
	step(true)
	step(true)
	step(false)
	step(false)
	ready, err := s.migration.Ready(ctx, s.pool)
	if err != nil || !ready {
		t.Fatal(ready, err)
	}
	var count int
	if err := s.pool.QueryRow(ctx, "SELECT count(*) FROM session_turn_content").Scan(&count); err != nil || count != 2 {
		t.Fatal(count, err)
	}
	if err = os.WriteFile(files[0], []byte("broken"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = s.migration.Step(ctx, s.pool, "", 1); err == nil {
		t.Fatal("损坏游标不应重置")
	}
}
