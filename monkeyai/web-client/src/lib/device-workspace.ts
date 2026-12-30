import type { DeviceChannel } from "./device-connection"
import { designTask, requireDesign } from "./device-design.ts"
import { designId } from "./device-experts.ts"
import { designCanvasId } from "./device-canvas.ts"
import type { CanvasReference } from "./canvas-selection"
import type { CanvasCall } from "./canvas-activity"
import { styleTool, type StyleTool } from "./design-style-prompt.ts"
import { activityText, builtinAction } from "./device-reply-activity.ts"
import { readScheduleRunRef, type ScheduleRunRef } from "./schedule-chat.ts"
import {
  scheduleToolAction, scheduleToolIdentity, scheduleToolSummary, scheduleToolText, scheduleTraceFields,
  type ScheduleSubjects, type ScheduleTrace,
} from "./schedule-tool-trace.ts"
import type { ConnectorChange } from "./device-connectors"
import type { PendingInteraction } from "./device-interactions"
import type { UploadedFile } from "./device-uploads"
import type { KnowledgeChange } from "./device-knowledge"
import { deliveredFiles, type ChatFile } from "./device-chat-files.ts"
import {
  canvasParts,
  messageQuoteParts,
  quoteFromMessage,
  sourceText,
  validQuotes,
  type ChatReference,
  type MessageQuote,
} from "./device-message-quotes.ts"
import {
  observedConfig,
  type ComposerConfig,
  type ComposerChoice,
} from "./device-composer-options.ts"
import { modelState, type Selection } from "./device-models.ts"
import { readTurn, type Turn } from "./device-turn.ts"
import { readGoal, type GoalReceipt, type SessionGoal } from "./device-goal.ts"
import type { ForkResult } from "./device-chat-fork.ts"
import { planSteps, taskSnapshot, type ComposerTasks } from "./device-composer-state.ts"

export type Project = {
  id: string
  name: string
  cwd: string
  missing: boolean
}
export type Session = {
  id: string
  title: string
  untitled?: boolean
  projectId: string
  cwd: string
  updatedAt: string
  archivedAt: string
  pinned: boolean
  scheduledSession?: boolean
  previousScheduleSession?: boolean
  schedulePlanId?: string
  scheduleRunId?: string
  isDefaultWorkspace: boolean
  status: string
  readAt: string
  agentsRunning?: boolean
  processesRunning?: boolean
  goalStatus: string
  goalVersion?: number
  pendingInteraction?: "permission" | "question"
  revision?: number
  expertId: string
  canvasId?: string
  userTitle: boolean
}
export type ChatPart =
  | {
      type:
        "text" | "thought" | "error" | "history_notice" | "compaction"
      text: string
      raw?: string
    }
  | { type: "file"; text: string; file: ChatFile }
  | (ScheduleTrace & {
      type: "tool_call"
      id: string
      title: string
      name: string
      parentId?: string
      childCalls?: CanvasCall[]
      status: string
      input?: unknown
      output?: string
      truncated: boolean
      deferredDetail?: boolean
    })
export type Message = {
  canvasNodeIds?: string[]
  deferredSteps?: number
  queueMessageId?: string
  executionId?: string
  turnId?: string
  delivered?: ChatFile[]
  text: string
  id: string
  role: "user" | "assistant"
  parts: ChatPart[]
  references?: ChatReference[]
  quoteSource?: MessageQuote
  hasFiles: boolean
  recallText?: string
  steer?: {
    state?: SteerState
    sessionId: string
    parts: unknown[]
    quotes: unknown
  }
  at?: number
  startedAt?: number
  endedAt?: number
  forkBlocked?: boolean
}
export function hasReplyContent(message: Message) {
  return message.parts.some(p => p.type !== "error" && p.type !== "compaction" && p.type !== "history_notice")
}
export function finalReplyIndex(message: Message, continued: boolean) {
  if (message.endedAt === undefined || continued) return 0
  const parts = message.parts
  let last = parts.length - 1
  while (last >= 0 && parts[last].type !== "text") last--
  const process = (p: ChatPart) =>
    p.type === "tool_call" || p.type === "thought"
  return last > 0 &&
    parts.slice(0, last).some((p) => process(p) || p.type === "text") &&
    !parts.slice(last + 1).some(process)
    ? last
    : 0
}
export type PlanStep = {
  content: string
  status: "pending" | "in_progress" | "completed"
}
export type SessionSnapshot = ComposerTasks & {
  goal?: SessionGoal | null
  goalModeAvailable?: boolean
  eventSeq?: number
  pendingStyleChoice?: boolean
  canvasId?: string
  styleGateId?: string
  styleTools?: StyleTool[]
  turn: Turn
  config: ComposerConfig
}
export type HistoryPage = SessionSnapshot & {
  sessionFields: Record<string, unknown>
  updatedAt: string
  messages: Message[]
  older: string | null
  status: string
  sessionError: string
}
export function deviceToolAction(name: string, input?: unknown, language = "zh-CN"): string | undefined {
  const action = builtinAction(name, input)
  return action ? activityText(language).actions[action] : scheduleToolAction(name, language)
}
export function skillCallSummary(name: string, value: unknown) {
  if (name !== "Skill" && name !== "SkillLoad" && name !== "SkillSearch") return
  const input = record(value) ? value : {}
  const target = name === "SkillSearch" ? str(input.query) : name === "SkillLoad" && Array.isArray(input.ids)
    ? input.ids.filter((id): id is string => typeof id === "string").join("、") : str(input.skill) || str(input.id)
  return { action: deviceToolAction(name)!, target: target.trim() }
}
export type ToolPart = Extract<ChatPart, { type: "tool_call" }>

export function traceToolState(part: ToolPart, children: ToolPart[], live: boolean, active: boolean) {
  // 父程序自身失败时，不把错误标到已成功的唯一子步骤上。
  const single = children.length === 1 && (part.status !== "failed" || children[0].status === "failed")
  const shown = single ? children[0] : part
  const grouped = children.length > 0 && !single
  const failures = grouped && part.status === "completed"
    ? children.filter(child => child.status === "failed").length : 0
  const status = shown.status === "failed" || failures > 0 ? "failed" : part.status
  const expandable = grouped || !!shown.deferredDetail || shown.input !== undefined || shown.output !== undefined

  let notice = ""
  if (status === "failed") notice = failures ? failures + " 项失败" : "失败"
  if (status === "pending" || status === "in_progress") {
    const progress = status === "pending" ? "等待执行" : "执行中"
    notice = !live ? "上次同步时：" + progress : active ? progress : "未完成"
  }
  return { shown, grouped, expandable, status, notice }
}

