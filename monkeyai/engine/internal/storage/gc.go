package storage

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/control"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
)

type Collection struct {
	Paths           []string
	ReleaseCapacity bool
}

// 调用方持有环境锁。卷登记在所有目录删除并同步后才释放，期间不能被其他环境复用。
func (m *Manager) Collect(ctx context.Context, s lifecycle.Spec, apply bool, check func([]string) error) ([]string, error) {
	if err := s.Validate(); err != nil {
		return nil, err
	}
	if s.Driver != "gvisor" || s.DesiredState != lifecycle.DesiredDeleted || check == nil {
		return nil, errors.New("只允许回收已删除环境的持久卷")
	}
	index, err := m.VolumeIndex()
	if err != nil {
		return nil, err
	}
	paths, err := index.Paths(s)
	if err != nil || len(paths) == 0 {
		return nil, err
	}
	if err := check(paths); err != nil {
		return nil, err
	}
	if !apply {
		return paths, nil
	}
	trash, err := m.detach(ctx, s, paths)
	if err != nil {
		return nil, err
	}
	// 等待卷锁和重命名期间外部引用可能变化，永久删除前在锁外重新核对。
	if err := check(paths); err != nil {
		return nil, err
	}
	for _, dir := range trash {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if err := os.RemoveAll(dir); err != nil {
			return nil, err
		}
	}
	unlock, err := control.WaitLock(ctx, filepath.Join(m.root, "volumes.lock"))
	if err != nil {
		return nil, err
	}
	defer unlock()
	index, err = m.VolumeIndex()
	if err != nil {
		return nil, err
	}
	remaining, err := index.Paths(s)
	if err != nil {
		return nil, err
	}
	if len(remaining) != len(s.Volumes) {
		return nil, errors.New("清理期间卷登记发生变化")
	}
	marked, err := index.marked(s)
	if err != nil || !marked {
		return nil, errors.New("清理期间卷回收标记丢失或异常")
	}
	for _, dir := range remaining {
		if _, err := os.Lstat(dir); !errors.Is(err, os.ErrNotExist) {
			return nil, errors.New("清理期间出现新的卷目录")
		}
	}
	if err := syncVolumes(index.root); err != nil {
		return nil, err
	}
	// 已同步且没有暂存目录，即使下一步写登记失败，也可按仅剩登记的情况重试。
	if err := os.Remove(collectionMarker(m.root, s.EnvironmentID)); err != nil {
		return nil, err
	}
	for _, v := range s.Volumes {
		delete(index.records, v.ID)
	}
	return paths, m.saveRecords(index.records)
}

