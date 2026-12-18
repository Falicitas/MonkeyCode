import { isRecord } from "./device-models.ts"
import { onboardingSampleName } from "./schedule-starters.ts"
import { DEFAULT_LANGUAGE, matchSupportedLanguage } from "../i18n/language.ts"
import scheduleText from "../i18n/schedule.json" with { type: "json" }
import type { ScheduleModels } from "./schedule-models.ts"
import type { ScheduleModelSettings } from "./schedule-model-settings.ts"
import type { ScheduleNotice, ScheduleResults } from "./schedule-notices.ts"
import type { ReadScheduleOrigin } from "./schedule-origin-resources.ts"

export type ScheduleAttachment = { name: string; uri: string; preview?: { image?: string; text?: string } }

export type ScheduleSpec = {
  name: string
  prompt: string
  project: string
  newChat: boolean
  model: string
  effort: string
  notice: string
  expert?: string
  resources?: string
  frozenBuiltinTools?: { whitelist?: string[]; blacklist?: string[] }
  mediaModels?: { image?: string; video?: string }
  rule: string
  clock: string
  endClock?: string
  zone: string
  zoneMode?: "fixed"
  followDeviceZone?: boolean
  originSession?: string
  runMode?: string
  at?: number
  expiresAt?: number
  color?: string
  startDate?: string
  endDate?: string
  attachments?: ScheduleAttachment[]
  files?: string[]
}

export type SchedulePlan = ScheduleSpec & {
  id: string
  revision: number
  enabled: boolean
  next: number
  displayZone?: string
}

export type ScheduleSave = {
  id: string; revision: number; enabled: boolean; spec: ScheduleSpec
  copyFrom?: Pick<SchedulePlan, "id" | "revision">
}
export type ScheduleTiming = Pick<ScheduleSpec, "rule" | "clock" | "zone" | "startDate" | "endDate" | "endClock" | "followDeviceZone">

export function scheduleZone(value: unknown): value is string {
  if (typeof value !== "string" || !value || /^[+-]/.test(value)) return false
  try { new Intl.DateTimeFormat("zh-CN", { timeZone: value }); return true } catch { return false }
}

export function localScheduleZone() {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    return scheduleZone(zone) ? zone : undefined
  } catch { return undefined }
}

const utf8 = new TextEncoder()
function validAttachmentName(name: unknown): name is string {
  return typeof name === "string" && !!name.trim() && !/[/\\\p{Cc}]/u.test(name) && utf8.encode(name).length <= 1024
}

export function scheduleOptions(caps: Record<string, unknown>) {
  // 空清单表示支持旧版内置样例；未协商附件或样例能力时不可使用该模板。
  const files = isRecord(caps.onboardingSampleFiles) ? caps.onboardingSampleFiles : {}
  const onboardingSampleFiles = caps.attachments === true && caps.onboardingSamples === true
    ? new Map(Object.entries(files).filter((pair): pair is [string, string] => validAttachmentName(pair[1]))) : undefined
  return {
    attachments: caps.attachments === true,
    onboardingSampleFiles,
    calendar: caps.calendar === true,
    recoveredNotices: caps.recoveredNotices === true,
    runFollowUp: caps.runFollowUp === true,
    copyAttachments: caps.attachments === true && caps.copyAttachments === true,
    timeZone: scheduleZone(caps.timeZone) ? caps.timeZone : undefined,
    fixedTimeZone: caps.fixedTimeZone === true,
    planFields: caps.planFields === true,
    customColors: caps.customColors === true,
    mediaModels: caps.mediaModels === true,
    intervals: caps.intervals === true,
  }
}

export const runLabels = {
  created: "status_created", running: "status_running", idle: "status_success",
  interrupted: "status_interrupted", error: "status_error",
} as const
export type ScheduleRun = {
  id: string
  plan: string
  name: string
  due: number
  started: number
  status: string
  detail: string
  manual: boolean
  session: string
  sessionStatus?: keyof typeof runLabels
  sessionStatusUnavailable?: boolean
  notStarted?: boolean
  anchor?: string
  color?: string
  removable?: boolean
  missedCount?: number
}

export type ScheduleSession = Pick<ScheduleRun, "id" | "plan" | "session">

