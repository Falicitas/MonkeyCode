package worker

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/control"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
)

func TestDeletionConfirmationTime(t *testing.T) {
	s := target(t)
	s.DesiredState = lifecycle.DesiredDeleted
	root := directory(t)
	_, client := server(t, s)
	w, err := New(root, &fakeExecutor{})
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	cfg := control.Config{HostID: "host-test"}
	if err := w.Tick(t.Context(), client, cfg); err != nil {
		t.Fatal(err)
	}
	wait(t, func() bool { w.mu.Lock(); defer w.mu.Unlock(); return w.entries[s.EnvironmentID].Result != nil })
	if times, received, err := Timeline(root, s, cfg.HostID); err != nil || received || times.ConfirmedAt != nil {
		t.Fatal("提前开始保留期", times, err)
	}
	before := time.Now()
	if err := w.Tick(t.Context(), client, cfg); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, s.EnvironmentID+".json")
	past := before.Add(-30 * 24 * time.Hour)
	if err := os.Chtimes(path, past, past); err != nil {
		t.Fatal(err)
	}
	if times, received, err := Timeline(root, s, cfg.HostID); err != nil || !received || times.ConfirmedAt == nil || times.ConfirmedAt.Before(before) || times.ConfirmedAt.After(time.Now()) {
		t.Fatal("未持久化删除确认时间", times, err)
	}
	s.Volumes[0].ID = "another-volume"
	if _, _, err := Timeline(root, s, cfg.HostID); err == nil {
		t.Fatal("错误接受不同卷绑定")
	}
}

func TestDeletedReceiptDoesNotConfirmSupersededGeneration(t *testing.T) {
	s := target(t)
	s.DesiredState = lifecycle.DesiredDeleted
	s.Generation = 5
	remote, client := server(t, s)
	root := directory(t)
	w, err := New(root, &fakeExecutor{})
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	cfg := control.Config{HostID: "host-test"}
	tick := func() {
		t.Helper()
		if err := w.Tick(t.Context(), client, cfg); err != nil {
			t.Fatal(err)
		}
	}
	tick()
	wait(t, func() bool { return w.snapshot(s.EnvironmentID)[0].Phase == "deleted" })
	remote.mu.Lock()
	remote.target.Generation++
	remote.mu.Unlock()
	tick()
	wait(t, func() bool { r := w.snapshot(s.EnvironmentID)[0]; return r.Generation == 6 && r.Phase == "deleted" })
	r := w.snapshot(s.EnvironmentID)[0]
	if r.ConfirmedAt != nil || r.Acknowledged {
		t.Fatal("把旧代次回执当作新目标确认", r)
	}
	if _, _, err := Timeline(root, s, cfg.HostID); err == nil {
		t.Fatal("旧命令仍可核验")
	}
	tick()
	if r := w.snapshot(s.EnvironmentID)[0]; r.Generation != 6 || r.ConfirmedAt == nil || !r.Acknowledged {
		t.Fatal(r)
	}
}

func TestLastObservationMatchesInstanceAndGeneration(t *testing.T) {
	dir := t.TempDir()
	s := target(t)
	result := &Observation{EnvironmentID: s.EnvironmentID, InstanceID: s.InstanceID, Generation: s.Generation, Phase: "running"}
	raw, err := json.Marshal(entry{Target: s, Result: result})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, s.EnvironmentID+".json"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	if got, err := LastObservation(dir, s); err != nil || got == nil {
		t.Fatal(got, err)
	}
	old := s
	old.InstanceID = "other"
	if got, err := LastObservation(dir, old); err != nil || got != nil {
		t.Fatal(got, err)
	}
	s.Generation++
	if got, err := LastObservation(dir, s); err != nil || got != nil {
		t.Fatal(got, err)
	}
}
