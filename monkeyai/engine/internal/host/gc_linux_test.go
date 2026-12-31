package host

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/storage"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/vmdisk"
)

func TestGCMeasureInvalidDirectoryName(t *testing.T) {
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, string([]byte{0xff})), 0700); err != nil {
		t.Fatal(err)
	}
	row := gcItem{GCResult: GCResult{Status: "planned"}, plan: storage.Collection{Paths: []string{root}}}
	var scan gcScan
	scan.measure(t.Context(), &row)
	if row.Status != "planned" || row.UsageError == "" || row.ReclaimableBytes != nil || row.DiskUsageBytes != nil {
		t.Fatal(row)
	}
}

func TestGCReadOnlyInventory(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("准备 gVisor 卷需要 Linux root")
	}
	data := filepath.Join(t.TempDir(), "data")
	raw, err := os.ReadFile("../../examples/environment.json")
	if err != nil {
		t.Fatal(err)
	}
	s, err := lifecycle.Decode(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	volumes, err := storage.New(data)
	if err != nil {
		t.Fatal(err)
	}
	mounts, err := volumes.Ensure(t.Context(), s)
	if err != nil {
		t.Fatal(err)
	}
	for _, mount := range mounts {
		if err := os.WriteFile(filepath.Join(mount.Source, "file"), make([]byte, 8192), 0600); err != nil {
			t.Fatal(err)
		}
	}
	registry := filepath.Join(data, "volumes.json")
	before, err := os.Stat(registry)
	if err != nil {
		t.Fatal(err)
	}
	inv := diskInventory{data: data}
	used, err := inv.usage(t.Context(), s)
	if err != nil || used < 3*8192 {
		t.Fatal("未统计运行环境的三个卷", used, err)
	}
	s.DesiredState = lifecycle.DesiredStopped
	if got, err := inv.usage(t.Context(), s); err != nil || got != used {
		t.Fatal("停止状态改变了统计", got, err)
	}
	s.EnvironmentID = "wrong-owner"
	if _, err := inv.usage(t.Context(), s); err == nil {
		t.Fatal("错误统计了其他环境的卷")
	}
	if after, err := os.Stat(registry); err != nil || !os.SameFile(before, after) {
		t.Fatal("只读统计改写了卷登记", err)
	}

	vm := s
	vm.Driver = "firecracker"
	vm.DesiredState = lifecycle.DesiredRunning
	vm.EnvironmentID = "vm-active"
	vm.VirtualMachine = &lifecycle.VirtualMachine{Architecture: "arm64", BundleSHA256: strings.Repeat("a", 64), DiskBytes: 64 << 20}
	disks, err := vmdisk.New(filepath.Join(data, "firecracker", "disks"))
	if err != nil {
		t.Fatal(err)
	}
	template := filepath.Join(data, "template")
	if err := os.WriteFile(template, []byte("disk"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(template, vm.VirtualMachine.DiskBytes); err != nil {
		t.Fatal(err)
	}
	spec := vmdisk.Spec{EnvironmentID: vm.EnvironmentID, InstanceID: vm.InstanceID, TemplateID: "template", DiskBytes: vm.VirtualMachine.DiskBytes}
	if _, err := disks.Ensure(t.Context(), spec, template); err != nil {
		t.Fatal(err)
	}
	leased, err := disks.Acquire(vm.EnvironmentID, vm.InstanceID)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Link(leased.Path, filepath.Join(data, "jail-disk")); err != nil {
		t.Fatal(err)
	}
	if got, err := inv.usage(t.Context(), vm); err != nil || got == 0 {
		t.Fatal("未统计带租约的运行中虚拟盘", got, err)
	}
	if after, err := disks.Load(vm.EnvironmentID); err != nil || after.Lease != leased.Lease {
		t.Fatal("只读统计改变了磁盘租约", err)
	}
	vm.InstanceID = "other"
	if _, err := inv.usage(t.Context(), vm); err == nil {
		t.Fatal("错误统计了其他实例的磁盘")
	}
}
