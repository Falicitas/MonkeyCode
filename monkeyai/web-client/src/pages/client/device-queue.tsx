import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type Ref,
} from "react"
import { useTranslation } from "react-i18next"
import { Clock3, RotateCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowDown01Icon,
  ArrowUpRight01Icon,
  BubbleChatIcon,
  Cancel01Icon,
  DragDropVerticalIcon,
  Edit02Icon,
  Layout01Icon,
  PlayIcon,
} from "@hugeicons/core-free-icons"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import "./device-queue.css"
import type { DeviceChannel } from "@/lib/device-connection"
import type { Preparation } from "@/lib/device-turn"
import { refreshedRead } from "@/lib/device-workspace"
import { readDeviceQueue, nextQueueMessage, queueForChat, hasQueueReceipt, queueAccess, queueEditFields, queueReviewRow, queueRowState, rememberQueuedFollowUps, type QueueEdit, type QueueReview, type ChatArrival } from "./device-queue-row"
import type { UploadedFile } from "@/lib/device-uploads"
import { ChatFileCard, type ChatFileActions } from "./device-chat-files"
import { ComposerQuote } from "./composer-quotes"
import { receiptLabels } from "./queue-recovery"
import { scheduleQueueSends } from "./schedule-queue-send"
import type { MessageQuote } from "@/lib/device-message-quotes"

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object"
type Queue = ReturnType<typeof readDeviceQueue>
export type QueueDispatch = {
  channel: DeviceChannel
  session: string
  submitting: boolean
  submittingId?: string
  hasMessages: boolean
  needsReview: boolean
  waiting: string[]
  drained: string[]
  preparing: boolean
  inputStage?: Queue["inputStage"]
  canSendNext: boolean
  canSaveEdit: boolean
  canCancelEdit: boolean
  editingBusy: boolean
  editLocked: boolean
  previews: Queue["previews"]
  preparation?: Preparation
}
export type { QueueEdit } from "./device-queue-row"
export type QueueActions = { next(): void; save(): void; cancel(): void }
const reason = (e: unknown) =>
  e instanceof Error ? e.message : "设备未确认队列操作。"
const method = "_monkeyai/session/queue"

