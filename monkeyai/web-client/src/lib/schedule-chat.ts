import type { Message, Session, ToolPart } from "./device-workspace.ts"
import { isRecord } from "./device-models.ts"
import { runStatus, type DeviceSchedules, type ScheduleRun } from "./device-schedules.ts"
import { canReview } from "./schedule-history.ts"
import { noticeTarget } from "./schedule-notices.ts"

type Summary = Pick<Session, "id" | "schedulePlanId" | "scheduleRunId">

export type ScheduleRunRef = { plan: string; run: string }

// 没有结果聊天时不借用当前聊天。待核查记录仍可从任务历史进入复核流程。
export function runPickerAction(run: ScheduleRun, canOpen?: DeviceSchedules["canOpenSession"]) {
  if (run.session && (!canOpen || canOpen(run.session))) return "open"
  if (canReview(run)) return "taskRecords"
}

const runIdentifier = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
export const scheduleIdentifier = (value: string) => runIdentifier.test(value)

// 追问出队后历史只保留队列编号和执行编号。当前连接只记已确认的输入编号，
// 不保存正文、计划详情，也不能用当前地址或聊天最近一次排期推断正在执行的输入。
export function followUpInputs(signal: AbortSignal) {
  const inputs = new Map<string, string>()
  const deleted = new Set<string>()
  const listeners = new Set<() => void>()
  const key = (session: string, id: string) => JSON.stringify([session, id])
  const notify = () => { for (const listener of listeners) listener() }
  signal.addEventListener("abort", () => {
    inputs.clear()
    deleted.clear()
    notify()
    listeners.clear()
  }, { once: true })
  return {
    subscribe(listener: () => void) {
      if (!signal.aborted) listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    remember(session: string, id: string) {
      if (signal.aborted || !session || deleted.has(session) || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)) return
      const token = key(session, id)
      if (inputs.has(token)) return
      if (inputs.size >= 512) inputs.delete(inputs.keys().next().value!)
      inputs.set(token, session)
      notify()
    },
    forgetSessions(sessions: readonly string[]) {
      const before = inputs.size
      // 删除可能早于入队回执或旧队列页，迟到的消息号不能重新绑定追问。
      for (const id of sessions) deleted.add(id)
      for (const [token, session] of inputs) if (deleted.has(session)) inputs.delete(token)
      if (before !== inputs.size) notify()
    },
    active(session: string, status: string, execution: string | undefined, messages: readonly Message[]) {
      if (signal.aborted || !inputs.size || status !== "running" || !execution || !runIdentifier.test(execution)) return false
      const input = messages.findLast(message => message.role === "user")
      return !!input?.queueMessageId && !input.steer && input.executionId === execution && inputs.has(key(session, input.queueMessageId))
    },
  }
}

// 只信当前助手消息中的内置创建工具。多次引用同一调用或展开折叠步骤不会重复显示回执。
export function scheduleCreationCalls(message: Pick<Message, "role" | "parts">) {
  if (message.role !== "assistant") return []
  const calls = new Map<string, ToolPart>()
  for (const part of message.parts) {
    if (part.type === "tool_call" && part.id.trim()) calls.set(part.id, part)
  }
  return [...calls.values()].flatMap(call => {
    if (call.name !== "mcp__desktop_schedules__CronCreate" || call.status !== "completed") return []
    if (!call.truncated && !call.deferredDetail && !call.output) return []
    return [{ id: call.id, output: call.truncated || !call.output ? undefined : call.output }]
  })
}

// 只保留展示用的历史快照。打开详情后重新按编号读取，不用工具回执中的修订或配置写入。
export function scheduleCreationReceipt(output: string) {
  let value: unknown
  try { value = JSON.parse(output) } catch { return }
  if (!isRecord(value) || typeof value.id !== "string" || !runIdentifier.test(value.id) ||
    typeof value.name !== "string" || !value.name.trim() || typeof value.rule !== "string") return
  const field = (key: string) => typeof value[key] === "string" ? value[key] : ""
  return {
    id: value.id, name: value.name, rule: value.rule, paused: value.enabled === false,
    prompt: value.prompt !== value.name ? field("prompt") : "",
    clock: field("clock"), zone: field("zone"), startDate: field("startDate"), endDate: field("endDate"),
  }
}

// 从回执打开的任务可能和当前聊天的运行无关。只在计划也匹配时补读指定轮次。
export function scheduleDetailRun(query: URLSearchParams, id: string) {
  const key = query.has("session") ? "schedule" : "task"
  if (key === "schedule" && (query.getAll("session").length !== 1 || !query.get("session")?.trim())) return
  if (query.getAll(key).length !== 1 || query.get(key) !== id || query.getAll("run").length !== 1) return
  const run = query.get("run")
  return run?.trim() ? run : undefined
}

// 旧端可能还能返回原任务的某条记录。只展示链接精确命中的历史名称，不从最近一轮推断，也不还原可编辑配置。
export function archivedScheduleName(rows: readonly ScheduleRun[], id: string, query: URLSearchParams) {
  const run = scheduleDetailRun(query, id)
  if (!run) return null
  const session = query.get("session")
  const exact = rows.find(row => row.plan === id && row.id === run && (!session || row.session === session))
  return exact?.name.trim() ? exact.name : null
}

export function readScheduleRunRef(value: unknown): ScheduleRunRef | undefined {
  if (!value || typeof value !== "object" || !("plan" in value) || !("run" in value)) return
  const { plan, run } = value
  if (typeof plan === "string" && typeof run === "string" && runIdentifier.test(plan) && runIdentifier.test(run))
    return { plan, run }
}

