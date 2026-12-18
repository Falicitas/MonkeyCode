import type { DeviceChannel } from "./device-connection"
import { isRecord } from "./device-models.ts"
import type { QueueState, Session } from "./device-workspace.ts"

type Chat = Pick<Session, "id" | "title" | "updatedAt">
export const replyChatId = (id: unknown): id is string => typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)

// 桌面浮窗按更新时间取最近 12 条；选中项掉出窗口时，不能把输入悄悄转给第一条。
export function recentReplyChats(sessions: readonly Chat[], selected: string) {
  const chats = new Map<string, Chat>()
  for (const chat of sessions) if (replyChatId(chat.id)) chats.set(chat.id, chat)
  const recent = [...chats.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 12)
  if (replyChatId(selected) && !recent.some(c => c.id === selected))
    recent.unshift(chats.get(selected) ?? { id: selected, title: "", updatedAt: "" })
  return recent
}

// 同名目标把最近活动时间放在标题前，窄屏截断也能看见。时间相同则用会话编号区分。
export function replyChatNames(chats: readonly Chat[], language: string) {
  const names = new Map<string, string>()
  const time = new Intl.DateTimeFormat(language, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
  const stamp = (chat: Chat) => {
    const ms = Date.parse(chat.updatedAt)
    return Number.isFinite(ms) ? time.format(ms) : ""
  }
  for (const chat of chats) {
    const title = chat.title.trim()
    const same = chats.filter(c => c.title.trim() === title)
    if (!title || same.length === 1) names.set(chat.id, title || chat.id)
    else {
      const date = stamp(chat)
      const suffix = chat.id.slice(-6)
      const unique = same.some(c => c.id !== chat.id && c.id.endsWith(suffix)) ? chat.id : suffix
      const mark = date && !same.some(c => c !== chat && stamp(c) === date) ? date : "#" + unique
      names.set(chat.id, mark + " · " + title)
    }
  }
  return names
}

export function queueOperationSupported(operations: unknown, action: "add" | "sendNow") {
  return isRecord(operations) && operations.version === 1 && Array.isArray(operations.methods) &&
    operations.methods.every(method => typeof method === "string") &&
    operations.methods.includes("_monkeyai/session/queue") && Array.isArray(operations.queueActions) &&
    operations.queueActions.every(name => typeof name === "string") && operations.queueActions.includes(action)
}

export function quickCreationSupported(operations: unknown) {
  return queueOperationSupported(operations, "add") && isRecord(operations) && Array.isArray(operations.methods) &&
    operations.methods.includes("session/new")
}

// PetComposer 的新聊天没有当前聊天的项目、专家、模型或运行引用，也没有协商资源快照的 firstInputId。
export async function createReplyChat(ch: DeviceChannel, operationId: string) {
  if (!ch.canWrite || !ch.quickChatCreation) throw new Error("operations_unavailable")
  const result = await ch.request("session/new", {
    cwd: "", mcpServers: [],
    _meta: { operationId, capabilities: { design: { profile: "media", required: false } } },
  })
  if (!isRecord(result) || !replyChatId(result.sessionId) ||
    (result.operationId !== undefined && result.operationId !== operationId)) throw new Error("invalid_creation_receipt")
  return result.sessionId
}

// 建聊与投递是两个操作。核对只确认新会话编号，不把建聊成功当作首条消息已送达。
export async function creationReceipt(ch: DeviceChannel, operationId: string, user: string, machine: string,
  server: string): Promise<{ state: QueueState; session?: string }> {
  let r: unknown
  try { r = await ch.request("_monkeyai/operations/get", { operationId }) }
  catch (e) {
    if (isRecord(e) && e.code === -32002) return { state: "not_found" }
    throw e
  }
  if (!isRecord(r) || r.version !== 1 || r.operationId !== operationId || r.method !== "session/new" ||
    !isRecord(r.target) || r.target.userId !== user || r.target.machineId !== machine ||
    (r.target.serverId ?? "") !== server || r.clientMessageId !== undefined) throw new Error("invalid_creation_receipt")
  if (r.state === "completed" && replyChatId(r.sessionId) && isRecord(r.result) && r.result.sessionId === r.sessionId)
    return { state: r.state, session: r.sessionId }
  if (r.state === "accepted" || r.state === "running" || ((r.state === "failed" || r.state === "outcome_unknown") &&
    isRecord(r.error) && typeof r.error.code === "number" && typeof r.error.message === "string")) return { state: r.state }
  throw new Error("invalid_creation_receipt")
}
