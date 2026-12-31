package host

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/control"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/storage"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/worker"
)

func TestGCSelection(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, "environments")
	if err := os.MkdirAll(filepath.Join(dir, "locks"), 0700); err != nil {
		t.Fatal(err)
	}
	store := lifecycle.FileStore{Root: filepath.Join(dir, "states")}
	raw, err := os.ReadFile("../../examples/environment.json")
	if err != nil {
		t.Fatal(err)
	}
	s, err := lifecycle.Decode(strings.NewReader(string(raw)))
	if err != nil {
		t.Fatal(err)
	}
	old := time.Now().UTC().Add(-30 * 24 * time.Hour)
	paths := map[string]string{}
	for j, id := range []string{"empty", "old", "big", "a", "b", "c"} {
		s.EnvironmentID = id
		s.DesiredState = lifecycle.DesiredDeleted
		if j >= 3 {
			s.DesiredState = lifecycle.DesiredStopped
		}
		for i := range s.Volumes {
			s.Volumes[i].ID = id + "-" + s.Volumes[i].Purpose
		}
		if err := store.Save(id, lifecycle.State{Spec: s, Phase: lifecycle.Phase(s.DesiredState)}); err != nil {
			t.Fatal(err)
		}
		at := old.Add(time.Duration(j) * time.Hour)
		proof := control.Deletion{HostID: "host-test", EnvironmentID: id, InstanceID: s.InstanceID, Generation: s.Generation, ConfirmedAt: at}
		obs := worker.Observation{EnvironmentID: id, InstanceID: s.InstanceID, Generation: s.Generation, Phase: string(s.DesiredState)}
		data, err := json.Marshal(map[string]any{"target": s, "result": obs, "acknowledged": true, "created_at": at, "deletion_confirmation": proof})
		if err != nil {
			t.Fatal(err)
		}
		if err := control.Write(filepath.Join(root, "commands", id+".json"), data, 0600); err != nil {
			t.Fatal(err)
		}
		if id == "old" || id == "big" {
			paths[id] = t.TempDir()
		}
	}
	if err := os.WriteFile(filepath.Join(paths["big"], "data"), make([]byte, 1<<16), 0600); err != nil {
		t.Fatal(err)
	}
	var checked, applied, measured []string
	ops := gcOps{
		hostID: "host-test",
		collect: func(ctx context.Context, s lifecycle.Spec, apply bool) (storage.Collection, error) {
			if apply {
				applied = append(applied, s.EnvironmentID)
			} else {
				checked = append(checked, s.EnvironmentID)
			}
			if path, ok := paths[s.EnvironmentID]; ok {
				return storage.Collection{Paths: []string{path}}, nil
			}
			return storage.Collection{}, nil
		},
		usage: func(ctx context.Context, s lifecycle.Spec) (int64, error) {
			measured = append(measured, s.EnvironmentID)
			return int64(s.EnvironmentID[0]), nil
		},
	}
	opts := GCOptions{OlderThan: 7 * 24 * time.Hour, Workers: 1}
	opts.Limit = 1
	t.Run("确认结果和代次在执行时重新核实", func(t *testing.T) {
		selected := opts
		selected.Apply = true
		selected.Force = true
		selected.IDs = []string{"old"}
		file := filepath.Join(root, "commands", "old.json")
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		for _, mode := range []string{"missing", "environment", "instance", "generation", "host", "changed", "zero"} {
			trial := ops
			var cmd map[string]json.RawMessage
			var p control.Deletion
			if err := json.Unmarshal(raw, &cmd); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(cmd["deletion_confirmation"], &p); err != nil {
				t.Fatal(err)
			}
			switch mode {
			case "environment":
				p.EnvironmentID = "other"
			case "instance":
				p.InstanceID = "other"
			case "generation":
				p.Generation++
			case "host":
				p.HostID = "another-host"
			case "zero":
				p.ConfirmedAt = time.Time{}
			case "changed":
				p.ConfirmedAt = p.ConfirmedAt.Add(time.Hour)
			}
			cmd["deletion_confirmation"], err = json.Marshal(p)
			if err != nil {
				t.Fatal(err)
			}
			if mode == "missing" {
				delete(cmd, "deletion_confirmation")
				cmd["deletion_verified_at"] = cmd["created_at"]
				cmd["deletion_confirmed_at"] = cmd["created_at"]
				cmd["confirmed_at"] = cmd["created_at"]
			}
			modified, err := json.Marshal(cmd)
			if err != nil {
				t.Fatal(err)
			}
			if mode == "changed" {
				trial.collect = func(ctx context.Context, s lifecycle.Spec, apply bool) (storage.Collection, error) {
					if !apply {
						if err := control.Write(file, modified, 0600); err != nil {
							return storage.Collection{}, err
						}
					}
					return ops.collect(ctx, s, apply)
				}
			} else if err := control.Write(file, modified, 0600); err != nil {
				t.Fatal(err)
			}
			result, err := collectEnvironments(t.Context(), dir, selected, trial)
			if len(applied) != 0 || (mode == "changed") != (err != nil) || err == nil && result.Environments[0].Status != "skipped" {
				t.Fatal(mode, applied, result, err)
			}
			if err := control.Write(file, raw, 0600); err != nil {
				t.Fatal(err)
			}
		}
	})
	t.Run("无物理文件仍需释放容量", func(t *testing.T) {
		selected := opts
		selected.IDs = []string{"empty"}
		trial := ops
		released := 0
		trial.collect = func(_ context.Context, _ lifecycle.Spec, apply bool) (storage.Collection, error) {
			if apply {
				released++
			}
			return storage.Collection{ReleaseCapacity: true}, nil
		}
		for _, order := range []string{"confirmed_at", "size:desc", "reclaimable"} {
			selected.Order = order
			selected.Apply = false
			result, err := collectEnvironments(t.Context(), dir, selected, trial)
			if err != nil || result.Environments[0].Status != "planned" || *result.Environments[0].ReclaimableBytes != 0 || released != 0 {
				t.Fatal(result, err)
			}
			selected.Apply = true
			result, err = collectEnvironments(t.Context(), dir, selected, trial)
			if err != nil || result.Environments[0].Status != "collected" || released != 1 {
				t.Fatal(result, err)
			}
			released = 0
		}
	})
	t.Run("统计错误不改变回收资格", func(t *testing.T) {
		selected := opts
		selected.IDs = []string{"old"}
		trial := ops
		count := 0
		trial.collect = func(_ context.Context, _ lifecycle.Spec, apply bool) (storage.Collection, error) {
			if apply {
				count++
			}
			return storage.Collection{Paths: []string{filepath.Join(paths["big"], "data")}}, nil
		}
		preview, err := collectEnvironments(t.Context(), dir, selected, trial)
		if err != nil || len(preview.Environments) != 1 || count != 0 {
			t.Fatal(preview, err)
		}
		item := preview.Environments[0]
		if item.Status != "planned" || item.UsageError == "" || item.DiskUsageBytes != nil || item.ReclaimableBytes != nil {
			t.Fatal(item)
		}
		selected.Apply = true
		result, err := collectEnvironments(t.Context(), dir, selected, trial)
		if err != nil || result.Environments[0].Status != "collected" || count != 1 {
			t.Fatal(result, err)
		}
	})
	for order, want := range map[string]string{"": "old", "id": "big", "created_at:desc": "big", "confirmed_at:asc": "old", "size:desc": "big", "reclaimable:desc": "big"} {
		opts.Order = order
		opts.Apply = false
		checked, applied, measured = nil, nil, nil
		preview, err := collectEnvironments(t.Context(), dir, opts, ops)
		if err != nil || preview.Total != 6 || len(preview.Environments) != 1 || preview.Environments[0].EnvironmentID != want || preview.Environments[0].Status != "planned" || preview.Environments[0].CreatedAt == nil || len(applied) != 0 {
			t.Fatal(order, preview, err)
		}
		if opts.BySize() != (len(measured) == 3) || *preview.DiskUsageBytes != *preview.Environments[0].DiskUsageBytes {
			t.Fatal(order, measured, preview)
		}
		if order == "" && strings.Join(checked, ",") != "empty,old" {
			t.Fatal("已有足够目标后仍检查页外驱动", checked)
		}
		measured = nil
		opts.Apply = true
		result, err := collectEnvironments(t.Context(), dir, opts, ops)
		if err != nil || strings.Join(applied, ",") != want || len(measured) != 0 || result.DiskUsageBytes != nil || result.Environments[0].DiskUsageBytes != nil || result.Environments[0].Status != "collected" {
			t.Fatal(order, applied, result, err)
		}
	}
	opts.Apply = false
	opts.Order = ""
	opts.Offset = 1
	if next, err := collectEnvironments(t.Context(), dir, opts, ops); err != nil || len(next.Environments) != 1 || next.Environments[0].EnvironmentID != "big" {
		t.Fatal("预跑翻页选择错误", next, err)
	}
	opts.Order = "created_at:desc"
	opts.Status = "stopped"
	report, err := collectEnvironments(t.Context(), dir, opts, ops)
	if err != nil || report.Total != 3 || strings.Join(measured, ",") != "b" || *report.ReclaimableBytes != 0 || report.Environments[0].ConfirmedAt != nil {
		t.Fatal(report, measured, err)
	}
	opts.NoSize = true
	measured = nil
	report, err = collectEnvironments(t.Context(), dir, opts, ops)
	if err != nil || len(measured) != 0 || report.DiskUsageBytes != nil || report.ReclaimableBytes != nil || report.Environments[0].DiskUsageBytes != nil {
		t.Fatal(report, measured, err)
	}
	opts.Status = ""
	opts.Offset = 0
	opts.Apply = true
	opts.Order = ""
	applied = nil
	check := ops.collect
	ops.collect = func(ctx context.Context, s lifecycle.Spec, apply bool) (storage.Collection, error) {
		if apply {
			applied = append(applied, s.EnvironmentID)
			return storage.Collection{}, errors.New("新增容器引用")
		}
		return check(ctx, s, false)
	}
	if result, err := collectEnvironments(t.Context(), dir, opts, ops); err == nil || strings.Join(applied, ",") != "old" || result.Environments[0].Status != "failed" {
		t.Fatal("实际删除失败后追加了目标", applied, result, err)
	}
	applied = nil
	ops.collect = func(ctx context.Context, s lifecycle.Spec, apply bool) (storage.Collection, error) {
		if !apply && s.EnvironmentID == "old" {
			if err := os.Remove(filepath.Join(root, "commands", "old.json")); err != nil {
				return storage.Collection{}, err
			}
		}
		return check(ctx, s, apply)
	}
	if result, err := collectEnvironments(t.Context(), dir, opts, ops); err == nil || len(applied) != 0 || result.Environments[0].Status != "failed" {
		t.Fatal("删除前未重新核对确认记录", applied, result, err)
	}
}

func TestGCScanCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	started := make(chan struct{}, 10)
	done := make(chan error, 1)
	go func() {
		done <- scanGC(ctx, make([]gcItem, 10), 2, func(r *gcItem) { started <- struct{}{}; <-ctx.Done() })
	}()
	for range 2 {
		select {
		case <-started:
		case <-time.After(3 * time.Second):
			t.Fatal("未并行运行")
		}
	}
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) || len(started) != 0 {
			t.Fatal(err, len(started))
		}
	case <-time.After(3 * time.Second):
		t.Fatal("取消未退出")
	}
}

func TestGCRequiresConfirmedMatchingTombstone(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, "environments")
	if err := os.MkdirAll(filepath.Join(dir, "locks"), 0700); err != nil {
		t.Fatal(err)
	}
	store := lifecycle.FileStore{Root: filepath.Join(dir, "states")}
	raw, err := os.ReadFile("../../examples/environment.json")
	if err != nil {
		t.Fatal(err)
	}
	spec, err := lifecycle.Decode(strings.NewReader(string(raw)))
	if err != nil {
		t.Fatal(err)
	}
	old := time.Now().UTC().Add(-8 * 24 * time.Hour)
	for _, id := range []string{"active", "stopped", "deleting", "failed", "pending", "new", "old", "vm", "legacy", "locked", "mismatch", "no-data", "failure", "shared"} {
		s := spec
		s.EnvironmentID = id
		s.Volumes = append([]lifecycle.Volume(nil), spec.Volumes...)
		for i, v := range s.Volumes {
			s.Volumes[i].ID = id + "-" + v.Purpose
		}
		if id == "shared" {
			s.Volumes[0].ID = "stopped-workspace"
		}
		s.DesiredState = lifecycle.DesiredDeleted
		if id == "active" {
			s.DesiredState = lifecycle.DesiredRunning
		}
		if id == "stopped" {
			s.DesiredState = lifecycle.DesiredStopped
		}
		if id == "vm" {
			s.Driver = "firecracker"
			s.VirtualMachine = &lifecycle.VirtualMachine{Architecture: "amd64", BundleSHA256: strings.Repeat("a", 64), DiskBytes: 1 << 30}
		}
		phase := lifecycle.Phase(s.DesiredState)
		if id == "deleting" || id == "failed" {
			phase = lifecycle.Phase(id)
		}
		if err := store.Save(id, lifecycle.State{Spec: s, Phase: phase}); err != nil {
			t.Fatal(err)
		}
		if id == "mismatch" {
			s.Generation++
		}
		entry := map[string]any{"target": s, "result": worker.Observation{EnvironmentID: id, InstanceID: s.InstanceID, Generation: s.Generation, Phase: string(s.DesiredState)}, "acknowledged": id != "pending"}
		at := old
		if id == "new" {
			at = time.Now()
		}
		if id != "legacy" {
			entry["deletion_confirmation"] = control.Deletion{HostID: "host-test", EnvironmentID: id, InstanceID: s.InstanceID, Generation: s.Generation, ConfirmedAt: at}
		}
		raw, err := json.Marshal(entry)
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(root, "commands", id+".json")
		if err := control.Write(path, raw, 0600); err != nil {
			t.Fatal(err)
		}
		if id == "legacy" {
			if err := os.Chtimes(path, old, old); err != nil {
				t.Fatal(err)
			}
		}
	}
	unlock, err := control.Lock(filepath.Join(dir, "locks", storage.Key("locked")+".lock"))
	if err != nil {
		t.Fatal(err)
	}
	defer unlock()
	opts := GCOptions{OlderThan: 7 * 24 * time.Hour, Workers: 1}
	data := t.TempDir()
	if err := os.WriteFile(filepath.Join(data, "data"), make([]byte, 8192), 0600); err != nil {
		t.Fatal(err)
	}
	paths := []string{data}
	usage, err := storage.Measure(t.Context(), paths)
	if err != nil || usage.Used == 0 {
		t.Fatal(usage, err)
	}
	size := usage.Reclaimable
	var calls []string
	var ops gcOps
	ops.hostID = "host-test"
	ops.usage = func(_ context.Context, s lifecycle.Spec) (int64, error) {
		if opts.Apply {
			t.Fatal("执行时不应扫描占用")
		}
		switch s.EnvironmentID {
		case "new":
			return usage.Used, nil
		case "active", "stopped", "deleting", "failed", "pending", "locked", "failure", "mismatch", "legacy":
			return 4096, nil
		case "shared":
			return 0, errors.New("归属不匹配")
		default:
			t.Fatal("不应重复统计已测量的环境", s.EnvironmentID)
			return 0, nil
		}
	}
	ops.collect = func(_ context.Context, s lifecycle.Spec, apply bool) (storage.Collection, error) {
		if apply && !opts.Apply {
			t.Fatal("清理模式错误")
		}
		if apply == opts.Apply {
			calls = append(calls, s.EnvironmentID)
		}
		switch s.EnvironmentID {
		case "old", "vm", "new":
			return storage.Collection{Paths: paths}, nil
		case "failure":
			return storage.Collection{}, errors.New("驱动拒绝")
		case "no-data":
			return storage.Collection{}, nil
		default:
			t.Fatal("不应回收", s.EnvironmentID)
			return storage.Collection{}, nil
		}
	}
	report, err := collectEnvironments(t.Context(), dir, opts, ops)
	if err == nil || !report.DryRun || report.ReclaimableBytes == nil || *report.ReclaimableBytes != 2*size || report.DiskUsageBytes == nil || *report.DiskUsageBytes != 3*usage.Used+9*4096 {
		t.Fatal(report, err)
	}
	want := map[string]string{
		"active": "skipped", "stopped": "skipped", "deleting": "skipped", "failed": "skipped",
		"old": "planned", "vm": "planned", "legacy": "skipped",
		"new": "skipped", "pending": "skipped", "no-data": "skipped",
		"locked": "failed", "failure": "failed", "mismatch": "failed", "shared": "failed",
	}
	for _, row := range report.Environments {
		if row.EnvironmentID == "shared" {
			if row.DiskUsageBytes != nil || !strings.Contains(row.UsageError, "归属不匹配") {
				t.Fatal(row)
			}
		} else if row.DiskUsageBytes == nil {
			t.Fatal("预跑缺少磁盘占用", row)
		}
		if row.Phase == "" || row.EnvironmentID == "new" && (row.DiskUsageBytes == nil || *row.DiskUsageBytes != usage.Used) {
			t.Fatal("预跑未展示状态或保留期内的占用", row)
		}
		if row.Status != want[row.EnvironmentID] {
			t.Fatal(row)
		}
		if row.Status == "planned" {
			if row.ReclaimableBytes == nil || *row.ReclaimableBytes != size {
				t.Fatal("预计回收量不符", row)
			}
		} else if row.ReclaimableBytes != nil {
			t.Fatal("跳过或失败的环境不应计入回收量", row)
		}
		delete(want, row.EnvironmentID)
	}
	if len(want) > 0 {
		t.Fatal("缺少结果", want)
	}
	opts.IDs = []string{"active", "stopped", "pending"}
	calls = nil
	report, err = collectEnvironments(t.Context(), dir, opts, ops)
	if err != nil || len(calls) != 0 || *report.DiskUsageBytes != 3*4096 || *report.ReclaimableBytes != 0 {
		t.Fatal("未删除或未确认的环境只能盘点，不能进入回收流程", report, calls, err)
	}
	opts.IDs = []string{"vm", "old", "vm"}
	report, err = collectEnvironments(t.Context(), dir, opts, ops)
	if err != nil || len(report.Environments) != 2 || *report.ReclaimableBytes != 2*size {
		t.Fatal("多选预览未去重", report, err)
	}
	opts.Apply = true
	calls = nil
	opts.IDs = nil
	if _, err := collectEnvironments(t.Context(), dir, opts, ops); err == nil || strings.Join(calls, ",") != "old,vm" {
		t.Fatal("全量执行只应逐个处理已确认删除、超过保留期且通过检查的环境", calls, err)
	}
	calls = nil
	for _, ids := range [][]string{{}, {"old", ""}, {"old", "missing"}, {"old", "active"}, {"old", "stopped"}} {
		opts.IDs = ids
		if _, err := collectEnvironments(t.Context(), dir, opts, ops); err == nil || len(calls) != 0 {
			t.Fatal("选择范围无效时不应开始回收", ids, calls, err)
		}
	}
	opts.IDs = []string{"shared"}
	if _, err := collectEnvironments(t.Context(), dir, opts, ops); err == nil {
		t.Fatal("指定环境时未保护已停止环境的卷")
	}
	opts.IDs = []string{"vm", "old", "vm"}
	report, err = collectEnvironments(t.Context(), dir, opts, ops)
	if err != nil || report.DryRun || report.ReclaimableBytes != nil || strings.Join(calls, ",") != "old,vm" {
		t.Fatal(report, err)
	}
	for _, row := range report.Environments {
		if row.Status != "collected" || row.ReclaimableBytes != nil {
			t.Fatal(row)
		}
	}
	if state, err := store.Load("old"); err != nil || state.Phase != lifecycle.PhaseDeleted {
		t.Fatal("墓碑丢失", state, err)
	}
	calls = nil
	opts.IDs = []string{"new", "pending"}
	if _, err := collectEnvironments(t.Context(), dir, opts, ops); err != nil || len(calls) != 0 {
		t.Fatal("普通执行跳过了保留期或删除确认", calls, err)
	}
	opts.Force = true
	for _, ids := range [][]string{nil, {}, {"old", "active"}, {"old", "stopped"}, {"old", "deleting"}, {"old", "failed"}, {"shared"}, {"mismatch"}, {"locked"}} {
		opts.IDs = ids
		if _, err := collectEnvironments(t.Context(), dir, opts, ops); err == nil || len(calls) != 0 {
			t.Fatal("强制回收绕过保护", ids, calls, err)
		}
	}
	opts.IDs = []string{"new", "pending"}
	for _, apply := range []bool{false, true} {
		opts.Apply = apply
		calls = nil
		report, err = collectEnvironments(t.Context(), dir, opts, ops)
		if err != nil || !report.Force || report.DryRun == apply || strings.Join(calls, ",") != "new" || report.Environments[1].Status != "skipped" {
			t.Fatal("强制模式只能跳过保留期", report, calls, err)
		}
	}
}
