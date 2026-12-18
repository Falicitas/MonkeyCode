import type { DeviceChannel } from "../../lib/device-connection"
import { isRecord } from "../../lib/device-models.ts"
import { pendingStyleChoice, refreshedRead, transcriptChunk, type Message } from "../../lib/device-workspace.ts"
import { messageWork, quietLimit, type ReplyWork } from "../../lib/device-reply-activity.ts"
import type { InputStage } from "../../lib/device-composer-state"
import { noticeKey, type ScheduleResult } from "../../lib/schedule-notices.ts"
import type { ScheduleRunRef } from "../../lib/schedule-chat"
import type { InteractionAlert } from "../../lib/device-interactions"
import type { RunningChat } from "../../lib/device-sidebar-activity"
import type { RequestRow } from "./schedule-notifications"
import { readDeviceQueue, rememberQueuedFollowUps } from "./device-queue-row.ts"

type Phase = "queued" | "starting" | "paused" | "unknown" | "statusUnavailable" | "handleRequest" | "queue.unsent" | "pendingReceipt" |
  "status_running" | "status_interrupted" | "status_error" | "status_success"
export type ReplyActivity = {
  session: string
  operation: string
  order: number
  ref?: ScheduleRunRef
  name?: string
  phase: Phase
  anchor?: string
  answer?: string
  work?: ReplyWork
  stage?: InputStage
  awaiting?: "permission" | "question"
  checking?: boolean
}
export type ReplyProgress = ReturnType<typeof replyProgress>
export type ReplySource = ScheduleResult | ReplyActivity | RunningRow
export type RunningRow = { running: RunningChat; name: string; scheduled?: boolean; updatedAt: string }

export function resultEntries(items: readonly ScheduleResult[], activities: readonly ReplyActivity[]) {
  return [...activities, ...items].sort((a, b) => b.order - a.order)
}

// 行位置只在打开的菜单中有效。用已确认的操作号接替原行，不凭会话号吞掉其他定时结果。
export type ReplySlot = { operation: string; key: string; index: number }
function entryKey(row: RequestRow | ReplySource) {
  if ("alert" in row) return "request:" + row.alert.id
  if ("running" in row) return "running:" + row.running.serial
  return "operation" in row ? row.operation : noticeKey(row.notice)
}

export function menuEntries(requests: readonly RequestRow[], running: readonly RunningRow[], items: readonly ScheduleResult[],
  activities: readonly ReplyActivity[], editing?: ReplySource, slot?: ReplySlot, editIndex?: number) {
  const rows: (RequestRow | ReplySource)[] = [...requests, ...running, ...resultEntries(items, activities)]
  if (editing && "running" in editing) {
    const i = rows.findIndex(row => "alert" in row && row.turn === editing.running)
    if (i >= 0) rows[i] = editing
  } else if (editing && "phase" in editing && editing.phase === "handleRequest") {
    const i = rows.findIndex(row => "alert" in row ? row.alert.session === editing.session :
      "phase" in row && row.phase === "handleRequest" && row.session === editing.session)
    if (i >= 0) rows[i] = editing
  }
  const entries = rows.map(row => ({ row, key: entryKey(row) }))
  // 队列暂停、核对失败或原结果补报时，原行可能重新出现；不能把同一个键交给两行。
  if (slot && !entries.some(item => item.key === slot.key)) {
    const i = entries.findIndex(({ row }) => "operation" in row && row.operation === slot.operation)
    if (i >= 0) {
      const [entry] = entries.splice(i, 1)
      entries.splice(slot.index, 0, { ...entry, key: slot.key })
    }
  }
  if (editing && editIndex !== undefined) {
    const i = entries.findIndex(({ row }) => entryKey(row) === entryKey(editing))
    if (i >= 0 && i !== editIndex) entries.splice(editIndex, 0, ...entries.splice(i, 1))
  }
  return entries
}

