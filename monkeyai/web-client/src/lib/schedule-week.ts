import { runStatus, scheduleAttachments, type DeviceSchedules, type SchedulePlan, type ScheduleSlot, type ScheduleWindow } from "./device-schedules.ts"
import { calendarTarget, twoDigits } from "./schedule-ranges.ts"

export type ScheduleLayout = "week" | "cards"
export const layoutKey = "monkeyai.schedules.layout"
export function preferredLayout(): ScheduleLayout {
  try { return localStorage.getItem(layoutKey) === "week" ? "week" : "cards" }
  catch { return "cards" }
}

export function weekVisible(params: URLSearchParams, preferred: ScheduleLayout, supported: boolean) {
  // 带日期的旧链接直接打开该周，不覆盖用户主动切换的视图偏好。
  const layout = params.get("layout") ?? (params.has("day") ? "week" : preferred)
  return supported && layout === "week" && params.get("tab") !== "runs"
}

export function dayKey(date: Date) {
  return [date.getFullYear(), twoDigits(date.getMonth() + 1), twoDigits(date.getDate())].join("-")
}

export function localDay(day: Date, delta = 0) {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + delta)
}

export function weekDate(key: string | null) {
  if (key && /^\d{4}-\d\d-\d\d$/.test(key) && key >= "1970-01-01") {
    const day = new Date(key + "T00:00:00")
    if (dayKey(day) === key) return day
  }
}

export function selectedDay(key: string | null, now = new Date()) {
  return weekDate(key) ?? localDay(now)
}

// 月历按当地日期查询，越界或本地不存在的日期不能触发回退到今天。未处理的按键留给按钮和弹层。
export function weekDateTarget(day: string, key: string, language: string, shift = false) {
  const target = calendarTarget(day, key, language, shift)
  if (target === undefined) return
  return weekDate(target) ? target : ""
}

// 时间轴按浏览器本地时间排列，不能用固定的 168 小时推算下一周。
export function scheduleWeek(day: Date) {
  const monday = localDay(day, -((day.getDay() + 6) % 7))
  const dates = Array.from({ length: 7 }, (_, i) => localDay(monday, i))
  return { dates, start: Math.max(0, +monday), end: Math.min(253402300799999, +localDay(monday, 7)) }
}

// 目录与时刻一起刷新，避免把新计划套在上次的排期上。周历读取失败不影响用目录核验写入。
export async function readScheduleList(source: Pick<DeviceSchedules, "list" | "calendar">, signal: AbortSignal, range?: ScheduleWindow) {
  signal.throwIfAborted()
  const [plans, slots] = await Promise.allSettled([
    source.list(signal), range && source.calendar(range, signal),
  ])
  signal.throwIfAborted()
  if (plans.status === "rejected") throw plans.reason
  return { plans: plans.value, slots: slots.status === "fulfilled" ? slots.value : undefined }
}

export function slotSearch(search: string, id: string, slot?: ScheduleSlot) {
  const params = new URLSearchParams(search)
  params.set("task", id)
  params.delete("run")
  params.delete("due")
  if (slot && slot.plan === id) {
    params.set("due", String(slot.due))
    if (slot.runId) params.set("run", slot.runId)
  }
  return params.toString()
}

export function createdWeekSlot(search: string, plan: SchedulePlan) {
  if (!plan.enabled || plan.next <= 0) return
  const params = new URLSearchParams(search)
  params.set("day", dayKey(new Date(plan.next)))
  params.delete("filter")
  params.delete("q")
  return { search: params.toString(), focus: { id: plan.id, due: plan.next } }
}

export const hourHeight = 64
export const folderHeight = 108
const bodyLineHeight = 16
export const timelineTop = (date: Date) => (date.getHours() * 60 + date.getMinutes()) * hourHeight / 60