export function traceToolSummary(call: ToolPart, language = "zh-CN", subjects?: ScheduleSubjects): {
  action: string
  target: string
  fullTarget?: string
} {
  const schedule = scheduleToolSummary(call, language, subjects)
  if (schedule) return schedule
  const { name, title, input } = call
  const skill = skillCallSummary(name, input)
  if (skill) return skill
  const action = deviceToolAction(name, input)
  if (!action) return { action: title, target: "" }
  if (name === "ExecuteCode") return { action, target: "" }

  const args = record(input) ? input : {}
  const detail = title.startsWith(name + " ") ? title.slice(name.length + 1).trim() : ""
  if (["Read", "Write", "Edit", "NotebookEdit"].includes(name)) {
    const path = str(args.file_path) || str(args.notebook_path) || str(args.path) || detail
    if (path) return { action, target: path.split(/[\\/]/).at(-1) || path, fullTarget: path }
  }
  if (["Bash", "Cmd", "PowerShell"].includes(name)) {
    const description = str(args.description).trim()
    const command = str(args.command).trim() || detail
    // 只简写解释器直接执行的脚本，不把内联代码或普通命令的文件参数当作脚本。
    const script = /^(?:python(?:\d+(?:\.\d+)*)?|node|bash|sh|zsh|pwsh)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))(?:\s|$)/i.exec(command)
    const path = script?.[1] || script?.[2] || script?.[3]
    if (path && !path.startsWith("-") && !/[;&|\n]/.test(command) && /\.(?:py|[cm]?js|sh|bash|zsh|ps1)$/i.test(path)) {
      const file = path.split(/[\\/]/).at(-1)!
      return { action: description || action, target: description.includes(file) ? "" : file, fullTarget: path }
    }
    if (description) return { action: description, target: "" }
  }
  if (detail || title === name) return { action, target: detail }
  if (name === "TaskOutput" && title !== action) return { action, target: title }
  return { action: title, target: "" }
}
// 批量调用只合并实际子操作。不从父脚本说明提取任务名，也不拿脚本的报错代替成功的子操作。
export function scheduleBatchLabel(calls: ToolPart[], language: string, subjects?: ScheduleSubjects) {
  if (!calls.some(call => scheduleToolIdentity(call.name) || scheduleToolAction(call.name, language))) return
  const text = scheduleToolText(language)
  const groups = new Map<string, Set<string>>()
  for (const call of calls) {
    const { action, target } = traceToolSummary(call, language, subjects)
    const label = scheduleToolIdentity(call.name) ? text.use : action
    const targets = groups.get(label) ?? new Set<string>()
    if (target) targets.add(target)
    groups.set(label, targets)
  }
  return [...groups].map(([action, targets]) => [action, [...targets].join(text.targetSeparator)].filter(Boolean).join(" ")).join(" / ")
}

export function replyActivity(status: string, last?: Message, language = "zh-CN"): string {
  if (status !== "running") return ""
  const parts =
    last?.role === "assistant" && last.endedAt === undefined ? last.parts : []
  let tool: ChatPart | undefined
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]
    if (part.type === "tool_call" && (part.status === "pending" || part.status === "in_progress")) {
      tool = part
      break
    }
  }
  if (tool?.type === "tool_call") {
    const text = scheduleToolText(language)
    const action = deviceToolAction(tool.name, tool.input, language) ?? text.use
    const skill = skillCallSummary(tool.name, tool.input)
    if (skill?.target && language === "zh-CN") return "正在" + action + "：" + skill.target
    const verb = text.progress.replace("{{action}}", action)
    return skill?.target ? verb + " · " + skill.target : verb
  }
  const tail = parts.at(-1)
  const text = activityText(language)
  if (tail?.type === "thought") return text.thinking
  if (tail?.type === "text") return text.replying
  return text.working
}
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v)
const str = (v: unknown) => (typeof v === "string" ? v : "")
type SteerState = "received" | "applied" | "deferred"
function steerState(origin: unknown): SteerState | undefined {
  if (!record(origin) || origin.type !== "steer") return
  const { state } = origin
  if (state === "received" || state === "applied" || state === "deferred") return state
}
const timestamp = (v: unknown) =>
  typeof v === "number" && Number.isFinite(new Date(v).getTime()) ? v : undefined

function readProject(x: unknown): Project {
  if (!record(x) || !str(x.id) || str(x.id).trim() !== x.id || !str(x.cwd).trim() ||
      (x.missing !== undefined && typeof x.missing !== "boolean"))
    throw new Error("设备项目信息不完整。")
  return { id: str(x.id), name: str(x.name) || str(x.cwd), cwd: str(x.cwd), missing: x.missing === true }
}

export async function createDeviceProject(ch: DeviceChannel, name: string, cwd: string) {
  if (!ch.canWrite) throw new Error("当前设备连接为只读。")
  return readProject(await ch.request("_monkeyai/projects/create", { name, cwd }))
}

export function pendingInteractionNotice(reported: Session["pendingInteraction"], delivered?: Session["pendingInteraction"], language = "zh-CN") {
  if (delivered || !reported) return
  const text = activityText(language)
  return reported === "permission" ? text.approvalUnavailable : text.questionUnavailable
}

// 单次刷新设上限，防止异常设备不断换游标；不能把截断的目录当成完整列表。
const maxSessionPages = 1000
function sessionPage(ch: DeviceChannel, signal?: AbortSignal, cursor?: string) {
  signal?.throwIfAborted()
  const limit = ch.sessionPageLimit
  return ch.request("session/list", limit ? {
    ...(cursor && { cursor }), _meta: { sessionPage: { limit } },
  } : undefined, signal)
}

// 首页与项目并发；两者均通过检查后，才逐页读取剩余摘要。
async function sessionDirectory(ch: DeviceChannel, first: unknown, signal?: AbortSignal) {
  const limit = ch.sessionPageLimit
  const sessions = new Map<string, Record<string, unknown>>()
  const cursors = new Set<string>()
  let page = first
  for (;;) {
    signal?.throwIfAborted()
    if (!record(page) || !Array.isArray(page.sessions) || (limit && page.sessions.length > limit))
      throw new Error("设备返回的会话分页无效。")
    for (const row of page.sessions) {
      if (!record(row) || !str(row.sessionId)) throw new Error("设备会话信息不完整。")
      // 置顶、取消置顶会改变游标排序。再次出现时以后一页的状态和位置为准。
      const id = str(row.sessionId)
      sessions.delete(id)
      sessions.set(id, row)
    }
    const next = page.nextCursor
    if (!limit || next == null) return [...sessions.values()]
    if (typeof next !== "string" || !next || next.length > 1024 || cursors.has(next) || cursors.size >= maxSessionPages - 1)
      throw new Error("设备返回的会话分页游标无效。")
    cursors.add(next)
    page = await sessionPage(ch, signal, next)
  }
}

export async function directory(ch: DeviceChannel, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const [p, first] = await Promise.all([
    ch.request("_monkeyai/projects/list", undefined, signal),
    sessionPage(ch, signal),
  ])
  if (!Array.isArray(p) || !record(first) || !Array.isArray(first.sessions))
    throw new Error("设备返回的项目或会话列表无效。")
  const projects = p.map(readProject)
  // 任务按项目编号保存，文件引用按目录搜索。编号歧义时不能借用第一条路径。
  if (new Set(projects.map(project => project.id)).size !== projects.length)
    throw new Error("设备返回的项目编号重复。")
  const rows = await sessionDirectory(ch, first, signal)
  return { projects, sessions: directorySessions(rows) }
}