// 一条聊天可能有多条排队的追问。等待的是同一个请求，不把它归给其中任一轮。
export function requestInbox(rows: readonly RequestRow[], activities: readonly ReplyActivity[], viewing: string,
  visible: (alert: InteractionAlert) => boolean, running: readonly RunningRow[] = []) {
  const sessions = new Set(rows.map(row => row.alert.session))
  const requests = rows.filter(row => visible(row.alert))
  const tracked = new Set(activities.filter(row => working(row.phase) || row.phase === "handleRequest").map(row => row.session))
  return {
    requests,
    menu: requests.filter(row => row.alert.session !== viewing),
    running: running.filter(({ running: { session } }) => session !== viewing && !sessions.has(session) && !tracked.has(session))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    activities: activities.filter(row => {
      if (row.phase !== "handleRequest") return true
      // 末页可能先于目录报告等待状态，也只显示一次。
      if (sessions.has(row.session) || row.session === viewing) return false
      sessions.add(row.session)
      return true
    }),
  }
}

export const replyFinished = (phase: Phase) => phase === "status_success" || phase === "status_error" || phase === "status_interrupted"
export const replyNeedsReview = (phase: Phase) => phase === "queue.unsent" || phase === "pendingReceipt"
const working = (phase: Phase) => phase === "queued" || phase === "starting" || phase === "status_running"
const revision = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : -1

// 多次插话会把原输入挤出短末页。回溯时只拼接消息标识与终态，不累积正文和工具输出。
function headers(messages: unknown[], seen: Set<string>) {
  return messages.map(m => {
    if (!isRecord(m) || typeof m.id !== "string" || !m.id || seen.has(m.id)) throw new Error("invalid_reply_message")
    seen.add(m.id)
    return { id: m.id, role: m.role, queueMessageId: m.queueMessageId, turnId: m.turnId, endedAt: m.endedAt,
      origin: isRecord(m.origin) ? m.origin.type : undefined }
  })
}

// session.status 描述最新一轮。只有最后一轮的输入确实来自该条队列消息，才可用它给追问定性。
function turn(messages: ReturnType<typeof headers>, operation: string, status: unknown): Pick<ReplyActivity, "phase" | "anchor" | "answer"> | undefined {
  const index = messages.findIndex(m => m.role === "user" && m.queueMessageId === operation)
  if (index < 0) return
  const input = messages[index]
  if (!input.id.startsWith("u-") || input.origin === "steer" || input.origin === "notification") return { phase: "unknown" }
  const anchor = input.id
  let user = anchor, answer: string | undefined, ended = false
  for (const m of messages.slice(index + 1)) {
    if (input.turnId && m.turnId && input.turnId !== m.turnId) return { phase: "unknown" }
    if (m.role === "user" && m.origin === "steer" && m.id.startsWith("u-")) {
      user = m.id
      answer = undefined
      ended = false
    } else if (m.role === "assistant" && !answer && m.id === "a-" + user.slice(2)) {
      answer = m.id
      ended = typeof m.endedAt === "number" && Number.isFinite(new Date(m.endedAt).getTime())
    } else return { phase: "unknown" }
  }
  if (status === "running" && !ended) return { phase: "status_running", anchor, answer }
  if (status === "error" || status === "interrupted") return { phase: status === "error" ? "status_error" : "status_interrupted", anchor, answer }
  if (status === "idle" && ended) return { phase: "status_success", anchor, answer }
  return { phase: "statusUnavailable", anchor }
}

