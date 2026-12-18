import { useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react"
import { useTranslation } from "react-i18next"
import { ChevronDown, CircleAlert, CircleCheck, Clock, MessageCircleQuestion, Reply, RotateCw, Send, ShieldQuestion, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { DeviceChannel } from "@/lib/device-connection"
import type { ScheduleRunRef } from "@/lib/schedule-chat"
import { recentReplyChats, replyChatNames } from "@/lib/schedule-reply-destination"
import { noticePresentation, type ScheduleResult } from "@/lib/schedule-notices"
import type { resultPreviewQueue } from "@/lib/schedule-result-preview"
import { chatPreviewText } from "@/lib/device-chat-markdown"
import { activityText, workLabel } from "@/lib/device-reply-activity"
import { useReplyClock } from "./device-reply-activity"
import { ChatMarkdownBody } from "./device-chat-message"
import { requestPlanNames, type RequestRow, type scheduleNotifications } from "./schedule-notifications"
import { useScheduleRead } from "./use-schedule-read"
import { ScheduleChevron } from "./schedule-chevron"
import { replyTarget, type ResultReplies, type ReplyIssue } from "./schedule-result-reply"
import { menuEntries, replyFinished, replyNeedsReview, type ReplyActivity, type ReplyProgress, type ReplySlot, type ReplySource, type RunningRow } from "./schedule-reply-progress"

export type ResultMenu = {
  route: string
  items: readonly ScheduleResult[]
  open: ReturnType<typeof scheduleNotifications>["openResult"]
  preview: ReturnType<typeof resultPreviewQueue>
  dismiss: (item: ScheduleResult) => void
  channel: DeviceChannel
  replies: ResultReplies
  progress: ReplyProgress
  activities: readonly ReplyActivity[]
  requests: readonly RequestRow[]
  openRequest: (alert: RequestRow["alert"]) => boolean
  running: readonly RunningRow[]
  openRunning: (turn: RunningRow["running"]) => boolean
  sessions: Parameters<typeof recentReplyChats>[0]
  openChat: (id: string, ref?: ScheduleRunRef) => void
  reviewQueue: (row: ReplyActivity) => void
  onVisible: (visible: boolean) => void
  submit: (item: ReplySource, text: string, signal: AbortSignal, destination?: string) => Promise<ReplyIssue | undefined>
}

function ResultPreview({ row, read, expanded, toggle, subject }: {
  row: ScheduleResult | ReplyActivity
  read: ResultMenu["preview"]
  expanded: boolean
  toggle: () => void
  subject: string
}) {
  const { t } = useTranslation("schedule")
  const id = useId()
  const box = useRef<HTMLDivElement>(null), summary = useRef<HTMLSpanElement>(null)
  const [reply, setReply] = useState<{ owner: ReplySource; markdown: string | null }>()
  const markdown = reply?.owner === row ? reply.markdown : undefined
  const [clipped, setClipped] = useState(false)
  const text = useMemo(() => markdown && chatPreviewText(markdown), [markdown])
  useLayoutEffect(() => {
    const el = box.current
    if (!el || markdown !== undefined) return
    let cancel: (() => void) | undefined
    let active = true
    const observer = new IntersectionObserver(entries => {
      if (!active) return
      if (entries.at(-1)?.isIntersecting) {
        cancel ??= read(row, value => setReply({ owner: row, markdown: value }))
      } else {
        cancel?.()
        cancel = undefined
      }
    }, { root: el.closest("ul") })
    observer.observe(el)
    return () => { active = false; observer.disconnect(); cancel?.() }
  }, [row, read, markdown])
  useLayoutEffect(() => {
    const el = summary.current
    if (!el) return
    const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1)
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    measure()
    return () => observer.disconnect()
  }, [text])
  if (markdown === "" || text === "") return null
  const action = t(expanded ? "collapseResult" : "expandResult")
  return <div ref={box} className="col-span-full min-w-0 px-2 pb-1 ps-8">
    {markdown === undefined ? <div className="flex h-8 items-center" aria-busy="true"><Spinner small /><span className="sr-only">{t("loading")}</span></div>
      : markdown === null ? <Button type="button" size="sm" variant="ghost" aria-label={t("retryResultPreview") + subject}
        className="h-auto min-h-8 max-w-full whitespace-normal text-start text-xs text-muted-foreground" onClick={event => {
          event.currentTarget.closest("li")?.querySelector<HTMLButtonElement>("button[data-open-result]")?.focus({ preventScroll: true })
          setReply(undefined)
        }}>
        <RotateCw aria-hidden="true" />{t("retryResultPreview")}
      </Button> : <>
        <div className="flex min-w-0 items-center gap-1">
          <span ref={summary} dir="auto" className="line-clamp-2 min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{text}</span>
          {(clipped || expanded || text !== markdown) && <Button type="button" size="icon-sm" variant="ghost"
            aria-label={action + subject} title={action} aria-expanded={expanded} aria-controls={id} onClick={toggle}>
            <ChevronDown aria-hidden="true" className={expanded ? "rotate-180" : undefined} />
          </Button>}
        </div>
        <div id={id} hidden={!expanded} tabIndex={expanded ? 0 : undefined} role="region" aria-label={t("resultReply") + subject}
          className="mt-1 min-w-0 rounded-md bg-muted/50 p-2 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&_.dc-markdown]:!text-sm">
          {expanded && <ChatMarkdownBody text={markdown} />}
        </div>
      </>}
  </div>
}

function ResultReply({ results, row, subject, id, pinned, close, open, cancelJump }: {
  results: ResultMenu
  row: ReplySource
  subject: string
  id: string
  pinned?: string
  close: (operation?: string, followUp?: boolean) => void
  open: (session?: string, request?: RequestRow["alert"]) => void
  cancelJump: () => void
}) {
  const { t, i18n } = useTranslation("schedule")
  const { replies, channel } = results
  const input = useRef<HTMLTextAreaElement>(null)
  const composing = useRef(false)
  const pending = useRef<AbortController>(undefined)
  const [issue, setIssue] = useState<ReplyIssue>()
  const [, redraw] = useState(0)
  const [destination, setDestination] = useState(() => replies.initialDestination(channel, row, pinned))
  const source = replyTarget(channel, row)!
  const draft = replies.read(channel, row, destination)!
  const createdSession = replies.createdSession(channel)
  const selected = destination === "" && createdSession ? createdSession : destination
  useLayoutEffect(() => {
    if (destination === "" && createdSession) setDestination(createdSession)
  }, [destination, createdSession])
  useLayoutEffect(() => replies.onQueued((key, operation) => {
    if (key !== draft.key) return
    const sameChat = !source.ref && source.session === draft.session
    close(draft.ref || sameChat ? operation : undefined, !!draft.ref)
  }), [replies, draft.key, draft.ref, draft.session, source.session, source.ref, close])
  const recent = useMemo(() => replyChatNames(recentReplyChats(results.sessions, selected ?? source.session), i18n.language),
    [results.sessions, selected, source.session, i18n.language])
  const options = new Map<string, string>()
  if (source.ref) options.set("run", t("runFollowUp") + " · " + ("notice" in row ? row.notice.name : row.name || source.session))
  if (channel.quickChatCreation && !createdSession) options.set("new", t("replyNewChat"))
  if (createdSession) options.set("chat:" + createdSession, t("replyChat", { name: createdSession }))
  for (const [id, name] of recent) options.set("chat:" + id, t("replyChat", { name }))
  const value = selected === undefined ? "run" : selected === "" ? "new" : "chat:" + selected
  const target = options.get(value)
  const busy = !!replies.sending || draft.checking
  const deleted = !!draft.session && channel.interactions.deleted(draft.session)
  const request = draft.session && (channel.interactions.pendingKind(draft.session) ||
    ("phase" in row && row.session === draft.session && row.phase === "handleRequest"))
  const alert = request ? results.requests.find(item => item.alert.session === draft.session)?.alert : undefined
  const review = !draft.pending && "phase" in row && row.session === draft.session && replyNeedsReview(row.phase)
  const action = request || issue === "handleRequest" ? "handleRequest" : review || (issue === "reviewChat" && draft.session) ? "reviewChat" : undefined
  const feedback = draft.blocked || (deleted && "session_unavailable") || (!action && (issue || (draft.created ? "replyCreated" : draft.state === "failed" ? "receiptFailed" : draft.pending &&
    (draft.state === "not_found" ? "receiptMissing" : !draft.session ? "replyCreatePending" :
      draft.state === "accepted" || draft.state === "running" ? "receiptAccepted" : "pendingReceipt"))))
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true })
    input.current?.closest("form")?.scrollIntoView({ block: "nearest" })
    return () => pending.current?.abort()
  }, [])
  async function submit() {
    if (pending.current || busy || deleted || action || composing.current || draft.pending || !draft.text.trim()) return
    cancelJump()
    const controller = new AbortController()
    pending.current = controller
    setIssue(undefined)
    try {
      const outcome = await results.submit(row, draft.text, controller.signal, destination)
      if (!controller.signal.aborted) setIssue(outcome)
    } finally { pending.current = undefined }
  }
  return <form id={id} aria-busy={busy} className="col-span-full grid min-w-0 gap-1.5 p-1" onSubmit={event => {
    event.preventDefault()
    void submit()
  }} onKeyDown={event => {
    if (event.key !== "Escape" || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return
    event.stopPropagation()
    if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    event.preventDefault()
    close()
  }}>
    <Select value={value} disabled={busy} onValueChange={next => {
      if (!next || !options.has(next) || next === value || composing.current) return
      cancelJump()
      setIssue(undefined)
      setDestination(next === "run" ? undefined : next === "new" ? "" : next.slice(5))
    }}>
      <SelectTrigger size="sm" indicator={<ScheduleChevron />} className="w-full min-w-0 max-w-full" aria-label={t("replyDestination") + " · " + target}>
        <SelectValue className="min-w-0"><bdi className="truncate" title={target}>{target}</bdi></SelectValue>
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false} finalFocus={input} className="max-h-[min(16rem,var(--available-height))] max-w-[calc(100vw-2rem)]">
        {[...options].map(([id, label]) => <SelectItem key={id} value={id} className="[&>span]:min-w-0">
          <bdi className="line-clamp-2 [overflow-wrap:anywhere]" title={label}>{label}</bdi>
        </SelectItem>)}
      </SelectContent>
    </Select>
    <Textarea ref={input} dir="auto" aria-label={draft.ref ? t("replyAction") + subject : target}
      className="max-h-36 min-h-20 resize-none overflow-y-auto" value={draft.text} readOnly={busy || draft.pending}
      onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
      onChange={event => {
        replies.edit(draft.key, event.target.value)
        setIssue(undefined)
        redraw(n => n + 1)
      }} onKeyDown={event => {
        if (event.key !== "Enter" || event.shiftKey || composing.current || event.nativeEvent.isComposing ||
          event.nativeEvent.keyCode === 229 || matchMedia("(pointer: coarse)").matches) return
        event.preventDefault()
        void submit()
      }} />
    {feedback && <span role="status" className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{t(feedback)}</span>}
    <div className="flex flex-wrap items-center justify-end gap-1">
      <Button type="button" size="sm" variant="ghost" onClick={() => close()}>{t("closeReply")}</Button>
      {draft.blocked || deleted ? null : action ? <Button type="button" size="sm" variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal"
        disabled={busy} onClick={() => open(action === "handleRequest" || !draft.ref ? draft.session : undefined, alert)}>{t(action)}</Button>
        : draft.pending ? <Button type="button" size="sm" variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal" disabled={busy || !draft.id} onClick={() => {
          setIssue(undefined)
          void replies.check(channel, draft.key, draft.session, draft.id!).catch(() => setIssue("checkReplyFailed"))
        }}>{busy ? <Spinner small /> : <RotateCw aria-hidden="true" />}{t(draft.session ? "checkToggle" : "checkCreate")}</Button>
        : <Button type="submit" size="sm" disabled={busy || !draft.text.trim()}>
          {busy ? <Spinner small /> : <Send aria-hidden="true" className="rtl:-scale-x-100" />}{t("sendReply")}
        </Button>}
    </div>
  </form>
}

