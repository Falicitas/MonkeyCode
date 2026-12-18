import type { ChatFile } from "@/lib/device-chat-files"
import type { DeviceChannel } from "../../lib/device-connection"
import { canvasParts, messageQuoteParts, type ChatReference } from "../../lib/device-message-quotes.ts"
import type { InputStage } from "@/lib/device-composer-state"
import type { Message } from "@/lib/device-workspace"
import type { DraftFile } from "@/lib/device-uploads"
import { readScheduleRunRef } from "../../lib/schedule-chat.ts"

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object"

type QueuePart = ChatReference | { kind: "file"; file: ChatFile }

function queueParts(m: Record<string, unknown>): QueuePart[] {
  const parts: QueuePart[] = messageQuoteParts(m)
  const representedNodes = new Set<string>()
  for (const a of Array.isArray(m.attachments) ? m.attachments : []) {
    if (!object(a)) continue
    const target = typeof a.path === "string" ? a.path : ""
    let title =
      (typeof a.name === "string" && a.name) ||
      target.split("/").pop() ||
      "附件"
    const s = a.fileSelection
    if (
      object(s) &&
      typeof s.path === "string" &&
      typeof s.startLine === "number" &&
      typeof s.endLine === "number"
    ) {
      title =
        (s.path.split("/").pop() || s.path) +
        " · 第 " +
        s.startLine +
        (s.startLine === s.endLine ? "" : "–" + s.endLine) +
        " 行"
    }
    parts.push({
      kind: "file",
      file: { id: target || title, title, target, fileRef: a.fileRef },
    })
    if (typeof a.canvasNodeId === "string") representedNodes.add(a.canvasNodeId)
  }
  return parts.concat(canvasParts(Array.isArray(m.canvasNodes) ? m.canvasNodes : [], representedNodes))
}

export function readQueueRow(m: unknown, q: Record<string, unknown>) {
  if (!object(m) || typeof m.id !== "string" || typeof m.text !== "string")
    throw new Error("待发消息格式无效。")
  const parts = queueParts(m)
  const scheduleRun = readScheduleRunRef(m.scheduleRun)
  if (m.scheduleRun != null && !scheduleRun) throw new Error("待发消息的运行记录无效。")
  const manualRetry = m.manualRetry === "unconfirmed" || m.manualRetry === "unsent" ? m.manualRetry : undefined
  if (m.manualRetry != null && m.manualRetry !== "" && !manualRetry) throw new Error("待发消息的重发状态无效。")
  const paths = parts.flatMap(p => p.kind === "file" ? [p.file.target] : [])
  const removable = paths.every(Boolean) && new Set(paths).size === paths.length &&
    Array.isArray(m.attachments) && m.attachments.length === paths.length && !m.attachments.some(a => a.canvasNodeId)
  const editing = Array.isArray(q.editingIds) && q.editingIds.includes(m.id)
  const submitting = q.submittingId === m.id
  const uncertain =
    (q.dispatchingId === m.id && !submitting) ||
    (object(m.steer) && m.steer.state === "unconfirmed")
  const steering = !!m.steer
  let actions: "hidden" | "recover" | "locked" | "ready"
  // 核对后的删除和重发只传队列条目 ID，不重建附件或引用。
  if (uncertain && !editing && !submitting) actions = "recover"
  else if (editing) actions = "hidden"
  else if (submitting || steering) actions = "locked"
  else actions = "ready"
  return {
    id: m.id,
    text: m.text,
    ...(scheduleRun && { scheduleRun }),
    manualRetry,
    parts,
    paths,
    removable,
    quoted: !!m.quote || !!(Array.isArray(m.quotes) && m.quotes.length),
    editing,
    submitting,
    uncertain,
    steering,
    pendingSteer: object(m.steer) && m.steer.state === "pending" && !submitting,
    historyId:
      submitting && !steering && typeof q.submittingMessageId === "string"
        ? q.submittingMessageId
        : undefined,
    actions,
    // 单项未确认仍可排序、移除或显式重发，但不能靠编辑清掉未确认状态。
    editable: actions === "ready" && manualRetry !== "unconfirmed",
  }
}

