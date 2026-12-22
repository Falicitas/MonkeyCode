import type { DeviceChannel } from "./device-connection"
import type { Session } from "./device-workspace.ts"
import { isRecord } from "./device-models.ts"
import { replyChatId } from "./schedule-reply-destination.ts"

export type ForkMode = "shared" | "worktree"
export type ForkResult = { source: string; mode: ForkMode; meta: Record<string, unknown> }
export type OpenFork = (id: string, result: ForkResult) => boolean
export type PendingFork = { operationId: string; answer: string; mode: ForkMode; server?: string }
const active = new Set<string>()
const unknown = "尚未确认分支是否已创建。继续确认不会再建一个分支。"
const upgrade = "请先更新执行设备上的会话引擎。"

export function forkable(message: unknown, continued = false) {
  return isRecord(message) && message.role === "assistant" && typeof message.id === "string" &&
    message.id.trim() && typeof message.endedAt === "number" && Number.isFinite(new Date(message.endedAt).getTime()) &&
    !continued && !message.forkBlocked ? message.id : ""
}

export function forkTail(page: unknown, source: string) {
  if (!isRecord(page) || !isRecord(page.session) || page.session.id !== source ||
      page.newerCursor !== null || !Array.isArray(page.messages)) return ""
  return forkable(page.messages.at(-1))
}

type Workspace = "ready" | "filtered" | "denied" | "unavailable"
export type ForkRow = Pick<Session, "id" | "cwd" | "isDefaultWorkspace" | "status" | "updatedAt"> & {
  missing?: boolean
  // undefined 表示没有同一版本的历史，空字符串表示本地已确认末条不可用。
  lastAnswer?: string
}

// 仅保留判定结果，不缓存正文或把历史编号用作下一次写入的边界。换连接即失效。
const facts = new WeakMap<DeviceChannel, Map<string, { value: Workspace | "blocked"; until: number }>>()
function remember(ch: DeviceChannel, key: string, value: Workspace | "blocked") {
  let rows = facts.get(ch)
  if (!rows) facts.set(ch, rows = new Map())
  rows.delete(key)
  rows.set(key, { value, until: Date.now() + 60_000 })
  if (rows.size > 128) rows.delete(rows.keys().next().value!)
}
function known(ch: DeviceChannel, key: string) {
  const entry = facts.get(ch)?.get(key)
  return entry && entry.until > Date.now() ? entry.value : undefined
}
const tailKey = (row: ForkRow) => JSON.stringify(["tail", row.id, row.updatedAt])
const folderKey = (cwd: string) => JSON.stringify(["workspace", cwd])

// 列表没有末条编号和 Git 元数据。未打开过的会话只用摘要判断候选，不在渲染或悬停时探测。
export function forkMenuState(ch: DeviceChannel, row: ForkRow) {
  const available = !!ch.chatFork && ch.canWrite && !ch.connectionSignal?.aborted && !ch.interactions.deleted(row.id) &&
    !row.missing && row.status === "idle" && row.lastAnswer !== "" && known(ch, tailKey(row)) !== "blocked"
  const cached = known(ch, folderKey(row.cwd))
  const workspace = !ch.chatFork?.canReadFiles ? "denied" : !row.cwd || row.missing ? "unavailable"
    : cached === "ready" || cached === "unavailable" || cached === "filtered" ? cached
    : row.isDefaultWorkspace ? "unavailable" : "unchecked"
  return { available, workspace, canWorktree: available && (workspace === "ready" || workspace === "unchecked") } as const
}

export async function forkWorkspace(ch: DeviceChannel, source: string, signal: AbortSignal, cwd?: string): Promise<Workspace> {
  if (!ch.chatFork?.canReadFiles) return "denied"
  const info = await ch.request("_monkeyai/session/workspace", { sessionId: source, checkForkWorktree: true }, signal)
  signal.throwIfAborted()
  if (!isRecord(info) || (cwd && info.cwd !== undefined && info.cwd !== cwd)) throw new Error("工作空间已变化。")
  const state = info.forkWorktree === true ? "ready" : info.forkWorktreeReason === "worktree_checkout_filter_unsupported"
    ? "filtered" : "unavailable"
  const path = typeof info.cwd === "string" ? info.cwd : cwd
  if (path) remember(ch, folderKey(path), state)
  return state
}

function failure(reason: string) {
  if (reason.includes("fork_engine_unsupported")) return upgrade
  if (reason.includes("chat_worktree_missing")) return "找不到当前会话的工作树。请先恢复工作树目录，再试一次。"
  if (/fork[_ ](boundary|prefix)/.test(reason)) return "无法核对这条回答对应的历史记录。原会话没有改变。"
  if (reason.includes("remote_host_unsupported")) return "当前设备不支持远程创建此聊天的分支。"
  return "分支创建失败。请检查目录和可用空间后重试。"
}