export function DeviceQueue({
  channel,
  session,
  review,
  blocked,
  running,
  followUpRunning,
  arrivals,
  fileActions,
  onViewSource,
  onDispatch,
  onRead,
  edit,
  onEdit,
  ref,
}: {
  channel: DeviceChannel
  session: string
  review?: QueueReview
  blocked: boolean
  running: boolean
  followUpRunning?: boolean
  arrivals: readonly ChatArrival[]
  fileActions?: ChatFileActions
  onViewSource: (quote: MessageQuote) => void
  onDispatch: (value: QueueDispatch | undefined) => void
  onRead?: () => void
  edit?: QueueEdit
  onEdit: (edit?: QueueEdit) => void
  ref: Ref<QueueActions>
}) {
  const { t, i18n } = useTranslation("schedule")
  const [snapshot, setSnapshot] = useState<{ channel: DeviceChannel; session: string; value: Queue; checked: string[] }>()
  const scoped = snapshot?.channel === channel && snapshot.session === session ? snapshot : undefined
  const view = useMemo(() => scoped && queueForChat(scoped.value, arrivals, scoped.checked), [scoped, arrivals])
  const queue = view?.queue
  const acknowledged = useRef<string[]>([])
  useLayoutEffect(() => {
    acknowledged.current = arrivals.filter(a => a.receiptSeq !== undefined).map(a => a.id)
  }, [arrivals])
  const [collapsed, setCollapsed] = useState(false)
  const [readError, setReadError] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const reviewTarget = useRef<HTMLLIElement>(null)
  const reviewing = review?.channel === channel && review.session === session && queue ? queueReviewRow(queue, review) : undefined
  useLayoutEffect(() => {
    if (!review || review.channel !== channel || review.session !== session || refreshing || busy || (!queue && !readError)) return
    if (!reviewing || readError) { review.done(); return }
    if (collapsed) { setCollapsed(false); return }
    // 浮层关闭后的焦点归还先完成，随后只聚焦这条消息，不触发重发按钮。
    const frame = requestAnimationFrame(() => {
      reviewTarget.current?.focus({ preventScroll: true })
      reviewTarget.current?.scrollIntoView({ block: "nearest" })
      review.done()
    })
    return () => cancelAnimationFrame(frame)
  }, [review, channel, session, refreshing, busy, queue, readError, reviewing, collapsed])
  const lease = useRef<QueueEdit | undefined>(undefined)
  const handled = useRef(new Set<string>())
  const generation = useRef(0),
    lock = useRef(false),
    version = useRef(0)
  const reload = useRef<() => void>(() => {})
  const [revision, redraw] = useReducer(n => n + 1, 0)
  const immediate = useMemo(() => scheduleQueueSends(channel, session, redraw, id => {
    handled.current.add(id)
    if (!lock.current) reload.current()
  }), [channel, session])
  const canDispatch = useRef(false)
  const queueRevision = useRef(-1)
  useLayoutEffect(() => {
    canDispatch.current = !running && !followUpRunning && !blocked && !edit
  }, [running, followUpRunning, blocked, edit])
  useLayoutEffect(() => {
    handled.current.clear()
    queueRevision.current = -1
    immediate.restore()
    const sync = (event: StorageEvent) => {
      if (event.key === null || event.key === immediate.key) immediate.restore()
    }
    window.addEventListener("storage", sync)
    return () => {
      immediate.stop()
      window.removeEventListener("storage", sync)
    }
  }, [immediate])
  useEffect(() => {
    const pending = immediate.entries.filter(e => !e.busy && !e.failedCheck && immediate.matches(e) &&
      (e.state === "accepted" || e.state === "running"))
    if (!pending.length || immediate.storageError || !channel.scheduleSendNow) return
    const check = () => {
      if (!document.hidden) for (const entry of pending) void immediate.check(entry)
    }
    const timer = window.setTimeout(check, 2000)
    document.addEventListener("visibilitychange", check)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener("visibilitychange", check)
    }
  }, [channel, immediate, revision])
  useEffect(() => {
    generation.current++
    const controller = new AbortController()
    setReadError("")
    let latestSeq = -1
    let accepted = 0
    function accept(raw: unknown, checked?: string[]) {
      const seq = object(raw) && typeof raw.eventSeq === "number" ? raw.eventSeq : undefined
      if (seq !== undefined && seq < latestSeq) return
      const value = readDeviceQueue(raw, session)
      rememberQueuedFollowUps(channel, session, value)
      accepted++
      setReadError("")
      if (seq !== undefined) latestSeq = seq
      queueRevision.current = Math.max(queueRevision.current, latestSeq)
      for (const id of handled.current) {
        if (!value.messages.some(m => m.id === id)) handled.current.delete(id)
      }
      setSnapshot(prior => ({ channel, session, value, checked: checked ?? (prior?.channel === channel && prior.session === session ? prior.checked : []) }))
      setRefreshing(false)
      setBusy(false)
    }
    const reader = refreshedRead(
      async () => {
        const rev = version.current, prior = accepted, checked = acknowledged.current
        try {
          return { rev, checked, value: await channel.queue(session, controller.signal) }
        } catch (e) {
          if (rev !== version.current || accepted !== prior || lock.current) return
          throw e
        }
      },
      result => {
        if (result && result.rev === version.current && !lock.current) accept(result.value, result.checked)
      },
      (e) => {
        setRefreshing(false)
        setBusy(false)
        setReadError(reason(e))
      }
    )
    reload.current = reader.schedule
    const off = channel.listen((m, id, params) => {
      if (m !== "_monkeyai/session/state" || id !== session) return
      if ((params.queue || params.queueChanged === true) && Number.isSafeInteger(params.eventSeq))
        queueRevision.current = Math.max(queueRevision.current, params.eventSeq as number)
      if (params.queue && Number.isSafeInteger(params.eventSeq) && !lock.current) {
        try { accept(params); return } catch { /* 不完整的队列通知按修订重新读取。 */ }
      }
      if (params.queue || params.queueChanged === true) reader.schedule()
    })
    void reader.run()
    return () => {
      generation.current++
      lock.current = false
      off()
      reader.stop()
      controller.abort()
      onDispatch(undefined)
      if (lease.current) {
        const { id, editId } = lease.current
        lease.current = undefined
        onEdit(undefined)
        void channel
          .request(method, {
            sessionId: session,
            action: "endEdit",
            id,
            editId,
          })
          .catch(() => {})
      }
    }
  }, [channel, session, onDispatch, onEdit])
  // 仅当手里的快照落后于这次直发回执时补读；不靠定时隐藏队列。
  const toCheck = scoped && arrivals.filter(a => a.receiptSeq !== undefined && !hasQueueReceipt(scoped.value, a, scoped.checked)).map(a => a.id).join(",")
  useEffect(() => {
    if (toCheck) reload.current()
  }, [toCheck])
  const { disabled, canCancelEdit } = queueAccess(channel.canWrite, blocked, busy, refreshing || !!readError, edit, lease.current)
  const next = nextQueueMessage(queue, handled.current, running, followUpRunning)
  const canSendNext = !disabled && !edit && !!next && !immediate.access(next).blockSend
  const fields = edit && queueEditFields(queue?.messages.find(m => m.id === edit.id), edit)
  const canSaveEdit = !disabled && !!fields && !queue?.needsReview &&
    (!edit?.files.length || !!(channel.upload && channel.fileGrant && channel.uploads))
  const editingBusy = busy && !!lease.current
  useLayoutEffect(() => {
    if (scoped || readError) onRead?.()
  }, [scoped, readError, onRead])
  useLayoutEffect(() => {
    onDispatch(queue && view ? {
      waiting: view.waiting, drained: view.drained,
      channel, session, submitting: queue.submitting, submittingId: queue.submittingId, preparing: queue.preparing,
      inputStage: queue.inputStage, previews: queue.previews, canSendNext, canSaveEdit, canCancelEdit, editingBusy, editLocked: disabled,
      hasMessages: !!(queue.messages.length || queue.previews.length), needsReview: queue.needsReview,
      preparation: queue.preparation ? { channel, session, ...queue.preparation } : undefined,
    } : undefined)
  }, [queue, view, channel, session, canSendNext, canSaveEdit, canCancelEdit, editingBusy, disabled, onDispatch])
  async function act(
    action: string,
    fields: Record<string, unknown> = {},
    start?: QueueEdit
  ) {
    if (lock.current || (action === "endEdit" ? !canCancelEdit : disabled)) return
    const row = queue?.messages.find(m => m.id === fields.id)
    if (action === "sendNow") {
      if (!row || queue?.submitting || edit || row.actions === "locked" || row.actions === "hidden" ||
        handled.current.has(row.id) || immediate.access(row).blockSend || queueRowState(row, running, followUpRunning).wait) return
    } else if (row && action !== "endEdit" && immediate.access(row).blockChange) return
    lock.current = true
    const gen = generation.current
    version.current++
    setBusy(true)
    setError("")
    if (start) lease.current = start
    const uploaded: UploadedFile[] = []
    let attempted = false, confirmed = false
    try {
      if (action === "sendNow" && row?.scheduleRun) {
        await immediate.send(row, seq => gen === generation.current && canDispatch.current &&
          (seq === undefined || seq >= queueRevision.current))
        return
      }
      if (action === "update" && edit) {
        for (const entry of edit.files) {
          if (!entry.file || !channel.upload || !channel.fileGrant || !channel.uploads) throw new Error("当前连接不能上传附件。")
          uploaded.push(await channel.upload(session, entry.file, () => {}))
          if (gen !== generation.current || channel.connectionSignal?.aborted) return
        }
      }
      attempted = true
      const reply = await channel.request(method, {
        sessionId: session,
        action,
        ...fields,
        ...(uploaded.length ? { attachments: uploaded } : {}),
        ...(action === "sendNow"
          ? { _meta: { operationId: crypto.randomUUID() } }
          : {}),
      })
      if (!object(reply) || reply.sessionId !== session)
        throw new Error("设备未确认当前会话的队列操作。")
      confirmed = true
      if (gen !== generation.current) return
      if (action === "sendNow" && typeof fields.id === "string")
        handled.current.add(fields.id)
      if (start) onEdit(start)
      if (action === "endEdit" || action === "update") {
        lease.current = undefined
        onEdit(undefined)
      }
    } catch (e) {
      if (gen === generation.current) {
        setError(action === "sendNow" && row?.scheduleRun ? t("checkReplyFailed") :
          reason(e) + (attempted ? " 请核对最新队列。" : " 附件未上传完成，修改已保留。"))
        // 开始编辑的回执可能丢失，保留原令牌供用户释放，不重放写入。
        if (start) onEdit(start)
      }
    } finally {
      // 写回执丢失时不能假设上传未被使用，也不重放 update。
      if (!attempted || confirmed) for (const { uploadId } of uploaded)
        void channel.request("_monkeyai/uploads/cancel", { sessionId: session, uploadId }).catch(() => {})
      if (gen === generation.current) {
        version.current++
        lock.current = false
        setBusy(false)
        setRefreshing(true)
        reload.current()
      }
    }
  }
  useImperativeHandle(ref, () => ({
    next() {
      if (edit || disabled || lock.current) return
      const first = nextQueueMessage(queue, handled.current, running, followUpRunning)
      if (first) void act("sendNow", { id: first.id })
    },
    save() {
      if (canSaveEdit && fields) void act("update", fields)
    },
    cancel() {
      if (edit) void act("endEdit", { id: edit.id, editId: edit.editId })
    },
  }))
  if (!readError && !error && !queue?.messages.length && !queue?.needsReview && !immediate.entries.length)
    return null
  const needsReview = queue?.needsReview
  return (
    <section aria-label={t("queue.title")} className="dq-messages">
      <QueueSendRecovery immediate={immediate} queue={queue} />
      {!!queue?.messages.length && (
        <div className="dq-header">
          <button
            type="button"
            className="dq-title"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((v) => !v)}
          >
            {t("queue.title")}<span className="dq-count">{queue.messages.length.toLocaleString(i18n.language)}</span>
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              size={11}
              className={collapsed ? "-rotate-90" : undefined}
              aria-hidden="true"
            />
          </button>
          {queue?.paused && (
            <>
              <span className="dq-state" role="status">
                {t("paused")}
              </span>
              <Button
                size="xs"
                variant="ghost"
                type="button"
                className="dq-resume"
                disabled={disabled || !!edit || needsReview}
                onClick={() => void act("resume")}
              >
                <HugeiconsIcon
                  icon={PlayIcon}
                  size={12}
                  className="size-3"
                  aria-hidden="true"
                />
                {t("queue.resume")}
              </Button>
            </>
          )}
        </div>
      )}
      {(readError || error) && (
        <div role="alert" className="dq-warning">
          {readError || error}{" "}
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            type="button"
            onClick={() => {
              setError("")
              setRefreshing(true)
              reload.current()
            }}
          >
            {t("refresh")}
          </Button>
        </div>
      )}
      {needsReview && (
        <p role="status" className="dq-warning">
          {t("pendingReceipt")} · {t("steer:unconfirmed")}
        </p>
      )}
      {!collapsed && !!queue?.messages.length && (
        <ol className="dq-list">
          {queue?.messages.map((m, i) => (
            <QueueRow
              key={m.id}
              reviewTarget={m === reviewing ? reviewTarget : undefined}
              queue={queue}
              i={i}
              running={running}
              followUpRunning={followUpRunning}
              fileActions={fileActions}
              session={session}
              onViewSource={onViewSource}
              disabled={disabled || !!edit}
              access={immediate.access(m)}
              handled={handled.current.has(m.id)}
              act={act}
            />
          ))}
        </ol>
      )}
    </section>
  )
}

