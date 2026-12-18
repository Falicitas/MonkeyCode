import { cronPreset, isScheduleSnapshot, localScheduleZone, scheduleAttachmentRefs, scheduleZone, type DeviceSchedules, type RunReason, type SchedulePlan, type ScheduleSave, type ScheduleTiming } from "./device-schedules.ts"
import type { Project, Session } from "./device-workspace.ts"
import type { ExpertView } from "./device-experts.ts"
import { clockParts, intervalAmount } from "./schedule-ranges.ts"
import { planColors } from "./schedule-color.ts"
import { sameCapturedResources } from "./schedule-origin-resources.ts"

export { planColors, planTint } from "./schedule-color.ts"

// 页面任务可复用自己的执行聊天，只有来自聊天的任务才会绑定原会话的配置。
export function scheduleDestination(plan: SchedulePlan) {
  if (plan.newChat) return "new"
  if (!plan.originSession) return "reuse"
  return plan.rule === "adaptive" ? "adaptive" : "origin"
}

export function pinnedSchedule(plan: SchedulePlan) {
  const target = scheduleDestination(plan)
  return target === "origin" || target === "adaptive"
}

export function canRepairRun(plan: SchedulePlan, reason?: RunReason) {
  if (reason === "schedule_attachment_unavailable") return !!plan.attachments?.length
  if (pinnedSchedule(plan)) return false
  return reason === "model_unavailable" || (reason === "project_unavailable" && !!plan.project)
}

export type ScheduleOrigin = Pick<Session, "id" | "projectId" | "expertId" | "archivedAt" | "title" | "revision">

// 同一设备重连后先等任务列表确认服务身份，再交回旧草稿。旧端允许没有 serverId，但不能混用。
export function scheduleEditorSource(original: DeviceSchedules, connected: DeviceSchedules | undefined, listed: boolean) {
  // 握手阶段的空 serverId 不是旧设备已确认的空标识。
  if (!connected?.scopeReady || !original.scopeReady) return
  if (original === connected || (listed && JSON.stringify(original.scope) === JSON.stringify(connected.scope))) return connected
}

// 原连接可直接读取目录。聊天回执弹窗跨连接保留时，必须先用新目录核对原实例，
// 再向该实例查询具体计划的附件、历史或提交编辑。
export function scheduleReceiptSource(original: DeviceSchedules | undefined, connected: DeviceSchedules | undefined, listed: boolean) {
  if (!original || original === connected) return connected
  return scheduleEditorSource(original, connected, listed)
}

// 切回原会话时设备会重新绑定其项目。已绑定的任务则需要原会话仍在同一项目。
// 目录未确认时不能用新聊天草稿的项目做 @ 搜索，或把其专家显示成原聊天的专家。
export function scheduleOrigin(initial: SchedulePlan, draft: SchedulePlan, chat?: ScheduleOrigin) {
  if (initial.id !== draft.id || initial.originSession !== draft.originSession) return
  if (!pinnedSchedule(draft) || !chat || chat.id !== draft.originSession || chat.archivedAt) return
  if (!initial.newChat && chat.projectId !== initial.project) return
  return chat
}

export function validScheduleProject(draft: SchedulePlan, initial: SchedulePlan, projects: Project[]) {
  // 已有任务可以在目录临时不可读时保留原关联；新选择必须是当前设备确认过的有效项目。
  return !draft.project || pinnedSchedule(draft) || (initial.revision > 0 && initial.id === draft.id && draft.project === initial.project) ||
    projects.some(project => project.id === draft.project && project.cwd.trim() && !project.missing)
}

export type ScheduleProjectDirectory = {
  projects: Project[]
  originChat: (id: string) => ScheduleOrigin | undefined
  loading: boolean
  error: string
}

export function scheduleProjectView(initial: SchedulePlan, draft: SchedulePlan, directory: ScheduleProjectDirectory) {
  // 列表和会话来自同一设备快照。刷新中或失败时，旧数据不能重新授权文件搜索或确认新选择。
  const confirmed = !directory.loading && !directory.error
  const projects = confirmed ? directory.projects : []
  const pinned = pinnedSchedule(draft)
  const source = confirmed && (pinned || pinnedSchedule(initial)) && draft.originSession
    ? scheduleOrigin(initial, pinned ? draft : { ...draft, newChat: false }, directory.originChat(draft.originSession)) : undefined
  const origin = pinned ? source : undefined
  const id = pinned ? origin?.projectId ?? "" : draft.project
  const selected = id ? projects.find(p => p.id === id) : undefined
  return {
    id, origin, projects, originExpert: source?.expertId, originRevision: source?.revision,
    files: selected?.cwd.trim() && !selected.missing ? selected : undefined,
    valid: validScheduleProject(draft, initial, projects),
  }
}