export type ScheduleWindow = { start: number; end: number }
export type ScheduleSlot = {
  plan: string; due: number; runId?: string; runStatus?: string; runDetail?: string; planOnly?: boolean
}

export function checkCalendarWindow({ start, end }: ScheduleWindow) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > 253402300799999 ||
    end <= start || end - start > 8 * 86400000) throw new Error("invalid_schedule_range")
}

export function readScheduleCalendar(result: unknown, { start, end }: ScheduleWindow): ScheduleSlot[] {
  if (!Array.isArray(result)) throw new Error("设备返回的周历无效。")
  const slots: ScheduleSlot[] = []
  for (const value of result) {
    if (!isRecord(value) || typeof value.plan !== "string" || !value.plan.trim() || typeof value.due !== "number" ||
      !Number.isSafeInteger(value.due) || value.due < start || value.due >= end ||
      ![value.runId, value.runStatus, value.runDetail].every(v => v === undefined || typeof v === "string") ||
      (value.planOnly !== undefined && typeof value.planOnly !== "boolean")) throw new Error("设备返回的排期无效。")
    const { plan, due } = value
    // 旧版设备内嵌整条回执。只取周历需要的字段，手动运行不占用定时排期。
    const legacy = value.run === undefined ? undefined : readScheduleRuns([value.run], plan)[0]
    if (legacy?.manual) continue
    if (legacy && value.runId && value.runId !== legacy.id) throw new Error("排期与运行记录不匹配。")
    const slot: ScheduleSlot = { plan, due }
    if (value.planOnly) slot.planOnly = true
    const id = value.runId ?? legacy?.id, status = value.runStatus ?? legacy?.status, detail = value.runDetail ?? legacy?.detail
    if (typeof id === "string" && id.trim()) slot.runId = id
    if (typeof status === "string" && status) slot.runStatus = status
    if (typeof detail === "string" && detail) slot.runDetail = detail
    slots.push(slot)
  }
  return slots
}

export function scheduleSession(value: unknown): ScheduleSession | undefined {
  if (!isRecord(value)) return
  const { id, plan, session } = value
  if (typeof id === "string" && id.trim() && typeof plan === "string" && plan.trim() &&
    typeof session === "string" && session.trim()) return { id, plan, session }
}

export type DeviceSchedules = {
  readonly scope: readonly [origin: string, user: string, server: string, machine: string]
  readonly scopeReady: boolean
  ensureScope(): Promise<void>
  options: ReturnType<typeof scheduleOptions>
  originResources?: ReadScheduleOrigin
  modelSettings?: ScheduleModelSettings
  models(signal: AbortSignal): Promise<ScheduleModels>
  list(signal: AbortSignal): Promise<SchedulePlan[]>
  calendar(range: ScheduleWindow, signal: AbortSignal): Promise<ScheduleSlot[]>
  preview(timing: ScheduleTiming, signal: AbortSignal): Promise<number>
  save(input: ScheduleSave): Promise<void>
  remove(target: Pick<SchedulePlan, "id" | "revision">): Promise<void>
  run(input: { id: string; requestId: string }): Promise<ScheduleRun>
  review(id: string): Promise<void>
  removeRun(target: Pick<ScheduleRun, "plan" | "id">): Promise<void>
  onSessionReady(listener: (run: ScheduleSession) => void): () => void
  canOpenSession(session: string): boolean
  onFinished(listener: (notice: ScheduleNotice) => void): () => void
  results?: ScheduleResults
  runs(params: { id?: string; run?: string; historyOnly?: boolean }, signal: AbortSignal): Promise<ScheduleRun[]>
  attachmentPreviews(id: string, signal: AbortSignal): Promise<Map<string, string>>
  onChange(listener: (sessionListChanged: boolean, fromWriter: boolean) => void): () => void
}

export function sessionReadLimit(meta: unknown) {
  if (!isRecord(meta) || !isRecord(meta.sessionReads) || meta.sessionReads.version !== 1) return
  const { maxBytes } = meta.sessionReads
  if (typeof maxBytes === "number" && Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= 256 * 1024 * 1024) return maxBytes
}

export function supportsSchedules(meta: unknown): meta is { schedules: Record<string, unknown> } {
  return isRecord(meta) && isRecord(meta.schedules) && meta.schedules.version === 1 &&
    meta.schedules.httpReads === true && !!sessionReadLimit(meta)
}

