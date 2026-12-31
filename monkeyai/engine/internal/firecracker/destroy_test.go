package firecracker

import "testing"

func TestDestroyRequiresRetainedDisksAndIndependentConfirmation(t *testing.T) {
	manager, disks, host, spec, template := managerFixture(t)
	if _, err := manager.Create(t.Context(), spec, template); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.Destroy(t.Context(), spec.Disk.EnvironmentID, true); err == nil {
		t.Fatal("未删除实例允许销毁")
	}
	if _, err := manager.Stop(t.Context(), spec.Disk.EnvironmentID, spec.Generation); err != nil {
		t.Fatal(err)
	}
	retained, err := manager.Retain(t.Context(), spec.Disk.EnvironmentID, spec.Generation+1)
	if err != nil {
		t.Fatal(err)
	}
	retained, err = manager.Retain(t.Context(), spec.Disk.EnvironmentID, retained.Generation+1)
	if err != nil || retained.Generation != spec.Generation+2 {
		t.Fatal("未推进重复删除代次", retained, err)
	}
	if disk, err := manager.CheckDestroy(t.Context(), retained); err != nil || disk.State != "retained" {
		t.Fatal("无法预览保留磁盘", disk, err)
	}
	host.running = true
	if _, err := manager.Destroy(t.Context(), spec.Disk.EnvironmentID, true); err == nil {
		t.Fatal("预览后出现运行中的虚拟机仍销毁")
	}
	host.running = false
	wrong := retained
	wrong.Spec.Disk.InstanceID = "other"
	if _, err := manager.CheckDestroy(t.Context(), wrong); err == nil {
		t.Fatal("错误接受其他实例的磁盘")
	}
	if _, err := manager.Destroy(t.Context(), spec.Disk.EnvironmentID, false); err == nil {
		t.Fatal("没有独立确认仍销毁")
	}
	if record, err := disks.Load(spec.Disk.EnvironmentID); err != nil || record.State != "retained" {
		t.Fatal("普通删除未保留磁盘", record, err)
	}
	if state, err := manager.Destroy(t.Context(), spec.Disk.EnvironmentID, true); err != nil || state.Phase != "destroyed" {
		t.Fatal(state, err)
	}
	if state, err := manager.Destroy(t.Context(), spec.Disk.EnvironmentID, true); err != nil || state.Phase != "destroyed" {
		t.Fatal("销毁重放失败", state, err)
	}
}