// 不完整的链接和旧设备仍走普通聊天。完整但有歧义或损坏的链接不能降级成无目标追问。
export function selectedRunFromQuery(query: URLSearchParams, session: string, supported?: boolean) {
  if (supported !== true || !session || query.get("session") !== session) return
  const plan = query.get("schedule"), run = query.get("run")
  if (!query.has("schedule") || !query.has("run")) return
  if (["session", "schedule", "run"].some(key => query.getAll(key).length !== 1)) return null
  if (!plan || !run) return
  return readScheduleRunRef({ plan, run }) ?? null
}

// 目录中的最近运行只供展示。不能把它与另一个计划的链接拼成追问目标。
export function chatSchedule(query: URLSearchParams, session: string, summary?: Summary) {
  if (!session || query.get("session") !== session) return
  const current = summary?.id === session ? summary : undefined
  const requestedPlan = query.get("schedule")
  const requestedRun = query.get("run")
  const plan = requestedPlan || current?.schedulePlanId
  if (!plan?.trim()) return
  const selected = requestedRun ?? (plan === current?.schedulePlanId ? current.scheduleRunId : undefined)
  return { plan, selected: selected?.trim() ? selected : undefined }
}

export type ScheduleJump = { key: string; run?: ScheduleRun }

// 只有显式的运行链接才触发定位。轮询暂时没有数据时保留本次导航的身份。
export function scheduleJump(key: string, query: URLSearchParams, session: string, plan: string, runs?: ScheduleRun[], exact?: ScheduleRun): ScheduleJump | undefined {
  const id = query.get("run")
  if (!id || !session || session !== query.get("session") || !plan || query.getAll("run").length !== 1 ||
    query.getAll("session").length !== 1 || query.getAll("schedule").length > 1 ||
    (query.has("schedule") && query.get("schedule") !== plan)) return
  // 首条消息前失败的轮次不在 historyOnly 中。沿用本次精确补查，不拼接其他会话的回执。
  const run = runs?.find(row => row.plan === plan && row.id === id) ?? exact
  return { key, run: matchesFollowUp(run, session, { plan, run: id }) ? run : undefined }
}

// 只带回当前设备的列表视图。历史筛选、卡片搜索和周历日期可以共存，不能沿用旧会话或旧轮次。
export function scheduleBackSearch(pathname: string, from: unknown) {
  const next = new URLSearchParams({ view: "schedules" })
  if (typeof from === "string" && from.startsWith(pathname + "?")) {
    const previous = new URLSearchParams(from.slice(pathname.length + 1))
    if (previous.get("view") === "schedules" && !previous.has("session")) {
      for (const key of ["tab", "plan", "trigger", "status", "keyword", "layout", "day", "filter", "q"]) {
        const value = previous.get(key)
        if (value !== null) next.set(key, value)
      }
    }
  }
  return next.toString()
}

export async function readChatRuns(source: Pick<DeviceSchedules, "list" | "runs">, plan: string, selected: string | undefined,
  signal: AbortSignal, followUpSession?: string) {
  signal.throwIfAborted()
  // 两个查询属于同一个快照。即使其中一个失败，也等另一个结束再允许下一次刷新。
  const [plans, history] = await Promise.allSettled([
    source.list(signal),
    source.runs({ id: plan, historyOnly: true, ...(selected && { run: selected }) }, signal),
  ])
  signal.throwIfAborted()
  if (plans.status === "rejected") throw plans.reason
  if (history.status === "rejected") throw history.reason
  const zone = plans.value.find(p => p.id === plan)?.zone || undefined
  const runs = [...history.value].sort((a, b) => b.due - a.due || b.started - a.started)
  const latest = runs[0] && runStatus(runs[0])
  const badge = latest === "error" || latest === "interrupted" ? latest : undefined
  // 会话就绪的通知可能早于首条消息。historyOnly 不含尚未启动的记录，不能从列表缺项推断目标失效。
  // 仅显式追问遇到缺项才补查；不把补查结果加入历史，也不把其他会话的同一轮标成当前轮。
  let target: ScheduleRun | undefined
  let targetFailed = false
  if (followUpSession && selected) {
    const row = runs.find(item => item.plan === plan && item.id === selected)
    if (row) {
      if (row.session === followUpSession) target = row
    } else {
      try { target = await noticeTarget(source, { plan, id: selected, session: followUpSession }, signal) }
      catch { signal.throwIfAborted(); targetFailed = true }
    }
  }
  return { zone, runs, badge, target, targetFailed }
}

export type FollowUpTarget = { run: ScheduleRun; zone?: string; issue?: never } |
  { run?: never; issue: "loading" | "missingRun" | "runReadFailed" | "invalidRunLink" }

export function matchesFollowUp(run: ScheduleRun | undefined, session: string, ref: ScheduleRunRef): run is ScheduleRun {
  return !!session && run?.session === session && run.plan === ref.plan && run.id === ref.run
}

export function followUpTarget(session: string, ref: ScheduleRunRef | null | undefined,
  history: { data?: Awaited<ReturnType<typeof readChatRuns>>; failed: boolean }): FollowUpTarget | undefined {
  if (ref === undefined) return
  if (!ref) return { issue: "invalidRunLink" }
  if (history.failed || history.data?.targetFailed) return { issue: "runReadFailed" }
  if (!history.data) return { issue: "loading" }
  const { target, zone } = history.data
  if (!matchesFollowUp(target, session, ref)) return { issue: "missingRun" }
  return { run: target, zone }
}