// 旧会话提醒由原聊天引擎管理，只要求会话读取权限，不依赖任务库或文件授权。
export function supportsSessionReminders(meta: unknown) {
  return isRecord(meta) && isRecord(meta.sessionReminders) && meta.sessionReminders.version === 1 && !!sessionReadLimit(meta)
}

export type SessionReminder = {
  sessionId: string; id: string; prompt: string; rule: string; next: number; stopped: boolean
}
export type SessionReminders = { items: SessionReminder[]; unreadable: number }
export type ReadReminders = {
  (signal: AbortSignal): Promise<SessionReminders>
  available: (sessionId: string) => boolean
}

export function readSessionReminders(value: unknown): SessionReminders {
  function valid(item: unknown): item is SessionReminder {
    return isRecord(item) && [item.sessionId, item.id, item.prompt].every(v => typeof v === "string" && !!v.trim()) &&
      typeof item.rule === "string" && typeof item.stopped === "boolean" && timestamp(item.next)
  }
  if (!isRecord(value) || !Number.isSafeInteger(value.unreadable) || Number(value.unreadable) < 0 ||
    !Array.isArray(value.items) || !value.items.every(valid)) throw new Error("设备返回的会话提醒无效。")
  return { items: value.items, unreadable: Number(value.unreadable) }
}

function timestamp(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15
}

export function readSchedulePreview(value: unknown, requestedAt: number) {
  if (typeof value !== "number" || !timestamp(value) || (value > 0 && value <= requestedAt)) {
    throw new Error("设备返回的下次运行时间无效。")
  }
  return value
}

function validAttachment(file: unknown) {
  return isRecord(file) && typeof file.name === "string" && typeof file.uri === "string" &&
    (file.preview === undefined || (isRecord(file.preview) &&
      [file.preview.image, file.preview.text].every(v => v === undefined || typeof v === "string")))
}

function strings(value: unknown) {
  return Array.isArray(value) && value.every(v => typeof v === "string")
}

function validDate(value: unknown) {
  if (value === undefined || value === "") return true
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false
  const date = new Date(value + "T00:00:00Z")
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value)
}

export function readSchedulePlans(result: unknown): SchedulePlan[] {
  const zones = new Set<string>()
  const ids = new Set<string>()
  function validZone(zone: unknown) {
    if (typeof zone !== "string" || !zone) return false
    if (!zones.has(zone)) {
      if (!scheduleZone(zone)) return false
      zones.add(zone)
    }
    return true
  }
  function valid(row: unknown): row is SchedulePlan {
    if (!isRecord(row) || typeof row.id !== "string" || !row.id || ids.has(row.id)) return false
    ids.add(row.id)
    return Number.isSafeInteger(row.revision) && Number(row.revision) > 0 && typeof row.enabled === "boolean" &&
      timestamp(row.next) &&
      typeof row.newChat === "boolean" &&
      [row.name, row.prompt, row.rule, row.clock, row.project, row.model, row.effort, row.notice].every(v => typeof v === "string") &&
      validDate(row.startDate) && validDate(row.endDate) &&
      [row.originSession, row.runMode, row.expert, row.resources, row.color, row.endClock]
        .every(v => v === undefined || typeof v === "string") &&
      (row.followDeviceZone === undefined || typeof row.followDeviceZone === "boolean") &&
      (row.zoneMode === undefined || (row.zoneMode === "fixed" && !row.followDeviceZone)) &&
      [row.at, row.expiresAt].every(v => v === undefined || timestamp(v)) &&
      (row.mediaModels === undefined || (isRecord(row.mediaModels) &&
        [row.mediaModels.image, row.mediaModels.video].every(v => v === undefined || typeof v === "string"))) &&
      (row.frozenBuiltinTools === undefined || (isRecord(row.frozenBuiltinTools) &&
        [row.frozenBuiltinTools.whitelist, row.frozenBuiltinTools.blacklist].every(v => v === undefined || strings(v)))) &&
      (row.files === undefined || strings(row.files)) &&
      (row.attachments === undefined || (Array.isArray(row.attachments) && row.attachments.every(validAttachment))) &&
      validZone(row.zone) && (row.displayZone === undefined || row.displayZone === "" || validZone(row.displayZone))
  }
  if (!Array.isArray(result) || !result.every(valid)) throw new Error("设备返回的定时任务列表无效。")
  return result
}