type Immediate = ReturnType<typeof scheduleQueueSends>

function QueueSendRecovery({ immediate, queue }: { immediate: Immediate; queue?: Queue }) {
  const { t } = useTranslation("schedule")
  if (immediate.storageError && (immediate.entries.length || queue?.messages.some(m => m.scheduleRun))) return (
    <div role="alert" className="dq-warning">
      {t("checkReplyFailed")}
      <Button size="xs" variant="ghost" type="button" onClick={immediate.restore}>{t("refresh")}</Button>
    </div>
  )
  if (!immediate.entries.length) return null
  return <div className="max-h-32 overflow-y-auto px-3">
    {immediate.entries.map(entry => {
      const match = immediate.matches(entry)
      const row = match && queue?.messages.find(m => m.id === entry.id && m.scheduleRun?.plan === entry.ref.plan && m.scheduleRun.run === entry.ref.run)
      const terminal = entry.state === "completed" || entry.state === "failed"
      const label = !immediate.supported ? "unsupported" : entry.failedCheck ? "checkReplyFailed" :
        !match ? entry.busy ? "loading" : "receiptOtherDevice" : receiptLabels[entry.state]
      return <div key={entry.operation} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-1 [overflow-wrap:anywhere]">
        {row && row.text && <span className="max-w-40 truncate" dir="auto">{row.text}</span>}
        <span role="status">{t("queue.send")} · {t(label)}</span>
        {immediate.supported && !terminal && (match || entry.failedCheck) && <Button variant="link" size="xs" type="button" disabled={entry.busy}
          className="h-auto min-h-6 max-w-full whitespace-normal" onClick={() => void immediate.check(entry)}>
          {entry.busy ? <Spinner small /> : null}{t("checkToggle")}
        </Button>}
        {immediate.canForget(entry) && <Button variant="ghost" size="xs" type="button" className="h-auto min-h-6 max-w-full whitespace-normal"
          onClick={() => immediate.forget(entry)}>{t("forgetReceipt")}</Button>}
      </div>
    })}
  </div>
}

