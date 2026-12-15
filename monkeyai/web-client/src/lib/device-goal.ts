import type { DeviceChannel } from "./device-connection"

const statuses = ["active", "paused", "blocked", "usage_limited", "budget_limited", "complete"] as const
export type SessionGoal = {
  goal_id: string
  generation: number
  state_version: number
  objective: string
  status: typeof statuses[number]
  phase?: string
  is_current: boolean
  current_execution_id?: string
  active_seconds: number
  effective_limits: { token_budget?: number }
  usage: { charged_tokens: number }
  usage_uncertain?: boolean
  wait?: { reason: string }
  reason?: string
  reason_code?: string
}
export type GoalAction = "create" | "edit" | "pause" | "resume" | "clear"
export type GoalReceipt = {
  channel: DeviceChannel
  session: string
  previous?: SessionGoal | null
  goal: SessionGoal | null
}
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0

export function supportsGoals(result: unknown) {
  const meta = record(result) && record(result.agentCapabilities) && result.agentCapabilities._meta
  return record(meta) && record(meta.goalMode) && meta.goalMode.version === 1
}

// null 是设备明确清空目标；字段缺失或不完整时不能假定会话中没有目标。
export function readGoal(value: unknown): SessionGoal | null | undefined {
  if (value === null) return null
  if (!record(value) || typeof value.goal_id !== "string" || !value.goal_id.trim() ||
    !count(value.generation) || !value.generation || !count(value.state_version) ||
    typeof value.objective !== "string" || typeof value.is_current !== "boolean" ||
    !statuses.some(s => s === value.status) || !count(value.active_seconds) ||
    !record(value.usage) || !count(value.usage.charged_tokens) || !record(value.effective_limits) ||
    (value.effective_limits.token_budget != null && !count(value.effective_limits.token_budget)) ||
    (value.wait != null && (!record(value.wait) || typeof value.wait.reason !== "string")) ||
    [value.reason, value.reason_code, value.current_execution_id].some(s => s != null && typeof s !== "string")) return
  return value as SessionGoal
}

export function goalCommand(text: string, armed: boolean) {
  const match = /^\s*\/goal(?:\s+([\s\S]*))?$/u.exec(text)
  if (!match && !armed) return
  const objective = (match ? match[1] ?? "" : text).trim()
  if (!objective) return { action: "arm" } as const
  if (match && (objective === "pause" || objective === "resume" || objective === "clear")) return { action: objective } as const
  return { action: "create", objective } as const
}

export function goalObjective(text = "") {
  const objective = text.trim()
  return { objective, tooLong: Array.from(objective).length > 4000 }
}

export function goalInputIssue(available: boolean, current: boolean, busy: boolean, files: number, quotes: number, objective = "") {
  if (quotes) return "noCommand"
  if (files) return "noAttachments"
  if (current) return "existing"
  if (goalObjective(objective).tooLong) return "tooLong"
  if (!available || busy) return "unavailable"
}

export function goalEditConflict(original: string, draft: string, current: string) {
  // 暂停、继续和本次保存的回执也可能换代，只有不同的正文才会互相覆盖。
  return current.trim() !== original.trim() && current.trim() !== draft.trim()
}

export function goalStatus(goal: SessionGoal) {
  if (!goal.is_current) return goal.current_execution_id ? "ending" : null
  if (goal.current_execution_id && goal.status === "paused") return "pausing"
  if (goal.status === "active" && goal.wait) return "waiting"
  return goal.status
}

export function goalDuration(seconds: number, locale: string) {
  const elapsed = Math.floor(Math.max(0, seconds))
  const unit = (value: number, unit: "second" | "minute" | "hour") =>
    value.toLocaleString(locale, { style: "unit", unit, unitDisplay: "narrow" })
  if (elapsed < 60) return unit(elapsed, "second")
  const minutes = Math.floor(elapsed / 60)
  return minutes < 60 ? unit(minutes, "minute") : unit(Math.floor(minutes / 60), "hour") + " " + unit(minutes % 60, "minute")
}

