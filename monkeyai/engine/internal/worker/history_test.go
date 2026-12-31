package worker

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/control"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/envquery"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
)

func TestLifecycleTimesAndReplay(t *testing.T) {
	root := directory(t)
	w, err := New(root, &fakeExecutor{})
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	s := target(t)
	s.Generation = 1
	save := func(e entry) Summary {
		w.mu.Lock()
		err := w.saveLocked(e)
		w.mu.Unlock()
		if err != nil {
			t.Fatal(err)
		}
		return w.snapshot(s.EnvironmentID)[0]
	}
	observed := func() entry {
		return entry{Target: s, Result: &Observation{EnvironmentID: s.EnvironmentID, InstanceID: s.InstanceID, Generation: s.Generation, Phase: string(s.DesiredState)}}
	}
	first := save(entry{Target: s})
	running := save(observed())
	if first.CreatedAt == nil || first.LastStartedAt != nil || running.LastStartedAt == nil || running.UpdatedAt == nil || !running.CreatedAt.Equal(*first.CreatedAt) {
		t.Fatal(first, running)
	}
	ack := observed()
	ack.Acknowledged = true
	if got := save(ack); got.Times != running.Times {
		t.Fatal("确认刷新时间", got)
	}
	if got := save(observed()); got.Times != running.Times {
		t.Fatal("巡检刷新时间", got)
	}
	s.Generation++
	s.DesiredState = lifecycle.DesiredStopped
	save(entry{Target: s})
	stopped := save(observed())
	if stopped.StoppedAt == nil || stopped.LastStartedAt != running.LastStartedAt {
		t.Fatal(stopped)
	}
	s.Generation++
	save(entry{Target: s})
	if same := save(observed()); same.Times != stopped.Times {
		t.Fatal("相同目标的新代次覆盖了停止时间", same)
	}
	s.Generation++
	s.DesiredState = lifecycle.DesiredDeleted
	save(entry{Target: s})
	deleted := save(observed())
	if deleted.DeletedAt == nil || deleted.ConfirmedAt != nil {
		t.Fatal(deleted)
	}
	ack = observed()
	ack.Acknowledged = true
	now := time.Now().UTC()
	ack.Deletion = &control.Deletion{HostID: "host-test", EnvironmentID: s.EnvironmentID, InstanceID: s.InstanceID, Generation: s.Generation, ConfirmedAt: now}
	confirmed := save(ack)
	if confirmed.ConfirmedAt == nil || confirmed.UpdatedAt != deleted.UpdatedAt || len(w.entries) != 0 || len(w.ids()) != 0 {
		t.Fatal(confirmed)
	}
	restored, err := New(root, &fakeExecutor{})
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	if got := restored.snapshot(s.EnvironmentID); len(got) != 1 || !reflect.DeepEqual(got[0], confirmed) {
		t.Fatal(got)
	}
	times, received, err := Timeline(root, s, "host-test")
	if err != nil || !received || !reflect.DeepEqual(times, confirmed.Times) {
		t.Fatal(times, err)
	}
	past := restored.history[s.EnvironmentID]
	raw, err := json.Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	if err := past.replay(&s, raw); err != nil {
		t.Fatal(err)
	}
	s.Resource.CPUMillis++
	if err := past.replay(&s, raw); err == nil {
		t.Fatal("接受同代次规格冲突")
	}
	s.Generation++
	s.DesiredState = lifecycle.DesiredRunning
	if !errors.Is(past.replay(&s, raw), lifecycle.ErrDeleted) {
		t.Fatal("删除后仍可重新启动")
	}
}

