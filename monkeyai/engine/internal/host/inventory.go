package host

import (
	"context"
	"errors"
	"path/filepath"
	"sync"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/dockerapi"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/driver"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/storage"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/vmdisk"
)

func (i *diskInventory) collect(ctx context.Context, s lifecycle.Spec, apply bool) (storage.Collection, error) {
	if s.Driver == "gvisor" {
		// 用只读索引快速跳过已清空的历史记录；有数据时实际删除必须走驱动实时校验。
		paths, err := i.paths(s)
		if err != nil || len(paths) == 0 {
			return storage.Collection{}, err
		}
		if !apply {
			return storage.Collection{Paths: paths}, i.checkContainers(ctx, s, paths)
		}
	}
	d, err := open(s.Driver)
	if err != nil {
		return storage.Collection{}, err
	}
	defer d.Close()
	return d.Collect(ctx, s, apply)
}

func (i *diskInventory) checkContainers(ctx context.Context, s lifecycle.Spec, paths []string) error {
	i.once.Do(func() {
		client := dockerapi.New(dockerapi.Socket)
		defer client.Close()
		i.refs, i.refErr = driver.ReadReferences(ctx, client)
	})
	if i.refErr != nil {
		return i.refErr
	}
	return i.refs.Check(filepath.Join(root, "instances"), s, storage.ReferencePaths(s, paths))
}

type diskInventory struct {
	mu      sync.Mutex
	once    sync.Once
	refs    *driver.References
	refErr  error
	data    string
	volumes *storage.VolumeIndex
	mounts  *storage.Mounts
}

func (i *diskInventory) prepare(driver string) error {
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.mounts == nil {
		mounts, err := storage.ReadMounts()
		if err != nil {
			return err
		}
		i.mounts = mounts
	}
	if i.data == "" {
		cfg, err := loadConfig()
		if err != nil {
			return err
		}
		if !filepath.IsAbs(cfg.DataDir) || filepath.Clean(cfg.DataDir) != cfg.DataDir || cfg.DataDir == "/" {
			return errors.New("宿主数据目录无效")
		}
		i.data = cfg.DataDir
	}
	if driver == "gvisor" && i.volumes == nil {
		m, err := storage.New(i.data)
		if err != nil {
			return err
		}
		i.volumes, err = m.VolumeIndex()
		return err
	}
	return nil
}

// 只读盘点不打开运行中的执行驱动，也不持有运行环境的操作锁。
func (i *diskInventory) paths(s lifecycle.Spec) ([]string, error) {
	if err := i.prepare(s.Driver); err != nil {
		return nil, err
	}
	switch s.Driver {
	case "gvisor":
		paths, err := i.volumes.Paths(s)
		if err != nil {
			return nil, err
		}
		return paths, i.mounts.Check(storage.ReferencePaths(s, paths))
	case "firecracker":
		dir, err := vmdisk.UsageDir(filepath.Join(i.data, "firecracker", "disks"), s.EnvironmentID, s.InstanceID, s.VirtualMachine.DiskBytes)
		if err != nil {
			return nil, err
		}
		return []string{dir}, i.mounts.Check([]string{dir})
	default:
		return nil, errors.New("未知环境驱动")
	}
}

func (i *diskInventory) usage(ctx context.Context, s lifecycle.Spec) (int64, error) {
	paths, err := i.paths(s)
	if err != nil {
		return 0, err
	}
	if len(paths) == 0 {
		return 0, errors.New("没有可核实的持久卷登记")
	}
	usage, err := storage.Measure(ctx, paths)
	return usage.Used, err
}