// 空白恢复设备的系统默认预算，undefined 表示无效输入。
export function parseGoalBudget(text: string) {
  const digits = text.replace(/[０-９]/g, digit => digit.normalize("NFKC")).replace(/[\u061c\u200e\u200f]/g, "")
    .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 0x6f0)).trim()
  if (!digits) return null
  const value = Number(digits)
  return /^\d+$/.test(digits) && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function budgetOf(view: unknown) {
  const budget = record(view) && record(view.goals) ? view.goals.default_token_budget : undefined
  if (budget === null || (count(budget) && budget > 0)) return budget
  throw new Error("goal_settings_unavailable")
}

const budgetCache = new WeakMap<DeviceChannel, { value?: number | null; pending?: Promise<unknown> }>()

export async function readGoalBudget(channel: DeviceChannel, signal: AbortSignal, minimum = 0) {
  // 与技能目录共用设备配置视图，普通读取不触发资源同步。
  const entry: { value?: number | null; pending?: Promise<unknown> } = budgetCache.get(channel) ?? {}
  budgetCache.set(channel, entry)
  const view = entry.value !== undefined && !minimum
    ? { goals: { default_token_budget: entry.value }, viewRevision: 0 }
    : await (entry.pending ??= channel.skillConfig!(false, signal).then(value => {
      const parsed = budgetOf(value)
      entry.value = parsed
      entry.pending = undefined
      return value
    }, error => { entry.pending = undefined; throw error }))
  if (minimum && (!record(view) || !count(view.viewRevision) || view.viewRevision < minimum)) throw new Error("goal_settings_unavailable")
  const result = budgetOf(view)
  if (!minimum) entry.value = result
  return result
}

export async function saveGoalBudget(channel: DeviceChannel, value: number | null, signal: AbortSignal) {
  if (!channel.canWrite || !channel.skillConfig || signal.aborted || (value !== null && (!count(value) || !value))) throw new Error("invalid_limits")
  const reply = await channel.request("_monkeyai/config/goals/set", { default_token_budget: value })
  const ref = record(reply) && record(reply._meta) && reply._meta.configRead
  const saved = record(ref) && count(ref.viewRevision) ? await readGoalBudget(channel, signal, ref.viewRevision) : budgetOf(reply)
  if (value !== null && saved !== value) throw new Error("设备未确认本次预算，请核对当前设置。")
  return saved
}

function replyGoal(reply: unknown) {
  const goal = record(reply) ? readGoal(reply.goal) : undefined
  if (goal === undefined) throw new Error("设备未确认目标状态，请核对当前会话。")
  return goal
}

export async function changeGoal(channel: DeviceChannel, session: string, previous: SessionGoal | null | undefined,
  action: GoalAction, objective: string | undefined, apply: (receipt: GoalReceipt) => void) {
  if (!session || !channel.canWrite || channel.connectionSignal?.aborted) throw new Error("goal_mode_unavailable")
  if (action === "create" && previous?.is_current) throw new Error("goal_exists")
  if (action !== "create" && !previous?.is_current) throw new Error("goal_not_found")
  const input = action === "create" || action === "edit" ? goalObjective(objective) : undefined
  if (input && (!input.objective || input.tooLong)) throw new Error("invalid_goal_objective")
  // 引擎每收到一次 edit 都会换代，哪怕正文没变也会中断正在执行的轮次。
  if (action === "edit" && previous && input?.objective === previous.objective.trim()) return previous
  const method = "_monkeyai/session/goal"
  const accept = (goal: SessionGoal | null) => {
    if (!channel.connectionSignal?.aborted) apply({ channel, session, previous, goal })
  }
  try {
    const goal = replyGoal(await channel.request(method, {
      sessionId: session, action, requestId: crypto.randomUUID(),
      ...(input ? { objective: input.objective } : {}),
      ...(action !== "create" && previous ? { expectedGoalId: previous.goal_id, expectedGeneration: previous.generation } : {}),
    }))
    if ((action !== "clear" && !goal?.is_current) || (action === "clear" && goal?.is_current) ||
      (action === "pause" && goal?.status !== "paused") ||
      (action !== "create" && goal && previous &&
        (goal.goal_id !== previous.goal_id || goal.state_version < previous.state_version))) throw new Error("stale_goal")
    accept(goal)
    return goal
  } catch (error) {
    // 可能只有写回执丢失。仅回读一次，绝不重放写操作或降级为普通消息。
    if (!channel.connectionSignal?.aborted) {
      try { accept(replyGoal(await channel.request(method, { sessionId: session, action: "get" }))) }
      catch { /* 保留原操作错误。 */ }
    }
    throw error
  }
}