export function canTogglePlan(plan: SchedulePlan) {
  return !plan.enabled || plan.next > 0
}

// 预览由设备按快照顺序生成，不是附件身份的一部分。
export function scheduleAttachmentRefs(files?: ScheduleAttachment[]) {
  return files?.length ? files.map(({ name, uri }) => ({ name, uri })) : undefined
}

export function isScheduleSnapshot(file: ScheduleAttachment) {
  return /^schedule-attachment:[a-zA-Z0-9_-]+$/.test(file.uri)
}

const attachmentErrors = {
  schedule_copy_unsupported: "copyUnsupported",
  schedule_attachment_unsupported: "attachmentUnsupported",
  schedule_attachment_limit: "attachmentLimit",
  schedule_attachment_unavailable: "schedule_attachment_unavailable",
  schedule_sample_unsupported: "starters.onboarding.unavailable",
} as const

class AttachmentRejection extends Error {
  readonly reason: typeof attachmentErrors[keyof typeof attachmentErrors]
  readonly index?: number
  constructor(code: keyof typeof attachmentErrors, index?: number) {
    super(code)
    this.reason = attachmentErrors[code]
    this.index = index
  }
}

// 远程保存不支持本地路径或聊天上传编号。内容大小和快照归属仍由设备在事务内核实。
export function scheduleAttachmentIssue(plan: Pick<SchedulePlan, "id" | "revision" | "attachments">,
  options: DeviceSchedules["options"], copyFrom?: ScheduleSave["copyFrom"]) {
  const files = plan.attachments ?? []
  const invalid = "schedule_attachment_unavailable"
  if (copyFrom && !options.copyAttachments) return new AttachmentRejection("schedule_copy_unsupported")
  if (files.length && !options.attachments) return new AttachmentRejection("schedule_attachment_unsupported")
  if (files.length > 16) return new AttachmentRejection("schedule_attachment_limit")
  if (copyFrom && (plan.revision !== 0 || !copyFrom.id.trim() || copyFrom.id === plan.id ||
      !Number.isSafeInteger(copyFrom.revision) || copyFrom.revision < 1 || !files.some(isScheduleSnapshot))) return new AttachmentRejection(invalid)
  for (const [index, file] of files.entries()) {
    if (!validAttachmentName(file.name)) return new AttachmentRejection(invalid, index)
    if (isScheduleSnapshot(file)) {
      if (!plan.revision && !copyFrom) return new AttachmentRejection(invalid, index)
    } else {
      if (!file.uri.startsWith("schedule-sample:")) return new AttachmentRejection(invalid, index)
      if (!options.onboardingSampleFiles) return new AttachmentRejection("schedule_sample_unsupported", index)
      if (onboardingSampleName(file.uri, options.onboardingSampleFiles) !== file.name) return new AttachmentRejection(invalid, index)
    }
  }
}

// 模型下线时，设备只允许与原 Spec 完全相等的暂停，比较发生在重新生成预览之前。
// 仅保留设备可生成的首个快照预览；不从详情缩略图、路径或其他附件补内容。
function pausePreview({ uri, name, preview }: ScheduleAttachment) {
  if (!preview || !/^schedule-attachment:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(uri)) return
  const { text, image } = preview
  if (image === undefined && text && text.length <= 192 && Array.from(text).length <= 96 &&
      !/\p{Cc}/u.test(text) && /\.(txt|md|csv|tsv|json|log)$/i.test(name)) return { text }
  if (text === undefined && image && image.length <= 32768 && thumbnail(image) && image.startsWith("data:image/jpeg;base64,/9j/") &&
      /\.(png|jpe?g|gif|webp)$/i.test(name)) return { image }
}

export function togglePlanInput(plan: SchedulePlan): ScheduleSave {
  if (!canTogglePlan(plan)) throw new Error("schedule_no_future_run")
  // 启停也是整份计划写入。剔除设备生成的字段，保留来源、冻结资源和未识别的新字段。
  const { id, revision, enabled, next: _next, displayZone: _displayZone, ...spec } = plan
  const first = spec.attachments?.[0]
  const attachments: ScheduleAttachment[] | undefined = scheduleAttachmentRefs(spec.attachments)
  if (first && attachments && enabled && (spec.model || spec.effort !== "default" || spec.mediaModels?.image || spec.mediaModels?.video)) {
    const preview = pausePreview(first)
    if (preview) attachments[0].preview = preview
  }
  if (spec.attachments) spec.attachments = attachments
  return { id, revision, enabled: !enabled, spec }
}

