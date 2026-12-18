import { runStatus, type DeviceSchedules, type SchedulePlan, type ScheduleRun } from "./device-schedules.ts"
import { scheduleListSearch } from "./schedule-removal.ts"
import { scheduleReceiptSource } from "./schedule-draft.ts"
import { createdWeekSlot, weekVisible, type ScheduleLayout } from "./schedule-week.ts"

const historyFilters = ["plan", "keyword", "trigger", "status"]

export function scheduleTabSearch(search: string, history: boolean, plan?: string) {
  const next = new URLSearchParams(scheduleListSearch(search))
  if (history) next.set("tab", "runs")
  else next.delete("tab")
  // 页签切换保留两边的筛选；从任务菜单定向查看时才清掉可能遮住该任务的历史条件。
  if (history && plan) {
    for (const key of historyFilters) next.delete(key)
    next.set("plan", plan)
  }
  return next
}

// 创建确认后再离开历史页，按返回列表后的布局定位，不能沿用历史页的 week=false。
export function createdScheduleView(search: string, plan: SchedulePlan, layout: ScheduleLayout, calendar: boolean) {
  const next = scheduleTabSearch(search, false)
  for (const key of [...historyFilters, "filter", "q"]) next.delete(key)
  const slot = weekVisible(next, layout, calendar) ? createdWeekSlot(next.toString(), plan) : undefined
  return { search: slot?.search ?? next.toString(), focus: slot?.focus }
}

export const historyGroups = ["created", "running", "completed", "exception"] as const
export const historyTriggers = ["scheduled", "manual"] as const

// 详情只查目录和当前计划（包括尚未启动的轮次）。两路都结算后才能发布或重读下一批。
export async function readScheduleDetail(source: DeviceSchedules, signal: AbortSignal, id: string, run?: string,
  origin?: DeviceSchedules) {
  signal.throwIfAborted()
  const list = source.list(signal)
  async function records() {
    if (origin && origin !== source) {
      // 回执跨连接时，先核实设备身份，不能先向新实例发送原任务编号。
      await list
      signal.throwIfAborted()
      if (!scheduleReceiptSource(origin, source, true)) return
    }
    return source.runs(run ? { id, run } : { id }, signal)
  }
  const [plans, runs] = await Promise.allSettled([list, records()])
  signal.throwIfAborted()
  if (plans.status === "rejected") throw plans.reason
  // 运行记录读取失败不等于没有运行；已确认的目录仍可用来核验刚才的写入。
  return { plans: plans.value, runs: runs.status === "fulfilled" ? runs.value : undefined }
}

// 全部记录从历史快照取名称。只有旧设备缺时区时才顺带取目录；筛选指定计划、查看详情和核对保存则必须读取目录。
export async function readScheduleHistory(source: Pick<DeviceSchedules, "options" | "list" | "runs">, signal: AbortSignal,
  plan: string, requirePlans = false) {
  signal.throwIfAborted()
  const required = !!plan || requirePlans
  const [plans, runs] = await Promise.allSettled([
    required || !source.options.timeZone ? source.list(signal) : undefined,
    source.runs(plan ? { id: plan, historyOnly: true } : { historyOnly: true }, signal),
  ])
  signal.throwIfAborted()
  if (required && plans.status === "rejected") throw plans.reason
  // 历史失败仍可用目录核对刚保存的任务，不能为重试历史而重复写入。
  return {
    plans: plans.status === "fulfilled" ? plans.value : undefined,
    runs: runs.status === "fulfilled" ? runs.value : undefined,
  }
}

export function historyGroup(status?: string | null) {
  switch (status) {
    case "created": return "created"
    case "waiting": case "running": return "running"
    case "idle": case "completed": return "completed"
    case "interrupted": case "runInterrupted": case "error": case "failed": case "exception": return "exception"
    default: return ""
  }
}

export function historySelection(params: URLSearchParams) {
  const plan = params.get("plan") || ""
  const status = historyGroup(params.get("status"))
  const trigger = historyTriggers.find(value => value === params.get("trigger")) ?? ""
  const keyword = params.get("keyword") ?? ""
  const needle = keyword.trim().toLocaleLowerCase()
  const filtered = !!(plan || status || trigger || needle)
  const matches = (row: ScheduleRun) => (!plan || row.plan === plan) &&
    (!status || historyGroup(runStatus(row)) === status) &&
    (!trigger || (row.manual ? "manual" : "scheduled") === trigger) && row.name.toLocaleLowerCase().includes(needle)
  return { plan, status, trigger, keyword, filtered, matches }
}

export function historyNames(plans: SchedulePlan[], runs: ScheduleRun[], selected: string, missing: string) {
  const names = new Map<string, string>()
  for (const row of runs) if (!names.has(row.plan)) names.set(row.plan, row.name)
  for (const plan of plans) names.set(plan.id, plan.name)
  if (selected && !names.has(selected)) names.set(selected, missing)
  return names
}

export const canReview = (run: ScheduleRun) => run.status === "unknown" && !runStatus(run)
export type RunAction = "reviewRun" | "removeRun"
export function runAction(source: Pick<DeviceSchedules, "review" | "removeRun" | "runs" | "results">, run: ScheduleRun, action: RunAction) {
  const { plan, id, name, due } = run
  const review = action === "reviewRun"
  let state: "ready" | "sent" | "stale" = "ready"
  function matches(rows?: ScheduleRun[]) {
    return !!rows?.some(row => row.id === id && row.plan === plan && row.due === due && row.name === name &&
      (review ? canReview(row) : row.removable === true))
  }
  async function confirm(rows: ScheduleRun[] | undefined, signal: AbortSignal) {
    if (signal.aborted || state === "stale") return false
    if (state === "ready") {
      if (!matches(rows)) {
        // 旧弹窗只能关闭，不能在后续点击“刷新”时第一次执行写入。
        state = "stale"
        return false
      }
      state = "sent"
      try {
        if (review) await source.review(id)
        else {
          await source.removeRun({ plan, id })
          source.results?.forgetRun({ plan, id })
        }
        return true
      } catch { /* 结果未知时只精确重读，不能根据最近一百条或筛选结果推断删除。 */ }
    }
    if (signal.aborted) return false
    try {
      const rows = await source.runs({ id: plan, run: id }, signal)
      if (signal.aborted) return false
      const exact = rows.find(row => row.plan === plan && row.id === id)
      if (review) return exact?.status === "reviewed" && exact.due === due && exact.name === name
      if (exact) return false
      source.results?.forgetRun({ plan, id })
      return true
    } catch { return false }
  }
  return { name, due, action, matches, confirm, get stale() { return state === "stale" } }
}