function dayEntry(plan: SchedulePlan, slots: ScheduleSlot[]) {
  const first = slots[0]
  const date = new Date(first.due)
  const attachment = scheduleAttachments(plan)[0]
  // 间隔任务从首个时刻开始展示，结果只看当天最后一次有回执的排期。
  const latest = slots.findLast(slot => slot.runId || slot.runStatus) ?? first
  const status = latest.runStatus ? runStatus({ status: latest.runStatus, detail: latest.runDetail ?? "" }) : undefined
  const interval = plan.rule.startsWith("interval:")
  return {
    plan, date, slots, attachment, status, top: timelineTop(date), runId: latest.runId,
    key: plan.id + ":" + first.due, target: interval ? undefined : first,
    minHeight: 80 + (plan.prompt.trim() ? bodyLineHeight + 2 : 0) + (attachment ? 36 : 0),
  }
}

export type WeekEntry = ReturnType<typeof dayEntry>
export type WeekGroup = { top: number; bottom: number; items: WeekEntry[] }

// 只借用到下一项之前的完整行，摘要行数不反过来改变分组。
export function weekCardLines(item: WeekEntry, nextTop: number) {
  const spare = nextTop - item.top - item.minHeight
  return Math.max(1, Math.min(3, 1 + Math.floor(spare / bodyLineHeight)))
}

function groupDay(slots: ScheduleSlot[], plans: Map<string, SchedulePlan>) {
  const series = new Map<string, ScheduleSlot[]>()
  const entries: WeekEntry[] = []
  for (const slot of slots.sort((a, b) => a.due - b.due)) {
    const plan = plans.get(slot.plan)!
    if (!plan.rule.startsWith("interval:")) entries.push(dayEntry(plan, [slot]))
    else {
      const list = series.get(slot.plan)
      if (list) list.push(slot)
      else series.set(slot.plan, [slot])
    }
  }
  for (const [id, list] of series) entries.push(dayEntry(plans.get(id)!, list))
  const groups: WeekGroup[] = []
  for (const item of entries.sort((a, b) => a.top - b.top || +a.date - +b.date)) {
    const last = groups.at(-1)
    if (!last || item.top >= last.bottom) {
      groups.push({ top: item.top, bottom: item.top + item.minHeight, items: [item] })
    } else {
      last.items.push(item)
      // 折叠后以文件夹实际高度为准，不把后面可以独立放置的卡片也并进来。
      last.bottom = Math.max(last.top + folderHeight, item.top + 4)
    }
  }
  return groups
}

export function weekGroups(dates: Date[], plans: SchedulePlan[], slots: ScheduleSlot[], query: string, now: number) {
  const needle = query.trim().toLocaleLowerCase()
  const visible = new Map(plans.filter(plan => !needle || (plan.name + " " + plan.prompt).toLocaleLowerCase().includes(needle))
    .map(plan => [plan.id, plan]))
  const days = new Map(dates.map(date => [+date, [] as ScheduleSlot[]]))
  for (const slot of slots) {
    const plan = visible.get(slot.plan)
    if (!plan || (slot.planOnly && (!plan.enabled || slot.due > now))) continue
    days.get(+localDay(new Date(slot.due)))?.push(slot)
  }
  return dates.map(date => groupDay(days.get(+date)!, visible))
}

export function focusGroup(groups: WeekGroup[], focus?: { id: string; due: number }) {
  if (focus) return groups.find(group => group.items.some(item =>
    item.plan.id === focus.id && item.slots.some(slot => slot.due === focus.due)))
}

// 旧内核没有容器查询。首帧定位和后续侧栏拖动都以周历边框宽度为准，不受滚动条显隐影响。
export function watchWeekLayout(node: HTMLElement) {
  function measure() {
    const width = node.offsetWidth
    if (width > 0) node.toggleAttribute("data-single-day", width <= 680)
  }
  measure()
  const observer = new ResizeObserver(measure)
  observer.observe(node)
  return () => observer.disconnect()
}

// 同一周共用时间轴。换日和后台刷新保留用户滚动的位置，新建定位等对应排期出现后只执行一次。
export function weekPosition() {
  let positioned = "", lastFocus = ""
  return (view: string, earliest: number, selected: number | undefined, focusKey: string, focusTop?: number) => {
    if (!Number.isFinite(earliest)) { positioned = ""; return }
    const created = focusKey && focusKey !== lastFocus && focusTop !== undefined
    if (view === positioned && !created) return
    positioned = view
    if (created) {
      lastFocus = focusKey
      return focusTop
    }
    return selected ?? earliest
  }
}
