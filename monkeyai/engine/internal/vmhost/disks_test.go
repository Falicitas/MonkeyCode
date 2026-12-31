package vmhost

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/firecracker"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/vmdisk"
)

func TestPendingReleaseChecksDestroyedDisk(t *testing.T) {
	ctx := t.Context()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	pool, err := vmdisk.NewPool(filepath.Join(dir, "capacity"), dir, 1<<30, vmdisk.PressurePolicy{WarningBytes: 30, CriticalBytes: 10, RecoveryBytes: 50, WarningInodes: 30, CriticalInodes: 10, RecoveryInodes: 50})
	if err != nil {
		t.Fatal(err)
	}
	disks, err := vmdisk.New(filepath.Join(dir, "data"))
	if err != nil {
		t.Fatal(err)
	}
	spec := vmdisk.Spec{EnvironmentID: "env", InstanceID: "instance", TemplateID: "template", DiskBytes: 64 << 20}
	state := firecracker.State{Phase: "destroyed", Spec: firecracker.Spec{Disk: spec}}
	if err := pool.Reserve(ctx, "env", spec.DiskBytes, 1); err != nil {
		t.Fatal(err)
	}
	if err := pool.Commit(ctx, "env"); err != nil {
		t.Fatal(err)
	}
	template := filepath.Join(dir, "template")
	if err := os.WriteFile(template, []byte("vm"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(template, spec.DiskBytes); err != nil {
		t.Fatal(err)
	}
	if _, err := disks.Ensure(ctx, spec, template); err != nil {
		t.Fatal(err)
	}
	if err := disks.Retain("env", "instance"); err != nil {
		t.Fatal(err)
	}
	if pending, err := pendingRelease(ctx, pool, disks, state); err == nil || pending {
		t.Fatal("保留盘误判为已销毁", err)
	}
	if err := disks.Destroy("env", "instance", true); err != nil {
		t.Fatal(err)
	}
	if pending, err := pendingRelease(ctx, pool, disks, state); err != nil || !pending {
		t.Fatal("未识别尚未释放的逻辑容量", err)
	}
	state.Spec.Disk.InstanceID = "other"
	if pending, err := pendingRelease(ctx, pool, disks, state); err == nil || pending {
		t.Fatal("忽略磁盘实例不匹配", err)
	}
}
