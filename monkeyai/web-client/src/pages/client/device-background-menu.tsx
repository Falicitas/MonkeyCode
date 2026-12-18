import { useEffect, useEffectEvent, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowRight01Icon, HierarchySquare02Icon, Robot01Icon, StopIcon, TerminalIcon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Spinner } from "@/components/ui/spinner"
import { canStopTask, readAgentHistory, stopBackgroundTask, taskKey, taskOutputs, watchTaskOutput } from "@/lib/device-background-tasks"
import { friendlyError } from "@/lib/device-chat-errors"
import type { SessionTask } from "@/lib/device-composer-state"
import type { DeviceChannel } from "@/lib/device-connection"
import { mergeLatest, type HistoryWindow } from "@/lib/device-workspace"
import { ChatMessage, HistoryReader } from "./device-chat-message"
import "./device-task-plan.css"

const groups = { agent: "子代理", process: "后台命令" }
const statuses = { running: "运行中", completed: "已完成", error: "出错", stopped: "已停止" }
type Outputs = ReturnType<typeof taskOutputs>
type MenuActions = {
  channel: DeviceChannel
  session: string
  onReceipt: (original: SessionTask, next: SessionTask) => void
}
type TaskProps = MenuActions & { task: SessionTask; stopButton: (task: SessionTask, dialog?: boolean) => ReactNode }

function duration(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return seconds + "s"
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return minutes + "m " + seconds % 60 + "s"
  return Math.floor(minutes / 60) + "h " + minutes % 60 + "m"
}

function CommandOutput({ task, outputs, onReceipt, id }: Pick<TaskProps, "task" | "onReceipt"> & { id: string; outputs: Outputs }) {
  const [output, setOutput] = useState(() => outputs.get(task))
  const [failed, setFailed] = useState(false)
  const read = useEffectEvent(async (signal: AbortSignal) => {
    const result = await outputs.read(task, signal)
    if (signal.aborted) return
    onReceipt(task, result.task)
    setOutput(result.output)
    setFailed(false)
  })
  useEffect(() => outputs.watch(task, read, () => setFailed(true)), [outputs, task.status, task.finishedAt])
  return <div id={id}>
    {(!failed || output !== undefined) && <pre className="dc-task-output select-text" tabIndex={0}>
      {output === undefined ? "正在读取输出…" : output || "还没有输出"}
    </pre>}
    {failed && <p className="dc-task-output text-destructive" role="status">读取输出失败</p>}
  </div>
}

// 停止操作属于当前会话，不因收起菜单或进入子代理弹窗而丢失、重复提交。
function useTaskStops({ channel, session, onReceipt }: MenuActions, tasks?: SessionTask[]) {
  const pending = useRef(new Map<string, AbortController>())
  const [states, setStates] = useState<Record<string, { error?: string }>>({})
  useLayoutEffect(() => {
    const requests = pending.current
    return () => { for (const request of requests.values()) request.abort() }
  }, [channel, session])
  useLayoutEffect(() => {
    for (const [key, request] of pending.current) {
      if (!tasks?.some(t => taskKey(t) === key && canStopTask(channel, session, t))) request.abort()
    }
  }, [channel, session, tasks])
  async function stop(task: SessionTask, key: string) {
    if (pending.current.has(key)) return
    const controller = new AbortController()
    pending.current.set(key, controller)
    setStates(prev => ({ ...prev, [key]: {} }))
    let error: string | undefined
    try {
      const next = await stopBackgroundTask(channel, session, task, controller.signal)
      if (next && !controller.signal.aborted) onReceipt(task, next)
    } catch (e) {
      if (!controller.signal.aborted) error = e instanceof Error ? friendlyError(e.message) : "停止失败"
    } finally {
      pending.current.delete(key)
      setStates(prev => {
        const next = { ...prev }
        if (error) next[key] = { error }
        else delete next[key]
        return next
      })
    }
  }
  return (task: SessionTask, dialog = false) => {
    if (!canStopTask(channel, session, task)) return null
    const key = taskKey(task), state = states[key]
    const stopping = !!state && !state.error
    return <>
      <Button type="button" variant={dialog ? "outline" : "ghost"} size={dialog ? "sm" : "xs"} loading={stopping}
        aria-label={"停止：" + (task.subject || groups[task.type])} title="停止" onClick={() => stop(task, key)}>
        {!stopping && <HugeiconsIcon icon={StopIcon} data-icon="inline-start" aria-hidden="true" />}停止
      </Button>
      {state?.error && <p className="basis-full break-all text-xs text-destructive" role="alert">{state.error}</p>}
    </>
  }
}