export function readDeviceQueue(result: unknown, session: string) {
  if (!object(result) || result.sessionId !== session || !object(result.queue))
    throw new Error("设备未返回当前会话的队列。")
  const q = result.queue
  if (!Array.isArray(q.messages) || typeof q.paused !== "boolean")
    throw new Error("设备返回的队列格式无效。")
  const rows = q.messages.map((m: unknown) => readQueueRow(m, q))
  const messages = rows.filter((m) => !m.pendingSteer && !m.historyId)
  const previews = rows.filter((m) => m.pendingSteer || m.historyId)
  const stage = q.inputStage
  const inputStage: InputStage | undefined = stage === "session" || stage === "skill" || stage === "files" || stage === "resources" ? stage : undefined
  const needsReview =
    // manualRetry 只暂停这一项，不能据此阻止整个队列恢复。
    Boolean(q.dispatchingId && q.dispatchingId !== q.submittingId) ||
    rows.some((m) => m.uncertain)
  return {
    eventSeq: typeof result.eventSeq === "number" && Number.isSafeInteger(result.eventSeq) ? result.eventSeq : undefined,
    paused: q.paused,
    submitting: !!q.submittingId,
    submittingId: typeof q.submittingId === "string" ? q.submittingId : undefined,
    preparing: q.preparing === true,
    inputStage,
    messages,
    previews,
    needsReview,
    preparation:
      typeof q.preparationId === "string" &&
      q.submittingId &&
      typeof result.eventSeq === "number"
        ? { id: q.preparationId, seq: result.eventSeq }
        : undefined,
  }
}

type QueueRow = ReturnType<typeof readQueueRow>

export type QueueReview = {
  channel: DeviceChannel
  session: string
  id: string
  ref?: QueueRow["scheduleRun"]
  done: () => void
}

// 结果菜单只定位这次提交，不凭同名、相同正文或队列顺序猜测，也不改变输入框的运行目标。
export function queueReviewRow(queue: ReturnType<typeof readDeviceQueue>, review: QueueReview) {
  return queue.messages.find(m => m.id === review.id && !m.submitting && (m.manualRetry || m.uncertain) &&
    m.scheduleRun?.plan === review.ref?.plan && m.scheduleRun?.run === review.ref?.run)
}

// 仅从通过会话和修订核验的快照收集。已转入消息流的提交中条目也可能先于发送回执出现。
export function rememberQueuedFollowUps(channel: DeviceChannel, session: string, queue: ReturnType<typeof readDeviceQueue>) {
  for (const rows of [queue.messages, queue.previews]) {
    for (const row of rows) if (row.scheduleRun) channel.followUpInputs?.remember(session, row.id)
  }
}

export function queueRowState(row: QueueRow, running: boolean, followUpRunning = false) {
  const wait = followUpRunning || (running && !!row.scheduleRun)
  const unknown = row.uncertain || row.manualRetry === "unconfirmed"
  const retry = unknown || row.manualRetry === "unsent"
  const status = row.submitting ? "submitting" : unknown ? "pendingReceipt" : row.manualRetry === "unsent" ? "queue.unsent"
    : row.steering ? "receiptAccepted" : followUpRunning ? "queue.wait" : row.scheduleRun ? "queued" : undefined
  const send = wait ? "queue.wait" : unknown ? "queue.resend" : running ? "queue.steer" : retry ? "queue.retry" : "queue.send"
  return { status, send, wait, retry }
}

export type QueueEdit = {
  id: string
  editId: string
  text: string
  original: QueueRow
  removed: string[]
  files: DraftFile[]
}

// 读失败后旧快照不能用于写入，但仍可用本地持有的编辑令牌释放锁。
export function queueAccess(canWrite: boolean, blocked: boolean, busy: boolean, stale: boolean,
  edit?: QueueEdit, lease?: QueueEdit) {
  const locked = !canWrite || blocked || busy
  return {
    disabled: locked || stale,
    canCancelEdit: !locked && !!edit && edit.id === lease?.id && edit.editId === lease.editId,
  }
}

