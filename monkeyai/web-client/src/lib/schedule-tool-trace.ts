import { DEFAULT_LANGUAGE, matchSupportedLanguage } from "../i18n/language.ts"
import scheduleText from "../i18n/schedule.json" with { type: "json" }
import { isRecord } from "./device-models.ts"
import type { ChatPart, ToolPart } from "./device-workspace.ts"

export type ScheduleTrace = {
  schedulePreview?: string
  scheduleEmpty?: boolean
  scheduleList?: { titles: string[]; total: number }
}

export type ScheduleSubjects = ReadonlyMap<string, string>

export function scheduleToolText(language: string) {
  return scheduleText[matchSupportedLanguage(language) ?? DEFAULT_LANGUAGE].tool
}

// 旧的内置工具展示动作和摘要；设备 MCP 服务展示真实工具名，不能只匹配工具后缀。
export function scheduleToolIdentity(name: string) {
  return /^mcp__desktop_schedules__(Cron(?:CurrentTime|Create|List|Update|Delete)|ScheduleWakeup)$/.exec(name)?.[1]
}

export function scheduleToolKey(name: string) {
  switch (name) {
    case "CronCreate":
    case "ScheduleWakeup": return "create" as const
    case "CronDelete": return "remove" as const
    case "CronList": return "list" as const
  }
}

export function scheduleToolAction(name: string, language: string) {
  const key = scheduleToolKey(name)
  if (key) return scheduleToolText(language)[key]
}

// 轻量阅读页保留的是调用当时的摘要。已截短的标题不能再裁剪，也不读取今天的任务清单。
export function scheduleTraceFields(tool: Record<string, unknown>): ScheduleTrace {
  if (tool.name !== "CronList" && tool.name !== "CronCreate" && tool.name !== "ScheduleWakeup" && tool.name !== "CronDelete") return {}
  const fields: ScheduleTrace = {}
  if (typeof tool.schedulePreview === "string" && tool.schedulePreview.trim()) fields.schedulePreview = tool.schedulePreview.trim()
  if (tool.name !== "CronList") return fields
  const list = tool.scheduleList
  if (isRecord(list) && typeof list.total === "number" && Number.isSafeInteger(list.total) && list.total >= 0 &&
    Array.isArray(list.titles) && list.titles.length <= Math.min(2, list.total) && list.titles.every(value => typeof value === "string")) {
    fields.scheduleList = { total: list.total, titles: list.titles.map(value => value.trim()).filter(Boolean) }
  } else if (list == null && tool.scheduleEmpty === true) fields.scheduleEmpty = true
  return fields
}

function shortPrompt(value: unknown) {
  if (typeof value !== "string") return ""
  // 只需前八个码点和冒号后的两个字符。时间里的冒号和网址协议都不是标题分隔符。
  const chars = Array.from(value.trim().replace(/\s+/gu, " ").slice(0, 22))
  const colon = chars.findIndex(c => c === ":" || c === "：")
  if (colon > 0 && colon <= 8) {
    const time = /\p{Nd}/u.test(chars[colon - 1]) && /\p{Nd}/u.test(chars[colon + 1] ?? "")
    const scheme = chars[colon + 1] === "/" && chars[colon + 2] === "/"
    if (!time && !scheme) return chars.slice(0, colon).join("").trimEnd()
  }
  return chars.length > 8 ? chars.slice(0, 8).join("") + "…" : chars.join("")
}

function result(call: ToolPart): unknown {
  if (call.status !== "completed" || call.truncated || !call.output) return
  try { return JSON.parse(call.output) } catch { return }
}

function subjectKey(call: ToolPart) {
  const input = isRecord(call.input) ? call.input : {}
  if (call.name === "ScheduleWakeup") {
    const job = result(call)
    return isRecord(job) && typeof job.loop_id === "string" && job.loop_id ? "cron:" + job.loop_id : undefined
  }
  if ((call.name === "CronDelete" || call.name === "CronCreate") && typeof input.id === "string" && input.id) return "cron:" + input.id
}

export function scheduleToolSummary(call: ToolPart, language: string, subjects?: ScheduleSubjects) {
  const identity = scheduleToolIdentity(call.name)
  if (identity) return { action: scheduleToolText(language).call, target: identity, fullTarget: call.name }
  const action = scheduleToolAction(call.name, language)
  if (!action) return
  if (call.name !== "CronList") {
    const prompt = call.name !== "CronDelete" && isRecord(call.input) ? shortPrompt(call.input.prompt) : ""
    const target = prompt || call.schedulePreview || subjects?.get(subjectKey(call) ?? "") || ""
    return { action, target }
  }
  if (call.status !== "completed") return { action, target: "" }
  const text = scheduleToolText(language)
  let list = call.scheduleList
  if (!list) {
    const jobs = result(call)
    if (Array.isArray(jobs)) list = { total: jobs.length, titles: jobs.slice(0, 2).map(job => isRecord(job) ? shortPrompt(job.prompt) : "").filter(Boolean) }
  }
  if (list?.total === 0 || (!list && call.scheduleEmpty)) return { action: text.empty, target: "" }
  if (!list) return { action, target: call.schedulePreview || "" }
  const { titles, total } = list
  const names = titles.join(text.separator)
  const target = total > titles.length
    ? (names ? text.more : text.count).replace("{{total}}", String(total)).replace("{{names}}", () => names)
    : names
  return { action, target }
}

// 标题索引只属于本次会话连接。大快照与任务状态共用补读，普通聊天不为它发请求。
export function scheduleSubjectFeed(publish: (subjects: ScheduleSubjects) => void, read: (revision: number) => void) {
  let revision = -1, deferred = -1, needed = false
  let last: ScheduleSubjects | undefined
  function request() {
    if (!needed || deferred < 0) return
    read(deferred)
    deferred = -1
  }
  return {
    observe(part: ChatPart) {
      if (needed || part.type !== "tool_call" || part.schedulePreview) return
      if (part.name !== "CronDelete" && isRecord(part.input) && typeof part.input.prompt === "string" && part.input.prompt.trim()) return
      if (!subjectKey(part)) return
      needed = true
      request()
    },
    update(state: unknown, seq: unknown, missing?: unknown) {
      if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < revision || seq < 0) return
      if (Array.isArray(missing) && missing.includes("taskSubjects")) {
        if (seq <= revision) return
        revision = deferred = seq
        request()
        return
      }
      if (!isRecord(state) || !isRecord(state.taskSubjects)) return
      revision = seq
      deferred = -1
      const subjects = new Map<string, string>()
      for (const [key, value] of Object.entries(state.taskSubjects)) {
        if (key.startsWith("cron:") && key.length > 5 && typeof value === "string" && value.trim()) subjects.set(key, value.trim())
      }
      if (last && last.size === subjects.size && [...subjects].every(([key, value]) => last?.get(key) === value)) return
      last = subjects
      publish(subjects)
    },
  }
}
