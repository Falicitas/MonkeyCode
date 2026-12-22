import { useEffect, useMemo, useState } from "react"
import { useAppToast } from "@/components/animated-toast-provider"
import { Button } from "@/components/ui/button"
import { ComputerIcon, GitForkIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import type { DeviceChannel } from "@/lib/device-connection"
import { chatFork, forkMenuState, forkWorkspace, type ForkMode, type ForkRow, type OpenFork } from "@/lib/device-chat-fork"

const labels = { shared: "使用此工作空间", worktree: "创建新工作树" }
const modes: ForkMode[] = ["shared", "worktree"]

type ForkProps = {
  channel: DeviceChannel
  source: string
  session?: ForkRow
  answer?: string
  enter: OpenFork
  disabled?: boolean
}

export function ForkMenu({ showDialog, ...props }: ForkProps & { session: ForkRow; showDialog?: () => void }) {
  const [open, setOpen] = useState(false)
  const label = <><HugeiconsIcon icon={GitForkIcon} size={16} aria-hidden="true" />创建聊天分支</>
  if (showDialog) return <DropdownMenuItem disabled={props.disabled} onClick={showDialog}>{label}</DropdownMenuItem>
  return <DropdownMenuSub open={open} onOpenChange={setOpen}>
    <DropdownMenuSubTrigger openOnHover disabled={props.disabled} onClick={() => setOpen(true)}
      className="gap-3 rounded-md data-disabled:opacity-50">{label}</DropdownMenuSubTrigger>
    <DropdownMenuSubContent className="w-72 max-w-[90vw]">
      {open && <ForkOptions {...props} menu />}
    </DropdownMenuSubContent>
  </DropdownMenuSub>
}

export function ForkDialog({ close, ...props }: ForkProps & { close: () => void }) {
  const [busy, setBusy] = useState(false)
  return <Dialog open onOpenChange={open => { if (!busy && !open) close() }}>
    <DialogContent className="sm:max-w-sm" aria-describedby={undefined}>
      <DialogTitle>{props.answer ? "从此处分叉对话" : "创建聊天分支"}</DialogTitle>
      <ForkOptions {...props} onBusy={setBusy} />
    </DialogContent>
  </Dialog>
}

function ForkOptions({ channel, source, session, answer, enter, menu, disabled, onBusy }: ForkProps & {
  menu?: boolean; onBusy?: (busy: boolean) => void
}) {
  const fork = useMemo(() => chatFork(channel, source), [channel, source])
  const { showToast } = useAppToast()
  const [workspace, setWorkspace] = useState<Awaited<ReturnType<typeof forkWorkspace>> | "failed">()
  const [busy, setBusy] = useState(false)
  function readPending() {
    try { return fork?.pending() } catch { return null }
  }
  const [pending, setPending] = useState(readPending)
  useEffect(() => {
    // 只有从回答打开弹窗才查工作树。侧栏和抽屉的菜单全程使用本地信息。
    if (!answer || !fork || pending !== undefined) return
    const c = new AbortController()
    void forkWorkspace(channel, source, c.signal)
      .then(state => { if (!c.signal.aborted) setWorkspace(state) })
      .catch(() => { if (!c.signal.aborted) setWorkspace("failed") })
    return () => c.abort()
  }, [channel, source, answer, pending, fork])
  const local = session && forkMenuState(channel, session)
  const git = local?.workspace ?? workspace
  const available = local?.available ?? !!answer
  const canWorktree = local?.canWorktree ?? (available && git === "ready")
  const options = pending ? [pending.mode] : modes
  async function start(mode: ForkMode) {
    if (!fork || busy) return
    setBusy(true); onBusy?.(true)
    try { await fork.run(answer, mode, !!pending, enter, session) }
    catch (e) {
      if (channel.connectionSignal?.aborted) return
      setPending(readPending())
      showToast({ status: "error", title: e instanceof Error && !(e instanceof DOMException) && !(e instanceof SyntaxError)
        ? e.message : "无法保存分支回执。" })
    }
    finally { setBusy(false); onBusy?.(false) }
  }
  return options.map(mode => {
    const blocked = disabled || busy || pending === null || !fork || (!pending && !(mode === "shared" ? available : canWorktree))
    const label = (pending ? "继续确认 · " : "") + labels[mode]
    const detail = mode === "shared" ? "两个聊天共用同一组文件" : git === "filtered"
      ? "此提交包含需要外部程序处理的文件，可使用当前工作空间"
      : git === "denied" ? "未获准读取工作空间" : git === "failed" ? "无法检查工作空间"
      : git === "unavailable" ? "需要有提交记录的 Git 仓库" : "从当前提交创建独立目录，不带未提交的改动"
    const hint = !pending && <small className="block text-muted-foreground">{detail}</small>
    const loading = busy || (!pending && mode === "worktree" && git === undefined)
    return menu ? <DropdownMenuItem key={mode} disabled={blocked} label={labels[mode]} aria-busy={loading}
      onClick={() => void start(mode)}>
      <HugeiconsIcon icon={mode === "shared" ? ComputerIcon : GitForkIcon} size={16} aria-hidden="true" />
      <span className="min-w-0 whitespace-normal"><span>{label}</span>{hint}</span>
    </DropdownMenuItem> : <Button key={mode} variant={pending ? "default" : "outline"} type="button"
      disabled={blocked} aria-busy={loading} onClick={() => void start(mode)}
      className="block h-auto min-h-11 w-full min-w-0 whitespace-normal rounded-lg p-3 text-start font-normal shadow-none">
      <strong>{label}</strong>{hint}
    </Button>
  })
}
