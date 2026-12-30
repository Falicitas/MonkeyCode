import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  type ReactNode,
  type RefObject,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { useTranslation } from "react-i18next"
import { steerWaitReason } from "@/lib/device-steer"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { HugeiconsIcon } from "@hugeicons/react"
import { Alert02Icon, ArrowDown02Icon } from "@hugeicons/core-free-icons"
import { friendlyError, isModelAuthError } from "@/lib/device-chat-errors"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { DeviceReplyActivity } from "./device-reply-activity"
import type { ComposerTranscript } from "./device-composer"
import { DeviceQuestionCard } from "./device-question-card"
import { DesignQuestionCard } from "./design-question-card"
import { productionHeader } from "@/lib/canvas-production"
import { DesignStyleCard } from "./design-style-card"
import { stylePrompt } from "@/lib/design-style-prompt"
import { canvasActivity, type CanvasActivity } from "@/lib/canvas-activity"
import { DevicePermissionCard } from "./device-permission-card"
import { ChatMessage, PendingGoalMessage, HistoryReader, ScheduleSubjectContext } from "./device-chat-message"
import type { ChatFileActions } from "./device-chat-files"
import { QueueMessageParts, type QueueDispatch } from "./device-queue"
import { chatTimeline, type ChatArrival } from "./device-queue-row"
import type { composerTaskFeed, ComposerTasks } from "@/lib/device-composer-state"
import { atChatBottom, chatBottomAnchor, revealChatHistory } from "./device-chat-scroll"
import { useScheduleJump } from "./use-schedule-jump"
import type { ScheduleJump } from "@/lib/schedule-chat"
import type { ScheduleResult } from "@/lib/schedule-notices"
import { watchResultReading } from "./schedule-notifications"
import { replyFinished, type ReplyActivity, type ReplyProgress } from "./schedule-reply-progress"
import { scheduleSubjectFeed, type ScheduleSubjects } from "@/lib/schedule-tool-trace"
import type { DeviceChannel } from "@/lib/device-connection"
import { failedConnectorAccess } from "@/lib/device-connectors"
import type { GoalReceipt } from "@/lib/device-goal"
import type { MessageQuote } from "@/lib/device-message-quotes"
import {
  readHistory,
  readJoinedHistory,
  type recentTranscripts,
  transcriptFeed,
  dispatchHistoryNotice,
  sessionFieldFeed,
  appendTranscriptChunk,
  hasReplyContent,
  mergeLatest,
  conversationFrame,
  replyActivity,
  revisionReader,
  needsStateDetails,
  type HistoryWindow,
  type OpeningLine,
  type Message,
  type SessionSnapshot,
} from "@/lib/device-workspace"

const noInteractions = () => () => {}
const noArrivals: readonly ChatArrival[] = []

function SteerWait({ reason, reveal }: { reason: ReturnType<typeof steerWaitReason>; reveal?: () => void }) {
  const { t } = useTranslation("steer")
  const detail = reason.key === "waitTool" ? t(reason.key, { tool: reason.tool })
    : reason.key === "waitAgent" ? t(reason.key, { task: reason.task || t("agent") }) : t(reason.key)
  return <footer className="dc-footer dc-submission-status" role="status">
    <div className="dc-steer-wait">
      <Spinner small />
      <span title={detail}>{t("queued")} · {detail}</span>
      {reveal && <Button type="button" variant="link" size="xs" className="h-auto p-0" onClick={reveal}>
        {t(reason.key === "waitApproval" ? "goApproval" : "goQuestion")}
      </Button>}
    </div>
  </footer>
}