function directorySessions(rows: Record<string, unknown>[]): Session[] {
  return rows.flatMap((x) => {
    const meta = record(x._meta) ? x._meta : {}
    // 分支复用已有目录时，运行时不会再次创建默认工作区，也可能不再带默认标记。
    const parts = str(x.cwd).split(/[\\/]/).filter(Boolean)
    const folder = parts.at(-1)
    const isDefaultWorkspace = meta.isDefaultWorkspace === true || (!meta.projectId && parts.at(-2) === "workspaces" &&
      /^chat-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(folder ?? ""))
    const title = str(x.title) || (!isDefaultWorkspace && folder)
    return meta.parent
      ? []
      : [
          {
            id: str(x.sessionId),
            title: title || "新建会话",
            ...(!title && { untitled: true }),
            cwd: str(x.cwd),
            updatedAt: str(x.updatedAt),
            archivedAt: str(meta.archivedAt),
            pinned: meta.pinned === true,
            ...(meta.scheduledSession === true && { scheduledSession: true }),
            ...(meta.previousScheduleSession === true && { previousScheduleSession: true }),
            ...(str(meta.schedulePlanId).trim() && str(meta.scheduleRunId).trim() && {
              schedulePlanId: str(meta.schedulePlanId), scheduleRunId: str(meta.scheduleRunId),
            }),
            isDefaultWorkspace,
            status: str(meta.status),
            readAt: str(meta.readAt),
            agentsRunning: typeof meta.agentsRunning === "boolean" ? meta.agentsRunning : undefined,
            processesRunning: typeof meta.processesRunning === "boolean" ? meta.processesRunning : undefined,
            goalStatus:
              record(meta.goalSummary) && meta.goalSummary.is_current === true
                ? str(meta.goalSummary.status)
                : "",
            goalVersion: record(meta.goalSummary) && typeof meta.goalSummary.state_version === "number"
              ? meta.goalSummary.state_version : undefined,
            pendingInteraction:
              meta.pendingInteraction === "permission" || meta.pendingInteraction === "question"
                ? meta.pendingInteraction
                : undefined,
            expertId: str(meta.expertId),
            ...(record(meta.capabilities) && { canvasId: designCanvasId(meta.capabilities.design) }),
            userTitle: meta.titleSource === "user",
            projectId: str(meta.projectId),
            revision: observedConfig(meta).revision,
          },
        ]
  })
}

// 与客户端一致，创建回执只补缺项；已到达的列表通知和原聊天都不被覆盖。
export function ensureForkSession(sessions: Session[], id: string, { source, mode, meta }: ForkResult): Session[] {
  if (sessions.some(s => s.id === id)) return sessions
  const original = mode === "shared" ? sessions.find(s => s.id === source) : undefined
  const created = directorySessions([{
    sessionId: id, title: meta.title, cwd: meta.cwd ?? original?.cwd,
    updatedAt: meta.updatedAt ?? meta.createdAt ?? new Date().toISOString(),
    _meta: { status: "idle", projectId: meta.projectId ?? original?.projectId,
      expertId: meta.expertId, isDefaultWorkspace: meta.isDefaultWorkspace ?? original?.isDefaultWorkspace },
  }])
  return [...created, ...sessions]
}
export type OpeningLine = Pick<Message, "role" | "text">

export function pendingStyleChoice(tools: unknown) {
  return record(tools) && Object.values(tools).some(tool => record(tool) && (tool.status === "pending" || tool.status === "in_progress") &&
    (str(tool.name).endsWith("design_await_style_choice") || str(tool.name).endsWith("canvas_create_html")))
}

export async function readHistory(
  ch: DeviceChannel,
  id: string,
  cursor?: string,
  signal?: AbortSignal,
  { onPreview, smallPage }: { onPreview?: (lines: OpeningLine[]) => void; smallPage?: boolean } = {}
): Promise<HistoryPage> {
  const reading = cursor || smallPage ? "page" : onPreview ? "open" : "tail"
  let page = await ch.history(id, cursor, { reading, signal, smallPage })
  signal?.throwIfAborted()
  if (onPreview && reading === "open" && record(page) && record(page.session) && page.session.id === id && Array.isArray(page.readingPreview)) {
    // 预览可能截断正文，不能作为真实消息参与引用、已读、队列和增量合并。
    const lines = page.readingPreview.flatMap((line): OpeningLine[] => {
      if (!record(line) || (line.role !== "assistant" && line.role !== "user") || typeof line.text !== "string") return []
      return [{ role: line.role, text: line.text }]
    })
    if (lines.length) onPreview(lines)
    signal?.throwIfAborted()
    page = await ch.history(id, undefined, { reading: "tail", signal })
    signal?.throwIfAborted()
  }
  if (
    !record(page) ||
    !record(page.session) ||
    page.session.id !== id ||
    !Array.isArray(page.messages)
  )
    throw new Error("设备返回的会话消息无效。")
  const tools = record(page.toolCalls) ? page.toolCalls : {}
  const styleTools = Object.entries(tools).flatMap(([key, tool]) => {
    if (!record(tool) || tool.isError === true) return []
    return styleTool(key, str(tool.name), str(tool.status)) ?? []
  })
  const styleGateId = styleTools.find(tool => tool.kind !== "selection")?.id
  const byTurn = deliveredFiles(page.deliveries)
  const messages = page.messages.map(m => projectMessage(id, m, tools, byTurn))
  const children = new Map<string, CanvasCall[]>()
  for (const [id, tool] of Object.entries(tools)) {
    if (!record(tool) || !str(tool.parentToolCallId)) continue
    const parent = str(tool.parentToolCallId)
    const list = children.get(parent) ?? []
    list.push({ id, name: str(tool.name), status: tool.isError === true ? "failed" : str(tool.status), input: tool.input })
    children.set(parent, list)
  }
  if (children.size) for (const message of messages) for (const part of message.parts) {
    if (part.type === "tool_call" && children.has(part.id)) part.childCalls = children.get(part.id)
  }
  const sessionFields = withExpertSwitch(page.session, page.expertSwitchPending)
  return {
    messages,
    eventSeq: typeof page.eventSeq === "number" && Number.isSafeInteger(page.eventSeq) && page.eventSeq >= 0 ? page.eventSeq : undefined,
    pendingStyleChoice: !!styleGateId,
    ...(styleTools.length && { styleTools }),
    styleGateId,
    older: str(page.olderCursor) || null,
    sessionFields,
    ...projectSession(sessionFields, page.eventSeq),
  }
}

export type HistoryScope = { channel: DeviceChannel; session: string }
export type HistoryRange = HistoryWindow & { newer: string | null }

function pageMessages(id: string, messages: unknown[], tools: Record<string, unknown>, deliveries: unknown) {
  const byTurn = deliveredFiles(deliveries)
  return messages.map(m => projectMessage(id, m, tools, byTurn))
}

// 定位窗口只给出消息和前后游标，不回写当前轮次、配置、队列或 eventSeq。
export async function readHistoryRange(ch: DeviceChannel, id: string,
  target: { messageId: string } | { cursor: string; direction: "older" | "newer" }, signal: AbortSignal,
  reading: "jump" | "result" = "jump",
): Promise<HistoryRange> {
  signal.throwIfAborted()
  const page = "messageId" in target
    ? await ch.history(id, undefined, { reading, messageId: target.messageId, signal })
    : await ch.history(id, target.cursor, { reading, direction: target.direction, signal })
  signal.throwIfAborted()
  if (!record(page) || !record(page.session) || page.session.id !== id || !Array.isArray(page.messages) ||
    ![page.olderCursor, page.newerCursor].every(value => value == null || typeof value === "string"))
    throw new Error("设备返回的历史区间无效。")
  const messages = pageMessages(id, page.messages, record(page.toolCalls) ? page.toolCalls : {}, page.deliveries)
  if (new Set(messages.map(m => m.id)).size !== messages.length || ("messageId" in target &&
    !messages.some(m => m.id === target.messageId && (m.parts.length || m.references?.length))))
    throw new Error("定位消息不可用。")
  return { messages, older: str(page.olderCursor) || null, newer: str(page.newerCursor) || null }
}

export type HistoryResult<T> = { reader: HistoryScope; id: string; value: T | null }

// 断线后同一条消息可能继续挂载；新连接首次渲染不能复用旧详情或旧错误。
export function currentHistoryResult<T>(result: HistoryResult<T> | undefined, reader: HistoryScope | null, id: string) {
  return result && result.reader === reader && result.id === id ? result.value : undefined
}