function needsAttention({ phase }: ReplyActivity) {
  return replyNeedsReview(phase) || phase === "status_error" || phase === "handleRequest" || phase === "unknown" || phase === "status_interrupted"
}

function WorkStatus({ row, progress, label }: { row: ReplyActivity; progress: ReplyProgress; label: string }) {
  const marker = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const { session, operation, work, stage, answer } = row
  useLayoutEffect(() => {
    const el = marker.current
    if (!el) return
    let active = true, inside = false
    let unwatch: (() => void) | undefined
    function sync(event?: Event) {
      if (!active) return
      const shown = event?.type !== "blur" && inside && !document.hidden && document.hasFocus()
      setVisible(shown)
      if (shown) unwatch ??= progress.watch(session, operation)
      else { unwatch?.(); unwatch = undefined }
    }
    const observer = new IntersectionObserver(records => {
      inside = !!records.at(-1)?.isIntersecting
      sync()
    }, { root: el.closest("ul") })
    observer.observe(el)
    document.addEventListener("visibilitychange", sync)
    window.addEventListener("blur", sync)
    window.addEventListener("focus", sync)
    return () => {
      active = false
      observer.disconnect()
      unwatch?.()
      document.removeEventListener("visibilitychange", sync)
      window.removeEventListener("blur", sync)
      window.removeEventListener("focus", sync)
    }
  }, [progress, session, operation])
  const { verb, elapsed, stalled } = useReplyClock({ id: answer, stage, busy: !work || work.kind === "tool",
    at: work?.at, startedAt: work?.startedAt }, label, visible)
  return <span ref={marker} className={stalled ? "text-amber-800 dark:text-amber-300" : undefined}>
    <span aria-live="polite">{verb}</span>
    {elapsed && <bdi aria-hidden="true" className="ms-1 tabular-nums">{elapsed}</bdi>}
  </span>
}

