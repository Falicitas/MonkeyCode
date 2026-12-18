import { validMachineId, type DeviceTarget } from "./workspace-oauth.ts"
import { scheduleIdentifier, selectedRunFromQuery } from "./schedule-chat.ts"
import { historyGroup, historyTriggers } from "./schedule-history.ts"
import { weekDate } from "./schedule-week.ts"
import { isRecord } from "./device-models.ts"

function single(query: URLSearchParams, key: string) {
  const values = query.getAll(key)
  return values.length === 1 ? values[0] : ""
}

// 只记录页面定位，不保存原 URL、编辑器动作或任意回调参数。两页签的筛选可以同时存在。
function scheduleView(query: URLSearchParams, detail: boolean) {
  if (single(query, "view") !== "schedules" || query.has("session")) return
  const next = new URLSearchParams({ view: "schedules" })
  function keep(key: string, valid: (value: string) => boolean) {
    const value = single(query, key)
    if (value && valid(value)) next.set(key, value)
  }
  keep("tab", v => v === "runs")
  keep("plan", scheduleIdentifier)
  keep("trigger", v => historyTriggers.some(trigger => trigger === v))
  keep("status", v => !!historyGroup(v))
  keep("layout", v => v === "cards" || v === "week")
  keep("day", v => !!weekDate(v))
  keep("filter", v => ["all", "active", "paused"].includes(v))
  for (const key of ["q", "keyword"]) keep(key, v => v.length <= 1024)
  if (detail) keep("task", scheduleIdentifier)
  if (next.has("task")) {
    keep("run", scheduleIdentifier)
    keep("due", v => /^[0-9]+$/.test(v) && Number(v) <= 8.64e15)
  }
  return next.toString()
}

export function deviceAuthorizationTarget(target: DeviceTarget, query: URLSearchParams, from?: unknown): DeviceTarget {
  const { machineId, name, sessionId, projectId } = target
  const device = { machineId, name }
  if (!sessionId) {
    const scheduleSearch = scheduleView(query, true)
    return scheduleSearch ? { ...device, scheduleSearch } : { ...device, projectId }
  }
  const selection = selectedRunFromQuery(query, sessionId, true)
  // 不把歧义链接清洗成有效追问，也不在授权后悄悄改为向普通聊天发送。
  if (query.has("view") || single(query, "session") !== sessionId || selection === null)
    return { ...device, scheduleSearch: "view=schedules" }
  const next = new URLSearchParams({ session: sessionId })
  for (const key of ["schedule", "run"]) {
    const value = single(query, key)
    if (scheduleIdentifier(value)) next.set(key, value)
  }
  const prefix = "/client/devices/" + machineId + "?"
  const scheduleFrom = typeof from === "string" && from.startsWith(prefix)
    ? scheduleView(new URLSearchParams(from.slice(prefix.length)), false) : undefined
  const scheduleReceipt = typeof target.scheduleReceipt === "string" && scheduleIdentifier(target.scheduleReceipt)
    ? target.scheduleReceipt : undefined
  const scheduleSearch = next.has("schedule") || next.has("run") ? next.toString() : undefined
  return { ...device, sessionId, scheduleSearch, scheduleFrom, scheduleReceipt }
}

export function deviceAuthorizationRoute(target: DeviceTarget, user: string) {
  if (!validMachineId(target.machineId)) throw new Error("设备地址无效。")
  const pathname = "/client/devices/" + target.machineId
  // 回调只用同账号、单次兑换的本地目标。再投影一次，兼容只有会话或项目编号的旧记录。
  const session = typeof target.sessionId === "string" ? target.sessionId : ""
  const plain = session ? new URLSearchParams({ session }).toString() : ""
  const query = new URLSearchParams(typeof target.scheduleSearch === "string" ? target.scheduleSearch : plain)
  const from = typeof target.scheduleFrom === "string" ? pathname + "?" + target.scheduleFrom : undefined
  const safe = deviceAuthorizationTarget({ ...target, sessionId: session }, query, from)
  return { pathname, search: safe.scheduleSearch ?? plain, state: {
    name: safe.name, projectId: safe.projectId, from: safe.scheduleFrom ? pathname + "?" + safe.scheduleFrom : undefined,
    // 回执只定位一个详情弹层，不把它与聊天原本的 schedule/run 配对。
    scheduleReceipt: safe.scheduleReceipt && { user, machine: safe.machineId, session, id: safe.scheduleReceipt },
  } }
}

export function restoredScheduleReceipt(state: unknown, user: string, machine: string, session: string) {
  const receipt = isRecord(state) && state.scheduleReceipt
  if (session && isRecord(receipt) && receipt.user === user && receipt.machine === machine && receipt.session === session &&
      typeof receipt.id === "string" && scheduleIdentifier(receipt.id)) return receipt.id
}
