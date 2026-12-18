import type { DeviceSchedules, SchedulePlan } from "./device-schedules.ts"

type Target = Pick<SchedulePlan, "id" | "revision" | "name">
type Refresh = () => Promise<SchedulePlan[] | undefined> | undefined
export type RemovalResult = "removedPlan" | "removeChanged" | "removeUnknown" | "removeFailed"

// 确认时只认打开菜单时的设备和版本。一次确认最多发送一次，丢失回执后只能重读。
export function scheduleRemoval(source: Pick<DeviceSchedules, "remove" | "results">, { id, revision, name }: Target) {
  let sent = false
  function matches(plans?: SchedulePlan[]) {
    return !!plans?.some(p => p.id === id && p.revision === revision && p.name === name)
  }
  async function check(refresh: Refresh): Promise<RemovalResult> {
    let plans: SchedulePlan[] | undefined
    try { plans = await refresh() } catch { return "removeUnknown" }
    if (plans && !plans.some(p => p.id === id)) {
      if (sent) source.results?.forgetPlan(id)
      return "removedPlan"
    }
    return plans && !matches(plans) ? "removeChanged" : "removeUnknown"
  }
  async function confirm(plans: SchedulePlan[] | undefined, refresh: Refresh): Promise<RemovalResult> {
    if (sent) return check(refresh)
    if (!matches(plans)) return "removeChanged"
    sent = true
    try {
      await source.remove({ id, revision })
    } catch (error) {
      const result = await check(refresh)
      if (result !== "removeUnknown") return result
      if (!(error instanceof Error)) return result
      const code = "code" in error ? error.code : undefined
      if (code !== undefined && code !== -32600 && code !== -32601 && code !== -32602) return result
      if (error.message === "schedule_conflict") return "removeChanged"
      return code !== undefined ? "removeFailed" : result
    }
    source.results?.forgetPlan(id)
    try { await refresh() } catch { /* 删除已确认，目录读取失败不应触发再次删除。 */ }
    return "removedPlan"
  }
  return { name, matches, confirm, check }
}

export function scheduleListSearch(search: string) {
  const params = new URLSearchParams(search)
  for (const key of ["task", "run", "due"]) params.delete(key)
  return params.toString()
}