function TaskRow({ onOpenAgent, outputs, ...props }: TaskProps & { onOpenAgent: () => void; outputs: Outputs }) {
  const { task, session, stopButton } = props
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  const running = task.status === "running"
  const agent = task.type === "agent"
  return <li>
    <div className="dc-task-row">
      <span className="flex h-5 w-4 shrink-0 items-center justify-center text-muted-foreground">
        {running ? <Spinner /> : <HugeiconsIcon icon={agent ? Robot01Icon : TerminalIcon} size={14} strokeWidth={1.6} aria-hidden="true" />}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="truncate text-sm" title={task.command || task.subject}>{task.subject || task.command || groups[task.type]}</div>
        <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
          {agent && task.background && <span>后台</span>}
          <span className={running ? "text-primary" : task.status === "error" ? "text-destructive" : undefined}>
            {statuses[task.status]}{running && task.ready && " · 已就绪"}
          </span>
          {task.startedAt !== undefined && (running || task.finishedAt !== undefined) && <span>{duration((task.finishedAt ?? Date.now()) - task.startedAt)}</span>}
          {task.exitCode !== undefined && <span>退出码 {task.exitCode}</span>}
        </div>
      </div>
      {agent && task.sessionId && task.sessionId !== session && <Button type="button" variant="ghost" size="xs" onClick={onOpenAgent}>
        查看子代理<HugeiconsIcon icon={ArrowRight01Icon} data-icon="inline-end" aria-hidden="true" />
      </Button>}
      {!agent && <Button type="button" variant="ghost" size="xs" aria-expanded={expanded} aria-controls={expanded ? id : undefined}
        onClick={() => setExpanded(value => !value)}>{expanded ? "收起输出" : "输出"}</Button>}
      {stopButton(task)}
    </div>
    {expanded && <CommandOutput task={task} onReceipt={props.onReceipt} outputs={outputs} id={id} />}
  </li>
}