export function DeviceConversation({
  designActive,
  emptyHtml,
  onStylePrompt,
  onStyleSaved,
  canvasId,
  onCanvasActivity,
  transcripts,
  tasks,
  fileActions,
  queueDispatch,
  arrivals = noArrivals,
  onSettled,
  uploadDetail,
  onViewSource,
  onViewSchedule,
  jump,
  resultItems,
  replyProgress,
  activities,
  channel,
  session,
  newSession,
  cwd = "",
  onTrust,
  onReady,
  onRead,
  onPatch,
  goalReceipt,
  pendingGoal,
  onReuse,
  onResend,
  compacting,
  onQuote,
  onFork,
  transcript: timeline,
  renderComposer,
}: {
  designActive: boolean
  emptyHtml: string[]
  onStylePrompt: (waiting: boolean) => void
  onStyleSaved: () => void
  canvasId?: string
  onCanvasActivity: (activity: CanvasActivity | undefined, running: boolean) => void
  transcripts: ReturnType<typeof recentTranscripts>
  tasks: ReturnType<typeof composerTaskFeed>
  channel?: DeviceChannel
  fileActions?: ChatFileActions
  queueDispatch?: QueueDispatch
  arrivals?: readonly ChatArrival[]
  onSettled?: (ch: DeviceChannel, session: string, ids: readonly string[]) => void
  uploadDetail?: string
  onViewSource: (quote: MessageQuote) => void
  onViewSchedule: (id: string, opener: HTMLButtonElement) => void
  jump?: ScheduleJump
  resultItems?: readonly ScheduleResult[]
  replyProgress?: ReplyProgress
  activities?: readonly ReplyActivity[]
  session: string
  newSession: boolean
  cwd?: string
  onTrust?: () => Promise<void>
  onReady: (
    channel: DeviceChannel,
    session: string,
    snapshot: SessionSnapshot,
    updatedAt: string
  ) => void
  onPatch: (channel: DeviceChannel, session: string, patch: ComposerTasks | Pick<SessionSnapshot, "goal" | "turn">) => void
  goalReceipt?: GoalReceipt
  pendingGoal?: string
  onResend?: (message: Message) => void
  compacting?: boolean
  onQuote?: (quote: MessageQuote) => void
  onFork?: (answer: string) => void
  onRead: (channel: DeviceChannel, session: string, updatedAt: string) => void
  transcript: RefObject<HTMLDivElement | null>
  renderComposer: (context: ComposerTranscript) => ReactNode
  onReuse?: (text: string) => void
}) {
  const [{ messages: received, older, styleTools }, setHistory] = useState<HistoryWindow>({
    messages: [],
    older: null,
  })
  const [synced, setSynced] = useState<DeviceChannel>(),
    [status, setStatus] = useState("")
  const [openingPage, setOpeningPage] = useState<{ channel: DeviceChannel; lines: OpeningLine[] }>()
  const readSignal = useRef<AbortSignal | undefined>(undefined)
  const [watching, setWatching] = useState<DeviceChannel>()
  const [queueChannel, setQueueChannel] = useState<DeviceChannel>()
  const queueRead = !!channel && queueChannel === channel
  const onQueueRead = useCallback(() => setQueueChannel(channel), [channel])
  const [activityExecutionId, setActivityExecutionId] = useState<string>()
  const [sessionError, setSessionError] = useState("")
  const [modelActionHost, setModelActionHost] = useState<HTMLSpanElement | null>(null)
  const [updatedAt, setUpdatedAt] = useState("")
  const [reachedEnd, setReachedEnd] = useState(false)
  const lastScrollInput = useRef(-Infinity)
  const touchStart = useRef(0)
  const lastReported = useRef<{ channel: DeviceChannel; at: string } | undefined>(undefined)
  const [progress, setProgress] = useState<{ channel: DeviceChannel; summary: string; sequence: number }>()
  const [error, setError] = useState(""),
    [olderError, setOlderError] = useState("")
  const { t: scheduleText, i18n } = useTranslation("schedule")
  const inbox = channel?.interactions
  const interaction = useSyncExternalStore(inbox?.subscribe ?? noInteractions, () => channel?.canWrite ? inbox?.current(session) : undefined)
  const reported = useSyncExternalStore(inbox?.subscribe ?? noInteractions, () => inbox?.reported(session))
  useEffect(() => {
    if (!interaction?.error) interaction?.load?.()
  }, [interaction])
  const localPreview = newSession || !!pendingGoal || arrivals.some(a => a.optimistic)
  const preview = useMemo(() => transcripts.get(session), [transcripts, session])
  const lines = openingPage && openingPage.channel === channel && !localPreview && !preview && !synced && !error ? openingPage.lines : undefined
  const historyReader = useMemo(() => channel && synced === channel ? { channel, session } : null, [channel, synced, session])
  const { live, ready: historyReady, syncing, messages, awaiting: interactionKind, card, pendingNotice, pendingJump, queueSource, replyHeight } = conversationFrame({
    channel, synced, watching, queueRead, received, preview, localPreview, error, interaction, reported, language: i18n.language,
  })
  const [resolved, setResolved] = useState<{ channel: DeviceChannel; key: string }>()
  const queue = live && queueDispatch?.channel === channel && queueDispatch?.session === session ? queueDispatch : undefined
  const candidate = designActive && live && !error && channel?.styleWriter && channel.readDesign &&
    channel.design?.supports("design_state") && channel.design.supports("design_style_decision")
    ? stylePrompt({ messages: received, tools: styleTools, selected: emptyHtml, card, awaiting: interactionKind,
        running: status === "running", submitting: !!queue?.submittingId || arrivals.some(a => a.receiptSeq === undefined) }) : undefined
  const stylePending = candidate && !(resolved?.channel === channel && resolved?.key === candidate.key) ? candidate : undefined
  const waitingForStyle = !!stylePending
  useLayoutEffect(() => {
    onStylePrompt(waitingForStyle)
    return () => onStylePrompt(false)
  }, [waitingForStyle, onStylePrompt])
  const awaiting = stylePending ? "question" : interactionKind
  const canvasTurn = useMemo(() => designActive && live && !error && canvasId
    ? canvasActivity(received, activityExecutionId, cwd, canvasId) : undefined,
  [designActive, live, error, received, activityExecutionId, cwd, canvasId])
  useEffect(() => {
    onCanvasActivity(canvasTurn, status === "running")
  }, [canvasTurn, status, onCanvasActivity])
  // 只认实时会话尾部，不使用跳转到旧轮次的可见窗口或本地发送占位。
  const inputs = live ? channel?.followUpInputs : undefined
  const followUpRunning = useSyncExternalStore(inputs?.subscribe ?? noInteractions,
    () => inputs?.active(session, status, activityExecutionId, received) ?? false)
  const ready = historyReady || !!lines
  const [revealed, setRevealed] = useState(localPreview)
  const opening = !!channel && !revealed
  const composerPending = opening || (syncing && !localPreview)
  const connectorRecovery = useMemo(
    () => live && channel?.canWrite && !error && !awaiting && (status === "idle" || status === "error")
      ? failedConnectorAccess(received) : undefined,
    [live, channel, error, awaiting, status, received]
  )
  const reply = useRef<HTMLDivElement>(null)
  const [revision, retry] = useState(0),
    [away, setAway] = useState(false),
    [loadingOlder, setLoadingOlder] = useState(false)
  const fields = useMemo(sessionFieldFeed, [channel, session])
  const [subjectPage, setSubjectPage] = useState<{ owner: typeof fields; subjects: ScheduleSubjects }>()
  const subjects = subjectPage?.owner === fields ? subjectPage.subjects : undefined
  useLayoutEffect(() => {
    if (!channel || goalReceipt?.channel !== channel || goalReceipt.session !== session) return
    const patch = fields.receipt(goalReceipt)
    if (patch) onPatch(channel, session, patch)
  }, [channel, session, goalReceipt, fields, onPatch])
  const history = useMemo(
    () =>
      messages.flatMap((m) => (m.recallText ? [m.recallText] : [])).reverse(),
    [messages]
  )
  const sentinel = useRef<HTMLDivElement>(null)
  const newerSentinel = useRef<HTMLDivElement>(null)
  const column = useRef<HTMLDivElement>(null)
  const refreshHistory = useRef<(() => void) | null>(null)
  const bottom = useMemo(chatBottomAnchor, [session])
  const tailIds = useRef<Set<string> | undefined>(undefined),
    generation = useRef(0),
    busy = useRef(false)
  const anchor = useRef<{ row: HTMLElement; top: number } | null>(null)
  const remember = useCallback(() => {
    const el = timeline.current
    if (!el || bottom.pinned) return
    const top = el.getBoundingClientRect().top
    const row = Array.from(
      el.querySelectorAll<HTMLElement>("[data-message-id]")
    ).find((r) => r.getBoundingClientRect().bottom > top)
    anchor.current = row ? { row, top: row.getBoundingClientRect().top } : null
  }, [timeline, bottom])
  const located = useScheduleJump({ jump, reader: historyReader, ready: live && revealed && !error,
    directId: arrivals.findLast(a => a.optimistic && a.receiptSeq === undefined)?.id,
    messages, older, timeline, bottom, setAway, remember })
  const detached = !!located.view?.detached
  const modelAction = live && channel?.canWrite && !detached && !composerPending && !error && !awaiting &&
    (status === "idle" || status === "error") && <span ref={setModelActionHost} className="inline-flex shrink-0 empty:hidden" />
  const visibleMessages = located.view?.messages ?? messages
  useLayoutEffect(() => {
    if (live) transcripts.remember(session, received, updatedAt)
  }, [live, transcripts, session, received, updatedAt])
  useLayoutEffect(() => {
    const el = reply.current
    if (!el || !live || !queueRead || error) return
    // 只记录整块输入区的实际尺寸，队列、后台任务和权限始终从当前连接读取。
    const observer = new ResizeObserver(() => transcripts.measure(session, el.offsetHeight))
    observer.observe(el)
    return () => observer.disconnect()
  }, [live, queueRead, error, transcripts, session])
  // 老设备有时只在提交中的快照里给出历史编号。保留这个对应关系，队列清空后也不换 React key。
  const [links, setLinks] = useState<ReadonlyMap<string, string>>(() => new Map())
  const { rows: liveRows, landed, links: nextLinks } = useMemo(
    () => chatTimeline(messages, queue?.previews ?? [], arrivals, queue?.waiting ?? [], links),
    [messages, queue?.previews, arrivals, queue?.waiting, links]
  )
  // 定位页不能确认待发送消息、接管队列或复用实时行的预览状态。
  const rows = useMemo(() => {
    if (visibleMessages === messages) return liveRows
    const prefix = detached ? visibleMessages : visibleMessages.slice(0, visibleMessages.length - messages.length)
    const past = chatTimeline(prefix, [], [], [], new Map()).rows
    return detached ? past : [...past, ...liveRows]
  }, [visibleMessages, messages, liveRows, detached])
  useLayoutEffect(() => {
    if (nextLinks !== links) setLinks(nextLinks)
  }, [nextLinks, links])
  const drained = queue?.drained
  useEffect(() => {
    if (!channel || !onSettled || !drained?.length) return
    const ids = drained.filter(id => landed.has(id))
    if (ids.length) onSettled(channel, session, ids)
  }, [channel, session, onSettled, drained, landed])
  const missing = drained?.filter(id => !landed.has(id)).join(",")
  const submittingIds = new Set(arrivals.filter(a => a.optimistic && a.receiptSeq === undefined).map(a => a.id))
  if (queue?.submittingId) submittingIds.add(queue.submittingId)
  const submittingInChat = liveRows.some(({ preview, queueId }) =>
    (preview && !preview.pendingSteer) || (!!queueId && submittingIds.has(queueId)))
  const lastSteer = rows.findLastIndex(row => row.preview?.pendingSteer)
  const revealInteraction = card || stylePending ? () => {
    const selector = card?.kind === "permission" ? '[data-interaction="approval"]' : '[data-interaction="question"]'
    const container = card?.kind === "question" && card.connectorAccess ? reply : timeline
    container.current?.querySelector(selector)?.scrollIntoView({
      block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    })
  } : undefined
  const latestLabel = scheduleText("activity.latest")
  const pendingLabel = !live ? undefined : stylePending ? "选择设计风格" : pendingJump ? scheduleText(pendingJump) : pendingNotice
    ? scheduleText(awaiting === "permission" ? "sidebar.awaitingApproval" : "sidebar.awaitingInput") + " · " + latestLabel : undefined
  const deliveryHosts = useMemo(() => {
    const hosts = new Map<string, string>()
    for (const m of visibleMessages) {
      if (m.turnId && m.role === "assistant" && hasReplyContent(m)) hosts.set(m.turnId, m.id)
    }
    return hosts
  }, [visibleMessages])
  // 直发条目还在提交时，不能把它当作模型已经开始回复。
  const activity = live && !error && !submittingInChat
    ? replyActivity(status, messages.at(-1), i18n.language) : ""
  const inputStage = !activity && !error ? queue?.inputStage : undefined
  useEffect(() => {
    if (!channel) return
    const current = ++generation.current
    const controller = new AbortController()
    readSignal.current = controller.signal
    let subscribed = false
    let execution: string | undefined
    function applyState(state: ReturnType<typeof fields.snapshot>) {
      setStatus(state.status)
      setUpdatedAt(state.updatedAt)
      setSessionError(state.sessionError)
      if (state.status !== "running" || (execution && execution !== state.activityExecutionId)) setProgress(undefined)
      execution = state.activityExecutionId
      setActivityExecutionId(execution)
    }
    const feed = transcriptFeed()
    const titles = scheduleSubjectFeed(
      subjects => setSubjectPage({ owner: fields, subjects }),
      seq => details.schedule(seq, true)
    )
    const details = revisionReader(
      () => channel.stateDetails(session, controller.signal),
      value => {
        titles.update(value.state, value.eventSeq)
        const updated = tasks.notice("_monkeyai/session/state", value)
        if (updated) onPatch(channel, session, updated)
      },
      () => reader.schedule(undefined, true)
    )
    const reader = revisionReader(
      async () => {
        feed.reading()
        fields.reading()
        if (!subscribed) {
          if (channel.canWrite) await channel.interactions.watchSession(session, controller.signal)
          controller.signal.throwIfAborted()
          subscribed = true
          // 先订阅再并行读队列和历史，避免漏掉两份快照之间的更新。
          setWatching(channel)
        }
        return readJoinedHistory(
          channel,
          session,
          tailIds.current,
          controller.signal,
          lines => { if (!controller.signal.aborted) setOpeningPage({ channel, lines }) }
        )
      },
      (page) => {
        remember()
        const later = feed.snapshot(page.eventSeq)
        details.cover(page.eventSeq)
        titles.update(page.sessionFields, page.eventSeq ?? 0)
        for (const message of page.messages) message.parts.forEach(titles.observe)
        setHistory(previous => later.reduce(appendTranscriptChunk, mergeLatest(previous, page)))
        tailIds.current = page.tailIds
        setOpeningPage(undefined)
        if (!busy.current) setLoadingOlder(false)
        setSynced(channel)
        const state = fields.snapshot(page.sessionFields, page.eventSeq ?? -1)
        applyState(state)
        setError("")
        onReady(channel, session, { ...page, ...state, ...tasks.history(page) }, state.updatedAt)
      },
      (e) => { feed.failed(); setError(e instanceof Error ? e.message : "未能读取会话。") }
    )
    const off = channel.listen((method, id, params) => {
      if (id !== session) return
      const updated = tasks.notice(method, params)
      if (updated) onPatch(channel, session, updated)
      if (method === "_monkeyai/session/tool_progress") {
        const { summary, sequence } = params
        if (typeof summary === "string" && summary.trim() && typeof sequence === "number" && Number.isSafeInteger(sequence)) {
          setProgress(prev => prev?.channel === channel && prev.sequence >= sequence ? prev : { channel, summary, sequence })
        }
        return
      }
      if (method === "_monkeyai/session/state") {
        if (params.finish === true) setProgress(undefined)
        titles.update(params.state, params.eventSeq, params.stateDeferred)
      }
      const refresh = dispatchHistoryNotice(method, params, session, feed, c => {
        if (c.type === "tool_call") titles.observe(c.part)
        if (c.type === "message") c.message.parts.forEach(titles.observe)
        setHistory(view => appendTranscriptChunk(view, c))
      }, patch => {
        const state = fields.update(patch)
        if (state) {
          applyState(state)
          // 时间、用量等通知不带任务摘要，沿用当前会话已按版本合并的任务状态。
          onReady(channel, session, { ...state, ...tasks.current, eventSeq: patch.eventSeq as number }, state.updatedAt)
        }
      }, method === "session/update" && !!updated)
      if (refresh) {
        const gap = method === "_monkeyai/session/history_changed" && !params.queueMessageId
        reader.schedule(params.eventSeq, gap)
      } else if (method === "_monkeyai/session/state" && needsStateDetails(params)) {
        details.schedule(params.eventSeq, true)
      }
    })
    refreshHistory.current = reader.schedule
    void reader.run()
    const onVisible = () => {
      if (document.visibilityState === "visible") reader.schedule()
    }
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      refreshHistory.current = null
      document.removeEventListener("visibilitychange", onVisible)
      generation.current = current + 1
      controller.abort()
      busy.current = false
      reader.stop()
      details.stop()
      off()
    }
  }, [channel, session, revision, onReady, onPatch, tasks, fields, remember])
  useEffect(() => {
    if (missing) refreshHistory.current?.()
  }, [missing, channel, session])
  useLayoutEffect(() => {
    const el = timeline.current, saved = anchor.current
    anchor.current = null
    if (el && !bottom.pinned && saved?.row.isConnected) {
      const delta = saved.row.getBoundingClientRect().top - saved.top
      if (Math.abs(delta) > 1) el.scrollTop += delta
    }
  }, [visibleMessages, timeline, bottom])
  useLayoutEffect(() => {
    const el = timeline.current, content = column.current
    if (!el || !content) return
    // 卡片和消息共享同一列。只跟随实际尺寸变化，不为每次投递或回执另滚一次。
    const follow = () => bottom.follow(el)
    const observer = new ResizeObserver(follow)
    observer.observe(content)
    observer.observe(el)
    follow()
    return () => observer.disconnect()
  }, [timeline, bottom])
  useLayoutEffect(() => {
    const el = timeline.current
    if (!el || revealed || !ready) return
    return revealChatHistory(() => bottom.follow(el), () => setRevealed(true))
  }, [timeline, bottom, revealed, ready])
  const earlier = useCallback(async (source: "scroll" | "manual" | "prefill") => {
    if (!live || !channel || !older || busy.current) return
    const current = generation.current
    busy.current = true
    setLoadingOlder(true)
    try {
      const page = await readHistory(channel, session, older, readSignal.current, { smallPage: source === "prefill" })
      if (current !== generation.current) return
      // 短会话也可手动上翻，不强制跳回底部。
      if (source === "manual") bottom.release()
      remember()
      setHistory((prior) =>
        prior.older !== older
          ? prior
          : {
              ...prior,
              messages: [
                ...new Map(
                  [...page.messages, ...prior.messages].map((m) => [m.id, m])
                ).values(),
              ],
              older: page.older === older ? null : page.older,
            }
      )
      setOlderError("")
    } catch (e) {
      if (current === generation.current)
        setOlderError(e instanceof Error ? e.message : "未能读取更早的消息。")
    } finally {
      if (current === generation.current) {
        busy.current = false
        setLoadingOlder(false)
      }
    }
  }, [live, channel, older, remember, session, bottom])
  useEffect(() => {
    const el = timeline.current
    if (!el || !live || opening || !bottom.takeOpeningPrefill(el)) return
    if (older && !jump && !error && !olderError) void earlier("prefill")
  }, [timeline, live, opening, bottom, older, jump, error, olderError, earlier])
  const hasOlder = located.view ? located.older : older
  const readOlder = useCallback((manual = false) => {
    if (located.view) located.page("older")
    else void earlier(manual ? "manual" : "scroll")
  }, [located.view, located.page, earlier])
  useEffect(() => {
    const el = timeline.current,
      target = sentinel.current
    if (!el || !target || !live || (olderError && !located.view) || opening || !away || located.waiting || located.loading || located.failed) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && !bottom.pinned && el.scrollHeight > el.clientHeight)
          readOlder()
      },
      { root: el, rootMargin: "240px 0px 0px" }
    )
    observer.observe(target)
    return () => observer.disconnect()
  }, [readOlder, live, olderError, away, bottom, opening, located.view, located.waiting, located.loading, located.failed])
  useEffect(() => {
    const el = timeline.current, target = newerSentinel.current
    if (!el || !target || !located.newer || located.loading || located.failed || !located.positioned) return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) located.page("newer")
    }, { root: el, rootMargin: "0px 0px 240px" })
    observer.observe(target)
    return () => observer.disconnect()
  }, [timeline, located.page, located.newer, located.loading, located.failed, located.positioned])
  const selectedResult = jump?.run
  useLayoutEffect(() => {
    const results = channel?.schedules?.results
    if (!results || !live || opening || syncing || error || !timeline.current || !session ||
        !resultItems?.some(({ notice }) => notice.session === session && (!selectedResult ||
          (notice.plan === selectedResult.plan && notice.id === selectedResult.id)))) return
    // 旧轮次只在定位成功后消费自身；加载中的聊天和向上翻阅的历史不能消费最新提醒。
    if (jump ? !selectedResult || !located.found : away || detached) return
    return watchResultReading(timeline.current, results, session, selectedResult)
  }, [channel, live, opening, syncing, error, timeline, session, resultItems, jump?.key, selectedResult, located.found, away, detached])
  useLayoutEffect(() => {
    if (!resultItems || !replyProgress || !live || opening || syncing || error || jump || away || detached ||
        !timeline.current || !activities?.some(row => row.session === session && replyFinished(row.phase))) return
    return watchResultReading(timeline.current, { viewed: () => replyProgress.viewed(session, visibleMessages) }, session)
  }, [live, opening, syncing, error, jump, away, detached, session, timeline, resultItems, replyProgress, activities, visibleMessages])
  useEffect(() => {
    if (!live || !channel || error || away || detached || !reachedEnd || !updatedAt || !["idle", "interrupted", "error"].includes(status)) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const dwell = () => {
      clearTimeout(timer)
      if (document.visibilityState !== "visible" || (lastReported.current?.channel === channel && lastReported.current.at === updatedAt)) return
      timer = setTimeout(() => {
        if (!timeline.current || !atChatBottom(timeline.current) || document.visibilityState !== "visible") return
        lastReported.current = { channel, at: updatedAt }
        onRead(channel, session, updatedAt)
      }, 500)
    }
    dwell()
    document.addEventListener("visibilitychange", dwell)
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", dwell) }
  }, [live, channel, error, away, detached, reachedEnd, updatedAt, status, timeline, onRead, session])
  function noteScrollInput(up: boolean) {
    if (up && located.waiting) located.resume()
    if (detached) return
    lastScrollInput.current = performance.now()
    const el = timeline.current
    // 整轮消息不足一屏时不会触发 scroll，仍允许用户明确阅读后确认已读。
    if (el && el.scrollHeight <= el.clientHeight + 1) setReachedEnd(true)
  }
  const conversation = (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {opening && !ready && (
        <div className="dc-opening" role="status"><Spinner />正在读取会话…</div>
      )}
      {(located.loading === "jump" || located.failed === "jump") && <div role="status" className="flex items-center justify-center gap-2 py-1 text-xs text-muted-foreground">
        {located.failed ? <>{scheduleText("failedRead")}<Button variant="outline" size="xs" onClick={located.retry}>{scheduleText("refresh")}</Button></>
          : <><Spinner small />{scheduleText("loading")}</>}
      </div>}
      <div
        ref={timeline}
        role="region"
        aria-label="会话消息"
        aria-busy={opening || syncing}
        inert={opening}
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto"
        style={{
          overflowAnchor: "none",
          scrollbarGutter: "stable both-edges",
        }}
        onClickCapture={(e) => {
          if (
            e.target instanceof Element &&
            e.target.closest("summary,.dc-user-toggle,.dc-trace-trigger")
          ) {
            bottom.release()
            setAway(true)
          }
        }}
        onScroll={(e) => {
          if (detached) return
          const pinned = bottom.onScroll(e.currentTarget)
          if (pinned === undefined) return
          setAway(!pinned)
          if (pinned && performance.now() - lastScrollInput.current <= 400) setReachedEnd(true)
        }}
        onWheel={e => noteScrollInput(e.deltaY < 0 && !e.ctrlKey && !e.defaultPrevented)}
        onTouchStart={e => { touchStart.current = e.touches[0]?.clientY ?? 0 }}
        onTouchMove={e => noteScrollInput(e.touches.length === 1 && e.touches[0].clientY > touchStart.current)}
        onPointerDown={e => noteScrollInput(e.target === e.currentTarget && e.pointerType === "mouse")}
        onKeyDown={e => {
          if (["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "].includes(e.key))
            noteScrollInput(!e.defaultPrevented && ["ArrowUp", "PageUp", "Home"].includes(e.key))
        }}
      >
        <div className="dc-column" ref={column} data-revealed={channel ? revealed : undefined}>
          {hasOlder && (
            <div className="dc-pagination" ref={sentinel}>
              <Button
                size="sm"
                variant="ghost"
                disabled={!live || loadingOlder || !!located.loading || !!located.failed && located.failed !== "older"}
                onClick={() => located.failed === "older" ? located.retry() : readOlder(true)}
              >
                {loadingOlder || located.loading === "older"
                  ? "正在读取…"
                  : olderError || located.failed === "older"
                    ? "重试加载更早的消息"
                    : "加载更早的消息"}
              </Button>
              {!located.view && olderError && <p role="alert">{olderError}</p>}
            </div>
          )}
          {error && (
            <div role="alert" className="text-sm text-destructive">
              {error}{" "}
              <button
                className="underline"
                disabled={!channel}
                onClick={() => retry((n) => n + 1)}
              >
                重试读取
              </button>
            </div>
          )}
          {!rows.length && pendingGoal && <PendingGoalMessage text={pendingGoal} />}
          {!error && !card && !rows.length && !pendingNotice && !pendingGoal && (synced || !channel) && (
            <p className="text-center text-sm text-muted-foreground">
              {synced ? "这条会话还没有可显示的消息。" : "连接后读取会话。"}
            </p>
          )}
          {lines && <p role="status" className="text-center text-xs text-muted-foreground">正在加载完整会话，以下为预览</p>}
          {lines?.map((line, i) => (
            <div key={i} className="dc-message" data-role={line.role}>
              <div className={line.role === "user" ? "dc-user-bubble" : "dc-markdown"} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{line.text}</div>
            </div>
          ))}
          <HistoryReader.Provider value={historyReader}>
          <ScheduleSubjectContext.Provider value={subjects}>
          {!lines && rows.map(({ key, message: m, preview, queueId }, i) => {
            const inSlot = !!queueId && queueId === queue?.submittingId
            const stage = inSlot && inputStage
            const isPending = !!preview || (!m.steer && !!queueId && submittingIds.has(queueId))
            const pendingLabel = uploadDetail && queueId === arrivals.at(-1)?.id ? uploadDetail
              : stage ? scheduleText("activity.stage." + stage)
              : inSlot && queue?.preparing ? "正在准备会话…"
              : queueId && drained?.includes(queueId) ? "正在同步聊天记录…"
              : undefined
            const previousAt = rows[i - 1]?.message.at
            return (
              <Fragment key={key}>
                {m.at !== undefined && (previousAt === undefined || new Date(m.at).toDateString() !== new Date(previousAt).toDateString()) && (
                  <div className="dc-date">{new Date(m.at).toLocaleDateString()}</div>
                )}
                <ChatMessage
                  message={m}
                  modelAction={!sessionError && m.role === "assistant" && i === rows.length - 1 && modelAction}
                  pending={isPending ? { preview: !!preview, footer: preview?.pendingSteer ? (
                    i === lastSteer && <SteerWait reason={steerWaitReason(messages, awaiting, compacting, i18n.language, subjects)} reveal={revealInteraction} />
                  ) : pendingLabel && (
                    <footer className="dc-footer dc-submission-status" role="status">
                      <Spinner small />{pendingLabel}
                    </footer>
                  ) } : undefined}
                  extras={!!m.references?.length && <QueueMessageParts parts={m.references} session={session} onViewSource={onViewSource} />}
                  fileActions={live ? fileActions : undefined}
                  onViewSchedule={live && historyReader ? onViewSchedule : undefined}
                  showDelivery={!!m.turnId && deliveryHosts.get(m.turnId) === m.id}
                  onReuse={live && !syncing ? onReuse : undefined}
                  onResend={live && !error && !awaiting && queue && !queue.submitting && !queue.needsReview && !queue.editLocked ? onResend : undefined}
                  onQuote={live && !syncing ? onQuote : undefined}
                  onFork={live ? onFork : undefined}
                  active={m.role === "assistant" && m.endedAt === undefined && status === "running" && m === messages.at(-1)}
                  continued={!!rows[i + 1]?.message.steer}
                  live={live}
                />
              </Fragment>
            )
          })}
          </ScheduleSubjectContext.Provider>
          </HistoryReader.Provider>
          {located.newer && <div className="dc-pagination" ref={newerSentinel}>
            <Button type="button" size="sm" variant="ghost" disabled={!!located.loading || located.failed === "older"}
              onClick={() => located.failed === "newer" ? located.retry() : located.page("newer")}>
              {scheduleText(located.loading ? "loading" : located.failed ? "refresh" : "loadNewer")}
            </Button>
          </div>}
          {synced && !live && (
            <p role="status" className="dc-footer">
              {channel ? "正在同步会话…" : "连接已断开，显示上次同步的记录。"}
            </p>
          )}
          {!detached && card?.kind === "permission" && (
            <DevicePermissionCard key={card.key} ask={card} cwd={cwd} onTrust={onTrust} />
          )}
          {!detached && !stylePending && card?.kind === "question" && !card.connectorAccess && (channel && card.questions &&
            (canvasId || (designActive && card.questions.some(productionHeader)))
            ? <DesignQuestionCard key={card.key} channel={channel} session={session} canvas={canvasId} ask={card} atBottom={!away}
                refresh={() => refreshHistory.current?.()} />
            : <DeviceQuestionCard key={card.key} ask={card} atBottom={!away} />)}
          {!detached && stylePending && channel && <DesignStyleCard key={stylePending.key} canvasId={canvasId} prompt={stylePending}
            channel={channel} session={session} request={messages.find(message => message.role === "user")?.text ?? ""}
            onResolved={changed => {
              setResolved({ channel, key: stylePending.key })
              if (changed) { onStyleSaved(); refreshHistory.current?.() }
            }} />}
          {!detached && !card && !stylePending && (activity || (inputStage && !submittingInChat) || pendingNotice) && (
            <DeviceReplyActivity key={activityExecutionId} label={activity} last={messages.at(-1)} stage={inputStage} awaiting={awaiting} detail={pendingNotice} />
          )}
          {!detached && sessionError && (
            <Alert variant="destructive" className="mr-12 w-auto">
              <HugeiconsIcon icon={Alert02Icon} size={16} aria-hidden="true" />
              <AlertDescription className="flex flex-wrap items-center gap-2 break-all">
                {friendlyError(sessionError)}
                {isModelAuthError(sessionError) && modelAction}
              </AlertDescription>
            </Alert>
          )}
        </div>
      </div>
      {(away || detached) && (
        <div className="absolute bottom-3.5 left-1/2 z-[5] w-max max-w-[calc(100%-2rem)] -translate-x-1/2">
          <Button
            type="button"
            size={pendingLabel ? "sm" : "icon-lg"}
            variant="ghost"
            aria-label={pendingLabel ?? latestLabel}
            title={pendingLabel ? undefined : latestLabel}
            data-pending-interaction={pendingLabel ? awaiting : undefined}
            className="dc-latest"
            onClick={() => {
              const el = timeline.current
              if (el) {
                if (!located.latest()) {
                  bottom.latest(el)
                  setAway(!atChatBottom(el))
                }
                setReachedEnd(true)
              }
            }}
          >
            <HugeiconsIcon icon={ArrowDown02Icon} size={16} aria-hidden="true" />
            {pendingLabel && <span className="min-w-0 [overflow-wrap:anywhere]">{pendingLabel}</span>}
          </Button>
        </div>
      )}
    </div>
  )
  return (
    <>
      {conversation}
      <div
        ref={reply}
        className="dw-reply"
        data-revealed={channel ? revealed : undefined}
        data-preview={(!!preview || !!lines) && composerPending || undefined}
        style={replyHeight ? { minHeight: `min(${replyHeight}px, 100%)` } : undefined}
        inert={!session || composerPending}
      >
        {renderComposer({
          opening: composerPending,
          modelActionHost,
          queueSource,
          followUpRunning,
          onQueueRead: queueRead ? undefined : onQueueRead,
          inputHistory: live && !error && !loadingOlder ? history : undefined,
          replyActive: !!activity,
          hasInputStage: !!queue?.inputStage && !error,
          connectorRequest: card?.kind === "question" && card.connectorAccess ? card : undefined,
          connectorRecovery,
          submittingInChat: submittingInChat || (!!pendingGoal && !liveRows.length),
          toolProgress: live && !error && progress?.channel === channel && status === "running" ? progress?.summary : undefined,
          awaiting,
          syncing,
        })}
      </div>
    </>
  )
}