export function checkScheduleSave(input: ScheduleSave, capabilities: Record<string, unknown>) {
  const { spec } = input
  const issue = scheduleAttachmentIssue({ id: input.id, revision: input.revision, attachments: spec.attachments },
    scheduleOptions(capabilities), input.copyFrom)
  if (issue) throw issue
  if (spec.zoneMode === "fixed" && capabilities.fixedTimeZone !== true) throw new Error("schedule_fixed_zone_unsupported")
  if (spec.mediaModels && capabilities.mediaModels !== true) throw new Error("schedule_media_unsupported")
}

// 本地能力检查在发送前失败；设备的参数/请求拒绝也不会写入。内部错误、超时和无效回执只能核对。
export function scheduleSaveRejection(error: unknown) {
  if (!(error instanceof Error)) return
  if (error instanceof AttachmentRejection) return error.reason
  if ("code" in error && error.code !== -32600 && error.code !== -32601 && error.code !== -32602) return
  switch (error.message) {
    case "schedule_fixed_zone_unsupported": return "fixedZoneUnsupported"
    case "schedule_media_unsupported": return "mediaUnsupported"
    case "schedule_attachment_unsupported": return "attachmentUnsupported"
    case "schedule_sample_unsupported": return "starters.onboarding.unavailable"
    case "schedule_copy_unsupported": return "copyUnsupported"
  }
  if (!("code" in error)) return
  switch (error.message) {
    case "schedule_conflict": return "conflict"
    case "invalid_schedule": return "invalidSchedule"
    case "session_unavailable": return "originUnavailable"
    case "schedule_no_future_run": return "noFuture"
    case "schedule_review_required": return "reviewRequired"
    case "schedule_attachment_unavailable": return "schedule_attachment_unavailable"
    case "schedule_attachment_limit": return "attachmentLimit"
    case "unsupported_thinking_effort": return "invalidEffort"
    case "model_unavailable": return "invalidModel"
    default: return "saveRejected"
  }
}

// 轮询复用当前读取；通知和写回执要求一次更新的快照。写入方等待该快照后再解锁。
export function scheduleReader<T>(read: (signal: AbortSignal) => Promise<T>, apply: (value: T | undefined) => void) {
  const controller = new AbortController()
  let pending: Promise<T | undefined> | undefined
  let invalidated = false
  async function snapshot() {
    try { return await read(controller.signal) } catch { return undefined }
  }
  async function load() {
    try {
      while (!controller.signal.aborted) {
        invalidated = false
        const value = await snapshot()
        if (controller.signal.aborted) return
        if (invalidated) continue
        apply(value)
        if (!invalidated && !controller.signal.aborted) return value
      }
    } finally {
      // 发布快照与释放读口必须在同一轮完成。否则紧随其后的写回执会复用已经结束的旧查询。
      pending = undefined
    }
  }
  function run(force = false) {
    if (controller.signal.aborted) return Promise.resolve(undefined)
    if (!pending) pending = load()
    else if (force) invalidated = true
    return pending
  }
  return { run, refresh: () => run(true), stop: () => controller.abort() }
}

export function readScheduleRuns(result: unknown, planId?: string): ScheduleRun[] {
  function valid(row: unknown): row is ScheduleRun {
    return isRecord(row) && (!planId || row.plan === planId) &&
      [row.id, row.plan, row.status].every(v => typeof v === "string" && !!v.trim()) &&
      [row.name, row.detail].every(v => typeof v === "string") &&
      typeof row.session === "string" && (!row.session || !!row.session.trim()) &&
      timestamp(row.due) && timestamp(row.started) && typeof row.manual === "boolean" &&
      [row.color, row.anchor].every(v => v === undefined || typeof v === "string") &&
      [row.notStarted, row.removable, row.sessionStatusUnavailable].every(v => v === undefined || typeof v === "boolean") &&
      (row.sessionStatus === undefined || (typeof row.sessionStatus === "string" && Object.hasOwn(runLabels, row.sessionStatus))) &&
      (row.missedCount === undefined || (Number.isSafeInteger(row.missedCount) && Number(row.missedCount) >= 0))
  }
  if (!Array.isArray(result) || !result.every(valid) || new Set(result.map(r => r.id)).size !== result.length)
    throw new Error("设备返回的运行记录无效。")
  return result
}