function AgentDialog({ onClose, ...props }: TaskProps & { onClose: () => void }) {
  const { task, session, channel } = props
  const reader = useMemo(() => ({ channel, session: task.sessionId! }), [channel, task.sessionId])
  const [view, setView] = useState<HistoryWindow>()
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  const older = useRef<AbortController | null>(null)
  const running = task.status === "running"
  const read = useEffectEvent(async (signal: AbortSignal) => {
    const page = await readAgentHistory(channel, session, task, signal)
    if (signal.aborted) return
    setView(prev => prev ? mergeLatest(prev, page) : page)
    setFailed(false)
  })
  useEffect(() => watchTaskOutput(running, read, () => setFailed(true)), [channel, session, running])
  useEffect(() => () => older.current?.abort(), [channel, session])
  async function loadEarlier() {
    if (!view?.older || loading) return
    const cursor = view.older
    const controller = new AbortController()
    older.current = controller
    setLoading(true)
    try {
      const page = await readAgentHistory(channel, session, task, controller.signal, cursor)
      setView(prev => prev?.older === cursor ? { older: page.older, messages: [...page.messages, ...prev.messages] } : prev)
    } catch {
      if (!controller.signal.aborted) setFailed(true)
    } finally { setLoading(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="flex h-[min(88svh,960px)] w-[min(96vw,1100px)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[calc(100%-2rem)]">
      <div className="flex min-h-16 flex-wrap items-center gap-2 border-b py-3 pl-4 pr-14">
        <div className="min-w-0 flex-1">
          <DialogTitle className="truncate">{task.subject || "子代理"}</DialogTitle>
          <span className="text-xs text-muted-foreground">{statuses[task.status]}</span>
        </div>
        {props.stopButton(task, true)}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="dc-column">
          {view?.older && <Button className="self-center" size="sm" variant="ghost" loading={loading} onClick={loadEarlier}>加载更早的消息</Button>}
          {failed && <p role="alert" className="text-center text-destructive">读取子代理记录失败</p>}
          {!failed && !view?.messages.length && <p role="status" className="text-center text-muted-foreground">
            {!view ? "正在读取…" : running ? "等待子代理开始…" : "没有可显示的过程"}
          </p>}
          <HistoryReader.Provider value={reader}>
            {view?.messages.map(message => <ChatMessage key={message.id} message={message} live continued={false}
              active={running && message === view.messages.at(-1) && message.endedAt === undefined} />)}
          </HistoryReader.Provider>
        </div>
      </div>
      <DialogDescription className="border-t px-4 py-2 text-xs">子代理会话，由本会话的 Agent 调用发起，不能继续对话</DialogDescription>
    </DialogContent>
  </Dialog>
}

export function DeviceBackgroundMenu({ tasks, ref, ...actions }: MenuActions & {
  tasks?: SessionTask[]
  ref: Ref<{ open(): void }>
}) {
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<string>()
  const outputs = useMemo(() => taskOutputs(actions.channel, actions.session), [actions.channel, actions.session])
  const stopButton = useTaskStops(actions, tasks)
  const agent = selected && tasks?.find(task => taskKey(task) === selected)
  useImperativeHandle(ref, () => ({ open: () => setOpen(true) }), [])
  const count = tasks?.filter(task => task.status === "running").length ?? 0
  const title = count ? "子任务，" + count + " 个运行中" : "子任务"
  const [, tick] = useState(0)
  useEffect(() => {
    if (!open || !count) return
    const timer = setInterval(() => tick(n => n + 1), 1000)
    return () => clearInterval(timer)
  }, [open, count])
  return <>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button type="button" variant="ghost" size="sm" className="gap-1.5 text-sm text-muted-foreground data-[running]:text-foreground"
        data-running={count || undefined} aria-label={title} title={title} />}>
        <HugeiconsIcon icon={HierarchySquare02Icon} size={16} aria-hidden="true" />
        <span className="dw-task-label">子任务</span>
        {count > 0 && <span className="dc-background-count" aria-hidden="true">{count}</span>}
      </PopoverTrigger>
      <PopoverContent align="end" className="dc-background-menu" aria-label="子任务">
        {open && (tasks ? (["agent", "process"] as const).map(type => {
          const items = tasks.filter(task => task.type === type).sort((a, b) =>
            Number(b.status === "running") - Number(a.status === "running") || (b.startedAt ?? 0) - (a.startedAt ?? 0))
          return items.length > 0 && <section key={type} aria-label={groups[type]}>
            <h3>{groups[type]}</h3>
            <ul>{items.map(task => <TaskRow key={taskKey(task)} task={task} {...actions} stopButton={stopButton} outputs={outputs}
              onOpenAgent={() => { setOpen(false); setSelected(taskKey(task)) }} />)}</ul>
          </section>
        }) : <p className="p-3 text-sm text-muted-foreground" role="status">正在同步任务详情…</p>)}
      </PopoverContent>
    </Popover>
    {agent && <AgentDialog key={selected} task={agent} {...actions} stopButton={stopButton} onClose={() => setSelected(undefined)} />}
  </>
}
