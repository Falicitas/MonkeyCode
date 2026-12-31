package worker

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"path/filepath"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/control"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/envquery"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
)

func (e entry) retired() bool {
	return e.Acknowledged && e.Target.DesiredState == lifecycle.DesiredDeleted && e.Result != nil && e.Result.Phase == "deleted"
}

func (e entry) timeline() envquery.Times {
	t := e.Times
	if e.retired() && e.Deletion != nil && e.Deletion.Matches(e.Target.EnvironmentID, e.Target.InstanceID, e.Target.Generation) {
		t.ConfirmedAt = &e.Deletion.ConfirmedAt
	}
	return t
}

// 心跳确认、同状态巡检和重放不应改变生命周期时间。
func (e *entry) recordTimes(old entry, now time.Time) {
	e.Times = old.Times
	if old.Target.EnvironmentID == "" && e.Target.Generation == 1 && e.Target.DesiredState == lifecycle.DesiredRunning {
		e.CreatedAt = &now
	}
	if e.Target.DesiredState != old.Target.DesiredState {
		e.UpdatedAt = &now
	}
	previous := old.PreviousPhase
	if old.Result != nil {
		previous = old.Result.Phase
	}
	if e.Result == nil {
		e.PreviousPhase = previous
		return
	}
	e.PreviousPhase = ""
	if previous != e.Result.Phase {
		e.UpdatedAt = &now
		switch e.Result.Phase {
		case "running":
			e.LastStartedAt = &now
		case "stopped":
			e.StoppedAt = &now
		case "deleted":
			e.DeletedAt = &now
		}
	}
}

// 已收到删除回执的记录不再参与调度，原始命令仍在磁盘上供 GC 核验。
type tombstone struct {
	summary     Summary
	sandboxRoot bool
	digest      string
}

func targetDigest(s lifecycle.Spec) string {
	raw, _ := json.Marshal(s)
	return control.Digest(raw)
}

func (w *Worker) publish(e entry) {
	id := e.Target.EnvironmentID
	if _, ok := w.entries[id]; !ok {
		w.listed = nil
		w.scheduled = nil
	}
	if e.retired() {
		row := summarize(e)
		if row.ConfirmedAt == nil {
			w.backfill = append(w.backfill, id)
		}
		w.history[id] = tombstone{summary: row, sandboxRoot: e.Target.SandboxRoot, digest: targetDigest(e.Target)}
		delete(w.entries, id)
		delete(w.checked, id)
		w.scheduled = nil
		return
	}
	delete(w.history, id)
	w.entries[id] = e
}

// 只更新已经退役、且从发起核验到落盘都没有被新目标取代的命令。
func (w *Worker) backfillLocked(ctx context.Context, host string, ids []string, confirmed map[string]control.Deletion) {
	for _, id := range ids {
		if w.closed || ctx.Err() != nil || len(w.backfill) == 0 || w.backfill[0] != id {
			return
		}
		w.backfill = w.backfill[1:]
		proof, found := confirmed[id]
		past, ok := w.history[id]
		if !found || !ok || past.summary.ConfirmedAt != nil || w.writing[id] != nil || proof.HostID != host || proof.Generation != past.summary.Generation {
			continue
		}
		done := make(chan struct{})
		w.writing[id] = done
		w.mu.Unlock()
		e, err := readEntry(filepath.Join(w.root, id+".json"))
		matched := err == nil && e.retired() && targetDigest(e.Target) == past.digest && proof.Matches(id, e.Target.InstanceID, e.Target.Generation)
		if matched {
			e.Deletion = &proof
			err = w.persist(e)
		}
		w.mu.Lock()
		delete(w.writing, id)
		close(done)
		if err != nil {
			w.backfill = append(w.backfill, id)
			slog.Warn("补齐删除确认失败，将重试", "environment_id", id, "error", err)
		} else if matched {
			past.summary.ConfirmedAt = &proof.ConfirmedAt
			w.history[id] = past
		}
	}
}

func (t tombstone) replay(s *lifecycle.Spec, raw json.RawMessage) error {
	if s.Generation < t.summary.Generation {
		return nil
	}
	if s.Generation > t.summary.Generation && s.DesiredState != lifecycle.DesiredDeleted {
		return lifecycle.ErrDeleted
	}
	prev := lifecycle.Spec{EnvironmentID: t.summary.EnvironmentID, SandboxRoot: t.sandboxRoot}
	if err := resolveSandboxRoot(s, raw, prev); err != nil {
		return err
	}
	prior := *s
	prior.Generation = t.summary.Generation
	if targetDigest(prior) != t.digest {
		if s.Generation > t.summary.Generation {
			return lifecycle.ErrDeleted
		}
		return errors.New("后台修改了已删除环境的同代次规格")
	}
	return nil
}