export async function readSteps(ch: DeviceChannel, id: string, messageId: string, signal: AbortSignal) {
  const page = await ch.history(id, undefined, { messageId, signal })
  signal.throwIfAborted()
  if (!record(page) || !record(page.session) || page.session.id !== id || !Array.isArray(page.messages)) throw new Error("执行过程无效。")
  const message = page.messages.find(m => record(m) && m.id === messageId && m.role === "assistant")
  if (!message || message.deferredSteps) throw new Error("执行过程不可用。")
  return projectMessage(id, message, record(page.toolCalls) ? page.toolCalls : {}).parts
}

// 与移动端相同：只隐藏引擎生成的工具结果落盘/恢复告警，不按普通文本或用户输入匹配。
function hiddenToolError(...values: unknown[]) {
  return values.some(value => typeof value === "string" && value.trimStart().startsWith("save or restore full tool result:"))
}

function projectMessage(id: string, m: unknown, tools: Record<string, unknown>, byTurn?: ReturnType<typeof deliveredFiles>): Message {
  if (
    !record(m) ||
    !str(m.id) ||
    !Array.isArray(m.parts) ||
    (m.role !== "assistant" && m.role !== "user")
  )
    throw new Error("消息格式无效。")
  const parts: ChatPart[] = []
  for (const part of m.parts.filter(record)) {
    const type = part.type
    if (type === "tool_call") {
      const id = str(part.toolCallId),
        value = tools[id],
        tool = record(value) ? value : {}
      parts.push({
        type,
        id,
        title: str(tool.title) || str(tool.name) || "工具调用",
        name: str(tool.name),
        parentId: str(tool.parentToolCallId) || undefined,
        status: tool.isError === true ? "failed" : str(tool.status),
        input: tool.input,
        output: typeof tool.output === "string" ? tool.output : undefined,
        truncated: tool.outputTruncated === true,
        ...scheduleTraceFields(tool),
        ...(tool.deferredDetail === true ? { deferredDetail: true } : {}),
      })
    } else if (type === "error") {
      if (m.role === "assistant" && hiddenToolError(part.reason, part.rawError, part.message)) continue
      parts.push({
        type,
        text: str(part.reason) || "执行出错",
        raw: str(part.rawError),
      })
    } else if (type === "file") {
      const title = str(part.name) || "附件", target = str(part.uri)
      parts.push({ type, text: title, file: { id: target, title, target, fileRef: part.fileRef } })
    }
    else if (type === "compaction")
      parts.push({ type, text: str(part.text) || "上下文压缩记录" })
    else if (type === "history_notice" && m.role === "assistant") continue
    else if (
      (type === "text" || type === "thought" || type === "history_notice") &&
      str(part.text).trim()
    )
      parts.push({ type, text: str(part.text) })
  }
  const source = m.parts.filter(record)
  const canvasNodeIds = m.role === "user" ? source.flatMap(p => p.type === "canvas_node" && str(p.id) ? [str(p.id)] : []) : []
  const hasFiles = source.some((p) => p.type === "file")
  const references = m.role === "user" ? [
    ...messageQuoteParts(m),
    ...canvasParts(source.filter(p => p.type === "canvas_node"),
      new Set(source.flatMap(p => p.type === "file" && typeof p.canvasNodeId === "string" ? [p.canvasNodeId] : []))),
  ] : []
  const turnId = str(m.turnId), delivered = byTurn?.get(turnId)
  return {
    ...(turnId ? { turnId } : {}),
    ...(m.role === "assistant" && delivered ? { delivered: [...delivered.values()] } : {}),
    quoteSource: quoteFromMessage(id, m, source),
    ...(references.length ? { references } : {}),
    ...(canvasNodeIds.length ? { canvasNodeIds } : {}),
    text: parts
      .flatMap((p) =>
        p.type === "tool_call"
          ? ["工具：" + p.title]
          : p.type === "thought"
            ? []
            : [p.text]
      )
      .join("\n\n"),
    hasFiles,
    // 目前不能恢复附件，不能把带附件的输入悄悄降级为纯文字。
    recallText:
      m.role === "user" &&
      !hasFiles &&
      !(record(m.origin) && m.origin.type === "notification")
        ? sourceText(m.role, source)
        : undefined,
    id: str(m.id),
    role: m.role,
    ...(m.role === "assistant" && typeof m.deferredSteps === "number" && m.deferredSteps > 0 ? { deferredSteps: m.deferredSteps } : {}),
    queueMessageId: str(m.queueMessageId) || undefined,
    ...(m.role === "user" && m.origin == null && str(m.executionId) && { executionId: str(m.executionId) }),
    parts,
    // 气泡正文混有文件名，展示用的引用也不是原始选段。重发只能从这条插话的快照还原。
    steer: m.role === "user" && record(m.origin) && m.origin.type === "steer" ? {
      state: steerState(m.origin), sessionId: id, parts: m.parts,
      quotes: m.quotes ?? (m.quote == null ? [] : [m.quote]),
    } : undefined,
    at: timestamp(m.at),
    startedAt: timestamp(m.startedAt),
    endedAt: timestamp(m.endedAt),
    ...(m.forkBlocked === true && { forkBlocked: true }),
  }
}

export function projectSession(session: Record<string, unknown>, seq: unknown) {
  return {
    // 目标轮次也有执行 ID，但不能拿它走普通取消。进度跟踪与停止权限分开。
    activityExecutionId: str(session.executionId) || undefined,
    goal: readGoal(session.goal),
    goalModeAvailable: session.goalModeAvailable === true,
    updatedAt: str(session.updatedAt),
    plan: planSteps(session.plan) ?? [],
    ...taskSnapshot(session.tasks),
    turn: {
      ...readTurn(session, seq),
      modelState: modelState(session),
    },
    config: observedConfig(session),
    ...(record(session.capabilities) && { canvasId: designCanvasId(session.capabilities.design) }),
    status: str(session.status),
    sessionError:
      session.lastErrorInTranscript === true || hiddenToolError(session.lastError)
        ? ""
        : str(session.lastError),
  }
}
// 恢复时先读小尾页。旧锚点被压缩或断层过大时只发布连续的最新窗口，保留上翻游标。
const maxRecoveryPages = 4
export async function readJoinedHistory(
  ch: DeviceChannel,
  id: string,
  known: ReadonlySet<string> | undefined,
  signal: AbortSignal,
  onPreview?: (lines: OpeningLine[]) => void
) {
  const latest = await readHistory(ch, id, undefined, signal, { onPreview, smallPage: !!known })
  let page = latest
  const pages = [latest.messages],
    seen = new Set<string>()
  while (known?.size && pages.length < maxRecoveryPages && page.older && !page.messages.some((m) => known.has(m.id))) {
    if (signal.aborted) throw new DOMException("读取已取消", "AbortError")
    if (seen.has(page.older))
      throw new Error("设备重复返回同一个历史游标，未能补齐消息。")
    seen.add(page.older)
    page = await readHistory(ch, id, page.older, signal)
    pages.push(page.messages)
  }
  const messages =
    pages.length === 1
      ? latest.messages
      : [
          ...new Map(
            pages
              .reverse()
              .flat()
              .map((m) => [m.id, m])
          ).values(),
        ]
  return {
    ...latest,
    older: page.older,
    messages,
    tailIds: new Set(latest.messages.map((m) => m.id)),
  }
}
export type HistoryWindow = Pick<HistoryPage, "messages" | "older" | "styleGateId" | "styleTools">
type TranscriptPreview = { messages: Message[]; replyHeight?: number; updatedAt?: string }

