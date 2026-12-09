import { useEffect, useRef, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { ArrowUpRight01Icon, MonitorCloudIcon, PlusSignIcon, RefreshIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { DevicePlatformIcon } from "@/components/device-platform-icon"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog"
import { useAuth } from "@/hooks/use-auth"
import { CloudError, canPowerChange, changeEnvironmentPower, cloudAvailability, deleteEnvironment, environments, environmentState, sameDeleteTarget, upgradeCloudRuntime, type Environment, type PowerAction } from "@/lib/workspace-cloud"
import { DirectoryError, endpointAvailability, lastDeviceDirectory, listWorkspaceDevices, rememberDeviceDirectory } from "@/lib/workspace-devices"
import { beginDeviceAuthorization, restoreDeviceGrant, validMachineId } from "@/lib/workspace-oauth"
import { CloudApplication } from "./cloud-application"
import { useCloudApplicationEntry } from "./use-cloud-application-entry"
import { AddWorkspaceDevice } from "./add-workspace-device"
import { CloudDeviceActions, CloudReadDialog, type CloudReadView } from "./cloud-device-actions"

function DeviceRow({ icon, name, status, onOpen, onDetails, failed, startButton, disabled, menu }: {
  icon: ReactNode; name: string; status: string; onOpen?: () => void; startButton?: ReactNode; disabled: boolean; menu?: ReactNode
  onDetails?(trigger: HTMLButtonElement): void; failed?: boolean
}) {
  return <li className="grid min-h-12 grid-cols-[20px_minmax(0,1fr)_7.5rem_32px] items-center gap-x-3 px-4 py-2 hover:bg-muted/50 max-sm:grid-cols-[20px_minmax(0,1fr)_auto_32px]">
    <span className="text-muted-foreground max-sm:row-span-2">{icon}</span>
    <div className={"flex min-w-0 items-center gap-2 text-sm " + (onOpen || startButton ? "max-sm:row-span-2" : "max-sm:col-span-2")}>
      {onDetails ? <button type="button" title={name} aria-haspopup="dialog" className="min-w-0 truncate rounded-sm text-left font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={e => onDetails(e.currentTarget)}>{name}</button> : <span title={name} className="truncate">{name}</span>}
    </div>
    {startButton || (onOpen ? <Button variant="secondary" size="sm" className="col-start-3 row-start-1 min-w-14 justify-self-start max-sm:row-span-2" disabled={disabled} aria-label={"打开“" + name + "”"} onClick={onOpen}>
      打开<HugeiconsIcon icon={ArrowUpRight01Icon} className="size-3.5" aria-hidden="true" />
    </Button> : <span title={status} className={"flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs max-sm:col-span-2 max-sm:col-start-2 max-sm:row-start-2 max-sm:mt-0.5 " + (failed ? "text-destructive" : "text-muted-foreground")}>
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" /><span className="truncate">{status}</span>
    </span>)}
    {menu && <div className="col-start-4 row-start-1 max-sm:row-span-2">{menu}</div>}
  </li>
}

export function DeviceSettingsPanel({ onClose }: { onClose(): void }) {
  const { user } = useAuth()
  return user ? <DeviceDirectory key={user.id} user={user.id} onClose={onClose} /> : null
}

type DirectoryAction = PowerAction | "delete"
const actionName = { start: "启动", stop: "停止", delete: "删除" } as const
const actionHint = {
  start: "收费云电脑启动时预付一小时。同一台云电脑在已付费时段内重启不会重复扣费。",
  stop: "停止后，正在运行的任务和连接会中断。持久目录会保留，已付费时段不退款。之后可以再次启动。",
  delete: "删除后，任务和连接会中断，这台云电脑无法再次启动。持久目录会保留，容器系统层及其中的改动会删除。已付费时段不退款。",
}

function DeviceDirectory({ user, onClose }: { user: string; onClose(): void }) {
  const navigate = useNavigate()
  const grant = restoreDeviceGrant(user)
  const [directory, setDirectory] = useState(() => grant ? lastDeviceDirectory(user) : null)
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [adding, setAdding] = useState<"cloud" | null>(null)
  const [directoryIssue, setDirectoryIssue] = useState(false)
  const [intent, setIntent] = useState<{ env: Environment; action: DirectoryAction; token: string } | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [panel, setPanel] = useState<{ id: string; view: CloudReadView } | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const panelOpener = useRef<HTMLElement | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [actionError, setActionError] = useState("")
  const cancelButton = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const sending = useRef(false)
  const readVersion = useRef(0)
  const failedCreates = useRef(new Set<string>())
  const refresh = () => setRevision(n => n + 1)
  useEffect(() => {
    const controller = new AbortController()
    const version = ++readVersion.current
    let timer: ReturnType<typeof setTimeout>
    async function load(background = false) {
      if (controller.signal.aborted || version !== readVersion.current) return
      if (!background) setLoading(true)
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
        if (!controller.signal.aborted && version === readVersion.current) {
          rememberDeviceDirectory({ user, devices, clouds })
          setDirectory({ devices, clouds }); setDirectoryIssue(false); setError("")
          const transitioning = clouds?.some(env => ["starting", "stopping", "deleting"].includes(environmentState(env)))
          timer = setTimeout(() => void load(true), transitioning ? 3000 : 30_000)
        }
      } catch (reason) {
        if (!controller.signal.aborted && version === readVersion.current) {
          setDirectoryIssue(true)
          if ((reason instanceof DirectoryError || reason instanceof CloudError) && [401, 403].includes(reason.status)) {
            rememberDeviceDirectory(null)
            setDirectory(null)
          } else timer = setTimeout(() => void load(true), 30_000)
          setError(reason instanceof Error && !(reason instanceof TypeError) ? reason.message : "暂时无法读取设备，请刷新状态后重试。")
        }
      } finally { if (!controller.signal.aborted && version === readVersion.current) setLoading(false) }
    }
    void load()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [user, revision])

  const clouds = (directory?.clouds ?? []).filter(env => environmentState(env) !== "deleted")
  const devicesByMachine = new Map(directory?.devices.map(device => [device.machine_id, device]))
  const cloudIds = new Set(directory?.clouds?.map(env => env.machine_id))
  const others = directory?.devices.filter(device => !cloudIds.has(device.machine_id)) ?? []
  const directoryReady = !!grant && !!directory?.clouds && !loading && !directoryIssue
  const entry = useCloudApplicationEntry(user, directory && !directoryIssue ? grant?.token : undefined,
    !!directory?.clouds && !clouds.some(env => !env.creationFailed), revision)
  const canChange = directoryReady && grant?.canManageEnvironments !== false && !submitting
  const currentTarget = clouds.find(env => env.id === intent?.env.id)
  const selectedCloud = clouds.find(env => env.id === panel?.id)
  function showPanel(id: string, view: CloudReadView, trigger: HTMLElement | null) {
    panelOpener.current = trigger
    setPanel({ id, view }); setPanelOpen(true)
  }
  const mayDelete = grant?.canManageEnvironments === true
  const stillValid = !!(intent && grant?.token === intent.token && currentTarget && (intent.action === "delete"
    ? mayDelete && sameDeleteTarget(intent.env, currentTarget)
    : currentTarget.generation === intent.env.generation && canPowerChange(currentTarget, intent.action)))
  function askChange(env: Environment, action: DirectoryAction, trigger: HTMLElement | null) {
    if (!grant || !canChange || sending.current || (action === "delete" ? !mayDelete : !canPowerChange(env, action))) return
    opener.current = trigger
    setIntent({ env, action, token: grant.token }); setActionError(""); setConfirmOpen(true)
  }
  async function upgradeVersion(env: Environment, version: string) {
    const current = restoreDeviceGrant(user)
    if (!canChange || sending.current || !current || current.token !== grant?.token || current.canManageEnvironments === false || selectedCloud?.id !== env.id || selectedCloud.generation > env.generation) {
      throw new Error("设备状态或授权已变化，请刷新后重试。")
    }
    sending.current = true; setSubmitting(true); ++readVersion.current
    try { await upgradeCloudRuntime(current.token, env, version) }
    finally { sending.current = false; setSubmitting(false); refresh() }
  }
  async function confirmChange() {
    if (!confirmOpen || !intent || !stillValid || !canChange || sending.current || (intent.action === "delete" && actionError)) return
    const current = restoreDeviceGrant(user)
    if (!current || current.token !== intent.token || current.canManageEnvironments === false) { setActionError("当前授权已变化，请关闭窗口后重新确认。"); return }
    sending.current = true; setSubmitting(true); setActionError("")
    ++readVersion.current
    try {
      const updated = intent.action === "delete" ? await deleteEnvironment(current, intent.env, currentTarget)
        : await changeEnvironmentPower(current.token, intent.env, intent.action)
      setDirectory(previous => previous?.clouds ? { ...previous, clouds: previous.clouds.map(row => row.id === updated.id && row.generation <= updated.generation ? updated : row) } : previous)
      setConfirmOpen(false)
    } catch (reason) {
      if (intent.action === "delete") {
        setActionError(reason instanceof CloudError && reason.status < 500 && reason.status !== 408 ? reason.message
          : "未能确认删除结果。请关闭窗口，核对设备状态后再操作。")
      } else setActionError(reason instanceof CloudError ? reason.message : "未能确认操作结果。请核对刷新后的状态，再决定是否重试。")
    } finally {
      sending.current = false; setSubmitting(false); refresh()
    }
  }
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
        <AddWorkspaceDevice user={user} cloudAction={directoryReady && entry.action ? { label: entry.action, open: () => setAdding("cloud") } : undefined} onRefresh={refresh} onOpen={open} />
      </div>
    </header>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!directory && loading && <p role="status" className="text-xs text-muted-foreground">正在读取设备…</p>}
    {directory && (directory.clouds || entry.status === "not-enabled") && <section aria-label="云电脑" className="space-y-2">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h3 className="text-sm font-medium">云电脑</h3>
        {entry.action && directory.clouds && <Button size="sm" variant="outline" disabled={!directoryReady} onClick={() => setAdding("cloud")}><HugeiconsIcon icon={PlusSignIcon} size={14} aria-hidden="true" />{entry.action}</Button>}
      </div>
      {entry.status !== "checking" && (entry.notice || !clouds.length) && <p role="status" className="py-2 text-xs text-muted-foreground">{entry.notice ?? "暂无云电脑"}</p>}
      {clouds.length > 0 && <ul className="divide-y divide-border/50 overflow-hidden rounded-lg bg-muted/[.35]">
        {clouds.map(env => {
          const state = environmentState(env)
          const machine = env.machine_id
          const availability = cloudAvailability(env, machine ? devicesByMachine.get(machine) : undefined)
          return <DeviceRow key={env.id} name={env.name} icon={<HugeiconsIcon icon={MonitorCloudIcon} size={20} aria-hidden="true" />} status={availability.label} disabled={loading || !grant || directoryIssue}
            onDetails={trigger => showPanel(env.id, "details", trigger)} failed={state === "failed"}
            startButton={state === "stopped" && <Button variant="secondary" size="sm" className="col-start-3 row-start-1 min-w-14 justify-self-start max-sm:row-span-2" disabled={!canChange} aria-label={"启动“" + env.name + "”"} onClick={event => askChange(env, "start", event.currentTarget)}>启动</Button>}
            onOpen={availability.canConnect && machine && validMachineId(machine) ? () => void open(machine, env.name, "linux") : undefined}
            menu={<CloudDeviceActions env={env} canChange={canChange} canDelete={mayDelete} onRead={(view, trigger) => showPanel(env.id, view, trigger)} onChange={(action, trigger) => askChange(env, action, trigger)} />} />
        })}
      </ul>}
    </section>}
    {directory && <section aria-label="其他设备" className="space-y-2">
      <h3 className="text-sm font-medium">其他设备</h3>
      {!others.length ? <p className="py-2 text-xs text-muted-foreground">暂无其他设备</p> : <ul className="divide-y divide-border/50">{others.map(device => {
        const name = device.display_name || device.machine_id
        const { label, canConnect } = endpointAvailability(device)
        return <DeviceRow key={device.machine_id} name={name} icon={<DevicePlatformIcon platform={device.platform} />} status={label} disabled={loading || !grant || directoryIssue}
          onOpen={canConnect && validMachineId(device.machine_id) ? () => void open(device.machine_id, name, device.platform) : undefined} />
      })}</ul>}
    </section>}
    {panel && selectedCloud && !confirmOpen && <CloudReadDialog env={selectedCloud} view={panel.view} token={grant?.token} open={panelOpen} opener={panelOpener}
      canChange={canChange} onRequestStop={env => askChange(env, "stop", panelOpener.current)} onUpgrade={upgradeVersion}
      onOpenChange={value => { if (!sending.current) setPanelOpen(value) }} onClosed={() => setPanel(null)} onShowRuntime={() => setPanel({ ...panel, view: "runtime" })} />}
    <Dialog open={confirmOpen} onOpenChange={value => { if (!value && !sending.current) setConfirmOpen(false) }} onOpenChangeComplete={value => { if (!value) setIntent(null) }}>
      {intent && <DialogContent closeLabel="关闭" showCloseButton={!submitting} initialFocus={intent.action === "delete" ? cancelButton : undefined} finalFocus={panelOpen ? false : opener}>
        <DialogHeader><DialogTitle className="break-words pe-8">{actionName[intent.action]}“{intent.env.name}”？</DialogTitle>
          <DialogDescription>{actionHint[intent.action]}</DialogDescription>
        </DialogHeader>
        {intent.action === "start" && intent.env.billing && intent.env.billing.state !== "disabled" && <p className="text-sm">每小时 {intent.env.billing.hourly_credits} 积分</p>}
        {(actionError || (!stillValid && confirmOpen && !submitting)) && <p role="alert" className="text-sm text-destructive">{actionError || "设备状态或授权已变化，请关闭窗口后重新确认。"}</p>}
        <DialogFooter><Button ref={cancelButton} variant="outline" disabled={submitting} onClick={() => setConfirmOpen(false)}>{intent.action === "delete" ? "取消" : "关闭"}</Button>
          <Button variant={intent.action === "delete" ? "destructive" : "default"} loading={submitting} disabled={!canChange || !stillValid || (intent.action === "delete" && !!actionError)} onClick={() => void confirmChange()}>{intent.action === "delete" ? "确认删除" : actionName[intent.action]}</Button></DialogFooter>
      </DialogContent>}
    </Dialog>
    {adding === "cloud" && grant && <CloudApplication token={grant.token} user={user} creationNotice={entry.notice} close={() => setAdding(null)}
      accepted={() => { setAdding(null); refresh() }} authorize={() => { void beginDeviceAuthorization(user, undefined, true).then(url => location.assign(url)).catch(() => { setAdding(null); setError("暂时无法发起授权。") }) }} />}
  </div>
}
