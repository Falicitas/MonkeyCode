package storage

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

func TestReclaimableBytes(t *testing.T) {
	a, b, outside := t.TempDir(), t.TempDir(), t.TempDir()
	disk := filepath.Join(a, "disk.ext4")
	if err := os.WriteFile(disk, []byte("sparse"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(disk, 64<<20); err != nil {
		t.Fatal(err)
	}
	// 卷内硬链接只算一次；还有外部引用的文件不算，符号链接不跟随。
	if err := os.Link(disk, filepath.Join(b, "disk-link")); err != nil {
		t.Fatal(err)
	}
	shared := filepath.Join(outside, "keep")
	if err := os.WriteFile(shared, make([]byte, 8192), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(shared, filepath.Join(a, "shared")); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(a, "external")
	if err := os.Symlink(outside, link); err != nil {
		t.Fatal(err)
	}
	var want int64
	for _, path := range []string{a, b, disk, link} {
		info, err := os.Lstat(path)
		if err != nil {
			t.Fatal(err)
		}
		want += info.Sys().(*syscall.Stat_t).Blocks * 512
	}
	paths := []string{a, b, filepath.Join(outside, "already-removed")}
	info, err := os.Stat(shared)
	if err != nil {
		t.Fatal(err)
	}
	used := want + info.Sys().(*syscall.Stat_t).Blocks*512
	if got, err := Measure(t.Context(), paths); err != nil || got.Reclaimable != want || got.Used != used {
		t.Fatalf("磁盘占用和预计回收量：得到 %+v，期望 %d、%d，错误 %v", got, used, want, err)
	}
	if _, err := Measure(t.Context(), []string{link}); err == nil {
		t.Fatal("不允许以符号链接作为回收目录")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := Measure(ctx, paths); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}