// 排队、错过与核查回执不代表会话已执行；读取失败时也不能推断成功或失败。
export function runStatus(run: Pick<ScheduleRun, "status" | "sessionStatus" | "sessionStatusUnavailable" | "notStarted" | "detail">): keyof typeof runLabels | undefined {
  if (run.sessionStatusUnavailable) return
  if (run.sessionStatus) return run.sessionStatus
  if (run.notStarted) return
  switch (run.status) {
    case "created": return "created"
    case "waiting": case "running": return "running"
    case "completed": case "idle": return "idle"
    case "interrupted": return "interrupted"
    case "error": return "error"
    case "failed": return run.detail === "adaptive_decision_missing" ? "idle" : "error"
  }
}

export function latestRun(runs: ScheduleRun[]) {
  return runs.reduce<ScheduleRun | undefined>((latest, run) => !latest || latest.due < run.due ? run : latest, undefined)
}

// detail 既可能是执行错误，也可能是重启回执、跳过原因或正常结束标记。不能直接拿设备文本查词表。
const launchFailures = [
  "session_creation_failed", "input_not_sent", "project_unavailable", "account_unavailable",
  "session_unavailable", "model_unavailable", "schedule_attachment_unavailable",
] as const

// 即时 RunReceipt 不带历史查询派生的 notStarted。仅在已确认且无会话的终态使用相同的排除规则。
export function excludedFromRunHistory(run: ScheduleRun) {
  if (run.status === "unknown") return false
  return !!run.notStarted || ["missed", "cancelled", "skipped"].includes(run.status) ||
    (run.status === "failed" && launchFailures.some(key => key === run.detail))
}

const runFailures = [
  ...launchFailures, "adaptive_decision_missing", "engine_reported_failure",
  "engine_cancelled", "engine_timeout", "engine_no_result", "engine_internal", "session_running", "session_missing",
  "context_overflow", "tool_name_rejected", "upstream_unauthorized", "upstream_rate_limited", "upstream_rejected", "upstream_unavailable",
  "schedule_verification_missing", "schedule_verification_limit", "schedule_verification_timeout", "schedule_review_service_error",
  "schedule_review_invalid_report", "schedule_review_truncated", "schedule_review_cancelled", "schedule_requirements_unmet",
] as const satisfies readonly (keyof typeof scheduleText["zh-CN"])[]

function pendingReason({ status, detail }: ScheduleRun) {
  switch (status) {
    case "queued": case "starting": case "cancelled": return status
    case "missed": return detail === "offline" ? "offline" : "missed"
    case "skipped": return detail === "session_busy" || detail === "busy" ? detail : "skipped"
    case "unknown": return "unknown"
  }
}

export function runDetailReason(run: ScheduleRun) {
  if (run.sessionStatusUnavailable) return "statusUnavailable"
  if (!run.notStarted || run.sessionStatus) return
  return pendingReason(run) ?? launchFailures.find(key => key === run.detail) ?? "notRun"
}

// 原因与会话状态分开：例如回答已完成，但自动跟进未能安排下一轮。
export function runReason(run: ScheduleRun) {
  const unavailable = runDetailReason(run)
  if (unavailable) return unavailable
  const { status, detail } = run
  if (status === "failed" || status === "error") {
    return detail ? runFailures.find(key => key === detail) ?? "engine_reported_failure" : undefined
  }
  if (status === "idle" || status === "completed") return detail === "max_turn_requests" ? detail : undefined
  if (run.sessionStatus) return
  if (status === "unknown") {
    if (detail === "interrupted") return detail
    if (run.session && (detail === "turn_unconfirmed" || detail === "missing_receipt")) return "turn_unconfirmed"
  }
  return pendingReason(run)
}

export type RunReason = NonNullable<ReturnType<typeof runReason>>