// 交互可以和历史并行读取，但只有当前连接的历史能带上可操作的会话尾部。
// 缓存和本地消息可以先显示；等待期间仍须阻止重复发送。
export function conversationFrame({
  channel, synced, watching, queueRead, received, preview, localPreview, error, interaction, reported, language,
}: {
  channel?: DeviceChannel
  synced?: DeviceChannel
  watching?: DeviceChannel
  queueRead: boolean
  received: Message[]
  preview?: TranscriptPreview
  localPreview: boolean
  error: string
  interaction?: PendingInteraction
  reported?: Session["pendingInteraction"]
  language?: string
}) {
  const live = !!channel && synced === channel
  const syncing = !!channel && !error && (!live || !queueRead)
  return {
    live,
    syncing,
    queueSource: watching === channel ? channel : undefined,
    // 队列仍约束输入区，不阻塞已经到达的历史正文。
    ready: !!(localPreview || preview || error || synced),
    messages: !synced && !error && preview ? preview.messages : received,
    replyHeight: syncing ? preview?.replyHeight : undefined,
    awaiting: interaction?.kind ?? reported,
    card: live ? interaction : undefined,
    pendingNotice: live ? pendingInteractionNotice(reported, interaction?.kind, language) : undefined,
    // 连接器问题已显示在输入区，历史消息里不再提供第二个回答入口。
    pendingJump: live && interaction && !(interaction.kind === "question" && interaction.connectorAccess)
      ? interaction.kind === "permission" ? "activity.pendingApproval" : "activity.pendingQuestion" : undefined,
  }
}

// 每条连接只留当前会话和最近六条会话的末页。预览不保存游标、队列或控制权限。
export function recentTranscripts() {
  const pages = new Map<string, TranscriptPreview>()
  return {
    get: (session: string) => pages.get(session),
    forget: (session: string) => pages.delete(session),
    measure(session: string, height: number) {
      const page = pages.get(session)
      if (page && height > 0) page.replyHeight = height
    },
    remember(session: string, messages: Message[], updatedAt?: string) {
      const replyHeight = pages.get(session)?.replyHeight
      pages.delete(session)
      if (!messages.length) return
      pages.set(session, { messages: messages.slice(-30), replyHeight, updatedAt })
      if (pages.size > 7) pages.delete(pages.keys().next().value!)
    },
  }
}

// 精简协议不下发切换意图，只在历史页或通知顶层给出是否待确认；缺省不等于取消。
function withExpertSwitch(state: Record<string, unknown>, pending: unknown): Record<string, unknown> {
  return typeof pending === "boolean" ? { ...state, pendingExpertSwitch: pending } : state
}
export function queueOnlyNotice(params: Record<string, unknown>) {
  return typeof params.expertSwitchPending !== "boolean" && !!(params.queue || params.queueChanged) && !params.finish && !params.stateDeferred && !Object.keys(params.state ?? {}).length
}
export function needsHistoryForState(params: Record<string, unknown>) {
  return !!params.finish || !record(params.state) || !Number.isSafeInteger(params.eventSeq) || Number(params.eventSeq) < 0
}

// 延迟的文件、资源等不参与会话正文展示。任务摘要保留即时状态，详情另补。
export function needsStateDetails(params: Record<string, unknown>) {
  if (needsHistoryForState(params) || !Array.isArray(params.stateDeferred)) return false
  const summary = params.taskSummary
  return params.stateDeferred.includes("plan") || (params.stateDeferred.includes("tasks") &&
    !(record(summary) && summary.agentsRunning === false && summary.processesRunning === false && summary.settled !== true))
}

export function inlineSessionFields(params: Record<string, unknown>) {
  const u = params.update, meta = params._meta
  if (!record(u) || !record(meta) || !Number.isSafeInteger(meta.eventSeq)) return
  if (u.sessionUpdate === "usage_update" && typeof u.used === "number" && typeof u.size === "number")
    return { eventSeq: meta.eventSeq, state: { context: { used: u.used, window: u.size } } }
  if (u.sessionUpdate === "session_info_update" && typeof u.updatedAt === "string")
    return { eventSeq: meta.eventSeq, state: { updatedAt: u.updatedAt, title: u.title } }
  if (u.sessionUpdate === "current_mode_update" && typeof u.currentModeId === "string" && Number.isSafeInteger(meta.configurationRevision))
    return { eventSeq: meta.eventSeq, state: { mode: u.currentModeId, configurationRevision: meta.configurationRevision } }
}

// 保留快照读取期间较新的字段，不能把上一次执行的停止目标写回新轮次。
export function sessionFieldFeed() {
  let base: Record<string, unknown> | undefined, floor = -1, latest = -1
  const patches = new Map<string, { seq: number; value: unknown }>()
  // 目标回执没有 eventSeq。目标版本在同一会话跨目标递增，和流式事件分开排序。
  let goal: SessionGoal | null | undefined, goalVersion = -1, goalSeq = -1
  let clearedSeq = -1, receiptDuringRead = false
  function mergeGoal(next: SessionGoal | null | undefined, seq?: number) {
    if (next === undefined) return false
    // 清空没有目标版本，用清空时的事件序号挡住旧推送和快照，不拦截新建回执。
    if (seq !== undefined && (next === null ? seq < goalSeq : clearedSeq >= 0 && seq <= clearedSeq)) return false
    if (next && (next.state_version < goalVersion || (goal === null && next.state_version === goalVersion))) return false
    goalSeq = Math.max(goalSeq, seq ?? latest)
    if (next) goalVersion = next.state_version
    else clearedSeq = goalSeq
    goal = next
    if (base) base.goal = goal
    return true
  }
  return {
    reading() { receiptDuringRead = false },
    receipt({ previous, goal: next }: GoalReceipt) {
      if (next === null && goal && (goal.goal_id !== previous?.goal_id || goal.state_version !== previous.state_version)) return
      if (!mergeGoal(next)) return
      receiptDuringRead = next !== null
      if (base) return { goal, turn: readTurn(base, latest) }
    },
    snapshot(fields: Record<string, unknown>, seq: number) {
      base = { ...fields }; floor = seq
      if (fields.goal !== null || !receiptDuringRead) mergeGoal(readGoal(fields.goal), seq)
      if (goal !== undefined) base.goal = goal
      latest = seq
      for (const [key, p] of patches) {
        if (p.seq <= seq) patches.delete(key)
        else { base[key] = p.value; latest = Math.max(latest, p.seq) }
      }
      return projectSession(base, latest)
    },
    update(params: Record<string, unknown>) {
      if (!record(params.state) || typeof params.eventSeq !== "number" || !Number.isSafeInteger(params.eventSeq)) return
      let changed = (params.state.goal !== null || params.eventSeq > floor) && mergeGoal(readGoal(params.state.goal), params.eventSeq)
      // 新轮次的 running 通知通常省略已删除的错误字段，不能继续显示上一轮的错误。
      const fields = withExpertSwitch(params.state, params.expertSwitchPending)
      const state = fields.status === "running" ? { lastError: undefined, lastErrorInTranscript: undefined, ...fields } : fields
      const stale = typeof fields.configurationRevision === "number" && typeof base?.configurationRevision === "number" && fields.configurationRevision < base.configurationRevision
      for (const [key, value] of Object.entries(state)) {
        if (stale && ["configurationRevision", "expertId", "pendingExpertSwitch", "mode", "model", "thinking", "capabilities"].includes(key)) continue
        if (key === "goal" || params.eventSeq <= floor) continue
        if ((patches.get(key)?.seq ?? -1) > params.eventSeq) continue
        patches.set(key, { seq: params.eventSeq, value })
        if (base) base[key] = value
        changed = true
      }
      latest = Math.max(latest, params.eventSeq)
      return base && changed ? projectSession(base, latest) : undefined
    },
  }
}

