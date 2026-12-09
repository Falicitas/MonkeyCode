import { useEffect, useRef, useState, type RefObject } from "react"
import { MonitorCloudIcon, MoreHorizontalIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { cloudMenuItems, environmentState, type CloudMenuAction, type Environment } from "@/lib/workspace-cloud"
import { cloudOperationOutcome, cloudVersionAction, watchCloudPanel, type CloudPanelSnapshot } from "@/lib/cloud-detail-display"
import { CloudDetailContent } from "./cloud-device-detail-content"

const names: Record<CloudMenuAction, string> = { details: "详情与操作记录", runtime: "版本更新", stop: "停止", delete: "删除" }
const labels: Record<string, string> = { starting: "启动中", running: "运行中", stopping: "停止中", stopped: "已停止", deleting: "删除中", deleted: "已删除，数据保留", failed: "操作失败" }

export type CloudReadView = "details" | "runtime"
type PanelActions = {
  canChange: boolean
  onRequestStop(env: Environment): void
  onUpgrade(env: Environment, version: string): Promise<void>
}

function trackScroll(element: HTMLDivElement | null) {
  if (!element) return
  let timer: ReturnType<typeof setTimeout>
  const onScroll = () => {
    element.dataset.scrolling = "true"
    clearTimeout(timer)
    timer = setTimeout(() => { delete element.dataset.scrolling }, 600)
  }
  element.addEventListener("scroll", onScroll, { passive: true })
  return () => { element.removeEventListener("scroll", onScroll); clearTimeout(timer); delete element.dataset.scrolling }
}

function ReadPanel({ initial, view, token, open, onShowRuntime, canChange, onRequestStop, onUpgrade }: PanelActions & { initial: Environment; view: CloudReadView; token?: string; open: boolean; onShowRuntime(): void }) {
  const [page, setPage] = useState(1)
  const [read, setRead] = useState<{ token: string; value: CloudPanelSnapshot } | null>(null)
  const [revision, setRevision] = useState(0)
  const [actionError, setActionError] = useState("")
  const data = token && read?.token === token ? read.value : null
  useEffect(() => {
    if (open && token) return watchCloudPanel(token, initial.id, view === "details" ? page : null, value => setRead({ token, value }))
  }, [open, token, initial.id, view, page, revision])
  const env = data?.environment && data.environment.generation >= initial.generation ? data.environment : initial
  const denied = !token || data?.denied
  const error = !token ? "工作台授权已失效，请重新授权。" : data?.error ?? ""
  const status = environmentState(env)
  const runtime = data?.runtime
  const versionAction = cloudVersionAction(env, runtime ?? null)
  async function upgrade(version: string) {
    setActionError("")
    try { await onUpgrade(env, version) }
    catch (e) { setActionError(e instanceof Error && !(e instanceof TypeError) ? e.message : "未能确认更新结果，请核对操作记录。") }
    finally { setRead(null); setRevision(n => n + 1) }
  }
  return <>
    <DialogHeader className="flex-row items-center gap-3 border-b border-border/60 py-5 ps-6 pe-16">
      <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground"><HugeiconsIcon icon={MonitorCloudIcon} size={22} strokeWidth={1.7} aria-hidden="true" /></span>
      <div className="min-w-0 space-y-1"><DialogTitle title={view === "details" ? env.name : undefined} className="line-clamp-2 text-xl font-semibold leading-tight">{view === "details" ? env.name : names.runtime}</DialogTitle>
        <DialogDescription className="flex items-baseline gap-1.5 text-xs">{view === "runtime" && <span className="line-clamp-2">{env.name}</span>}
          {!denied && <span className="inline-flex shrink-0 items-center gap-1.5"><span aria-hidden="true" className={"size-1.5 rounded-full " + (status === "failed" ? "bg-destructive" : status === "running" ? "bg-primary" : "bg-muted-foreground/60")} />{labels[status] ?? "状态未确认"}</span>}
        </DialogDescription></div>
    </DialogHeader>
    <div ref={trackScroll} role="region" aria-label={names[view]} tabIndex={0} className="relative mx-2 mb-2 min-h-0 overflow-y-auto overscroll-contain rounded-sm outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring [scrollbar-width:thin] [scrollbar-color:transparent_transparent] data-[scrolling]:[scrollbar-color:color-mix(in_oklab,var(--foreground)_22%,transparent)_transparent]">
      <div className="space-y-5 px-4 pt-5 pb-4 text-sm">
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {!denied && (view === "details" ? <CloudDetailContent env={env} runtime={runtime ?? null} operations={data?.page === page ? data.operations : null} page={page} changePage={setPage} onShowRuntime={onShowRuntime} error={error} /> : <div className="space-y-2">
          <p>当前版本：{runtime?.current_version || env.runtime_version || "未确认"}</p>
          {runtime?.latest_version && (runtime.update_available || !runtime.current_version) && <p>可用版本：{runtime.latest_version}</p>}
          <div role="status" className="text-muted-foreground">
            {!data && "正在读取设备…"}
            {runtime?.operation && <p>{runtime.operation.target_version ? "更新至 " + runtime.operation.target_version : "版本更新"} · {cloudOperationOutcome(runtime.operation.status)}</p>}
            {runtime?.current_version && runtime.latest_version && !runtime.update_available && runtime.operation?.status !== "pending" && (runtime.current_version === runtime.latest_version ? "已是最新版本。" : "暂无可用更新。")}
          </div>
          {versionAction === "stop" && <p className="text-muted-foreground">请先停止，再更新。</p>}
          {!versionAction && runtime?.reason && runtime.operation?.status !== "pending" && (runtime.update_available || !runtime.latest_version) && <p className="text-muted-foreground">{runtime.reason === "host_unavailable" || runtime.reason === "宿主离线" ? "原宿主暂不可用，请等待恢复或联系管理员。" : "暂时无法更新，请联系管理员。"}</p>}
          {actionError && <p role="alert" className="text-destructive">{actionError}</p>}
          {versionAction && runtime && <div className="flex justify-end pt-2"><Button type="button" size="sm" disabled={!canChange || !!error || !data?.environment} onClick={() => { if (versionAction === "stop") onRequestStop(env); else void upgrade(runtime.latest_version) }}>{versionAction === "stop" ? "停止" : "更新至 " + runtime.latest_version}</Button></div>}
        </div>)}
      </div>
    </div>
  </>
}

export function CloudReadDialog({ env, view, token, open, opener, onOpenChange, onClosed, onShowRuntime, ...actions }: PanelActions & {
  env: Environment; view: CloudReadView; token?: string; open: boolean; opener: RefObject<HTMLElement | null>
  onOpenChange(value: boolean): void; onClosed(): void; onShowRuntime(): void
}) {
  return <Dialog open={open} onOpenChange={onOpenChange} onOpenChangeComplete={value => { if (!value) onClosed() }}>
    <DialogContent closeLabel="关闭" finalFocus={opener} className="flex max-h-[min(85vh,calc(100svh-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[30rem] [&>[data-slot=dialog-close]]:top-6">
      <ReadPanel key={env.id + view} initial={env} view={view} token={token} open={open} onShowRuntime={onShowRuntime} {...actions} />
    </DialogContent>
  </Dialog>
}

export function CloudDeviceActions({ env, canChange, canDelete, onRead, onChange }: {
  env: Environment; canChange: boolean; canDelete: boolean
  onRead(view: CloudReadView, opener: HTMLButtonElement | null): void
  onChange(action: "stop" | "delete", opener: HTMLButtonElement | null): void
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const items = cloudMenuItems(env, canChange, canDelete)
  return <DropdownMenu>
      <DropdownMenuTrigger ref={trigger} render={<Button type="button" variant="ghost" size="icon-sm" />} aria-label={"管理“" + env.name + "”"}><HugeiconsIcon icon={MoreHorizontalIcon} size={16} aria-hidden="true" /></DropdownMenuTrigger>
      <DropdownMenuContent fadeOnly align="end" className="min-w-40">{items.map(item => <DropdownMenuItem key={item.action} disabled={item.disabled} onClick={() => {
        if (item.action === "stop" || item.action === "delete") onChange(item.action, trigger.current)
        else onRead(item.action, trigger.current)
      }}>{names[item.action]}</DropdownMenuItem>)}</DropdownMenuContent>
    </DropdownMenu>
}
