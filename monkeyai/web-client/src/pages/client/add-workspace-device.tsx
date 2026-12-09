import { useEffect, useId, useRef, useState } from "react"
import { ArrowRight01Icon, ComputerIcon, MonitorCloudIcon, ServerStack01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button, buttonVariants } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { useAuth } from "@/hooks/use-auth"
import { restoreDeviceGrant, validMachineId } from "@/lib/workspace-oauth"
import { listWorkspaceDevices, standaloneReady } from "@/lib/workspace-devices"
import { StandaloneInstallPanel } from "./standalone-install-panel"

type OpenDevice = (machineId: string, name: string, platform?: string) => Promise<void>
type Page = "choose" | "desktop" | "standalone" | "existing"
const titles: Record<Page, string> = { choose: "添加设备", desktop: "通过桌面客户端接入", standalone: "独立运行", existing: "通过设备 ID 连接" }

function ConnectById({ user, active, onBack, onOpen }: { user: string; active: boolean; onBack(): void; onOpen: OpenDevice }) {
  const id = useId()
  const [value, setValue] = useState("")
  const [error, setError] = useState("")
  const [waiting, setWaiting] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => { pending.current?.abort(); pending.current = null }, [active])

  async function connect() {
    if (pending.current) return
    const machine = value.trim().toLowerCase()
    if (!validMachineId(machine)) { setError("请输入完整的设备 ID。"); return }
    const controller = new AbortController()
    pending.current = controller
    setWaiting(true)
    setError("")
    const timeout = window.setTimeout(() => controller.abort(), 60_000)
    try {
      while (!controller.signal.aborted) {
        const grant = restoreDeviceGrant(user)
        if (!grant) throw new Error("请先完成工作台授权，再连接设备。")
        const rows = await listWorkspaceDevices(grant.token, controller.signal)
        if (controller.signal.aborted) break
        const device = rows.find(row => row.machine_id.toLowerCase() === machine)
        if (device && standaloneReady(device)) {
          await onOpen(machine, device.display_name || machine, device.platform)
          return
        }
        await new Promise<void>(resolve => {
          const finish = () => { clearTimeout(timer); controller.signal.removeEventListener("abort", finish); resolve() }
          const timer = window.setTimeout(finish, 3000)
          controller.signal.addEventListener("abort", finish, { once: true })
        })
      }
    } catch (reason) {
      if (pending.current === controller && !controller.signal.aborted) setError(reason instanceof Error && !(reason instanceof TypeError) ? reason.message : "暂时无法连接该设备，请稍后重试。")
    } finally {
      clearTimeout(timeout)
      if (pending.current === controller) {
        if (controller.signal.aborted) setError("尚未找到已上线的设备，请确认设备 ID、授权账号和服务器网络后重试。")
        pending.current = null
        setWaiting(false)
      }
    }
  }
  return <form className="space-y-5 text-sm" onSubmit={event => { event.preventDefault(); void connect() }}>
    <label className="sr-only" htmlFor={id}>设备 ID</label>
    <Input id={id} value={value} maxLength={36} disabled={waiting} autoFocus autoComplete="off" spellCheck={false} placeholder="粘贴安装终端中的设备 ID" onChange={event => { setValue(event.target.value); setError("") }} />
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {waiting && <p role="status" className="text-muted-foreground">正在等待该设备上线…</p>}
    <div className="flex items-center justify-between gap-2">
      <Button type="button" variant="ghost" onClick={onBack}>返回</Button>
      <div className="ml-auto flex gap-2">
        {waiting && <Button type="button" variant="ghost" onClick={() => { pending.current?.abort(); pending.current = null; setWaiting(false) }}>取消等待</Button>}
        <Button type="submit" disabled={waiting || !value.trim()}>打开设备</Button>
      </div>
    </div>
  </form>
}

export function AddWorkspaceDevice({ user, cloudAction, onRefresh, onOpen }: {
  user: string; cloudAction?: { label: string; open(): void }; onRefresh(): void; onOpen: OpenDevice
}) {
  const { user: account } = useAuth()
  const [open, setOpen] = useState(false)
  const createAfterClose = useRef(false)
  const [page, setPage] = useState<Page>("choose")
  const reset = () => setPage("choose")
  const changeOpen = (next: boolean) => { if (next) reset(); setOpen(next) }
  const showAccount = page === "desktop" || page === "existing"
  const choices = [
    ...(cloudAction ? [{ label: cloudAction.label, icon: MonitorCloudIcon, select: () => { createAfterClose.current = true; changeOpen(false) } }] : []),
    { label: "桌面客户端", icon: ComputerIcon, select: () => setPage("desktop") },
    { label: "独立运行", icon: ServerStack01Icon, select: () => setPage("standalone") },
  ]
  return <Dialog open={open} onOpenChange={changeOpen} onOpenChangeComplete={next => {
    if (!next && createAfterClose.current) {
      createAfterClose.current = false
      cloudAction?.open()
    }
  }}>
    <DialogTrigger render={<Button type="button" size="sm" />}>添加设备</DialogTrigger>
    <DialogContent data-device-dialog="" className={page === "standalone" ? "sm:max-w-lg" : "sm:max-w-md"} closeLabel="关闭">
      <DialogHeader>
        <DialogTitle>{titles[page]}</DialogTitle>
        <DialogDescription className={showAccount ? "truncate text-xs" : "sr-only"} title={location.origin}>{account?.name || user} · {location.host}</DialogDescription>
      </DialogHeader>
      {page === "choose" && <div className="space-y-2">
        {choices.map(choice => <Button key={choice.label} variant="outline" className="h-auto min-h-14 w-full justify-start gap-3 px-4 py-3" onClick={choice.select}>
          <HugeiconsIcon icon={choice.icon} className="size-5 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 flex-1 whitespace-normal text-left">{choice.label}</span>
          <HugeiconsIcon icon={ArrowRight01Icon} className="ml-auto text-muted-foreground" aria-hidden="true" />
        </Button>)}
        <Button variant="ghost" className="mt-2 w-full font-normal text-muted-foreground" onClick={() => setPage("existing")}>通过设备 ID 连接</Button>
      </div>}
      {page === "desktop" && <p className="text-sm leading-relaxed">在另一台设备安装桌面客户端，登录同一账号，并开启「设置 → 设备 → 远程访问」。</p>}
      {page === "standalone" && open && <StandaloneInstallPanel user={user} accountName={account?.name || user} onConnect={() => setPage("existing")} />}
      {page === "existing" && <ConnectById user={user} active={open} onOpen={onOpen} onBack={reset} />}
      {(page === "desktop" || page === "standalone") && <DialogFooter className="sm:justify-between">
        <Button variant="ghost" onClick={reset}>返回</Button>
        <div className="flex flex-wrap justify-end gap-2">
          {page === "desktop" && <a href="/" target="_blank" rel="noopener noreferrer" className={buttonVariants()}>
            获取客户端<span className="sr-only">（在新标签页打开首页）</span>
          </a>}
          <Button variant={page === "desktop" ? "outline" : "default"} onClick={() => { changeOpen(false); onRefresh() }}>查看已有设备</Button>
        </div>
      </DialogFooter>}
    </DialogContent>
  </Dialog>
}
