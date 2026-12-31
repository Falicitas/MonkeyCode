package vmhost

import (
	"context"
	"errors"
	"os"
	"path/filepath"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/firecracker"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/storage"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/vmdisk"
)

func (d *Driver) AdvanceDeletion(ctx context.Context, s lifecycle.Spec) error {
	_, manager, _, err := d.stores(s)
	if err != nil {
		return err
	}
	state, err := manager.Inspect(ctx, s.EnvironmentID)
	if errors.Is(err, os.ErrNotExist) && state.ID == "" {
		return nil
	}
	if err != nil {
		return err
	}
	if err := validate(s, state, ""); err != nil {
		return err
	}
	if state.Phase != "retained" && state.Phase != "destroyed" {
		return errors.New("虚拟机未完成删除")
	}
	_, err = manager.Retain(ctx, s.EnvironmentID, s.Generation)
	return err
}

func (d *Driver) Collect(ctx context.Context, s lifecycle.Spec, apply bool) (storage.Collection, error) {
	var plan storage.Collection
	if s.DesiredState != lifecycle.DesiredDeleted {
		return plan, errors.New("只能回收已删除虚拟机的保留磁盘")
	}
	disks, manager, _, err := d.stores(s)
	if err != nil {
		return plan, err
	}
	state, err := manager.Inspect(ctx, s.EnvironmentID)
	if errors.Is(err, os.ErrNotExist) && state.ID == "" {
		// 首次创建未完成就删除的环境可能从未建盘。
		if _, diskErr := disks.Load(s.EnvironmentID); errors.Is(diskErr, os.ErrNotExist) {
			return plan, nil
		}
	}
	if err != nil {
		return plan, err
	}
	if err := validate(s, state, ""); err != nil {
		return plan, err
	}
	if state.Generation != s.Generation {
		return plan, errors.New("虚拟机删除代次不匹配")
	}
	if state.Phase == "destroyed" {
		// 上次可能已销毁磁盘但还未释放逻辑容量。
		pool, err := d.pool()
		if err != nil {
			return plan, err
		}
		plan.ReleaseCapacity, err = pendingRelease(ctx, pool, disks, state)
		if err != nil || !plan.ReleaseCapacity {
			return plan, err
		}
	} else {
		disk, err := manager.CheckDestroy(ctx, state)
		if err != nil {
			return plan, err
		}
		plan.Paths = []string{filepath.Dir(disk.Path)}
		if err := storage.CheckMounts(plan.Paths); err != nil {
			return plan, err
		}
	}
	if !apply {
		return plan, nil
	}
	return plan, d.DestroyDisks(ctx, s, true)
}

func (d *Driver) DiskState(ctx context.Context, s lifecycle.Spec) (firecracker.State, error) {
	_, manager, _, err := d.stores(s)
	if err != nil {
		return firecracker.State{}, err
	}
	state, err := manager.Inspect(ctx, s.EnvironmentID)
	if err != nil {
		return state, err
	}
	return state, validate(s, state, "")
}
func (d *Driver) DestroyDisks(ctx context.Context, s lifecycle.Spec, confirmed bool) error {
	if !confirmed || s.DesiredState != lifecycle.DesiredDeleted {
		return errors.New("永久销毁必须独立确认已删除环境")
	}
	disks, manager, _, err := d.stores(s)
	if err != nil {
		return err
	}
	state, err := manager.Inspect(ctx, s.EnvironmentID)
	if err != nil {
		return err
	}
	if err := validate(s, state, ""); err != nil {
		return err
	}
	if _, err := manager.Destroy(ctx, s.EnvironmentID, true); err != nil {
		return err
	}
	pool, err := d.pool()
	if err != nil {
		return err
	}
	return pool.Release(ctx, s.EnvironmentID, func(context.Context) (bool, error) {
		err := verifyDestroyed(disks, state)
		return err == nil, err
	})
}

func pendingRelease(ctx context.Context, pool *vmdisk.Pool, disks *vmdisk.Manager, state firecracker.State) (bool, error) {
	reserved, err := pool.Reserved(ctx, state.Spec.Disk.EnvironmentID)
	if err != nil || !reserved {
		return false, err
	}
	if err := verifyDestroyed(disks, state); err != nil {
		return false, err
	}
	return true, nil
}

func verifyDestroyed(disks *vmdisk.Manager, state firecracker.State) error {
	record, err := disks.Load(state.Spec.Disk.EnvironmentID)
	if err != nil {
		return err
	}
	if record.Spec != state.Spec.Disk || record.State != "destroyed" || record.Lease != "" {
		return errors.New("无法确认原实例磁盘已销毁")
	}
	if _, err := os.Lstat(filepath.Dir(record.Path)); !errors.Is(err, os.ErrNotExist) {
		return errors.New("磁盘目录仍存在或无法核对")
	}
	return nil
}