// 历史读取和推送可能交错。快照已经包含的分片不能再追加；比快照新的分片不能被覆盖。
export function transcriptFeed() {
  type Chunk = TranscriptEvent
  let covered = -1, seq = -1, index = -1
  let pending: Chunk[] | undefined
  // 来源和用时没有正文，可能比消息回显先到。历史追上修订号后才丢掉补丁。
  const metadata = new Map<string, MessageMetadata>()
  return {
    reading() { pending = [] },
    failed() { pending = undefined },
    snapshot(revision?: number) {
      covered = revision ?? -1
      const later = (pending ?? []).filter(c => c.seq > covered)
      for (const [id, patch] of metadata) {
        if (patch.seq <= covered) metadata.delete(id)
        else later.push(patch)
      }
      pending = undefined
      return later
    },
    metadata(params: Record<string, unknown>, apply: (c: Chunk) => void) {
      const seq = params.eventSeq
      if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq <= covered) return
      function accept(patch: MessageMetadata) {
        if (!patch.id || (metadata.get(patch.id)?.seq ?? -1) >= patch.seq) return
        metadata.set(patch.id, patch)
        apply(patch)
      }
      if (Array.isArray(params.messageOrigins)) for (const item of params.messageOrigins) {
        if (!record(item)) continue
        const state = steerState(item.origin)
        if (state) accept({ type: "origin", id: str(item.id), seq, state })
      }
      if (Array.isArray(params.messageTimings)) for (const item of params.messageTimings) {
        if (!record(item)) continue
        const endedAt = timestamp(item.endedAt)
        if (endedAt !== undefined) accept({ type: "timing", id: str(item.id), seq, startedAt: timestamp(item.startedAt), endedAt,
          ...(item.forkBlocked === true && { forkBlocked: true }) })
      }
    },
    update(params: Record<string, unknown>, apply: (c: Chunk) => void) {
      const c = transcriptChunk(params)
      if (!c) return false
      if (c.seq > covered && (c.seq > seq || (c.seq === seq && c.index > index))) {
        seq = c.seq; index = c.index
        pending?.push(c)
        apply(c)
        const patch = metadata.get(c.id)
        if (patch?.type === "timing" && patch.seq >= c.seq) apply(patch)
      }
      return true
    },
    message(params: Record<string, unknown>, session: string, apply: (c: Chunk) => void) {
      if (params.sessionId !== session || typeof params.eventSeq !== "number" || !Number.isSafeInteger(params.eventSeq) || !record(params.message) || params.message.role !== "user") return false
      if (params.eventSeq <= covered) return true
      try {
        const message = projectMessage(session, params.message, {})
        const patch = metadata.get(message.id)
        const c = { type: "message", seq: params.eventSeq,
          message: patch && patch.seq >= params.eventSeq ? withMetadata(message, patch) : message } as const
        pending?.push(c); apply(c)
        return true
      } catch { return false }
    },
  }
}
function toolUpdateOutput(update: Record<string, unknown>) {
  if (update.rawOutput !== undefined)
    return typeof update.rawOutput === "string" ? update.rawOutput : JSON.stringify(update.rawOutput)
  if (!Array.isArray(update.content)) return
  // 只拼接完整的文本块，不能忽略非文本块后把剩余片段误判为创建回执。
  let output = ""
  for (const block of update.content) {
    if (!record(block) || block.type !== "content" || !record(block.content) ||
        block.content.type !== "text" || typeof block.content.text !== "string") return ""
    output += block.content.text
  }
  return output
}