// 同一来源的两个入口共享未决操作。即使末条回答已变化，恢复也只查询原编号。
export function chatFork(ch: DeviceChannel, source: string) {
  const target = ch.chatFork
  if (!target || !ch.canWrite || !source) return
  const key = "chat-fork:" + JSON.stringify([target.user, target.machine, source])
  const { user, machine } = target
  function pending(): PendingFork | undefined {
    const raw = sessionStorage.getItem(key)
    if (!raw) return
    const p = JSON.parse(raw)
    if (typeof p?.operationId !== "string" || !p.operationId || typeof p.answer !== "string" || !p.answer ||
        !["shared", "worktree"].includes(p.mode) || (p.server !== undefined && typeof p.server !== "string")) throw new Error(unknown)
    return p
  }
  // 只在点击提交后核对所选行，侧栏状态不能代替设备上的精确回答编号。
  async function menuTarget(signal: AbortSignal) {
    if (signal.aborted || ch.connectionSignal?.aborted || ch.interactions.deleted(source)) return
    if (pending() || !ch.chatFork) return
    const page = await ch.chatFork.tail(source, signal)
    if (signal.aborted || ch.connectionSignal?.aborted || ch.interactions.deleted(source)) return
    return forkTail(page, source) || undefined
  }
  async function run(answer: string | undefined, mode: ForkMode, resume: boolean, open: OpenFork, row?: ForkRow) {
    if (active.has(key)) return
    active.add(key)
    try {
      if (ch.connectionSignal?.aborted || ch.interactions.deleted(source) || !ch.chatFork || !ch.canWrite) throw new Error("会话已断开。")
      const existing = pending()
      if (!!existing !== resume || (existing && existing.mode !== mode)) throw new Error(unknown)
      if (!existing && row) {
        const local = forkMenuState(ch, row)
        if (row.id !== source || !local.available) throw new Error("当前会话不可分支。")
        if (mode === "worktree" && !local.canWorktree)
          throw new Error("当前工作空间不支持创建工作树。")
        const signal = ch.connectionSignal ?? new AbortController().signal
        const [tail, git] = await Promise.all([
          menuTarget(signal),
          mode === "worktree" ? forkWorkspace(ch, source, signal, row.cwd) : undefined,
        ])
        if (signal.aborted || ch.interactions.deleted(source) || !ch.canWrite) throw new Error("会话已断开。")
        if (!tail) {
          remember(ch, tailKey(row), "blocked")
          throw new Error("当前会话没有可分支的最终回答。")
        }
        if (row.lastAnswer && tail !== row.lastAnswer) throw new Error("会话末条回答已变化，请重新选择。")
        if (git && git !== "ready") throw new Error("当前工作空间不支持创建工作树。")
        answer = tail
      }
      const operation = existing ?? { answer, mode, operationId: crypto.randomUUID(), server: ch.chatFork.server }
      const { operationId, server } = operation
      let result: unknown
      if (!existing) {
        if (!answer) throw new Error("没有可分支的回答。")
        if (mode === "worktree" && !ch.chatFork.canReadFiles) throw new Error("未获准读取工作空间。")
        sessionStorage.setItem(key, JSON.stringify(operation))
        try {
          result = await ch.request("session/new", { cwd: "", mcpServers: [],
            _meta: { operationId, chatFork: { source, answer, destination: mode } } })
        } catch (e) {
          // 旧设备明确拒绝方法或协议时，操作可能根本没有被登记。
          if (isRecord(e) && e.rejected === true && (e.code === -32601 || e.message === "fork_engine_unsupported" ||
              e.message === "operations_unavailable")) {
            sessionStorage.removeItem(key)
            throw new Error(upgrade)
          }
          // 其余写入可能已生效，只能核对回执。
        }
      }
      if (!isRecord(result) || !replyChatId(result.sessionId) || result.sessionId === source ||
          (result.operationId !== undefined && result.operationId !== operationId)) {
        if (server !== undefined && ch.chatFork.server !== undefined && ch.chatFork.server !== server) throw new Error(unknown)
        const r = await ch.request("_monkeyai/operations/get", { operationId }).catch(() => null)
        if (!isRecord(r) || r.version !== 1 || r.method !== "session/new" || r.operationId !== operationId ||
            !isRecord(r.target) || r.target.userId !== user || r.target.machineId !== machine ||
            (server !== undefined && (r.target.serverId ?? "") !== server) ||
            (ch.chatFork.server !== undefined && (r.target.serverId ?? "") !== ch.chatFork.server)) throw new Error(unknown)
        if (r.state === "failed" && isRecord(r.error) && typeof r.error.code === "number" && typeof r.error.message === "string") {
          sessionStorage.removeItem(key)
          const reason = isRecord(r.error.data) && r.error.data.reason
          throw new Error(failure(typeof reason === "string" ? reason : r.error.message))
        }
        if (r.state !== "completed" || !isRecord(r.result) || !replyChatId(r.sessionId) ||
            r.sessionId === source || r.result.sessionId !== r.sessionId) throw new Error(unknown)
        result = r.result
      }
      if (!isRecord(result) || !replyChatId(result.sessionId)) throw new Error(unknown)
      const meta = isRecord(result._meta) ? result._meta : {}
      // 创建时间不是必填字段。精简回执只读核对新会话的分叉点，避免旧端忽略 chatFork 后进入空会话。
      if (!meta.createdAt && !meta.title) {
        const page = await ch.chatFork.tail(result.sessionId, ch.connectionSignal ?? new AbortController().signal)
          .catch(() => null)
        if (isRecord(page) && isRecord(page.session) && page.session.id === result.sessionId &&
            page.newerCursor === null && Array.isArray(page.messages) && !page.messages.length) {
          sessionStorage.removeItem(key)
          throw new Error(upgrade)
        }
        if (forkTail(page, result.sessionId) !== operation.answer) throw new Error(unknown)
      }
      if (!open(result.sessionId, { source, mode, meta })) throw new Error(unknown)
      sessionStorage.removeItem(key)
    } finally { active.delete(key) }
  }
  return { pending, menuTarget, run }
}