// 离线期间多次排期可能共用一张回执。只显示设备记录的次数，不按日期或周历格数推算。
export function runReasonText(run: ScheduleRun, language: string) {
  const reason = runReason(run)
  if (!reason) return
  const text = scheduleText[matchSupportedLanguage(language) ?? DEFAULT_LANGUAGE]
  const count = run.missedCount
  if (reason === "offline" && !run.manual && count && Number.isSafeInteger(count) && count > 0)
    return text.offlineMissed.replace("{{count}}", count.toLocaleString(language))
  return text[reason]
}

export function scheduleAttachments(plan: SchedulePlan): ScheduleAttachment[] {
  if (plan.attachments?.length) return plan.attachments
  return (plan.files ?? []).map(uri => ({ uri, name: uri.replaceAll("\\", "/").split("/").at(-1) || uri }))
}

function thumbnail(value: unknown): value is string {
  return typeof value === "string" && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
}

export function scheduleAttachmentImage(file: ScheduleAttachment, images?: ReadonlyMap<string, string>) {
  const inline = file.preview?.image
  if (thumbnail(inline)) return inline
  const image = images?.get(file.uri)
  return thumbnail(image) ? image : undefined
}

export function readAttachmentPreviews(result: unknown) {
  if (!isRecord(result)) throw new Error("设备返回的附件预览无效。")
  const images = new Map<string, string>()
  for (const [uri, value] of Object.entries(result)) {
    if (thumbnail(value)) images.set(uri, value)
  }
  return images
}

export type PlanFilter = "all" | "active" | "paused"

export function filterPlans(plans: SchedulePlan[], filter: PlanFilter, query: string) {
  const needle = query.trim().toLocaleLowerCase()
  const active = plans.filter(p => p.enabled).length
  return {
    counts: { all: plans.length, active, paused: plans.length - active },
    matches: plans.filter(p => (filter === "all" || p.enabled === (filter === "active")) &&
      (p.name + " " + p.prompt).toLocaleLowerCase().includes(needle)),
  }
}

// 只把可无损表示为单个时刻的五段规则折叠为日/周排期。
export function cronPreset(rule: string) {
  if (!rule.startsWith("cron:")) return
  const parts = rule.slice(5).trim().split(/\s+/)
  const [minute, hour, date, month, day] = parts
  if (parts.length !== 5 || !/^[0-5]?\d$/.test(minute) || !/^([01]?\d|2[0-3])$/.test(hour) ||
      date !== "*" || month !== "*") return
  const preset = day === "*" ? "daily" : day === "1-5" || day === "1,2,3,4,5" ? "weekdays"
    : /^[0-7]$/.test(day) ? String(Number(day) % 7) : null
  if (preset) return { preset, clock: hour.padStart(2, "0") + ":" + minute.padStart(2, "0") }
}

export function scheduleClockLabel(clock: string, language: string, day?: string) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(clock)) return clock
  const date = day && validDate(day) ? day : undefined
  return new Intl.DateTimeFormat(language, { dateStyle: date ? "long" : undefined, timeStyle: "short", timeZone: "UTC" })
    .format(Date.parse((date || "2000-01-01") + "T" + clock + ":00Z"))
}

// 回执保留创建时的钟面日期，不按当前设备或浏览器的时区换算。
export function creationTiming(plan: Pick<ScheduleSpec, "rule" | "clock" | "startDate" | "endDate" | "zone">, language: string) {
  const singleDay = plan.startDate && validDate(plan.startDate) && plan.startDate === plan.endDate
  const interval = plan.rule.startsWith("interval:")
  const frequency = scheduleRule(singleDay && !interval ? "once" : plan.rule, language)
  const clock = !plan.rule.startsWith("cron:") && scheduleClockLabel(plan.clock, language, singleDay || interval ? plan.startDate : undefined)
  const text = scheduleText[matchSupportedLanguage(language) ?? DEFAULT_LANGUAGE]
  return [frequency, interval && clock ? text.dayFrom.replace("{{time}}", () => clock) : clock, plan.zone].filter(Boolean).join(" · ")
}