func TestExchangeBackfillsConfirmedHistory(t *testing.T) {
	root := directory(t)
	cfg := control.Config{HostID: "host-test"}
	s := target(t)
	s.DesiredState = lifecycle.DesiredDeleted
	remote, client := server(t, s)
	remote.legacy = true
	remote.confirmations = map[string]control.Deletion{}
	at := time.Now().UTC().Add(-10 * 24 * time.Hour).Truncate(time.Second)
	for j := range 19 {
		s.EnvironmentID = fmt.Sprintf("old-%02d", j)
		e := entry{Target: s, Result: &Observation{EnvironmentID: s.EnvironmentID, InstanceID: s.InstanceID, Generation: s.Generation, Phase: "deleted"}, Acknowledged: true}
		if err := (&Worker{root: root}).writeEntry(e); err != nil {
			t.Fatal(err)
		}
		proof := control.Deletion{HostID: cfg.HostID, EnvironmentID: s.EnvironmentID, InstanceID: s.InstanceID, Generation: s.Generation, ConfirmedAt: at}
		switch j {
		case 0:
			proof.Generation++
		case 1:
			proof.InstanceID = "other"
		case 2:
			proof.HostID = "other"
		case 3:
			continue
		case 4:
			proof.EnvironmentID = "other"
		}
		remote.confirmations[s.EnvironmentID] = proof
	}
	remote.target = s
	w, err := New(root, &fakeExecutor{})
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	tick := func() {
		t.Helper()
		if err := w.Tick(t.Context(), client, cfg); err != nil {
			t.Fatal(err)
		}
	}
	tick()
	tick()
	if len(w.backfill) != 19 || w.snapshot(s.EnvironmentID)[0].ConfirmedAt != nil {
		t.Fatal("旧后台的回执不能作为确认")
	}
	remote.mu.Lock()
	remote.legacy = false
	remote.mu.Unlock()
	tick()
	tick()
	tick()
	tick()
	remote.mu.Lock()
	defer remote.mu.Unlock()
	if len(remote.reports) != 0 || len(remote.checks) != 6 {
		t.Fatal("补齐不应重放历史结果或新增请求", remote.reports, remote.checks)
	}
	for j, n := range []int{0, 0, 0, 16, 3, 0} {
		if len(remote.checks[j]) != n {
			t.Fatal(remote.checks)
		}
	}
	restored, err := New(root, &fakeExecutor{})
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	for j := range 19 {
		s.EnvironmentID = fmt.Sprintf("old-%02d", j)
		times, received, err := Timeline(root, s, cfg.HostID)
		if err != nil || !received || times.UpdatedAt != nil || times.CreatedAt != nil {
			t.Fatal(s.EnvironmentID, times, err)
		}
		for _, confirmed := range []*time.Time{times.ConfirmedAt, w.snapshot(s.EnvironmentID)[0].ConfirmedAt, restored.snapshot(s.EnvironmentID)[0].ConfirmedAt} {
			if j < 5 && confirmed != nil || j >= 5 && (confirmed == nil || !confirmed.Equal(at)) {
				t.Fatal(s.EnvironmentID, confirmed)
			}
		}
	}
}

func TestExchangeBackfillRetries(t *testing.T) {
	root := directory(t)
	cfg := control.Config{HostID: "host-test"}
	s := target(t)
	s.DesiredState = lifecycle.DesiredDeleted
	remote, client := server(t, s)
	remote.legacy = true
	remote.confirmations = map[string]control.Deletion{
		s.EnvironmentID: {HostID: cfg.HostID, EnvironmentID: s.EnvironmentID, InstanceID: s.InstanceID, Generation: s.Generation, ConfirmedAt: time.Now().UTC()},
	}
	w, err := New(root, &fakeExecutor{})
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	tick := func() {
		t.Helper()
		if err := w.Tick(t.Context(), client, cfg); err != nil {
			t.Fatal(err)
		}
	}
	legacy := func(old bool) {
		remote.mu.Lock()
		remote.legacy = old
		remote.mu.Unlock()
	}
	tick()
	wait(t, func() bool { return w.snapshot(s.EnvironmentID)[0].Phase == "deleted" })
	tick()
	if r := w.snapshot(s.EnvironmentID)[0]; !r.Acknowledged || r.ConfirmedAt != nil || len(w.backfill) != 1 {
		t.Fatal("旧版 ACK 应等待补齐", r)
	}
	legacy(false)
	tick()
	legacy(true)
	if err := w.Tick(t.Context(), client, cfg); err == nil {
		t.Fatal("回退的旧后台应拒绝扩展字段")
	}
	tick()
	legacy(false)
	tick()
	w.persist = func(entry) error { return errors.New("磁盘满") }
	tick()
	if r := w.snapshot(s.EnvironmentID)[0]; r.ConfirmedAt != nil || len(w.backfill) != 1 || len(w.writing) != 0 {
		t.Fatal("补齐写入失败后错误发布了确认或丢失了重试", r)
	}
	w.persist = w.writeEntry
	tick()
	times, _, err := Timeline(root, s, cfg.HostID)
	if err != nil || times.ConfirmedAt == nil || len(w.backfill) != 0 {
		t.Fatal(times, err)
	}
	remote.mu.Lock()
	defer remote.mu.Unlock()
	if len(remote.reports) != 1 || len(remote.checks) != 8 || len(remote.checks[4]) != 0 {
		t.Fatal("回退后应先按原协议交换，不重放删除结果", remote.checks, remote.reports)
	}
}