// Runtime 默认保留附件、画布和引用。只有明确删除时才指定原队列路径，不用缩略图重建文件。
export function queueEditFields(row: QueueRow | undefined, edit: QueueEdit) {
  if (!row || row.id !== edit.id || !row.editing || row.submitting || row.uncertain || row.steering ||
    row.manualRetry === "unconfirmed" || row.manualRetry !== edit.original.manualRetry ||
    row.text !== edit.original.text || row.paths.length !== edit.original.paths.length ||
    row.scheduleRun?.plan !== edit.original.scheduleRun?.plan || row.scheduleRun?.run !== edit.original.scheduleRun?.run ||
    row.paths.some((path, i) => path !== edit.original.paths[i])) return
  if (edit.removed.length && (!row.removable || edit.removed.some(path => !row.paths.includes(path)))) return
  const kept = row.paths.filter(path => !edit.removed.includes(path))
  const text = edit.text.trim()
  if (!text && (row.quoted || (!kept.length && !edit.files.length))) return
  return { id: edit.id, editId: edit.editId, text, ...(edit.removed.length ? { keepAttachments: kept } : {}) }
}

export type ChatArrival = {
  id: string
  at: number
  preview: QueueRow
  optimistic: boolean
  // undefined 表示仍在等回执；null 表示设备已确认，但没有返回修订号。
  receiptSeq?: number | null
}

export type ChatStart = { from: string; session: string; arrival?: ChatArrival; goal?: string }

// 建会话回执可能先于路由提交。首发只衔接发起页和目标会话，不跨到另一个新建页。
export function chatEntry(route: string, session: string, start?: ChatStart) {
  const first = start && (session ? start.session === session : start.from === route) ? start : undefined
  return {
    first,
    session: session || first?.session || "",
    key: first ? "start:" + first.from : "session:" + session,
  }
}

type DirectSend = Pick<ChatArrival, "id" | "receiptSeq" | "optimistic">

export function hasQueueReceipt(queue: ReturnType<typeof readDeviceQueue>, send: DirectSend, checked: readonly string[]) {
  if (send.receiptSeq === undefined) return false
  return send.receiptSeq !== null && queue.eventSeq !== undefined
    ? queue.eventSeq >= send.receiptSeq
    : checked.includes(send.id)
}

export function projectDirectSend(queue: ReturnType<typeof readDeviceQueue>, direct?: DirectSend, checked: readonly string[] = []) {
  // 自动提交可能因引擎仍忙而退回队列。只有直发才延续气泡，排队项等设备确认接收。
  if (!direct?.optimistic) return queue
  const row = queue.messages.find(m => m.id === direct.id)
  if (!row || row.steering || row.uncertain || row.editing || row.manualRetry) return queue
  // 读取可能正好落在设备写入队列和占住提交位之间。只有尚未追上回执的单条直发
  // 可以先在对话区占位；新快照明确表示它在等待时，立即交还队列。
  const inHandoff = !hasQueueReceipt(queue, direct, checked) && !queue.paused && !queue.submitting && !queue.needsReview &&
    queue.messages.length === 1 && !queue.previews.length
  if (!row.submitting && !inHandoff) return queue
  return { ...queue, messages: queue.messages.filter(m => m !== row), previews: [row, ...queue.previews] }
}

export function queueForChat(snapshot: ReturnType<typeof readDeviceQueue>, arrivals: readonly ChatArrival[], checked: readonly string[]) {
  const queue = arrivals.reduce((q, a) => projectDirectSend(q, a, checked), snapshot)
  const waiting = queue.messages.map(row => row.id)
  const drained = arrivals.filter(a => hasQueueReceipt(snapshot, a, checked) &&
    !waiting.includes(a.id) && !queue.previews.some(row => row.id === a.id)).map(a => a.id)
  return { queue, waiting, drained }
}

