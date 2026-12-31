package storage

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/control"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
)

func TestCollectOnlyRegisteredVolumes(t *testing.T) {
	m, s := manager(t), spec()
	ctx := t.Context()
	mounts, err := m.Ensure(ctx, s)
	if err != nil {
		t.Fatal(err)
	}
	other := spec()
	other.EnvironmentID = "other"
	for i := range other.Volumes {
		other.Volumes[i].ID += "2"
	}
	keep, err := m.Ensure(ctx, other)
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(keep[0].Source, "keep")
	if err := os.WriteFile(file, []byte("safe"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(keep[0].Source, filepath.Join(mounts[0].Source, "link")); err != nil {
		t.Fatal(err)
	}
	check := func(paths []string) error {
		if len(paths) != 3 || paths[0] != mounts[0].Source {
			t.Fatal(paths)
		}
		return nil
	}
	if _, err := m.Collect(ctx, s, true, check); err == nil {
		t.Fatal("允许回收运行目标")
	}
	s.DesiredState = lifecycle.DesiredDeleted
	if paths, err := m.Collect(ctx, s, false, check); err != nil || len(paths) != 3 || paths[0] != mounts[0].Source {
		t.Fatal(paths, err)
	}
	if _, err := m.Collect(ctx, s, true, func([]string) error { return errors.New("有引用") }); err == nil {
		t.Fatal("忽略引用检查")
	}
	if records, err := m.loadRecords(); err != nil || len(records) != 6 {
		t.Fatal(records, err)
	}
	for _, mount := range mounts {
		if _, err := os.Stat(mount.Source); err != nil {
			t.Fatal(err)
		}
	}
	// 模拟上一次回收只删掉了一个目录。
	if err := os.Remove(mounts[1].Source); err != nil {
		t.Fatal(err)
	}
	if paths, err := m.Collect(ctx, s, true, check); err != nil || len(paths) != 3 {
		t.Fatal(paths, err)
	}
	for _, mount := range mounts {
		if _, err := os.Lstat(mount.Source); !errors.Is(err, os.ErrNotExist) {
			t.Fatal(mount, err)
		}
	}
	if records, err := m.loadRecords(); err != nil || len(records) != 3 || records[other.Volumes[0].ID].Environment != "other" {
		t.Fatal(records, err)
	}
	if data, err := os.ReadFile(file); err != nil || string(data) != "safe" {
		t.Fatal(string(data), err)
	}
	if paths, err := m.Collect(ctx, s, true, check); err != nil || len(paths) != 0 {
		t.Fatal("重复执行不是空操作", paths, err)
	}
}

func TestCollectRefusesUnsafeBindingBeforeAnyRemoval(t *testing.T) {
	for _, mode := range []string{"owner", "purpose", "symlink", "mapping", "quota", "unready"} {
		t.Run(mode, func(t *testing.T) {
			m, s := manager(t), spec()
			mounts, err := m.Ensure(t.Context(), s)
			if err != nil {
				t.Fatal(err)
			}
			records, err := m.loadRecords()
			if err != nil {
				t.Fatal(err)
			}
			id := s.Volumes[2].ID
			r := records[id]
			switch mode {
			case "owner":
				r.Environment = "other"
			case "purpose":
				r.Volume.Purpose = "home"
			case "quota":
				r.Project = 12
			case "unready":
				r.Ready = false
			case "symlink":
				if err := os.Rename(mounts[2].Source, mounts[2].Source+"-old"); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(t.TempDir(), mounts[2].Source); err != nil {
					t.Fatal(err)
				}
			}
			records[id] = r
			if mode == "mapping" {
				delete(records, id)
			}
			if err := m.saveRecords(records); err != nil {
				t.Fatal(err)
			}
			s.DesiredState = lifecycle.DesiredDeleted
			if _, err := m.Collect(t.Context(), s, true, func([]string) error { return nil }); err == nil {
				t.Fatal("未拒绝异常绑定")
			}
			if _, err := os.Stat(mounts[0].Source); err != nil {
				t.Fatal("预检前删除了其他卷", err)
			}
		})
	}
}

func TestCollectAtRegistrySizeLimit(t *testing.T) {
	if testing.Short() {
		t.Skip("构造接近 16 MiB 的卷登记表")
	}
	m, s := manager(t), spec()
	if _, err := m.Ensure(t.Context(), s); err != nil {
		t.Fatal(err)
	}
	records, err := m.loadRecords()
	if err != nil {
		t.Fatal(err)
	}
	// 留一项无关登记填满文件，确保标记阶段不会再向登记表写入额外字节。
	other := records[s.Volumes[0].ID]
	other.Volume.ID = "other"
	other.Environment = "other"
	records[other.Volume.ID] = other
	data, err := json.Marshal(records)
	if err != nil {
		t.Fatal(err)
	}
	other.Environment += strings.Repeat("a", (16<<20)-len(data))
	records[other.Volume.ID] = other
	if err := m.saveRecords(records); err != nil {
		t.Fatal(err)
	}
	s.DesiredState = lifecycle.DesiredDeleted
	if _, err := m.Collect(t.Context(), s, true, func([]string) error { return nil }); err != nil {
		t.Fatal(err)
	}
	remaining, err := m.loadRecords()
	if err != nil || len(remaining) != 1 || remaining["other"].Environment != other.Environment {
		t.Fatal("非目标登记被更改", err)
	}
}

func TestCollectResumesOnlyMarkedVolumes(t *testing.T) {
	m, s := manager(t), spec()
	ctx := t.Context()
	mounts, err := m.Ensure(ctx, s)
	if err != nil {
		t.Fatal(err)
	}
	s.DesiredState = lifecycle.DesiredDeleted
	verify := func(paths []string) error { return nil }
	staged := trash(filepath.Dir(mounts[0].Source), s.EnvironmentID, s.Volumes[0].ID)
	if err := os.Rename(mounts[0].Source, staged); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Collect(ctx, s, true, verify); err == nil {
		t.Fatal("接管了无标记目录")
	}
	if err := os.Rename(staged, mounts[0].Source); err != nil {
		t.Fatal(err)
	}
	paths, err := m.Collect(ctx, s, false, verify)
	if err != nil {
		t.Fatal(err)
	}
	registry := filepath.Join(m.root, "volumes.json")
	before, err := os.Stat(registry)
	if err != nil {
		t.Fatal(err)
	}
	checks := 0
	busy := errors.New("新增了容器引用")
	_, err = m.Collect(ctx, s, true, func(_ []string) error {
		checks++
		unlock, err := control.Lock(filepath.Join(m.root, "volumes.lock"))
		if err != nil {
			return err
		}
		unlock()
		if checks == 2 {
			return busy
		}
		return nil
	})
	if !errors.Is(err, busy) || checks != 2 {
		t.Fatal("未在全局锁外复查引用", err, checks)
	}
	if now, err := os.Stat(registry); err != nil || !os.SameFile(now, before) {
		t.Fatal("标记回收不应改写或扩大卷登记表", err)
	}
	if _, err := os.Stat(collectionMarker(m.root, s.EnvironmentID)); err != nil {
		t.Fatal("未持久化独立回收标记", err)
	}
	if _, err := os.Stat(staged); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Ensure(ctx, s); err == nil {
		t.Fatal("重新接管了回收中的卷")
	}
	if err := os.RemoveAll(trash(filepath.Dir(paths[1]), s.EnvironmentID, s.Volumes[1].ID)); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Collect(ctx, s, true, func(paths []string) error {
		all := ReferencePaths(s, paths)
		if !slices.Contains(all, staged) || !slices.Contains(all, mounts[0].Source) {
			t.Fatal(all)
		}
		return errors.New("仍然被引用")
	}); err == nil {
		t.Fatal("重试绕过检查")
	}
	if _, err := os.Stat(staged); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Collect(ctx, s, true, verify); err != nil {
		t.Fatal(err)
	}
	if records, err := m.loadRecords(); err != nil || len(records) != 0 {
		t.Fatal(records, err)
	}
	if _, err := os.Lstat(staged); !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	if _, err := os.Stat(collectionMarker(m.root, s.EnvironmentID)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("完成回收后仍保留标记", err)
	}
}

func TestNamespaceMounts(t *testing.T) {
	const base = "1 0 8:1 / / rw - ext4 dev rw\n"
	const ns = "2 1 0:4 net:[4026532102] "
	const options = " rw shared:12 - nsfs nsfs rw"
	paths := []string{"/data/volumes/abc"}
	for _, tc := range []struct {
		target string
		busy   bool
	}{
		{"/run/docker/netns/default", false},
		{"/data/volumes/abc/netns", true},
		{"/data/volumes/abc", true},
		{"/data/volumes", true},
		{"/data", true},
	} {
		mounts, err := parseMounts(base + ns + tc.target + options)
		if err != nil {
			t.Fatal(tc.target, err)
		}
		if err := mounts.Check(paths); (err != nil) != tc.busy {
			t.Fatal(tc.target, err)
		}
	}
	for _, line := range []string{
		ns + "/run/test rw - ext4 dev rw",
		ns + "relative" + options,
		"2 1 0:4 net:123] /run/test" + options,
		"2 1 0:4 net:[] /run/test" + options,
		"2 1 0:4 net:[bad] /run/test" + options,
		"2 1 0:4 relative /run/test" + options,
	} {
		if _, err := parseMounts(base + line); err == nil {
			t.Fatal("未拒绝异常挂载记录", line)
		}
	}
}

func TestMountsBlockCollection(t *testing.T) {
	checkMounts := func(raw string, paths []string) error {
		if raw != "" {
			raw = "1 0 0:1 / / rw - ext4 dev rw\n" + raw
		}
		mounts, err := parseMounts(raw)
		if err != nil {
			return err
		}
		return mounts.Check(paths)
	}
	paths := []string{"/data dir/volumes/abc"}
	for _, p := range []string{"/data\\040dir/volumes", "/data\\040dir/volumes/abc", "/data\\040dir/volumes/abc/nested"} {
		if err := checkMounts("1 2 0:1 / "+p+" rw - ext4 dev rw", paths); err == nil {
			t.Fatal(p)
		}
	}
	if err := checkMounts("1 2 0:1 / /data\\040dir/volumes/abcd rw - ext4 dev rw", paths); err != nil {
		t.Fatal(err)
	}
	if err := checkMounts("", paths); err == nil {
		t.Fatal("挂载表为空未拒绝")
	}
	for _, source := range []string{`/data\040dir/volumes/abc`, `/data\040dir/volumes/abc/child`, `/data\040dir/volumes`} {
		if err := checkMounts("3 1 0:1 "+source+" /mnt/share rw - ext4 dev rw", paths); err == nil {
			t.Fatal("遗漏外部绑定源", source)
		}
	}
	base := "2 1 8:4 /subvolume /data rw - ext4 dev rw\n"
	for _, tc := range []struct {
		entry string
		busy  bool
	}{
		{"3 1 8:4 /subvolume/volumes/abc/file /mnt/x rw - ext4 dev rw", true},
		{"3 1 8:5 /subvolume/volumes/abc /mnt/y rw - ext4 dev rw", false},
		{"3 1 8:4 /subvolume/volumes/abcd /mnt/z rw - ext4 dev rw", false},
	} {
		if err := checkMounts(base+tc.entry, []string{"/data/volumes/abc"}); (err != nil) != tc.busy {
			t.Fatal(tc, err)
		}
	}
}