func TestHistoryDoesNotUseActiveSlots(t *testing.T) {
	if testing.Short() {
		t.Skip("大量历史记录")
	}
	root := directory(t)
	s := target(t)
	s.DesiredState = lifecycle.DesiredDeleted
	for j := range 10001 {
		s.EnvironmentID = fmt.Sprintf("old-%05d", j)
		e := entry{Target: s, Result: &Observation{EnvironmentID: s.EnvironmentID, InstanceID: s.InstanceID, Generation: s.Generation, Phase: "deleted"}, Acknowledged: true}
		raw, err := json.Marshal(e)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, s.EnvironmentID+".json"), raw, 0600); err != nil {
			t.Fatal(err)
		}
	}
	w, err := New(root, &fakeExecutor{})
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	if len(w.history) != 10001 || len(w.ids()) != 0 {
		t.Fatal(len(w.history), len(w.ids()))
	}
	last := w.page("", envquery.Options{Offset: 10000, Limit: 50})
	if len(last) != 1 || last[0].CreatedAt != nil || last[0].ConfirmedAt != nil {
		t.Fatal(last)
	}
	s = target(t)
	s.EnvironmentID = "active"
	_, client := server(t, s)
	if err := w.Tick(t.Context(), client, control.Config{HostID: "host-test"}); err != nil {
		t.Fatal(err)
	}
	if got := w.page("", envquery.Options{Limit: 1}); len(got) != 1 || got[0].EnvironmentID != "active" {
		t.Fatal(got)
	}
}

func TestQueryPageLegacySocket(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "engine-legacy-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	socket := filepath.Join(dir, "worker.sock")
	l, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	generation := target(t).Generation
	srv := http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		json.NewEncoder(w).Encode([]Summary{
			{EnvironmentID: "a", Generation: generation, Desired: "running", Phase: "running"},
			{EnvironmentID: "b", Generation: generation, Desired: "stopped", Phase: "stopped"},
			{EnvironmentID: "c", Generation: generation, Desired: "running", Phase: "running"},
		})
	})}
	go srv.Serve(l)
	defer srv.Close()
	commands := filepath.Join(dir, "commands")
	at := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	for _, id := range []string{"a", "b", "c"} {
		s := target(t)
		s.EnvironmentID = id
		s.DesiredState = lifecycle.DesiredRunning
		if id == "b" {
			s.DesiredState = lifecycle.DesiredStopped
		}
		if id == "a" {
			s.Generation++
		}
		e := entry{Target: s, Result: &Observation{EnvironmentID: id, InstanceID: s.InstanceID, Generation: s.Generation, Phase: string(s.DesiredState)}}
		if id == "c" {
			e.UpdatedAt = &at
		}
		if err := (&Worker{root: commands}).writeEntry(e); err != nil {
			t.Fatal(err)
		}
	}
	rows, err := QueryPage(t.Context(), socket, "", envquery.Options{Status: "running", Order: "id:desc", Offset: 1, Limit: 1})
	if err != nil || len(rows) != 1 || rows[0].EnvironmentID != "a" || rows[0].CreatedAt != nil || rows[0].Driver != "" {
		t.Fatal(rows, err)
	}
	rows, err = QueryPage(t.Context(), socket, "", envquery.Options{Order: "updated_at:desc", Limit: 1})
	if err != nil || len(rows) != 1 || rows[0].EnvironmentID != "c" || rows[0].Driver != "gvisor" || rows[0].UpdatedAt == nil || !rows[0].UpdatedAt.Equal(at) {
		t.Fatal(rows, err)
	}
	rows, err = Query(t.Context(), socket, "")
	if err != nil || len(rows) != 3 || rows[1].Driver != "gvisor" || rows[1].UpdatedAt != nil || rows[1].CreatedAt != nil {
		t.Fatal(rows, err)
	}
}

func BenchmarkHistoryPage(b *testing.B) {
	for _, n := range []int{1000, 10000, 100000} {
		b.Run(fmt.Sprint(n), func(b *testing.B) {
			w := Worker{history: make(map[string]tombstone, n)}
			for i := range n {
				id := fmt.Sprintf("env-%06d", i)
				w.history[id] = tombstone{summary: Summary{EnvironmentID: id, Phase: "deleted"}}
			}
			q := envquery.Options{Offset: n / 2, Limit: 50}
			w.page("", q)
			b.ReportAllocs()
			for b.Loop() {
				if len(w.page("", q)) != 50 {
					b.Fatal("页大小错误")
				}
			}
		})
	}
}