function sameReply(owner: ReplySource, row: ReplySource) {
  return owner === row || ("running" in owner && "running" in row && owner.running === row.running) ||
    ("operation" in owner && "operation" in row && owner.operation === row.operation)
}

export function ScheduleResultMenu({ results, compact, disabled, fallback }: {
  results: ResultMenu
  compact: boolean
  disabled: boolean
  fallback: RefObject<HTMLButtonElement | null>
}) {
  const { t, i18n } = useTranslation("schedule")
  const [open, setOpen] = useState(false)
  const [checking, setChecking] = useState<ScheduleResult>()
  const [failed, setFailed] = useState<ScheduleResult>()
  const [expanded, setExpanded] = useState<ReplySource>()
  const [editor, setEditor] = useState<{ row: ReplySource; index: number }>()
  const replying = editor?.row
  const [pinned, setPinned] = useState<string>()
  const [slot, setSlot] = useState<ReplySlot>()
  const replyId = useId()
  const pending = useRef<AbortController>(undefined)
  const list = useRef<HTMLUListElement>(null)
  const focused = useRef<HTMLElement | null>(null)
  const focusedIndex = useRef(0)
  const { items, activities, requests, running, onVisible } = results
  const plans = open ? JSON.stringify([...new Set(requests.flatMap(row => row.plan ? [row.plan] : []))].sort()) : "[]"
  const readNames = useMemo(() => {
    const ids = new Set<string>(JSON.parse(plans))
    return (source: NonNullable<DeviceChannel["schedules"]>, signal: AbortSignal) => requestPlanNames(source, ids, signal)
  }, [plans])
  const { data: names } = useScheduleRead(plans !== "[]" ? results.channel.schedules : undefined, readNames)
  const entries = useMemo(() => {
    // 写追问期间来了审批，保留正在编辑的表单和焦点，不让同一个请求出现两行。
    const editing = replying && "operation" in replying ? results.progress.snapshot().find(row =>
      row.operation === replying.operation) : replying
    return menuEntries(requests, running, items, activities, editing, slot, editor?.index)
  }, [activities, items, requests, running, replying, results.progress, slot, editor?.index])
  const verbs = activityText(i18n.language)
  const sending = !!results.replies.sending
  const label = t(running.length ? "activityCount" : requests.length ? "inboxCount" : "resultCount", { count: entries.length })
  function focusAfterDismiss(index: number) {
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>("button[data-dismiss]")
    const next = buttons?.[index + 1] ?? buttons?.[index - 1]
    next?.focus()
  }
  function cancel() {
    pending.current?.abort()
    pending.current = undefined
    setChecking(undefined)
  }
  function visible(next: boolean) {
    if (!next) { cancel(); setFailed(undefined); setExpanded(undefined); setEditor(undefined); setPinned(undefined); setSlot(undefined) }
    setOpen(next)
  }
  useLayoutEffect(() => () => pending.current?.abort(), [])
  useLayoutEffect(() => {
    if (!open) return
    onVisible(true)
    return () => onVisible(false)
  }, [open, onVisible])
  useLayoutEffect(() => {
    // 查证失效、设备删除或列表挤出时，原按钮可能已从 DOM 消失。只接回丢失的焦点。
    if (!sending && focused.current && !focused.current.isConnected && document.activeElement === document.body) {
      focused.current = null
      const buttons = list.current?.querySelectorAll<HTMLButtonElement>("button[data-open-result]")
      const next = buttons?.[Math.min(focusedIndex.current, buttons.length - 1)] ?? fallback.current
      next?.focus()
    }
    if (!open) return
    if (disabled || !entries.length) {
      visible(false)
    } else if (checking && !items.includes(checking)) cancel()
    if (replying && !entries.some(({ row }) => !("alert" in row) && sameReply(replying, row))) setEditor(undefined)
  }, [items, entries, open, disabled, checking, replying, sending, fallback])
  async function choose(row: ScheduleResult) {
    if (disabled || sending || checking === row) return
    const controller = new AbortController()
    pending.current?.abort()
    pending.current = controller
    setChecking(row)
    setFailed(undefined)
    const status = await results.open(row, controller.signal)
    if (pending.current !== controller) return
    pending.current = undefined
    setChecking(undefined)
    if (status === "opened") visible(false)
    else if (status === "failed") setFailed(row)
  }
  if (!entries.length) return null
  const attention = requests.length || activities.some(needsAttention) || items.some(({ notice }) => noticePresentation(notice)?.tone === "error")
  return <Popover open={open} onOpenChange={visible}>
    <PopoverTrigger render={<Button type="button" size="sm" variant="ghost" title={label} aria-label={label} disabled={disabled}
      onFocus={event => { focused.current = event.currentTarget }}
      className={compact ? "size-8 p-0" : "absolute end-0 top-0 h-8 min-w-8 px-2"} />}>
      <span aria-hidden="true" className={"min-w-4 rounded-full px-1 text-center text-[11px] leading-4 tabular-nums " +
        (attention ? "bg-destructive text-white dark:text-neutral-950" : "bg-primary text-primary-foreground")}>
        {entries.length.toLocaleString(i18n.language)}
      </span>
    </PopoverTrigger>
    <PopoverContent side={compact ? "inline-end" : "bottom"} align={compact ? "start" : "end"}
      initialFocus={type => type === "keyboard"}
      className="max-h-[min(65vh,var(--available-height))] supports-[height:1svh]:max-h-[min(65svh,var(--available-height))]
        w-[min(22rem,calc(100vw-2rem))] gap-1 overflow-hidden rounded-xl p-1.5">
      <PopoverTitle className="shrink-0 px-2 py-1 text-xs text-muted-foreground">{label}</PopoverTitle>
      <ul ref={list} className="min-h-0 divide-y overflow-y-auto overscroll-contain" onFocusCapture={event => {
        if (event.target instanceof HTMLElement) {
          focused.current = event.target
          const li = event.target.closest("li")
          if (li?.parentElement === event.currentTarget) focusedIndex.current = Array.from(event.currentTarget.children).indexOf(li)
        }
      }} onKeyDown={event => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return
        const target = event.target as HTMLButtonElement
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(target.hasAttribute("data-dismiss")
          ? "button[data-dismiss]" : target.hasAttribute("data-reply") ? "button[data-reply]" :
            target.hasAttribute("data-refresh") ? "button[data-refresh]" : "button[data-open-result]"))
        const index = buttons.indexOf(target)
        if (index < 0) return
        event.preventDefault()
        buttons[index + (event.key === "ArrowUp" ? -1 : 1)]?.focus()
      }}>
        {entries.map(({ row, key }, index) => {
          if ("alert" in row) {
            const { scheduled, alert } = row
            const name = (row.plan && names?.get(row.plan)) || row.name
            const Icon = alert.kind === "permission" ? ShieldQuestion : MessageCircleQuestion
            const status = (scheduled ? t("title") + " · " : "") + (alert.kind === "permission" ? verbs.awaitingApproval : verbs.awaitingInput)
            const action = t("handleRequest")
            const subject = " · ⁨" + name + "⁩" + (name !== row.name ? " · ⁨" + row.name + "⁩" : "") + " · " + status
            return <li key={key} className="flex min-w-0 items-center gap-1 py-1">
              <button type="button" data-open-result="" disabled={sending} aria-label={action + subject}
                className="flex min-w-0 flex-1 items-start gap-2 rounded-md p-2 text-start hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => { if (results.openRequest(alert)) visible(false) }}>
                <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-800 dark:text-amber-300" />
                <span className="grid min-w-0 flex-1 gap-0.5 [overflow-wrap:anywhere]">
                  <bdi className="line-clamp-2 font-medium" title={name}>{name}</bdi>
                  {name !== row.name && <bdi className="truncate text-xs text-muted-foreground" title={row.name}>{row.name}</bdi>}
                  <span role="status" className="text-xs text-amber-800 dark:text-amber-300">{status}</span>
                </span>
                <span className="max-w-[32%] self-center text-xs text-primary [overflow-wrap:anywhere]">{action}</span>
              </button>
              <Button type="button" variant="ghost" size="icon-sm" data-dismiss="" disabled={sending} aria-label={t("dismissResult") + subject}
                title={t("dismissResult")} onClick={() => {
                  focusAfterDismiss(index)
                  results.progress.dismissRequest(alert)
                }}>
                <X aria-hidden="true" />
              </Button>
            </li>
          }
          const activity = "phase" in row ? row : undefined
          const live = "running" in row ? row : undefined
          const notice = "notice" in row ? row.notice : undefined
          const display = notice && noticePresentation(notice)
          const name = live ? live.name : activity ? activity.name || results.sessions.find(s => s.id === activity.session)?.title || activity.session : notice!.name
          const error = activity ? needsAttention(activity) : display?.tone === "error"
          const alert = live ? requests.find(item => item.turn === live.running)?.alert : activity?.phase === "handleRequest"
            ? requests.find(item => item.alert.session === activity.session)?.alert : undefined
          const waiting = !!alert || activity?.phase === "handleRequest"
          const review = activity && replyNeedsReview(activity.phase)
          const running = (live && !waiting) || activity?.phase === "status_running" || activity?.phase === "starting"
          const kind = live ? live.scheduled && t("title") : activity && t(activity.ref ? "runFollowUp" : "chatMessage")
          const verb = live ? !alert ? t("status_running") : alert.kind === "permission" ? verbs.awaitingApproval : verbs.awaitingInput
            : !activity ? t(display!.title) : activity.stage ? verbs.stage[activity.stage]
            : activity.awaiting === "permission" ? verbs.awaitingApproval : activity.awaiting === "question" ? verbs.awaitingInput
              : activity.work ? workLabel(activity.work, i18n.language) : t(activity.phase)
          const status = kind ? kind + " · " + verb : verb
          const date = "received" in row ? new Date(row.received) : undefined
          const time = date && t("resultReceived", { time: date.toLocaleString(i18n.language, {
            month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
          }) })
          const subject = " · ⁨" + name + "⁩ · " + status + (time ? " · " + time : "")
          const action = t(waiting ? "handleRequest" : review ? "reviewChat" : activity || live ? "view" : failed === row ? "retry" : "open")
          const Icon = alert ? alert.kind === "permission" ? ShieldQuestion : MessageCircleQuestion : error ? CircleAlert : activity && activity.phase !== "status_success" ? Clock : CircleCheck
          const selected = !!replying && sameReply(replying, row)
          const canReply = ((!waiting && !review) || selected) && !!replyTarget(results.channel, row)
          const editing = open && canReply && selected
          const toggleReply = t(editing ? "closeReply" : live ? "replyToChat" : activity ? "replyAgain" : "replyAction")
          const preview = activity ? activity.phase === "status_success" : !error && !!notice?.plan
          function openChat(session?: string, request?: RequestRow["alert"]) {
            if (request) {
              if (results.openRequest(request)) visible(false)
              return
            }
            if (live && !session) { if (results.openRunning(live.running)) visible(false); return }
            if (waiting && activity && session === activity.session && !results.progress.snapshot().includes(activity)) return
            if (review && activity && (!session || session === activity.session)) { visible(false); results.reviewQueue(activity) }
            else if (session) { visible(false); results.openChat(session) }
            else if ("notice" in row) void choose(row)
            else if (activity) { visible(false); results.openChat(activity.session, editing && !waiting ? activity.ref : undefined) }
          }
          return <li key={key} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1 py-1">
            <button type="button" data-open-result="" disabled={sending} aria-busy={checking === row} aria-label={action + subject}
              className="flex min-w-0 flex-1 items-start gap-2 rounded-md p-2 text-start hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => openChat(activity?.session, alert)}>
              {running ? <Spinner small /> : <Icon aria-hidden="true" className={"mt-0.5 size-4 shrink-0 " + (alert ? "text-amber-800 dark:text-amber-300" : error ? "text-destructive" : "text-muted-foreground")} />}
              <span className="grid min-w-0 flex-1 gap-0.5 [overflow-wrap:anywhere]">
                <bdi className="line-clamp-2 font-medium" title={name}>{name}</bdi>
                <span className={"text-xs " + (error ? "text-destructive" : "text-muted-foreground")}>
                  {activity && open && (running || activity.phase === "queued")
                    ? <>{kind} · <WorkStatus row={activity} progress={results.progress} label={verb} /></>
                    : <span role={notice ? undefined : "status"}>{waiting && activity && !activity.awaiting ? kind : status}</span>}
                </span>
                {date && <time className="text-xs text-muted-foreground" dateTime={date.toISOString()}>{time}</time>}
                {failed === row && <span role="alert" className="text-xs text-destructive">{t("runReadFailed")}</span>}
              </span>
              {checking === row ? <Spinner /> : <span className="max-w-[32%] self-center text-xs text-primary [overflow-wrap:anywhere]">{action}</span>}
            </button>
            <div className="flex items-center">
              {activity && !waiting && !replyFinished(activity.phase) && <Button type="button" data-refresh="" size="icon-sm" variant="ghost"
                title={t("refresh")} aria-label={t("refresh") + subject} aria-disabled={activity.checking} aria-busy={activity.checking}
                onClick={() => results.progress.refresh(activity)}>
                {activity.checking ? <Spinner small /> : <RotateCw aria-hidden="true" />}
              </Button>}
              {canReply && <Button type="button" variant={editing ? "secondary" : "ghost"} size="icon-sm" data-reply=""
                disabled={sending && !editing} title={toggleReply} aria-label={toggleReply + subject} aria-expanded={editing}
                aria-controls={editing ? replyId : undefined} onClick={() => {
                  cancel()
                  if (editing || activity?.operation !== pinned) setPinned(undefined)
                  setEditor(editing ? undefined : { row, index })
                }}><Reply aria-hidden="true" className="rtl:-scale-x-100" /></Button>}
              <Button type="button" variant="ghost" size="icon-sm" data-dismiss="" disabled={sending} aria-label={t("dismissResult") + subject}
                title={t("dismissResult")} onClick={() => {
                  focusAfterDismiss(index)
                  if (alert) results.progress.dismissRequest(alert)
                  else if ("running" in row) results.progress.dismissRunning(row.running)
                  else if ("phase" in row) results.progress.dismiss(row)
                  else results.dismiss(row)
                }}><X aria-hidden="true" /></Button>
            </div>
            {open && preview && !("running" in row) && <ResultPreview row={row} read={results.preview} subject={subject}
              expanded={expanded === row} toggle={() => setExpanded(expanded === row ? undefined : row)} />}
            {editing && <ResultReply id={replyId} results={results} row={row} subject={subject} pinned={pinned} cancelJump={cancel} open={openChat} close={(operation, followUp) => {
              if (operation) setSlot({ operation, key, index })
              setPinned(followUp ? operation : undefined)
              setEditor(undefined)
              list.current?.querySelector<HTMLButtonElement>("button[data-reply][aria-expanded=true]")?.focus()
            }} />}
          </li>
        })}
      </ul>
    </PopoverContent>
  </Popover>
}