export function reconcileChatArrival<T extends ChatArrival>(a: T, view: { waiting: string[]; drained: string[]; previews: QueueRow[] }): T | undefined {
  if (view.waiting.includes(a.id)) return a.optimistic ? { ...a, optimistic: false } : a
  const preview = view.previews.find(row => row.id === a.id)
  if (preview) return a.preview === preview && a.optimistic ? a : { ...a, optimistic: true, preview }
  // 只在队列中出现过的条目可能已被删除；只有确实进过聊天的占位才留下等历史接替。
  return !a.optimistic && view.drained.includes(a.id) ? undefined : a
}

export function pendingQueuePreviews(
  rows: ReturnType<typeof readQueueRow>[],
  history: readonly { role: string; id: string; queueMessageId?: string }[]
) {
  const landed = new Set<string>(),
    records = new Set<string>()
  for (const m of history) {
    if (m.role !== "user") continue
    records.add(m.id)
    if (m.queueMessageId) landed.add(m.queueMessageId)
  }
  return rows.filter(
    (m) => !landed.has(m.id) && !(m.historyId && records.has(m.historyId))
  )
}

type ChatRow = { key: string; message: Message; queueId?: string; preview?: QueueRow }

// 队列清空只代表设备完成交接。正式历史按编号接管原来的行，即使正文完全相同也不混淆。
export function chatTimeline(
  messages: readonly Message[], queued: readonly QueueRow[], arrivals: readonly ChatArrival[],
  waiting: readonly string[], knownLinks: ReadonlyMap<string, string>,
) {
  const pending = new Map<string, QueueRow>()
  const times = new Map(arrivals.map(a => [a.id, a.at]))
  let newLinks: Map<string, string> | undefined
  function rememberLink(row: QueueRow) {
    if (row.historyId && (newLinks ?? knownLinks).get(row.historyId) !== row.id) {
      newLinks ??= new Map(knownLinks)
      newLinks.set(row.historyId, row.id)
    }
  }
  for (const a of arrivals) {
    rememberLink(a.preview)
    if (a.optimistic && !waiting.includes(a.id)) pending.set(a.id, a.preview)
  }
  for (const row of queued) {
    rememberLink(row)
    pending.set(row.id, row)
  }
  const links = newLinks ?? knownLinks
  const rows: ChatRow[] = []
  const landed = new Set<string>()
  for (const message of messages) {
    if (!message.parts.length && !message.references?.length) continue
    const queueId = message.role === "user" ? message.queueMessageId || links.get(message.id) : undefined
    if (queueId) landed.add(queueId)
    rows.push({ key: queueId ? "queue:" + queueId : "history:" + message.id, queueId, message })
  }
  for (const row of pending.values()) {
    if (landed.has(row.id)) continue
    const parts: Message["parts"] = []
    if (row.text) parts.push({ type: "text", text: row.text })
    for (const p of row.parts) if (p.kind === "file") parts.push({ type: "file", text: p.file.title, file: p.file })
    rows.push({
      key: "queue:" + row.id, queueId: row.id, preview: row,
      message: { id: row.id, role: "user", at: times.get(row.id), text: row.text, parts, references: row.parts.filter(p => p.kind !== "file"),
        hasFiles: parts.some(p => p.type === "file") },
    })
  }
  return { rows, landed, links }
}

export function nextQueueMessage(
  queue: ReturnType<typeof readDeviceQueue> | undefined,
  handled: ReadonlySet<string>,
  running = false,
  followUpRunning = false
) {
  if (!queue || queue.paused || queue.submitting || queue.needsReview || followUpRunning)
    return undefined
  // 这是用户显式按键触发的 sendNow，不是设备自动续发；保留单条手动重发项的顺序。
  const next = queue.messages.find((m) => m.actions === "ready" && !handled.has(m.id))
  // 运行记录追问必须独立成轮，也不能因此把后面的普通消息提前插入本轮。
  return running && next?.scheduleRun ? undefined : next
}