export function QueueMessageParts({
  parts,
  session,
  fileActions,
  onViewSource,
}: {
  parts: Queue["messages"][number]["parts"]
  session: string
  fileActions?: ChatFileActions
  onViewSource: (quote: MessageQuote) => void
}) {
  if (!parts.length) return null
  return (
        <div className="dq-files" role="group" aria-label="附件与引用">
          {parts.map((p, index) => {
            if (p.kind === "file")
              return (
                <ChatFileCard
                  key={"file:" + p.file.id + index}
                  file={p.file}
                  actions={fileActions}
                  userAttachment
                />
              )
            if (p.kind === "quote" && p.source) {
              const source = p.source
              return (
                <ComposerQuote
                  key={"quote:" + source.messageId + index}
                  quote={source}
                  excerpt={p.excerpt}
                  onViewSource={
                    source.sessionId === session
                      ? () => onViewSource(source)
                      : undefined
                  }
                />
              )
            }
            return (
              <span key={p.kind + index} className="dq-quote" title={p.title}>
                <span className="dq-quote-icon">
                  <HugeiconsIcon
                    icon={p.kind === "canvas" ? Layout01Icon : BubbleChatIcon}
                    size={16}
                    aria-hidden="true"
                  />
                </span>
                <span className="dq-quote-title">{p.title}</span>
              </span>
            )
          })}
        </div>
  )
}

