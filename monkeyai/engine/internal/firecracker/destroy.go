package firecracker

import (
	"context"
	"errors"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/vmdisk"
)

// CheckDestroy 供预览使用。正式销毁时仍须在实例锁内重新核对。
func (m *Manager) CheckDestroy(ctx context.Context, state State) (vmdisk.Disk, error) {
	if state.Phase != "retained" || state.Lease != "" {
		return vmdisk.Disk{}, errors.New("永久销毁仅允许已删除且保留、没有写入者的磁盘")
	}
	disk, err := m.disks.Load(state.Spec.Disk.EnvironmentID)
	if err != nil {
		return disk, err
	}
	if disk.Spec != state.Spec.Disk || disk.Lease != "" || (disk.State != "retained" && disk.State != "destroying" && disk.State != "destroyed") {
		return disk, errors.New("保留磁盘归属或状态异常")
	}
	running, err := m.host.Running(ctx, state.ID)
	if err != nil {
		return disk, err
	}
	if running {
		return disk, errors.New("宿主虚拟机仍存在，拒绝销毁")
	}
	return disk, ctx.Err()
}

func (m *Manager) Destroy(ctx context.Context, id string, confirmed bool) (State, error) {
	if !confirmed {
		return State{}, errors.New("永久销毁需要独立明确确认")
	}
	unlock, err := m.lock(id)
	if err != nil {
		return State{}, err
	}
	defer unlock()
	state, err := m.load(id)
	if err != nil {
		return state, err
	}
	if state.Phase == "destroyed" {
		return state, nil
	}
	if _, err := m.CheckDestroy(ctx, state); err != nil {
		return state, err
	}
	if err := m.host.Remove(ctx, state.ID); err != nil {
		return state, err
	}
	if err := m.disks.Destroy(id, state.Spec.Disk.InstanceID, true); err != nil {
		return state, err
	}
	state.Phase = "destroyed"
	return state, m.save(state)
}
