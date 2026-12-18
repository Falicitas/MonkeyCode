import { DEFAULT_LANGUAGE, matchSupportedLanguage } from "../i18n/language.ts"
import labels from "../i18n/schedule.json" with { type: "json" }
import type { InputStage } from "./device-composer-state"
import { isRecord } from "./device-models.ts"
import { scheduleToolKey } from "./schedule-tool-trace.ts"

export const activityText = (language: string) => labels[matchSupportedLanguage(language) ?? DEFAULT_LANGUAGE].activity

type Action = keyof ReturnType<typeof activityText>["actions"]
const actions: Record<string, Action> = {
  Bash: "command", PowerShell: "command", Cmd: "command", Read: "read", Write: "write", Edit: "edit",
  NotebookEdit: "editNotebook", apply_patch: "patch", Glob: "glob", Grep: "grep", LSP: "code", Agent: "agent",
  TaskUpdate: "taskUpdate", TaskOutput: "taskOutput", TaskStop: "taskStop", WebFetch: "webFetch", WebSearch: "webSearch",
  browser_research: "webSearch", mcp__monkeyai_browser__browser_research: "webSearch", mcp__monkey_browser__browser_research: "webSearch",
  browser_builtin_open: "webFetch", mcp__monkeyai_browser__browser_builtin_open: "webFetch", mcp__monkey_browser__browser_builtin_open: "webFetch",
  Skill: "skill", SkillLoad: "skillLoad", SkillSearch: "skillSearch", ToolSearch: "toolSearch", CapabilitySearch: "capabilitySearch",
  ToolLoad: "toolLoad", McpListResources: "listResources", McpReadResource: "readResource", EnterPlanMode: "enterPlan",
  ExitPlanMode: "exitPlan", AskUserQuestion: "ask", PresentFiles: "presentFiles", SendMessage: "sendMessage",
  SendUserMessage: "sendUserMessage", Workflow: "workflow", EnterWorktree: "enterWorktree", ExitWorktree: "exitWorktree",
  MemoryRead: "memoryRead", MemoryWrite: "memoryWrite", MemorySearch: "memorySearch", MemoryDelete: "memoryDelete",
  ReportFindings: "report", StructuredOutput: "structured", ExecuteCode: "executeCode",
}

export function builtinAction(name: string, input?: unknown): Action | undefined {
  if (!Object.hasOwn(actions, name)) return
  const key = actions[name]
  if (isRecord(input) && input.run_in_background === true) {
    if (key === "command") return "commandBackground"
    if (key === "agent") return "agentBackground"
  }
  return key
}

export type ReplyWork = {
  kind: "working" | "thinking" | "replying" | "tool"
  action?: Action | "create" | "list" | "remove" | "use"
  at?: number
  startedAt?: number
}

const time = (v: unknown) => typeof v === "number" && Number.isFinite(new Date(v).getTime()) ? v : undefined

// 只投影公开动作和计时；工具名、参数、正文和思考内容都不进入提醒列表。
export function messageWork(last: unknown, tools: unknown): ReplyWork {
  if (!isRecord(last) || last.role !== "assistant" || last.endedAt != null) return { kind: "working" }
  const timing = { at: time(last.at), startedAt: time(last.startedAt) }
  const parts: unknown[] = Array.isArray(last.parts) ? last.parts : []
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]
    if (!isRecord(part) || part.type !== "tool_call" || typeof part.toolCallId !== "string" ||
        !isRecord(tools) || !Object.hasOwn(tools, part.toolCallId)) continue
    const tool = tools[part.toolCallId]
    if (!isRecord(tool) || tool.isError === true || (tool.status !== "pending" && tool.status !== "in_progress")) continue
    const name = typeof tool.name === "string" ? tool.name : ""
    return { kind: "tool", action: scheduleToolKey(name) ?? builtinAction(name, tool.input) ?? "use", ...timing }
  }
  const tail = parts.at(-1)
  const type = isRecord(tail) && tail.type
  return { kind: type === "thought" ? "thinking" : type === "text" ? "replying" : "working", ...timing }
}

export function workLabel(work: ReplyWork, language: string) {
  const { activity, tool } = labels[matchSupportedLanguage(language) ?? DEFAULT_LANGUAGE]
  if (work.kind !== "tool") return activity[work.kind]
  const key = work.action ?? "use"
  const action = key === "create" || key === "list" || key === "remove" || key === "use" ? tool[key] : activity.actions[key]
  return tool.progress.replace("{{action}}", action)
}

export function replyDuration(ms: number, language: string) {
  const text = activityText(language)
  const total = Math.max(1, Math.round(ms / 1000)), hours = Math.floor(total / 3600), minutes = Math.floor(total / 60) % 60
  const unit = (template: string, n: number) => n ? template.replace("{{count}}", String(n)) : ""
  return [unit(text.hours, hours), unit(text.minutes, minutes), !hours && unit(text.seconds, total % 60)]
    .filter(Boolean).join(language.startsWith("zh") ? "" : " ")
}

export const quietLimit = 20_000
export function replyClock(now: number, seen: number, quiet: number, busy: boolean, stage?: InputStage,
  awaiting?: "permission" | "question", at?: number, startedAt?: number) {
  // 两台设备的时钟可以相差几小时。只在同一时钟内作差。
  const elapsed = !stage && at !== undefined && startedAt !== undefined
    ? Math.max(1000, Math.max(0, at - startedAt) + Math.max(0, now - seen)) : undefined
  return { elapsed, stalled: !stage && !awaiting && !busy && now - quiet >= quietLimit }
}
