import { useEffect, useRef, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { ArrowUpRight01Icon, MonitorCloudIcon, PlusSignIcon, RefreshIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { DevicePlatformIcon } from "@/components/device-platform-icon"
import { Button } from "@/components/ui/button"
import { useAuth } from "@/hooks/use-auth"
import { CloudError, environments, environmentState, type Environment } from "@/lib/workspace-cloud"
import { DirectoryError, deviceStatus, isDeviceOnline, listWorkspaceDevices, type WorkspaceDevice } from "@/lib/workspace-devices"
import { beginDeviceAuthorization, restoreDeviceGrant, validMachineId } from "@/lib/workspace-oauth"
import { CloudApplication } from "./cloud-application"
import { AddWorkspaceDevice } from "./add-workspace-device"
import { CloudDeviceActions } from "./cloud-device-actions"

type Directory = { devices: WorkspaceDevice[]; clouds: Environment[] | null }
const labels: Record<string, string> = { starting: "启动中", running: "运行中", stopping: "停止中", stopped: "已停止", deleting: "删除中", deleted: "已删除", failed: "操作失败" }

function DeviceRow({ icon, name, status, onOpen, disabled, menu }: {
  icon: ReactNode; name: string; status: string; onOpen?: () => void; disabled: boolean; menu?: ReactNode
}) {
  return <li className="grid min-h-12 grid-cols-[20px_minmax(0,1fr)_7.5rem_32px] items-center gap-x-3 px-4 py-2 hover:bg-muted/50 max-sm:grid-cols-[20px_minmax(0,1fr)_auto_32px]">
    <span className="text-muted-foreground max-sm:row-span-2">{icon}</span>
    <span title={name} className={"min-w-0 truncate text-sm " + (onOpen ? "max-sm:row-span-2" : "max-sm:col-span-2")}>{name}</span>
    {onOpen ? <Button variant="secondary" size="sm" className="col-start-3 row-start-1 min-w-14 justify-self-start max-sm:row-span-2" disabled={disabled} aria-label={"打开“" + name + "”"} onClick={onOpen}>
      打开<HugeiconsIcon icon={ArrowUpRight01Icon} className="size-3.5" aria-hidden="true" />
    </Button> : <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground max-sm:col-span-2 max-sm:col-start-2 max-sm:row-start-2">
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />{status}
    </span>}
    {menu && <div className="col-start-4 row-start-1 max-sm:row-span-2">{menu}</div>}
  </li>
}

export function DeviceSettingsPanel({ onClose }: { onClose(): void }) {
  const { user } = useAuth()
  return user ? <DeviceDirectory key={user.id} user={user.id} onClose={onClose} /> : null
}

function DeviceDirectory({ user, onClose }: { user: string; onClose(): void }) {
  const navigate = useNavigate()
  const [directory, setDirectory] = useState<Directory | null>(null)
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [adding, setAdding] = useState<"cloud" | null>(null)
  const [directoryIssue, setDirectoryIssue] = useState(false)
  const failedCreates = useRef(new Set<string>())
  const refresh = () => setRevision(n => n + 1)
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      setLoading(true)
      try {
        const grant = restoreDeviceGrant(user)
        if (!grant) throw new DirectoryError(401, "请先完成工作台授权，再查看设备。")
        const [devices, clouds] = await Promise.all([
          listWorkspaceDevices(grant.token, controller.signal),
          environments(grant.token, controller.signal, failedCreates.current).catch((reason: unknown) => {
            if (reason instanceof CloudError && reason.status === 404) return null
            throw reason
          }),
        ])
        if (!controller.signal.aborted) { setDirectory({ devices, clouds }); setDirectoryIssue(false); setError("") }
      } catch (reason) {
        if (!controller.signal.aborted) {
          setDirectoryIssue(true)
          if ((reason instanceof DirectoryError || reason instanceof CloudError) && [401, 403].includes(reason.status)) setDirectory(null)
          setError(reason instanceof Error && !(reason instanceof TypeError) ? reason.message : "暂时无法读取设备，请刷新状态后重试。")
        }
      } finally { if (!controller.signal.aborted) setLoading(false) }
    }
    void load()
    return () => controller.abort()
  }, [user, revision])

  const grant = restoreDeviceGrant(user)
  const clouds = (directory?.clouds ?? []).filter(env => environmentState(env) !== "deleted")
  const cloudIds = new Set(directory?.clouds?.map(env => env.machine_id))
  const others = directory?.devices.filter(device => !cloudIds.has(device.machine_id)) ?? []
  const canCreate = !!grant && !!directory?.clouds && !loading && !directoryIssue
  const canChange = canCreate && grant?.canManageEnvironments !== false
  const open = async (machineId: string, name: string, platform?: string) => {
    try {
      const current = restoreDeviceGrant(user)
      if (!current?.canReadSessions) {
        location.assign(await beginDeviceAuthorization(user, { machineId, name }))
        return
      }
      onClose()
      navigate("/client/devices/" + machineId, { state: { name, platform } })
    } catch { setError("无法打开设备，请重试。") }
  }
  return <div className="flex min-w-0 flex-col gap-7">
    <header className="flex items-center justify-between gap-3">
      <h2 className="text-2xl font-semibold">设备</h2>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button variant="ghost" size="icon-sm" aria-label="刷新状态" title="刷新状态" disabled={loading} aria-busy={loading} onClick={refresh}>
          {loading ? <svg viewBox="0 0 24 24" fill="none" className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true">
            <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" opacity="0.2" />
            <path d="M12 3a9 9 0 0 1 9 9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg> : <HugeiconsIcon icon={RefreshIcon} size={16} aria-hidden="true" />}
        </Button>
        <AddWorkspaceDevice user={user} onCreateCloud={canCreate ? () => setAdding("cloud") : undefined} onRefresh={refresh} onOpen={open} />
      </div>
    </header>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!directory && loading && <p role="status" className="text-xs text-muted-foreground">正在读取设备…</p>}
    {directory?.clouds && <section aria-label="云电脑" className="space-y-2">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h3 className="text-sm font-medium">云电脑</h3>
        <Button size="sm" variant="outline" disabled={!canCreate} onClick={() => setAdding("cloud")}><HugeiconsIcon icon={PlusSignIcon} size={14} aria-hidden="true" />申请云电脑</Button>
      </div>
      {!clouds.length ? <p className="py-2 text-xs text-muted-foreground">暂无云电脑</p> : <ul className="divide-y divide-border/50 overflow-hidden rounded-lg bg-muted/[.35]">
        {clouds.map(env => {
          const state = environmentState(env)
          const machine = env.machine_id
          return <DeviceRow key={env.id} name={env.name} icon={<HugeiconsIcon icon={MonitorCloudIcon} size={20} aria-hidden="true" />} status={labels[state] ?? state} disabled={loading || !grant || directoryIssue}
            onOpen={state === "running" && env.connectable && machine && validMachineId(machine) ? () => void open(machine, env.name, "linux") : undefined}
            menu={<CloudDeviceActions env={env} status={labels[state] ?? state} token={grant?.token} canChange={canChange} />} />
        })}
      </ul>}
    </section>}
    {directory && <section aria-label="其他设备" className="space-y-2">
      <h3 className="text-sm font-medium">其他设备</h3>
      {!others.length ? <p className="py-2 text-xs text-muted-foreground">暂无其他设备</p> : <ul className="divide-y divide-border/50">{others.map(device => {
        const name = device.display_name || device.machine_id
        return <DeviceRow key={device.machine_id} name={name} icon={<DevicePlatformIcon platform={device.platform} />} status={deviceStatus(device.status)} disabled={loading || !grant || directoryIssue}
          onOpen={isDeviceOnline(device) && validMachineId(device.machine_id) ? () => void open(device.machine_id, name, device.platform) : undefined} />
      })}</ul>}
    </section>}
    {adding === "cloud" && grant && <CloudApplication token={grant.token} user={user} close={() => setAdding(null)}
      accepted={() => { setAdding(null); refresh() }} authorize={() => { void beginDeviceAuthorization(user, undefined, true).then(url => location.assign(url)).catch(() => { setAdding(null); setError("暂时无法发起授权。") }) }} />}
  </div>
}