export function scheduleRule(rule: string, language = "zh-CN"): string {
  const text = scheduleText[matchSupportedLanguage(language) ?? DEFAULT_LANGUAGE]
  if (rule === "daily" || rule === "weekdays" || rule === "once" || rule === "adaptive" || rule === "interval") return text[rule]
  if (rule === "custom") return text.customRule
  if (/^[0-6]$/.test(rule)) {
    const day = new Intl.DateTimeFormat(language, { weekday: language.startsWith("zh") ? "narrow" : "long", timeZone: "UTC" })
      .format(Date.UTC(2024, 0, 7 + Number(rule)))
    return text.weekly.replace("{{day}}", day)
  }
  const interval = /^interval:([1-9]\d*)([hm])$/.exec(rule)
  if (interval) {
    const unit = interval[2] === "h" ? "hour" : "minute"
    const duration = new Intl.NumberFormat(language, { style: "unit", unit, unitDisplay: "long" })
      .formatToParts(Number(interval[1])).map(part => language.startsWith("zh") && part.type === "unit" ? " " + part.value : part.value).join("")
    return text.intervalEvery.replace("{{duration}}", duration)
  }
  if (rule.startsWith("cron:")) {
    const simple = cronPreset(rule)
    return simple ? scheduleRule(simple.preset, language) + " · " + scheduleClockLabel(simple.clock, language) : text.customRule
  }
  return text.unsupportedRule
}

export function nextScheduleTime(next: number, timeZone: string, now = Date.now(), language = "zh-CN") {
  // 按计划日历比较日期，不把跨午夜或夏令时变化误算成相隔 24 小时。
  const calendar = new Intl.DateTimeFormat("sv-SE", { timeZone })
  const days = (Date.parse(calendar.format(next)) - Date.parse(calendar.format(now))) / 86_400_000
  const relative = days === 0 || days === 1
  if (!relative) return new Intl.DateTimeFormat(language, {
    timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }).format(next)
  const time = new Intl.DateTimeFormat(language, { timeZone, timeStyle: "short" }).format(next)
  const day = new Intl.RelativeTimeFormat(language, { numeric: "auto" }).format(days, "day")
  return scheduleText[matchSupportedLanguage(language) ?? DEFAULT_LANGUAGE].relativeRunTime.replace("{{day}}", day).replace("{{time}}", time)
}

export function scheduleDetailTiming(plan: SchedulePlan, language: string, now = Date.now()) {
  const text = scheduleText[matchSupportedLanguage(language) ?? DEFAULT_LANGUAGE]
  const zone = plan.displayZone || plan.zone
  const next = plan.enabled && plan.next > 0 ? plan.next : 0
  const stamp = next ? {
    month: new Intl.DateTimeFormat(language, { timeZone: zone, month: "short" }).format(next),
    day: new Intl.DateTimeFormat(language, { timeZone: zone, day: "numeric" }).formatToParts(next).find(part => part.type === "day")?.value,
  } : undefined
  // 日期戳用运行瞬间和显示时区；规则中的日期、时分已是计划的当地时间，不能再次换算。
  const timing = plan.rule.startsWith("interval:") && plan.startDate
    ? text.intervalFrom.replace("{{start}}", () => scheduleClockLabel(plan.clock, language, plan.startDate))
    : !plan.originSession && /^(daily|weekdays|[0-6])$/.test(plan.rule) ? scheduleClockLabel(plan.clock, language) : ""
  return {
    zone, stamp,
    nextText: next ? nextScheduleTime(next, zone, now, language) : text.noNext,
    rule: [scheduleRule(plan.rule, language), timing, plan.zone, plan.originSession && text.fromChat].filter(Boolean).join(" · "),
  }
}

export function reminderCard(item: SessionReminder, language: string) {
  const text = scheduleText[matchSupportedLanguage(language) ?? DEFAULT_LANGUAGE]
  const timeHint = item.next > 0 ? new Date(item.next).toLocaleString(language, { timeZoneName: "short" }) : ""
  return {
    name: item.prompt.trim().split("\n", 1)[0].trim(), prompt: item.prompt, timeHint,
    frequency: item.rule.startsWith("cron:") ? item.rule.slice(5) : scheduleRule(item.rule, language),
    nextLabel: timeHint && !item.stopped ? text.plannedTime : undefined,
    next: item.stopped ? text.reminderStopped : timeHint || text.noNext,
    search: new URLSearchParams({ session: item.sessionId }).toString(),
  }
}