export function transcriptChunk(params: Record<string, unknown>) {
  const meta = params._meta, u = params.update
  if (!record(meta) || !record(u) ||
      typeof meta.messageId !== "string" || !meta.messageId || typeof meta.eventSeq !== "number" || !Number.isSafeInteger(meta.eventSeq) ||
      typeof meta.updateIndex !== "number" || !Number.isSafeInteger(meta.updateIndex)) return
  const identity = { id: meta.messageId, seq: meta.eventSeq, index: meta.updateIndex,
    turnId: str(meta.turnId) || undefined, at: timestamp(meta.messageAt), startedAt: timestamp(meta.messageStartedAt) }
  if ((u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") && typeof u.toolCallId === "string" && u.toolCallId && typeof u.status === "string") {
    const part: ToolPart = { type: "tool_call", id: u.toolCallId, title: str(u.title) || str(u.name) || "工具调用",
      name: str(u.name), status: u.isError === true ? "failed" : u.status,
      parentId: record(u._meta) ? str(u._meta.parentToolCallId) || undefined : undefined, input: u.rawInput, output: toolUpdateOutput(u),
      truncated: meta.outputTruncated === true }
    return { ...identity, type: "tool_call", part, patch: u.sessionUpdate === "tool_call_update",
      hasName: u.name !== undefined, hasTitle: u.title !== undefined } as const
  }
  if (u._meta || !record(u.content) || u.content.type !== "text" || typeof u.content.text !== "string") return
  const type = u.sessionUpdate === "agent_message_chunk" ? "text" : u.sessionUpdate === "agent_thought_chunk" ? "thought" : undefined
  if (!type) return
  return { ...identity, type, text: u.content.text } as const
}
type MessageMetadata =
  | { type: "origin"; id: string; seq: number; state: SteerState }
  | { type: "timing"; id: string; seq: number; startedAt?: number; endedAt: number; forkBlocked?: boolean }
type TranscriptEvent = NonNullable<ReturnType<typeof transcriptChunk>> | { type: "message"; seq: number; message: Message } | MessageMetadata
function withMetadata(m: Message, patch: MessageMetadata): Message {
  if (patch.type === "origin") return m.steer ? { ...m, steer: { ...m.steer, state: patch.state } } : m
  return m.role === "assistant" ? { ...m, startedAt: patch.startedAt ?? m.startedAt, endedAt: patch.endedAt,
    ...(patch.forkBlocked && { forkBlocked: true }) } : m
}
/** 通知携带足够数据时直接更新；返回 true 才允许调度 HTTP 历史读取。 */
export function dispatchHistoryNotice(method: string, params: Record<string, unknown>, session: string, feed: ReturnType<typeof transcriptFeed>,
    append: (c: TranscriptEvent) => void, patchState: (p: Record<string, unknown>) => void, appliedPlan: boolean) {
  if (method === "_monkeyai/session/message") return !feed.message(params, session, append)
  if (method === "session/update") {
    const update = params.update
    if (record(update) && update.sessionUpdate === "agent_message_chunk" && record(update._meta) &&
      hiddenToolError(update._meta.reason, update._meta.rawError)) {
      // 引擎可能把正文与告警拼在同一分片，保留前缀并沿用原序号去重。
      const text = record(update.content) ? str(update.content.text) : ""
      const warning = text.lastIndexOf("⚠️")
      const body = warning < 0 ? text : text.slice(0, warning).trimEnd()
      if (!body || hiddenToolError(body)) return false
      params = { ...params, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: body } } }
    }
    if (feed.update(params, append) || appliedPlan) return false
    const patch = inlineSessionFields(params)
    if (!patch) return true
    patchState(patch)
    return false
  }
  if (method === "_monkeyai/session/state") {
    if (params.sessionId === session) feed.metadata(params, append)
    patchState(params)
    return needsHistoryForState(params)
  }
  return method === "_monkeyai/session/delivery" || method === "_monkeyai/session/history_changed"
}
export function appendTranscriptChunk(view: HistoryWindow, c: TranscriptEvent): HistoryWindow {
  if (c.type === "message") {
    const exists = view.messages.some(m => m.id === c.message.id)
    return { ...view, messages: exists ? view.messages.map(m => m.id === c.message.id ? c.message : m) : [...view.messages, c.message] }
  }
  const index = view.messages.findIndex(m => m.id === c.id)
  if (c.type === "origin" || c.type === "timing") {
    if (index < 0) return view
    const messages = view.messages.slice()
    messages[index] = withMetadata(messages[index], c)
    return { ...view, messages }
  }
  const old: Message = view.messages[index] ?? { id: c.id, role: "assistant", parts: [], text: "", hasFiles: false, turnId: c.turnId, at: c.at, startedAt: c.startedAt }
  const parts = old.parts.slice(), tail = parts.at(-1)
  if (c.type === "tool_call") {
    const priorStyle = view.styleTools?.find(tool => tool.id === c.part.id)
    const active = !c.part.name && ["pending", "in_progress"].includes(c.part.status)
      ? priorStyle : styleTool(c.part.id, c.part.name, c.part.status)
    if (active?.kind !== priorStyle?.kind) {
      const styleTools = (view.styleTools ?? []).filter(tool => tool.id !== c.part.id)
      if (active) styleTools.push(active)
      view = { ...view, styleTools, styleGateId: styleTools.find(tool => tool.kind !== "selection")?.id }
    }
    const i = parts.findIndex(p => p.type === "tool_call" && p.id === c.part.id)
    const prior = parts[i]
    if (i < 0) parts.push(c.part)
    else if (c.patch && prior.type === "tool_call" && (!c.hasName || prior.name === c.part.name)) {
      // 只在本消息的同一调用内补全增量。没有新输出时，原截断标记也必须保留。
      parts[i] = {
        ...prior, ...c.part,
        name: c.hasName ? c.part.name : prior.name,
        title: c.hasTitle ? c.part.title : prior.title,
        parentId: c.part.parentId ?? prior.parentId,
        input: c.part.input ?? prior.input,
        output: c.part.output ?? prior.output,
        truncated: c.part.truncated || (c.part.output === undefined && prior.truncated),
      }
    } else if (prior.type === "tool_call" && !scheduleToolIdentity(prior.name) && !scheduleToolIdentity(c.part.name)) {
      parts[i] = {
        ...c.part, name: c.part.name || prior.name, input: c.part.input ?? prior.input,
        parentId: c.part.parentId ?? prior.parentId, childCalls: prior.childCalls,
      }
    } else parts[i] = c.part
  } else if (tail?.type === c.type) parts[parts.length - 1] = { type: c.type, text: tail.text + c.text }
  else parts.push({ type: c.type, text: c.text })
  const message = { ...old, parts, at: c.at ?? old.at, startedAt: c.startedAt ?? old.startedAt,
    text: parts.flatMap(p => p.type === "thought" ? [] : [p.type === "tool_call" ? "工具：" + p.title : p.text]).join("\n\n") }
  return { ...view, messages: index < 0 ? [...view.messages, message] : view.messages.map((m, i) => i === index ? message : m) }
}
export function mergeLatest(
  previous: HistoryWindow,
  fresh: HistoryWindow
): HistoryWindow {
  const first = fresh.messages[0]
  const seam =
    first && fresh.older
      ? previous.messages.findIndex((m) => m.id === first.id)
      : -1
  return {
    ...(fresh.styleGateId && { styleGateId: fresh.styleGateId }),
    ...(fresh.styleTools?.length && { styleTools: fresh.styleTools }),
    older: seam > 0 ? previous.older : fresh.older,
    messages: seam > 0 ? [...previous.messages.slice(0, seam), ...fresh.messages] : fresh.messages,
  }
}
export async function createSession(
  ch: DeviceChannel,
  project?: Project,
  choice?: ComposerChoice,
  selection?: Selection,
  folder = "",
  resourceChanges?: (ConnectorChange | KnowledgeChange | { kind: string; id: string; enabled: boolean })[],
  onCreated?: (meta: Pick<SessionSnapshot, "goal" | "goalModeAvailable">) => void
) {
  if (!ch.canWrite) throw new Error("需要会话控制授权。")
  if (project?.missing) throw new Error("项目目录不可用，请选择其他工作区。")
  const design = choice?.expertId === designId
  if (design) requireDesign(ch, choice.designCategory)
  const value = await ch.request("session/new", {
    cwd: project?.cwd ?? folder,
    mcpServers: [],
    _meta: {
      operationId: crypto.randomUUID(),
      ...(choice
        ? {
            mode: choice.mode,
            ...(choice.expertId ? { profile: choice.expertId } : {}),
          }
        : {}),
      ...selection,
      ...(design && { capabilities: { design: designTask(choice.designCategory, choice.designPreferences, choice.designTemplate) } }),
      ...(resourceChanges?.length ? { resourceChanges } : {}),
      ...(project ? { projectId: project.id } : {}),
    },
  })
  if (!record(value) || !str(value.sessionId))
    throw new Error("设备未确认新会话，请核对会话列表。")
  if (record(value._meta)) onCreated?.({ goal: readGoal(value._meta.goal), goalModeAvailable: value._meta.goalModeAvailable === true })
  return str(value.sessionId)
}
export type ReferencedFile = { name: string; fileRef: Record<string, unknown>; browserAnnotation?: unknown }
export async function sendMessage(
  ch: DeviceChannel,
  sessionId: string,
  text: string,
  quotes: MessageQuote[] = [],
  attachments: (UploadedFile | ReferencedFile)[] = [],
  id: string = crypto.randomUUID(),
  fileSelections: Record<string, unknown>[] = [],
  context?: CanvasReference[] | ScheduleRunRef,
  creatorTimeZone?: string,
  canvasNodes: CanvasReference[] = Array.isArray(context) ? context : []
) {
  if (!ch.canWrite) throw new Error("需要会话控制授权。")
  const scheduleRun = Array.isArray(context) ? undefined : context
  if (canvasNodes.length && (!ch.design?.supports("canvas_select") || canvasNodes.length > 32 || attachments.length > 32))
    throw new Error("当前无法发送这些画布引用。")
  const ref = readScheduleRunRef(scheduleRun)
  if (scheduleRun !== undefined && (!ref || ch.schedules?.options.runFollowUp !== true))
    throw new Error("invalid_schedule_run")
  if (attachments.length && (!ch.fileGrant || !ch.uploads))
    throw new Error("没有附件上传权限。")
  if (fileSelections.length && !ch.historyFiles?.selections ||
      attachments.some(f => "fileRef" in f) && !ch.historyFiles?.references ||
      quotes.some(q => q.attachments?.length) && !ch.historyFiles?.quoteAttachments)
    throw new Error("当前设备不能复用这些附件。")
  if (
    quotes.length &&
    (!text.trim() ||
      !validQuotes(quotes, sessionId) ||
      quotes.length > (ch.quoteLimit ?? 0))
  )
    throw new Error("当前连接无法发送这些引用，草稿已保留。")
  const result = await ch.request("_monkeyai/session/queue", {
    sessionId,
    id,
    text,
    action: "add",
    ...(ref && { scheduleRun: ref }),
    ...(attachments.length ? { attachments } : {}),
    ...(fileSelections.length ? { fileSelections } : {}),
    ...(canvasNodes.length ? { canvasNodes } : {}),
    ...(quotes.length === 1
      ? { quote: quotes[0] }
      : quotes.length
        ? { quotes }
        : {}),
    sendIfIdle: true,
    _meta: { operationId: id, ...(ref && creatorTimeZone !== undefined && { creatorTimeZone }) },
  })
  if (!record(result) || result.sessionId !== sessionId ||
      (result.operationId !== undefined && result.operationId !== id) ||
      (result.clientMessageId !== undefined && result.clientMessageId !== id) ||
      (result.action !== undefined && result.action !== "add"))
    throw new Error("设备未确认接收，请先核对会话记录。")
  if (ref) ch.followUpInputs?.remember(sessionId, id)
  return typeof result.eventSeq === "number" && Number.isSafeInteger(result.eventSeq) ? result.eventSeq : null
}
export type QueueState =
  | "pending"
  | "accepted"
  | "running"
  | "completed"
  | "failed"
  | "outcome_unknown"
  | "not_found"