// 只读已确认的发送。每个聊天共用一个读口，不订阅后台会话、领取请求或保留消息正文。
export function replyProgress(channel: DeviceChannel) {
  const entries = new Map<string, ReplyActivity>()
  const readers = new Map<string, ReturnType<typeof monitor>>()
  const hidden = new Set<string>(), deleted = new Set<string>()
  const dismissed = new WeakSet<InteractionAlert>()
  const collapsed = new WeakSet<RunningChat>()
  const listeners = new Set<() => void>()
  let visible: readonly ReplyActivity[] = []
  let connected = false
  const active = (session: string) => [...entries.values()].filter(r => r.session === session && !replyFinished(r.phase))
  function publish() {
    for (const [session, reader] of readers) {
      if (active(session).length) { reader.prune(); continue }
      reader.stop()
      readers.delete(session)
    }
    visible = [...entries.values()].filter(r => !hidden.has(r.operation))
    for (const fn of listeners) fn()
  }
  function update(row: ReplyActivity, next: Pick<ReplyActivity, "phase" | "anchor" | "answer" | "work" | "stage" | "awaiting">) {
    if (entries.get(row.operation) !== row || (!row.checking && row.phase === next.phase && row.anchor === next.anchor && row.answer === next.answer &&
      row.stage === next.stage && row.awaiting === next.awaiting && row.work?.kind === next.work?.kind && row.work?.action === next.work?.action &&
      row.work?.at === next.work?.at && row.work?.startedAt === next.work?.startedAt)) return false
    // 末页补到消息锚点或工具进度不代表来了新请求。
    if (row.phase === "handleRequest" ? next.phase !== row.phase || next.awaiting !== row.awaiting : !working(next.phase)) {
      hidden.delete(row.operation)
    }
    entries.set(row.operation, { ...row, checking: false, anchor: undefined, answer: undefined, work: undefined, stage: undefined, awaiting: undefined, ...next })
    return true
  }
  function monitor(session: string) {
    const controller = new AbortController(), { signal } = controller
    let floor = -1, generation = 0, reading = 0
    let pending = channel.interactions.pendingKind(session)
    let latest = { seq: -1, index: -1, operation: "" }, beforeRead = latest
    const watching = new Set<{ operation: string }>()
    let timer: ReturnType<typeof setInterval> | undefined
    function prune() {
      for (const token of watching) {
        const row = entries.get(token.operation)
        if (!row || !working(row.phase) || hidden.has(token.operation)) watching.delete(token)
      }
      if (!watching.size) { clearInterval(timer); timer = undefined }
    }
    function keepLive(row: ReplyActivity) {
      if (!row.checking) return false
      entries.set(row.operation, { ...row, checking: false })
      return true
    }
    const read = refreshedRead(async () => {
      reading = generation
      beforeRead = latest
      const rows = active(session)
      const page = await channel.history(session, undefined, { reading: "result", signal })
      signal.throwIfAborted()
      if (reading !== generation) return
      if (!isRecord(page) || !isRecord(page.session) || page.session.id !== session || !Array.isArray(page.messages) ||
          page.newerCursor || revision(page.eventSeq) < floor) throw new Error("invalid_reply_history")
      const chat = page.session
      const request = pending || chat.pendingInteraction || page.pendingInteraction ||
        (chat.status === "running" && pendingStyleChoice(page.toolCalls) && "question")
      const wait = !!request
      const awaiting: ReplyActivity["awaiting"] = request === "permission" || request === "question" ? request : undefined
      const seen = new Set<string>(), cursors = new Set<string>()
      let messages = headers(page.messages, seen), cursor = page.olderCursor
      while (!wait && cursor && messages.length && !messages.some(m => m.role === "user" && m.origin !== "steer")) {
        if (typeof cursor !== "string" || cursors.size >= 8 || cursors.has(cursor)) throw new Error("invalid_reply_cursor")
        cursors.add(cursor)
        const older = await channel.history(session, cursor, { reading: "result", direction: "older", signal })
        signal.throwIfAborted()
        if (reading !== generation) return
        if (!isRecord(older) || !isRecord(older.session) || older.session.id !== session || older.session.status !== chat.status ||
            revision(older.eventSeq) !== revision(page.eventSeq) || !Array.isArray(older.messages) || !older.messages.length)
          throw new Error("invalid_reply_history")
        messages = headers(older.messages, seen).concat(messages)
        cursor = older.olderCursor
      }
      const last = page.messages.at(-1)
      const states = rows.map(row => {
        const state = turn(messages, row.operation, chat.status)
        if (!wait && state?.phase === "status_running") {
          const work = messageWork(state.answer && last?.id === state.answer ? last : undefined, page.toolCalls)
          return { ...state, work }
        }
        return state
      })
      // 队列可能在读历史之后才开始投递。队列消失并不等于本轮完成。
      let queue: ReturnType<typeof readDeviceQueue> | undefined
      if (!wait && states.some(state => !state)) {
        queue = readDeviceQueue(await channel.queue(session, signal, true), session)
        signal.throwIfAborted()
        if (revision(queue.eventSeq) < Math.max(floor, revision(page.eventSeq))) throw new Error("stale_reply_queue")
      }
      return { rows, states, queue, wait, awaiting, seq: revision(page.eventSeq) } as const
    }, value => {
      if (!value || reading !== generation) return
      const { rows, states, queue, wait, awaiting, seq } = value
      if (queue) rememberQueuedFollowUps(channel, session, queue)
      floor = Math.max(floor, seq, revision(queue?.eventSeq))
      let changed = false
      rows.forEach((row, index) => {
        const current = entries.get(row.operation)
        if (!current) return
        // 末页可能落后于开始读取前就到达的片段。只保护对应的追问，不阻塞同聊天的其他队列项。
        if (current.operation === latest.operation && seq < latest.seq) {
          if (keepLive(current)) changed = true
          return
        }
        const state = states[index]
        const item = queue && [...queue.messages, ...queue.previews].find(m => m.id === row.operation)
        // 手动重发标记在再次提交期间仍可能存在。提交位优先，其后才是单条处置和整队暂停。
        const mismatch = (item?.scheduleRun || item?.manualRetry || item?.uncertain) &&
          (item.scheduleRun?.plan !== row.ref?.plan || item.scheduleRun?.run !== row.ref?.run)
        const phase = wait ? "handleRequest" : state?.phase ?? (!item || mismatch ? "unknown" : item.submitting ? "starting" :
          item.uncertain || item.manualRetry === "unconfirmed" ? "pendingReceipt" : item.manualRetry === "unsent" ? "queue.unsent" :
          queue?.paused ? "paused" : "queued")
        const stage = phase === "starting" ? queue?.inputStage : undefined
        if (update(current, { ...state, phase, stage, awaiting })) changed = true
      })
      if (changed) publish()
    }, () => {
      if (reading !== generation) return
      for (const row of active(session)) {
        if (beforeRead !== latest && row.operation === latest.operation) keepLive(row)
        else update(row, { phase: pending ? "handleRequest" : "statusUnavailable", awaiting: pending })
      }
      publish()
    })
    function refresh(seq?: number) {
      floor = Math.max(floor, seq ?? -1)
      generation++
      read.schedule()
    }
    return {
      refresh, prune,
      // 未打开的聊天只广播摘要。仅在前台看到进度时校准短页，不订阅聊天或按秒请求设备。
      watch(operation: string) {
        const token = { operation }
        watching.add(token)
        if (!timer) {
          void read.run()
          timer = setInterval(() => { void read.run() }, quietLimit)
        }
        return () => { watching.delete(token); prune() }
      },
      stream(params: Record<string, unknown>) {
        if (!watching.size) return
        const chunk = transcriptChunk(params)
        if (!chunk || chunk.seq <= floor || chunk.index < 0 || chunk.seq < latest.seq || (chunk.seq === latest.seq && chunk.index <= latest.index)) return
        const row = active(session).find(r => r.phase === "status_running" && r.answer === chunk.id)
        if (!row?.work || ![...watching].some(t => t.operation === row.operation)) return
        latest = { seq: chunk.seq, index: chunk.index, operation: row.operation }
        // 工具可能并行，结束其中一个不等于全部结束。按原顺序回读仍在运行的工具。
        if (chunk.type === "tool_call") return refresh(chunk.seq)
        const kind = chunk.type === "thought" ? "thinking" : "replying"
        if (row.work.kind === "tool" || (row.work.kind === kind && (chunk.at === undefined ||
            (row.work.at !== undefined && chunk.at - row.work.at < 1000)))) return
        const work = { ...row.work, at: chunk.at ?? row.work.at, startedAt: chunk.startedAt ?? row.work.startedAt, kind } as const
        if (update(row, { phase: row.phase, anchor: row.anchor, answer: row.answer, work })) publish()
      },
      observe(seq: number) {
        if (seq < 0 || seq >= floor) refresh(seq)
      },
      start(seq?: number) { floor = seq ?? -1; void read.run() },
      interaction() {
        const next = channel.interactions.pendingKind(session)
        if (next === pending) return
        pending = next
        for (const row of active(session)) {
          if (pending) update(row, { phase: "handleRequest", awaiting: pending })
          else if (row.phase === "handleRequest") update(row, { phase: "statusUnavailable" })
        }
        publish()
        refresh()
      },
      stop() { clearInterval(timer); watching.clear(); read.stop(); controller.abort() },
    }
  }
  function forgetSessions(ids: readonly string[]) {
    for (const id of ids) deleted.add(id)
    for (const row of entries.values()) if (deleted.has(row.session)) {
      entries.delete(row.operation)
      hidden.delete(row.operation)
    }
    publish()
  }
  function connect() {
    if (channel.connectionSignal?.aborted || connected) return
    connected = true
    const off = channel.listen((method, session, params) => {
      if (method === "_monkeyai/session/deleted") return forgetSessions([session])
      const reader = readers.get(session)
      if (!reader) return
      if (method === "session/update") return reader.stream(params)
      if (method === "_monkeyai/session/state") {
        const state = isRecord(params.state) ? params.state : {}
        if (!params.finish && !params.queueChanged && !params.queue && !("status" in state) &&
            !("pendingInteraction" in state) && !("pendingInteraction" in params)) return
      } else if (method !== "_monkeyai/session/message" && method !== "_monkeyai/session/history_changed") return
      reader.observe(revision(params.eventSeq))
    })
    const unsubscribe = channel.interactions.subscribe(() => {
      for (const reader of readers.values()) reader.interaction()
    })
    function stop() {
      if (!connected) return
      connected = false
      off()
      unsubscribe()
      channel.connectionSignal?.removeEventListener("abort", stop)
      entries.clear()
      hidden.clear()
      deleted.clear()
      publish()
    }
    channel.connectionSignal?.addEventListener("abort", stop, { once: true })
    return stop
  }
  return {
    connect, forgetSessions,
    runningVisible: (turn: RunningChat) => connected && !deleted.has(turn.session) && !collapsed.has(turn) &&
      ![...hidden].some(id => entries.get(id)?.session === turn.session),
    dismissRunning(turn: RunningChat) {
      if (!connected || collapsed.has(turn)) return
      collapsed.add(turn)
      publish()
    },
    requestVisible: (alert: InteractionAlert) => connected && !deleted.has(alert.session) && !dismissed.has(alert) &&
      channel.interactions.alert(alert.session) === alert,
    dismissRequest(alert: InteractionAlert) {
      if (!connected || channel.interactions.alert(alert.session) !== alert) return
      dismissed.add(alert)
      publish()
    },
    snapshot: () => visible,
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
    watch(session: string, operation: string) {
      const row = entries.get(operation)
      if (row?.session === session && !hidden.has(operation) && working(row.phase)) return readers.get(session)?.watch(operation)
    },
    track(session: string, operation: string, source?: ReplySource, seq?: number, ref?: ScheduleRunRef) {
      if (!connected || deleted.has(session) || entries.has(operation)) return
      const results = channel.schedules?.results
      // 仅接替这次明确回复的那一行。切换聊天或解除运行引用时，保留原行和它的进度。
      const original = source && "notice" in source ? source : undefined
      const prior = source && "operation" in source ? entries.get(source.operation) : undefined
      const replace = prior && !replyNeedsReview(prior.phase) && prior.session === session && prior.ref?.plan === ref?.plan && prior.ref?.run === ref?.run
      if (replace) {
        entries.delete(prior.operation)
        hidden.delete(prior.operation)
      }
      if (entries.size >= 50) {
        const oldest = entries.keys().next().value!
        entries.delete(oldest)
        hidden.delete(oldest)
      }
      const order = replace ? prior.order : original && results?.snapshot().includes(original) ? original.order : results?.nextOrder() ?? 0
      const name = replace ? prior.name : original?.notice.name
      entries.set(operation, { session, operation, order, ref, name, phase: "queued" })
      let reader = readers.get(session)
      if (reader) reader.refresh(seq)
      else {
        reader = monitor(session)
        readers.set(session, reader)
        reader.start(seq)
      }
      publish()
    },
    refresh(row: ReplyActivity) {
      const reader = readers.get(row.session)
      if (!reader || row.checking || replyFinished(row.phase) || entries.get(row.operation) !== row) return
      entries.set(row.operation, { ...row, checking: true })
      reader.refresh()
      publish()
    },
    dismiss(row: ReplyActivity) {
      if (entries.get(row.operation) !== row) return
      if (row.phase === "handleRequest") {
        for (const item of active(row.session)) if (item.phase === "handleRequest") hidden.add(item.operation)
      } else if (working(row.phase)) hidden.add(row.operation)
      else entries.delete(row.operation)
      publish()
    },
    viewed(session: string, messages: readonly Pick<Message, "id" | "queueMessageId" | "endedAt">[]) {
      let changed = false
      for (const row of entries.values()) {
        if (row.session !== session || !replyFinished(row.phase) ||
            !messages.some(m => m.id === row.anchor && m.queueMessageId === row.operation) ||
            (row.answer && !messages.some(m => m.id === row.answer && m.endedAt !== undefined))) continue
        entries.delete(row.operation)
        changed = true
      }
      if (changed) publish()
    },
  }
}