func syncVolumes(root string) error {
	dir, err := os.Open(root)
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

func (m *Manager) detach(ctx context.Context, s lifecycle.Spec, checked []string) ([]string, error) {
	unlock, err := control.WaitLock(ctx, filepath.Join(m.root, "volumes.lock"))
	if err != nil {
		return nil, err
	}
	defer unlock()
	index, err := m.VolumeIndex()
	if err != nil {
		return nil, err
	}
	paths, err := index.Paths(s)
	if err != nil {
		return nil, err
	}
	if len(paths) != len(s.Volumes) || !slices.Equal(paths, checked) {
		return nil, errors.New("检查后卷路径发生变化")
	}
	// 先写独立标记，避免已接近大小上限的登记表因追加标记而无法回收。
	if err := control.Write(collectionMarker(m.root, s.EnvironmentID), []byte(collectionKey(s)), 0600); err != nil {
		return nil, err
	}
	for j, v := range s.Volumes {
		dst := trash(index.root, s.EnvironmentID, v.ID)
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if paths[j] == dst {
			continue
		}
		if err := os.Rename(paths[j], dst); err != nil {
			if !errors.Is(err, os.ErrNotExist) {
				return nil, err
			}
			// 旧版本中断后可能只剩登记，不能删除没有成功移入的路径。
			paths[j] = ""
			continue
		}
		paths[j] = dst
	}
	return slices.DeleteFunc(paths, func(p string) bool { return p == "" }), syncVolumes(index.root)
}

type VolumeIndex struct {
	root    string
	records map[string]Record
}

// 只读盘点可以复用原子发布的登记表快照；实际回收必须持锁重新读取。
func (m *Manager) VolumeIndex() (*VolumeIndex, error) {
	if err := checkPrivateDir(m.root); err != nil {
		return nil, err
	}
	root := filepath.Join(m.root, "volumes")
	if err := checkPrivateDir(root); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	records, err := m.loadRecords()
	if err != nil {
		return nil, err
	}
	return &VolumeIndex{root: root, records: records}, nil
}

func trash(root, env, id string) string {
	return filepath.Join(root, ".gc-"+Key(env+"\n"+id))
}

func collectionMarker(root, id string) string { return filepath.Join(root, ".gc-"+Key(id)+".pending") }

func collectionKey(s lifecycle.Spec) string {
	ids := []string{s.EnvironmentID, s.InstanceID}
	for _, v := range s.Volumes {
		ids = append(ids, v.ID, v.Purpose)
	}
	return Key(strings.Join(ids, "\n"))
}

func (index *VolumeIndex) marked(s lifecycle.Spec) (bool, error) {
	path := collectionMarker(filepath.Dir(index.root), s.EnvironmentID)
	st, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if !st.Mode().IsRegular() || st.Mode().Perm() != 0600 || st.Size() != 64 {
		return false, errors.New("卷回收标记异常")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return false, err
	}
	if string(raw) != collectionKey(s) {
		return false, errors.New("卷回收标记不匹配")
	}
	return true, nil
}

// Docker 可能仍引用重命名前的源路径，重试时需同时核对两个名字。
func ReferencePaths(s lifecycle.Spec, paths []string) []string {
	if len(paths) == 0 {
		return nil
	}
	root := filepath.Dir(paths[0])
	all := make([]string, 0, 2*len(s.Volumes))
	for _, v := range s.Volumes {
		all = append(all, filepath.Join(root, Key(v.ID)), trash(root, s.EnvironmentID, v.ID))
	}
	return all
}

func (index *VolumeIndex) Paths(s lifecycle.Spec) ([]string, error) {
	var marked bool
	if s.DesiredState == lifecycle.DesiredDeleted {
		var err error
		marked, err = index.marked(s)
		if err != nil {
			return nil, err
		}
	}
	paths := make([]string, 0, len(s.Volumes))
	for _, v := range s.Volumes {
		dir := filepath.Join(index.root, Key(v.ID))
		info, err := os.Lstat(dir)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
		r, ok := index.records[v.ID]
		if s.DesiredState == lifecycle.DesiredDeleted {
			staged := trash(index.root, s.EnvironmentID, v.ID)
			if st, e := os.Lstat(staged); e == nil {
				// 兼容早期试用版写入 volumes.json 的 collecting 标记。
				if (!marked && !r.Collecting) || info != nil || !st.IsDir() {
					return nil, errors.New("卷回收暂存目录冲突或类型无效")
				}
				dir, info = staged, st
			} else if !errors.Is(e, os.ErrNotExist) {
				return nil, e
			}
		}
		if !ok && info == nil {
			continue
		}
		if info == nil && s.DesiredState != lifecycle.DesiredDeleted {
			return nil, fmt.Errorf("已登记的持久卷 %s 缺失", v.ID)
		}
		if !ok || r.Environment != s.EnvironmentID || r.Volume.Purpose != v.Purpose || r.SandboxRoot != s.SandboxRoot || r.Project != 0 || !r.Ready {
			return nil, fmt.Errorf("持久卷 %s 未就绪、归属不明或仍有旧配额", v.ID)
		}
		if info != nil && !info.IsDir() {
			return nil, fmt.Errorf("持久卷不是普通目录：%s", dir)
		}
		paths = append(paths, dir)
	}
	if len(paths) == 0 {
		return nil, nil
	}
	if len(paths) != len(s.Volumes) {
		return nil, errors.New("持久卷登记不完整")
	}
	return paths, nil
}

func CheckMounts(paths []string) error {
	mounts, err := ReadMounts()
	if err != nil {
		return err
	}
	return mounts.Check(paths)
}

type mountPoint struct{ device, root string }

type Mounts struct {
	points  map[string]mountPoint
	targets []string
	roots   map[string][]string
}

func ReadMounts() (*Mounts, error) {
	raw, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil {
		return nil, err
	}
	return parseMounts(string(raw))
}

var namespaceRoot = regexp.MustCompile(`^[a-z]+:\[[0-9]+\]$`)

func parseMounts(raw string) (*Mounts, error) {
	mounts := &Mounts{points: map[string]mountPoint{}, roots: map[string][]string{}}
	unescape := strings.NewReplacer("\\040", " ", "\\011", "\t", "\\012", "\n", "\\134", "\\")
	for line := range strings.SplitSeq(strings.TrimSpace(raw), "\n") {
		fields := strings.Fields(line)
		sep := slices.Index(fields, "-")
		if sep < 6 || len(fields) < sep+4 {
			return nil, errors.New("挂载表格式无效")
		}
		device, root, target := fields[2], unescape.Replace(fields[3]), unescape.Replace(fields[4])
		if !filepath.IsAbs(target) || filepath.Clean(target) != target {
			return nil, errors.New("挂载路径无效")
		}
		mounts.targets = append(mounts.targets, target)
		if fields[sep+1] == "nsfs" && namespaceRoot.MatchString(root) {
			// net:[inode] 等是命名空间标识，只保护挂载目标，不作为卷的文件系统根。
			mounts.points[target] = mountPoint{}
			continue
		}
		if !filepath.IsAbs(root) || filepath.Clean(root) != root {
			return nil, errors.New("挂载路径无效")
		}
		if prev, ok := mounts.points[target]; ok && prev != (mountPoint{device, root}) {
			// 叠挂时不能仅凭 mountinfo 中的顺序确定可见层。
			mounts.points[target] = mountPoint{}
		} else {
			mounts.points[target] = mountPoint{device, root}
		}
		mounts.roots[device] = append(mounts.roots[device], root)
	}
	slices.Sort(mounts.targets)
	for _, roots := range mounts.roots {
		slices.Sort(roots)
	}
	return mounts, nil
}

func hasMount(paths []string, path string) bool {
	if _, ok := slices.BinarySearch(paths, path); ok {
		return true
	}
	j, _ := slices.BinarySearch(paths, path+"/")
	return j < len(paths) && strings.HasPrefix(paths[j], path+"/")
}

func (mounts *Mounts) Check(paths []string) error {
	for _, path := range paths {
		if _, ok := mounts.points[filepath.Dir(path)]; ok {
			return fmt.Errorf("卷父目录为挂载点：%s", filepath.Dir(path))
		}
		if hasMount(mounts.targets, path) {
			return fmt.Errorf("卷目录或子目录存在挂载点：%s", path)
		}
		// root 相对于文件系统而非宿主；定位卷所在挂载后按设备核对外部绑定源。
		for dir := filepath.Dir(path); ; dir = filepath.Dir(dir) {
			base, ok := mounts.points[dir]
			if !ok && dir != filepath.Dir(dir) {
				continue
			}
			if base.device == "" {
				return fmt.Errorf("无法确认卷所属挂载：%s", path)
			}
			source := filepath.Join(base.root, strings.TrimPrefix(path, dir))
			roots := mounts.roots[base.device]
			if hasMount(roots, source) {
				return fmt.Errorf("卷或子目录被绑定到其他位置：%s", path)
			}
			for parent := filepath.Dir(source); parent != base.root && parent != "/"; parent = filepath.Dir(parent) {
				if _, found := slices.BinarySearch(roots, parent); found {
					return fmt.Errorf("卷上级目录被绑定到其他位置：%s", path)
				}
			}
			break
		}
	}
	return nil
}