function sameSavedPlan(draft: SchedulePlan, initial: SchedulePlan) {
  return initial.revision > 0 && initial.id === draft.id && initial.revision === draft.revision && initial.originSession === draft.originSession
}

// 切到新聊天时，设备先冻结来源工具限制，再按原串是否变化决定捕获来源还是采用整组草稿。
export function scheduleResourceMode(draft: SchedulePlan, initial: SchedulePlan) {
  const switching = draft.newChat && sameSavedPlan(draft, initial) && pinnedSchedule(initial)
  const snapshot = draft.newChat && !!draft.frozenBuiltinTools && !switching
  return { frozen: switching || snapshot, snapshot, origin: switching ? initial.resources ?? "" : undefined }
}

// 从原聊天切到新聊天时，设备把与旧计划相同的编号（包括空串）解释为从来源重新捕获，
// 不是固定选用旧专家。菜单值用于提交，active 只用于显示和投影关联资源。
export function scheduleExpertChoice(draft: SchedulePlan, initial: SchedulePlan, originExpert?: string) {
  const pinned = pinnedSchedule(draft)
  const inherit = scheduleResourceMode(draft, initial).origin !== undefined ? initial.expert ?? "" : undefined
  const value = pinned ? originExpert : draft.expert ?? ""
  return { value, inherit, originExpert, active: pinned || value === inherit ? originExpert : value }
}

export function validScheduleExpert(draft: SchedulePlan, initial: SchedulePlan, view: ExpertView & { loading?: boolean }) {
  if (!draft.expert || pinnedSchedule(draft) || (sameSavedPlan(draft, initial) && draft.expert === initial.expert)) return true
  return !view.loading && !view.error && view.id === draft.expert && view.listed?.id === draft.expert &&
    !view.listed.issue && !view.listed.syncPending
}

export function scheduleDay(instant: number, zone: string) {
  return new Date(instant).toLocaleDateString("sv-SE", { timeZone: zone })
}

