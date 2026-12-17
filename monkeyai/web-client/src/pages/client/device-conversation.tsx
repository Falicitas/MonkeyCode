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
import { friendlyError } from "@/lib/device-chat-errors"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { DeviceReplyActivity } from "./device-reply-activity"
import type { ComposerTranscript } from "./device-composer"
import { DeviceQuestionCard } from "./device-question-card"
import { DevicePermissionCard } from "./device-permission-card"
import { ChatMessage, PendingGoalMessage, HistoryReader } from "./device-chat-message"
import type { ChatFileActions } from "./device-chat-files"
import { QueueMessageParts, type QueueDispatch } from "./device-queue"
import { chatTimeline, type ChatArrival } from "./device-queue-row"
import { composerTaskFeed, inputStageLabels, type ComposerTasks } from "@/lib/device-composer-state"
import { atChatBottom, chatBottomAnchor, revealChatHistory } from "./device-chat-scroll"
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
  transcripts,
  fileActions,
  queueDispatch,
  arrivals = noArrivals,
  onSettled,
  uploadDetail,
  onViewSource,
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
  transcript: timeline,
  renderComposer,
}: {
  transcripts: ReturnType<typeof recentTranscripts>
  channel?: DeviceChannel
  fileActions?: ChatFileActions
  queueDispatch?: QueueDispatch
  arrivals?: readonly ChatArrival[]
  onSettled?: (ch: DeviceChannel, session: string, ids: readonly string[]) => void
  uploadDetail?: string
  onViewSource: (quote: MessageQuote) => void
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
  onRead: (channel: DeviceChannel, session: string, updatedAt: string) => void
  transcript: RefObject<HTMLDivElement | null>
  renderComposer: (context: ComposerTranscript) => ReactNode
  onReuse?: (text: string) => void
}) {
  const [{ messages: received, older }, setHistory] = useState<HistoryWindow>({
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
  const [updatedAt, setUpdatedAt] = useState("")
  const [reachedEnd, setReachedEnd] = useState(false)
  const lastScrollInput = useRef(-Infinity)
  const lastReported = useRef<{ channel: DeviceChannel; at: string } | undefined>(undefined)
  const [progress, setProgress] = useState<{ channel: DeviceChannel; summary: string; sequence: number }>()
  const [error, setError] = useState(""),
    [olderError, setOlderError] = useState("")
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
  const { live, ready: historyReady, syncing, messages, awaiting, card, pendingNotice, queueSource, replyHeight } = conversationFrame({
    channel, synced, watching, queueRead, received, preview, localPreview, error, interaction, reported,
  })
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
  const tasks = useMemo(composerTaskFeed, [channel, session])
  const fields = useMemo(sessionFieldFeed, [channel, session])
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
  const column = useRef<HTMLDivElement>(null)
  const refreshHistory = useRef<(() => void) | null>(null)
  const bottom = useMemo(chatBottomAnchor, [session])
  const tailIds = useRef<Set<string> | undefined>(undefined),
    generation = useRef(0),
    busy = useRef(false)
  const anchor = useRef<{ row: HTMLElement; top: number } | null>(null)
  useLayoutEffect(() => {
    if (live) transcripts.remember(session, received)
  }, [live, transcripts, session, received])
  useLayoutEffect(() => {
    const el = reply.current
    if (!el || !live || !queueRead || error) return
    // 只记录整块输入区的实际尺寸，队列、后台任务和权限始终从当前连接读取。
    const observer = new ResizeObserver(() => transcripts.measure(session, el.offsetHeight))
    observer.observe(el)
    return () => observer.disconnect()
  }, [live, queueRead, error, transcripts, session])
  const queue = live && queueDispatch?.channel === channel && queueDispatch?.session === session ? queueDispatch : undefined
  // 老设备有时只在提交中的快照里给出历史编号。保留这个对应关系，队列清空后也不换 React key。
  const [links, setLinks] = useState<ReadonlyMap<string, string>>(() => new Map())
  const { rows, landed, links: nextLinks } = useMemo(
    () => chatTimeline(messages, queue?.previews ?? [], arrivals, queue?.waiting ?? [], links),
    [messages, queue?.previews, arrivals, queue?.waiting, links]
  )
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
  const submittingInChat = rows.some(({ preview, queueId }) =>
    (preview && !preview.pendingSteer) || (!!queueId && submittingIds.has(queueId)))
  const lastSteer = rows.findLastIndex(row => row.preview?.pendingSteer)
  const revealInteraction = card ? () => {
    const selector = card.kind === "permission" ? '[data-interaction="approval"]' : '[data-interaction="question"]'
    const container = card.kind === "question" && card.connectorAccess ? reply : timeline
    container.current?.querySelector(selector)?.scrollIntoView({
      block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    })
  } : undefined
  const pendingLabel = !live ? undefined : awaiting === "permission"
    ? (card ? "有操作待确认 · 前往处理" : "有操作待确认 · 查看提示")
    : awaiting === "question"
      ? (card ? "有问题待回答 · 前往回答" : "有问题待回答 · 查看提示")
      : undefined
  const deliveryHosts = useMemo(() => {
    const hosts = new Map<string, string>()
    for (const m of messages) {
      if (m.turnId && m.role === "assistant" && hasReplyContent(m)) hosts.set(m.turnId, m.id)
    }
    return hosts
  }, [messages])
  // 直发条目还在提交时，不能把它当作模型已经开始回复。
  const activity = live && !error && !submittingInChat
    ? replyActivity(status, messages.at(-1)) : ""
  const inputStage = !activity && !error ? queue?.inputStage : undefined
  const remember = useCallback(() => {
    const el = timeline.current
    if (!el || bottom.pinned) return
    const top = el.getBoundingClientRect().top
    const row = Array.from(
      el.querySelectorAll<HTMLElement>("[data-message-id]")
    ).find((r) => r.getBoundingClientRect().bottom > top)
    anchor.current = row ? { row, top: row.getBoundingClientRect().top } : null
  }, [timeline, bottom])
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
    const details = revisionReader(
      () => channel.stateDetails(session, controller.signal),
      value => {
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
      if (method === "_monkeyai/session/state" && params.finish === true) setProgress(undefined)
      const refresh = dispatchHistoryNotice(method, params, session, feed, c => setHistory(view => appendTranscriptChunk(view, c)), patch => {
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
  }, [messages, timeline, bottom])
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
  const earlier = useCallback(async (manual = false) => {
    if (!live || !channel || !older || busy.current) return
    const current = generation.current
    busy.current = true
    setLoadingOlder(true)
    try {
      const page = await readHistory(channel, session, older, readSignal.current)
      if (current !== generation.current) return
      // 短会话也可手动上翻，不强制跳回底部。
      if (manual) bottom.release()
      remember()
      setHistory((prior) =>
        prior.older !== older
          ? prior
          : {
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
    const el = timeline.current,
      target = sentinel.current
    if (!el || !target || !live || olderError || opening || !away) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && !bottom.pinned && el.scrollHeight > el.clientHeight)
          void earlier()
      },
      { root: el, rootMargin: "240px 0px 0px" }
    )
    observer.observe(target)
    return () => observer.disconnect()
  }, [earlier, live, olderError, away, bottom, opening])
  useEffect(() => {
    if (!live || !channel || error || away || !reachedEnd || !updatedAt || !["idle", "interrupted", "error"].includes(status)) return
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
  }, [live, channel, error, away, reachedEnd, updatedAt, status, timeline, onRead, session])
  function noteScrollInput() {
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
          const pinned = bottom.onScroll(e.currentTarget)
          if (pinned === undefined) return
          setAway(!pinned)
          if (pinned && performance.now() - lastScrollInput.current <= 400) setReachedEnd(true)
        }}
        onWheel={noteScrollInput}
        onTouchMove={noteScrollInput}
        onPointerDown={noteScrollInput}
        onKeyDown={e => { if (["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "].includes(e.key)) noteScrollInput() }}
      >
        <div className="dc-column" ref={column} data-revealed={channel ? revealed : undefined}>
          {older && (
            <div className="dc-pagination" ref={sentinel}>
              <Button
                size="sm"
                variant="ghost"
                disabled={!live || loadingOlder}
                onClick={() => void earlier(true)}
              >
                {loadingOlder
                  ? "正在读取…"
                  : olderError
                    ? "重试加载更早的消息"
                    : "加载更早的消息"}
              </Button>
              {olderError && <p role="alert">{olderError}</p>}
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
          {!lines && rows.map(({ key, message: m, preview, queueId }, i) => {
            const inSlot = !!queueId && queueId === queue?.submittingId
            const stage = inSlot && inputStage
            const isPending = !!preview || (!m.steer && !!queueId && submittingIds.has(queueId))
            const pendingLabel = uploadDetail && queueId === arrivals.at(-1)?.id ? uploadDetail
              : stage ? inputStageLabels[stage]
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
                  pending={isPending ? { preview: !!preview, footer: preview?.pendingSteer ? (
                    i === lastSteer && <SteerWait reason={steerWaitReason(messages, awaiting, compacting)} reveal={revealInteraction} />
                  ) : pendingLabel && (
                    <footer className="dc-footer dc-submission-status" role="status">
                      <Spinner small />{pendingLabel}
                    </footer>
                  ) } : undefined}
                  extras={!!m.references?.length && <QueueMessageParts parts={m.references} session={session} onViewSource={onViewSource} />}
                  fileActions={live ? fileActions : undefined}
                  showDelivery={!!m.turnId && deliveryHosts.get(m.turnId) === m.id}
                  onReuse={live && !syncing ? onReuse : undefined}
                  onResend={live && !error && !awaiting && queue && !queue.submitting && !queue.needsReview && !queue.editLocked ? onResend : undefined}
                  onQuote={live && !syncing ? onQuote : undefined}
                  active={m.role === "assistant" && m.endedAt === undefined && status === "running" && m === messages.at(-1)}
                  continued={!!rows[i + 1]?.message.steer}
                  live={live}
                />
              </Fragment>
            )
          })}
          </HistoryReader.Provider>
          {synced && !live && (
            <p role="status" className="dc-footer">
              {channel ? "正在同步会话…" : "连接已断开，显示上次同步的记录。"}
            </p>
          )}
          {card?.kind === "permission" && (
            <DevicePermissionCard key={card.key} ask={card} cwd={cwd} onTrust={onTrust} />
          )}
          {card?.kind === "question" && !card.connectorAccess && (
            <DeviceQuestionCard key={card.key} ask={card} atBottom={!away} />
          )}
          {!card && (activity || (inputStage && !submittingInChat) || pendingNotice) && (
            <DeviceReplyActivity key={activityExecutionId} label={activity} last={messages.at(-1)} stage={inputStage} awaiting={awaiting} detail={pendingNotice} />
          )}
          {sessionError && (
            <Alert variant="destructive" className="mr-12 w-auto">
              <HugeiconsIcon icon={Alert02Icon} size={16} aria-hidden="true" />
              <AlertDescription className="break-all">{friendlyError(sessionError)}</AlertDescription>
            </Alert>
          )}
        </div>
      </div>
      {away && (
        <div className="absolute bottom-3.5 left-1/2 z-[5] -translate-x-1/2">
          <Button
            type="button"
            size={pendingLabel ? "sm" : "icon-lg"}
            variant="ghost"
            aria-label={pendingLabel ?? "回到最新消息"}
            title={pendingLabel ?? "回到最新消息"}
            data-pending-interaction={pendingLabel ? awaiting : undefined}
            className="dc-latest"
            onClick={() => {
              const el = timeline.current
              if (el) {
                bottom.jump(el)
                setReachedEnd(true)
                setAway(false)
              }
            }}
          >
            <HugeiconsIcon icon={ArrowDown02Icon} size={16} aria-hidden="true" />
            {pendingLabel}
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
          queueSource,
          onQueueRead: queueRead ? undefined : onQueueRead,
          inputHistory: live && !error && !loadingOlder ? history : undefined,
          replyActive: !!activity,
          hasInputStage: !!queue?.inputStage && !error,
          connectorRequest: card?.kind === "question" && card.connectorAccess ? card : undefined,
          connectorRecovery,
          submittingInChat: submittingInChat || (!!pendingGoal && !rows.length),
          toolProgress: live && !error && progress?.channel === channel && status === "running" ? progress?.summary : undefined,
          awaiting,
          syncing,
        })}
      </div>
    </>
  )
}