export async function queueReceipt(
  ch: DeviceChannel,
  sessionId: string,
  operationId: string,
  user: string,
  machine: string,
  server?: string,
  immediate?: { id: string }
): Promise<QueueState> {
  // add 复用消息号，sendNow 操作的是已经存在的队列条目，两个编号须分别匹配。
  const messageId = immediate?.id ?? operationId
  let r: unknown
  try {
    r = await ch.request("_monkeyai/operations/get", { operationId })
  } catch (e) {
    if (record(e) && e.code === -32002) return "not_found"
    throw e
  }
  if (
    !record(r) ||
    r.version !== 1 ||
    r.operationId !== operationId ||
    r.method !== "_monkeyai/session/queue" ||
    !record(r.target) ||
    r.target.userId !== user ||
    r.target.machineId !== machine ||
    (server !== undefined && (r.target.serverId ?? "") !== server) ||
    (server !== undefined && !(immediate && (r.state === "accepted" || r.state === "running")) &&
      (r.sessionId !== sessionId || r.clientMessageId !== messageId)) ||
    (r.sessionId !== undefined && r.sessionId !== sessionId) ||
    (r.clientMessageId !== undefined && r.clientMessageId !== messageId)
  )
    throw new Error("设备回执与本次提交不匹配。")
  if (
    r.state === "completed" &&
    record(r.result) &&
    r.sessionId === sessionId &&
    r.clientMessageId === messageId &&
    r.result.sessionId === sessionId &&
    r.result.action === (immediate ? "sendNow" : "add") &&
    r.result.clientMessageId === messageId
  )
    return r.state
  if (
    r.state === "accepted" ||
    r.state === "running" ||
    ((r.state === "failed" || r.state === "outcome_unknown") &&
      record(r.error) &&
      typeof r.error.code === "number" &&
      typeof r.error.message === "string")
  )
    return r.state
  throw new Error("设备返回了无效的提交状态。")
}
// 超限通知只有修订号。等短暂空闲再补，连续到达也不能无限推迟；结束通知优先。
const gapQuietMs = 1000, maxGapWaitMs = 5000
const revisionRetryMs = [1000, 2000]
export function revisionReader<T extends { eventSeq?: number }>(
  read: () => Promise<T>, apply: (value: T) => void, error: (e: unknown) => void
) {
  let active = true, loading = false, forced = false, urgent = false
  let covered = -1, wanted = -1, attempts = 0
  let gapDeadline = 0, retryAt = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  function plan() {
    if (!active || loading || (!forced && wanted <= covered)) return
    if (timer !== undefined && (urgent || retryAt)) return
    const now = Date.now()
    if (!gapDeadline) gapDeadline = now + maxGapWaitMs
    clearTimeout(timer)
    const delay = retryAt ? retryAt - now : urgent ? 300 : Math.min(gapQuietMs, gapDeadline - now)
    timer = setTimeout(run, Math.max(0, delay))
  }
  function cover(seq?: number) {
    if (seq !== undefined && Number.isSafeInteger(seq)) covered = Math.max(covered, seq)
    if (wanted <= covered && !forced) {
      clearTimeout(timer)
      timer = undefined
      urgent = false
      attempts = gapDeadline = retryAt = 0
    }
  }
  async function run() {
    if (!active || loading) return
    clearTimeout(timer)
    timer = undefined
    loading = true
    const minimum = wanted
    gapDeadline = retryAt = 0
    forced = urgent = false
    wanted = -1
    try {
      const value = await read()
      if (!active) return
      if (value.eventSeq !== undefined && value.eventSeq < Math.max(covered, minimum)) {
        if (covered < minimum) throw new Error("设备返回的会话版本较旧，请重试同步。")
        return
      }
      attempts = 0
      apply(value)
      cover(value.eventSeq)
    } catch (e) {
      if (!active || (minimum >= 0 && covered >= minimum)) return
      // 合并在途通知并保留最低修订。首读、取消、明确拒绝和已退避过的 429 不再叠加重试。
      if (minimum >= 0 && attempts < revisionRetryMs.length && !(e instanceof Error && e.name === "AbortError") &&
        !(e && typeof e === "object" && "retryable" in e && e.retryable === false)) {
        wanted = Math.max(wanted, minimum)
        retryAt = Date.now() + revisionRetryMs[attempts++]
      } else {
        attempts = 0
        error(e)
      }
    } finally {
      loading = false
      plan()
    }
  }
  function schedule(seq?: unknown, gap = false) {
    if (typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0) {
      if (seq <= covered || (gap && seq <= wanted)) return
      wanted = Math.max(wanted, seq)
    } else forced = true
    if (!gap && (!urgent || retryAt)) {
      urgent = true
      retryAt = 0
      clearTimeout(timer)
      timer = undefined
    }
    plan()
  }
  return { schedule, run, cover, stop() { active = false; clearTimeout(timer) } }
}

// 一批连续通知只触发一次读取；读取中又有变化时，完成后再取最新快照。
export function refreshedRead<T>(
  read: (signal: AbortSignal) => Promise<T>,
  apply: (value: T) => void,
  error: (e: unknown) => void,
  delay = 300,
  visibility?: Document
) {
  let active = true,
    running: AbortController | undefined,
    dirty = false,
    timer: ReturnType<typeof setTimeout> | undefined
  async function run() {
    if (!active || running) return
    if (visibility?.hidden) { dirty = true; return }
    dirty = false
    const controller = new AbortController()
    running = controller
    try {
      const value = await read(controller.signal)
      if (!controller.signal.aborted) apply(value)
    } catch (e) {
      if (!controller.signal.aborted) error(e)
    } finally {
      // Promise.all 的一路失败不会取消另一路；不要让失效的读继续占用主通道。
      const interrupted = controller.signal.aborted
      controller.abort()
      running = undefined
      if (active && dirty && !visibility?.hidden) {
        if (interrupted) void run()
        else schedule()
      }
    }
  }
  function schedule() {
    dirty = true
    if (active && !running && !timer && !visibility?.hidden)
      timer = setTimeout(() => {
        timer = undefined
        void run()
      }, delay)
  }
  // 只有侧栏传入页面可见性。收消息、交互卡片和队列同步不受影响。
  function visibilityChanged() {
    if (visibility?.hidden) {
      clearTimeout(timer)
      timer = undefined
      if (running) { dirty = true; running.abort() }
    } else if (dirty) void run()
  }
  visibility?.addEventListener("visibilitychange", visibilityChanged)
  return {
    run,
    schedule,
    stop() {
      active = false
      clearTimeout(timer)
      running?.abort()
      visibility?.removeEventListener("visibilitychange", visibilityChanged)
    },
  }
}
