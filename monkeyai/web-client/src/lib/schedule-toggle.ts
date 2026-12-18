import { scheduleSaveRejection, togglePlanInput, type DeviceSchedules, type SchedulePlan } from "./device-schedules.ts"
import { confirmsSave, isInstant } from "./schedule-draft.ts"

type Refresh = () => Promise<SchedulePlan[] | undefined> | undefined
type Issue = NonNullable<ReturnType<typeof scheduleSaveRejection>> | "toggleUnconfirmed" | "missingPlan"
type Outcome = Issue | "enabledStatus" | "paused"
export type ToggleIssue = { revision: number; reason: Issue }

export function toggleRecovery(reason: Issue, plan: SchedulePlan, planFields: boolean) {
  switch (reason) {
    case "toggleUnconfirmed": return "checkToggle"
    case "noFuture": return planFields || isInstant(plan) ? "adjustValidity" : "edit"
    case "reviewRequired": return "taskRecords"
    case "invalidSchedule": case "invalidEffort": case "invalidModel": case "originUnavailable":
    case "schedule_attachment_unavailable": case "attachmentLimit": case "attachmentUnsupported":
    case "starters.onboarding.unavailable": return "edit"
    default: return "refresh"
  }
}

async function latest(refresh: Refresh) {
  try { return await refresh() } catch { return undefined }
}

// 核对只返回设备当前状态，不把相同版本的旧值当作上次写入成功，也不重新保存。
export async function checkToggle(plan: SchedulePlan, refresh: Refresh): Promise<Outcome> {
  const plans = await latest(refresh)
  if (!plans) return "toggleUnconfirmed"
  const current = plans.find(p => p.id === plan.id)
  if (!current) return "missingPlan"
  if (current.revision < plan.revision || (current.revision === plan.revision && current.enabled !== plan.enabled)) return "toggleUnconfirmed"
  return current.enabled ? "enabledStatus" : "paused"
}

export async function submitToggle(source: Pick<DeviceSchedules, "save">, plan: SchedulePlan, refresh: Refresh): Promise<Outcome> {
  const input = togglePlanInput(plan)
  let acknowledged = false, rejected: ReturnType<typeof scheduleSaveRejection>
  try {
    await source.save(input)
    acknowledged = true
  } catch (error) { rejected = scheduleSaveRejection(error) }
  const plans = await latest(refresh)
  const current = plans?.find(p => p.id === plan.id)
  if (plans && !current) return "missingPlan"
  if (!current || current.revision <= plan.revision) return rejected ?? "toggleUnconfirmed"
  // 冲突时即使别人碰巧切到相同状态也不是本次成功。无回执还须比对紧邻版本的整份配置。
  if (rejected || current.revision !== plan.revision + 1 || current.enabled !== input.enabled || !confirmsSave(input, current, acknowledged)) return "conflict"
  return current.enabled ? "enabledStatus" : "paused"
}