function QueueRow({
  queue,
  reviewTarget,
  i,
  running,
  followUpRunning,
  fileActions,
  session,
  onViewSource,
  disabled,
  access,
  handled,
  act,
}: {
  queue: Queue
  reviewTarget?: Ref<HTMLLIElement>
  i: number
  running: boolean
  followUpRunning?: boolean
  fileActions?: ChatFileActions
  session: string
  onViewSource: (quote: MessageQuote) => void
  disabled: boolean
  access: ReturnType<Immediate["access"]>
  handled: boolean
  act: (
    action: string,
    fields: Record<string, unknown>,
    start?: QueueEdit
  ) => Promise<void>
}) {
  const { t } = useTranslation("schedule")
  const m = queue.messages[i]
  const { status, wait, retry, send } = queueRowState(m, running, followUpRunning)
  const actions = m.actions
  const movable = !disabled && !access.blockChange && actions === "ready"
  const move = (down: boolean) => {
    if (!movable || (down ? i === queue.messages.length - 1 : i === 0)) return
    void act("move", {
      id: m.id,
      beforeId: down
        ? (queue.messages[i + 2]?.id ?? null)
        : queue.messages[i - 1].id,
    })
  }
  const state = [m.scheduleRun && t("runFollowUp"), status && t(status)].filter(Boolean).join(" · ")
  const sendLabel = t(access.unsupported ? "unsupported" : access.retry && !wait ? "queue.resend" : send)
  return (
    <li
      ref={reviewTarget}
      className="dq-item"
      tabIndex={0}
      onDragOver={(e) => {
        if (
          !disabled &&
          e.dataTransfer.types.includes("application/x-dw-queue")
        )
          e.preventDefault()
      }}
      onDrop={(e) => {
        const id = e.dataTransfer.getData("application/x-dw-queue")
        const source = queue.messages.find((item) => item.id === id)
        if (disabled || !source || source.actions !== "ready" || id === m.id)
          return
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        const beforeId =
          e.clientY < rect.top + rect.height / 2
            ? m.id
            : (queue.messages[i + 1]?.id ?? null)
        if (beforeId !== id) void act("move", { id, beforeId })
      }}
    >
      <DropdownMenu>
        <DropdownMenuTrigger
          className="dq-grip"
          aria-label={t("queue.move")}
          title={t("queue.move") + " · Alt + ↑ / ↓"}
          disabled={!movable || queue.messages.length < 2}
          draggable={movable && queue.messages.length > 1}
          onDragStart={(e) => {
            e.dataTransfer.setData("application/x-dw-queue", m.id)
            e.dataTransfer.effectAllowed = "move"
          }}
          onKeyDown={(e) => {
            if (e.altKey && ["ArrowDown", "ArrowUp"].includes(e.key)) {
              e.preventDefault()
              move(e.key === "ArrowDown")
            }
          }}
        >
          {m.submitting ? (
            <Spinner small />
          ) : (
            <HugeiconsIcon
              icon={DragDropVerticalIcon}
              size={13}
              aria-hidden="true"
            />
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem disabled={!i} onClick={() => move(false)}>
            {t("queue.up")}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={i === queue.messages.length - 1}
            onClick={() => move(true)}
          >
            {t("queue.down")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="dq-content">
        {m.text && <p className="dq-text" title={m.text}>{m.text}</p>}
        <QueueMessageParts
          parts={m.parts}
          session={session}
          fileActions={fileActions}
          onViewSource={onViewSource}
        />
        <span className={m.submitting || !state ? "sr-only" : "dq-state"} role="status">
          {state}
        </span>
      </div>
      {m.editing && (
        <span className="dq-state" role="status">
          {t("queue.editing")}
        </span>
      )}
      {actions !== "hidden" && (
        <div className="dq-actions">
          {actions === "ready" && (
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              className="dq-secondary-action"
              title={t("edit")}
              aria-label={t("edit")}
              disabled={disabled || access.blockChange || !m.editable}
              onClick={() => {
                const editId = crypto.randomUUID()
                void act(
                  "beginEdit",
                  { id: m.id, editId },
                  { id: m.id, editId, text: m.text, original: m, removed: [], files: [] }
                )
              }}
            >
              <HugeiconsIcon
                icon={Edit02Icon}
                size={13}
                className="size-[13px]"
                aria-hidden="true"
              />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-xs"
            type="button"
            className="dq-secondary-action"
            title={t("queue.remove")}
            aria-label={t("queue.remove")}
            disabled={disabled || access.blockChange || actions === "locked"}
            onClick={() => void act("remove", { id: m.id })}
          >
            <HugeiconsIcon
              icon={Cancel01Icon}
              size={13}
              className="size-[13px]"
              aria-hidden="true"
            />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            type="button"
            className="dq-send-now"
            title={send === "queue.steer" ? t("queue.steerHint") : sendLabel}
            aria-label={sendLabel}
            disabled={disabled || handled || access.blockSend || wait || actions === "locked" || queue.submitting}
            onClick={() => void act("sendNow", { id: m.id })}
          >
            {wait ? <Clock3 aria-hidden="true" /> : retry || access.retry ? <RotateCw aria-hidden="true" /> :
              <HugeiconsIcon icon={ArrowUpRight01Icon} size={14} className="size-3.5 rtl:-scale-x-100" aria-hidden="true" />}
          </Button>
        </div>
      )}
    </li>
  )
}