export function localMinute(at: number, zone: string) {
  const clock = new Date(at).toLocaleTimeString("sv-SE", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
  return scheduleDay(at, zone) + "T" + clock
}

export function instantAt(input: string, zone: string, previous: number) {
  const wall = Date.parse(input + "Z")
  if (!Number.isFinite(wall)) return
  // 夏令时回拨时优先保持原时刻的偏移；春季跳过的本地时间不能静默顺延。
  for (const sample of [previous, wall - 86_400_000, wall + 86_400_000]) {
    const minute = Math.floor(sample / 60_000) * 60_000
    const at = wall - (Date.parse(localMinute(minute, zone) + "Z") - minute)
    if (at > 0 && at <= 253402300799999 && localMinute(at, zone) === input) return at
  }
}

export function isInstant(plan: SchedulePlan) {
  return (plan.rule === "once" || scheduleDestination(plan) === "adaptive") &&
    !!plan.at && plan.at > 0 && plan.at <= 253402300799999
}

export function canDuplicateSchedule(plan: SchedulePlan) {
  return plan.revision > 0 && !plan.originSession && !plan.runMode
}

export function duplicateSchedule(plan: SchedulePlan, label: string): SchedulePlan | undefined {
  if (!canDuplicateSchedule(plan)) return
  const suffix = " · " + label
  const name = Array.from(plan.name).slice(0, 48 - Array.from(suffix).length).join("").trimEnd() + suffix
  return { ...structuredClone(plan), name, id: crypto.randomUUID(), revision: 0, enabled: false, next: 0 }
}

export function editSchedule(plan: SchedulePlan, fields: boolean, now = Date.now()) {
  // 绝对时刻和单时刻 cron 已经明确了时间，不能让不可见的旧 clock 卡住编辑器。
  if (!clockParts(plan.clock).valid) {
    const clock = isInstant(plan) ? localMinute(plan.at!, plan.displayZone || plan.zone).slice(11) : cronPreset(plan.rule)?.clock
    if (clock) plan = { ...plan, clock }
  }
  // 复制旧计划时只为缺少起始日的新草稿补日期；单次计划保留原绝对时刻。
  if (fields && !plan.revision && !plan.startDate && plan.rule !== "once") {
    return { ...plan, startDate: scheduleDay(now, plan.zone) }
  }
  if (!fields || plan.rule !== "once" || !isInstant(plan)) return plan
  const zone = plan.displayZone || plan.zone
  const [day, clock] = localMinute(plan.at!, zone).split("T")
  return { ...plan, zone, rule: "daily", startDate: day, endDate: day, clock, expiresAt: undefined }
}

// 以本次打开时转换过的表单为准，不能把单次任务的显示转换、预览刷新当作用户修改。
export function scheduleDraftChanged(original: SchedulePlan, draft: SchedulePlan) {
  if (original === draft) return false
  const keys = Object.keys({ ...original, ...draft }) as (keyof SchedulePlan)[]
  return keys.some(key => {
    if (original[key] === draft[key] || key === "next" || key === "displayZone") return false
    if (key === "mediaModels") return original.mediaModels?.image !== draft.mediaModels?.image ||
      original.mediaModels?.video !== draft.mediaModels?.video
    if (key === "attachments") return (original.attachments?.length ?? 0) !== (draft.attachments?.length ?? 0) ||
      draft.attachments?.some((file, i) => file.uri !== original.attachments?.[i].uri || file.name !== original.attachments?.[i].name)
    return true
  })
}

export function presetCron(preset: string, clock: string) {
  const [hour, minute] = clock.split(":").map(Number)
  const days = preset === "daily" ? "*" : preset === "weekdays" ? "1-5" : preset
  return "cron:" + minute + " " + hour + " * * " + days
}

// 切换规则不沿用损坏的绝对时刻，也不从缺失的时间拼出另一条 cron。
export function changeScheduleRule(plan: SchedulePlan, value: string, clock: string, start: string, today: string, fields: boolean) {
  const cron = plan.rule.startsWith("cron:") && clockParts(clock).valid
  return {
    rule: value === "interval" ? "interval:15m" : cron ? presetCron(value, clock) : value,
    clock, at: undefined,
    ...(value === "interval" && { startDate: plan.startDate || today }),
    ...(plan.rule === "once" && fields && { startDate: start, endDate: start, expiresAt: undefined }),
  }
}

export function validityEnd(plan: SchedulePlan) {
  const expiry = plan.expiresAt ? scheduleDay(plan.expiresAt, plan.zone) : ""
  return expiry && (!plan.endDate || expiry < plan.endDate) ? expiry : plan.endDate || ""
}

export function changeValidity(plan: SchedulePlan, today: string, start: string, end: string): Partial<SchedulePlan> {
  // 旧计划可以没有起始日，截止时刻也可能精确到毫秒。仅修改选中的端点。
  const missing = !plan.startDate && (!plan.revision || plan.rule.startsWith("interval:"))
  return {
    at: undefined,
    ...((missing || start !== (plan.startDate || today)) && { startDate: start }),
    ...(end !== validityEnd(plan) && { endDate: end || undefined, expiresAt: undefined }),
  }
}

export function blankSchedule(options: DeviceSchedules["options"], displayZone?: string, now = Date.now(), day?: string): SchedulePlan | undefined {
  // 独立运行时固定创建者此刻的时区；其他设备按显示时区或设备握手时区排期。
  const zone = options.fixedTimeZone ? localScheduleZone() : displayZone || options.timeZone
  if (!scheduleZone(zone)) return
  return {
    id: crypto.randomUUID(), revision: 0, next: 0, enabled: true,
    name: "", prompt: "", project: "", model: "", effort: "default", notice: "all", newChat: true,
    rule: "daily", clock: "09:00", zone,
    ...(options.fixedTimeZone && { zoneMode: "fixed" }),
    ...(options.planFields && {
      startDate: day || scheduleDay(now, zone), color: [...planColors.keys()][Math.floor(Math.random() * planColors.size)],
    }),
  }
}

export function scheduleTiming(draft: SchedulePlan): ScheduleTiming {
  const { rule, clock, zone, startDate, endDate, endClock } = draft
  return {
    rule, clock, zone,
    ...(draft.zoneMode !== "fixed" && (!draft.originSession || draft.followDeviceZone) && { followDeviceZone: true }),
    ...(startDate && { startDate }), ...(endDate && { endDate }),
    ...(draft.originSession && endClock && { endClock }),
  }
}

export function timingIssue(draft: SchedulePlan, options: DeviceSchedules["options"]) {
  if (draft.rule.startsWith("interval:")) {
    if (!options.intervals || !options.planFields) return "intervalUnsupported"
    if (intervalAmount(draft.rule) === undefined) return "intervalInvalid"
    if (!draft.startDate) return "startDateRequired"
  } else if (draft.rule.startsWith("cron:")) {
    if (draft.rule.slice(5).trim().split(/\s+/).length !== 5) return "invalidCron"
  } else if (!isInstant(draft) && !/^(daily|weekdays|[0-6])$/.test(draft.rule)) return "chooseRule"
  if (!clockParts(draft.clock).valid) return "startTimeRequired"
  if (draft.originSession && draft.endClock && (!clockParts(draft.endClock).valid || draft.endClock < draft.clock)) return "invalidTimeRange"
  if (options.planFields && !draft.revision && !draft.startDate) return "startDateRequired"
  if (draft.startDate && draft.endDate && draft.endDate < draft.startDate) return "invalidDateRange"
  if (draft.zoneMode === "fixed" && !options.fixedTimeZone) return "fixedZoneUnsupported"
  return ""
}

export function knownNextRun(initial: SchedulePlan, draft: SchedulePlan, now = Date.now()) {
  if (!draft.enabled) return
  if (isInstant(draft) || (initial.rule === "once" && draft.rule === "daily" && draft.at)) {
    return draft.at! > now ? draft.at : 0
  }
  // 设备切换时区后，尚未领取的第一期不一定落在新时区的同一钟点。
  if (initial.displayZone && initial.enabled && initial.next > now && initial.at === draft.at &&
      initial.endClock === (draft.originSession ? draft.endClock : undefined) &&
      initial.expiresAt === draft.expiresAt && JSON.stringify(scheduleTiming(initial)) === JSON.stringify(scheduleTiming(draft))) {
    return initial.next
  }
}

export function hasScheduleInput(draft: SchedulePlan) {
  return !!draft.prompt.trim() || !!draft.attachments?.length
}

export function scheduleInput(draft: SchedulePlan, initial?: SchedulePlan, originProject?: string, copyFrom?: ScheduleSave["copyFrom"],
  options?: Pick<DeviceSchedules["options"], "planFields">): ScheduleSave {
  const { id, revision, enabled, next: _next, displayZone: _displayZone, ...spec } = draft
  // 重连后以本次设备能力为准，不把隐藏的颜色字段写给旧版设备。
  if (options && !options.planFields) delete spec.color
  // 与预览一致：结束时刻是来源聊天的执行窗口，不是有效期的截止日期。
  if (!draft.originSession || !draft.endClock) delete spec.endClock
  if (spec.attachments?.length) spec.attachments = scheduleAttachmentRefs(spec.attachments)
  else delete spec.attachments
  // 切回原聊天只沿用来源配置，保留独立草稿以便再次切换。
  if (initial && pinnedSchedule(draft)) {
    spec.project = originProject ?? initial.project
    spec.model = initial.model
    spec.effort = initial.effort
    if (initial.mediaModels === undefined) delete spec.mediaModels
    else spec.mediaModels = initial.mediaModels
    if (initial.expert === undefined) delete spec.expert
    else spec.expert = initial.expert
    if (initial.resources === undefined) delete spec.resources
    else spec.resources = initial.resources
  }
  if (initial?.rule === "once" && draft.rule === "daily" && draft.at) {
    // 单日编辑器只显示到分钟。未动时间时还原原规则和绝对时刻，不丢秒或时区。
    spec.rule = initial.rule
    if (clockParts(initial.clock).valid) spec.clock = initial.clock
    spec.zone = initial.zone
    for (const key of ["startDate", "endDate", "expiresAt"] as const) {
      if (Object.hasOwn(initial, key)) Object.assign(spec, { [key]: initial[key] })
      else delete spec[key]
    }
  }
  const prompt = draft.prompt.trim()
  const name = draft.name.trim() || Array.from(prompt.split("\n", 1)[0] || draft.attachments?.[0]?.name || "").slice(0, 48).join("")
  const input: ScheduleSave = { id, revision, enabled, spec: { ...spec, name, prompt } }
  // 仅复制已保留的设备快照时需要原任务的修订。来源不是任务配置，不能混进 spec。
  if (!revision && copyFrom && spec.attachments?.some(isScheduleSnapshot)) {
    input.copyFrom = { id: copyFrom.id, revision: copyFrom.revision }
  }
  return input
}

export type ScheduleCapture = Pick<SchedulePlan, "expert" | "resources" | "frozenBuiltinTools">

// 新建副本和内置样例在保存事务里生成新 URI。只按本次选中的顺序核对，
// 不能用原快照、重复引用或同名文件补足缺失的附件。修改已有任务则必须原 URI 命中。
function savedAttachments(input: ScheduleSave, current: SchedulePlan) {
  const before = input.spec.attachments ?? [], after = current.attachments ?? []
  if (before.length !== after.length) return false
  const used = new Set(before.map(file => file.uri))
  return before.every((file, i) => {
    const saved = after[i]
    if (saved.name !== file.name) return false
    if (input.revision) return saved.uri === file.uri
    if (isScheduleSnapshot(file) ? !input.copyFrom : !file.uri.startsWith("schedule-sample:")) return false
    if (!isScheduleSnapshot(saved) || used.has(saved.uri)) return false
    used.add(saved.uri)
    return true
  })
}

function savedField(key: string, value: unknown) {
  // Go 省略零值，结构体和 map 的键顺序也可能不同。空名单、数组顺序和资源原串仍有语义。
  if ((key === "followDeviceZone" && value === false) || ((key === "at" || key === "expiresAt") && value === 0)) return ""
  if ((key === "mediaModels" || key === "frozenBuiltinTools") && value && typeof value === "object") {
    const fields = Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    return JSON.stringify(fields)
  }
  return value === undefined || value === "" ? "" : JSON.stringify(value)
}

export function confirmsSave(input: ScheduleSave, current: SchedulePlan, acknowledged: boolean, capture?: ScheduleCapture) {
  // 即使写入有回执，也不能拿后续编辑的执行状态或排期展示本次保存结果。
  if (input.id !== current.id || current.revision !== input.revision + 1 || current.enabled !== input.enabled) return false
  if (acknowledged) return true
  if (!savedAttachments(input, current)) return false
  const { id: _id, revision: _revision, enabled: _enabled, next: _next, displayZone: _zone, ...spec } = current
  const expected = new Map(Object.entries(input.spec))
  const actual = new Map(Object.entries(spec))
  expected.delete("attachments")
  actual.delete("attachments")
  const { rule, zoneMode, originSession, followDeviceZone, startDate, endDate } = input.spec
  // 设备仅对跟随设备的重复日历规则重算时区；单日、间隔及绝对时刻的起点不可换算。
  if (current.displayZone && current.zone === current.displayZone && zoneMode !== "fixed" && (!originSession || followDeviceZone) &&
      rule !== "once" && rule !== "adaptive" && !rule.startsWith("interval:") && !(startDate && startDate === endDate)) {
    expected.set("zone", current.zone)
  }
  if (capture) {
    // 切出原聊天会由设备重新捕获。只比对提交当时已核实的快照，不能拿之后的来源内容猜测成功。
    if (!input.spec.newChat || !input.spec.originSession || capture.expert === undefined || !capture.frozenBuiltinTools ||
        capture.resources === undefined || !sameCapturedResources(capture.resources, spec.resources ?? "")) return false
    expected.set("expert", capture.expert)
    expected.set("frozenBuiltinTools", capture.frozenBuiltinTools)
    expected.delete("resources")
    actual.delete("resources")
  }
  return [...new Set([...expected.keys(), ...actual.keys()])].every(key =>
    savedField(key, expected.get(key)) === savedField(key, actual.get(key)))
}

export type SaveCheck = { input: ScheduleSave; acknowledged: boolean; capture?: ScheduleCapture }

// 只读本次提交的目标。断线或读失败保留核对入口，其他版本只允许用户主动载入。
export async function checkScheduleResult(check: SaveCheck, refresh: () => Promise<SchedulePlan[] | undefined> | undefined,
  active: () => boolean) {
  if (!active()) return
  const { input, acknowledged, capture } = check
  let plans: SchedulePlan[] | undefined
  try { plans = await refresh() } catch { return }
  if (!active()) return
  const plan = plans?.find(p => p.id === input.id)
  if (!plan || plan.revision <= input.revision) return
  return { plan, confirmed: confirmsSave(input, plan, acknowledged, capture) }
}
