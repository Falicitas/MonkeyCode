import type { DeviceChannel } from "./device-connection"
import { validQuotes } from "./device-message-quotes.ts"
import { scheduleToolIdentity, scheduleToolText, type ScheduleSubjects } from "./schedule-tool-trace.ts"
import { traceToolSummary, type Message, type ReferencedFile, type ToolPart } from "./device-workspace.ts"

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const relativePath = (v: unknown) => typeof v === "string" && !/[\\:\p{Cc}]/u.test(v) &&
  v.split("/").every(segment => segment && segment !== "." && segment !== "..")

// 插话已经离开队列。只用原会话的快照构造一次新输入，不能使用旧队列 ID 或把文件名拼入正文。
export function deferredInput(channel: DeviceChannel, session: string, message: Message) {
  const { steer } = message
  if (!channel.canWrite || channel.connectionSignal?.aborted || !session || message.role !== "user" ||
      steer?.state !== "deferred" || steer.sessionId !== session) return
  const files = channel.historyFiles
  const { quotes } = steer
  if (!validQuotes(quotes, session) || quotes.length > (channel.quoteLimit ?? 0) ||
      (quotes.some(q => q.attachments?.length) && !files?.quoteAttachments)) return
  const texts: string[] = [], attachments: ReferencedFile[] = [], fileSelections: Record<string, unknown>[] = []
  for (const p of steer.parts) {
    if (!record(p)) return
    if (p.type === "text" && typeof p.text === "string") {
      texts.push(p.text)
      continue
    }
    // 网页没有画布选区的解析通道；缺少原始引用时整条保留，不降级为裸路径或纯文本。
    if (p.type !== "file" || p.canvasNodeId || !files) return
    if (p.fileSelection != null) {
      if (!files.selections || !record(p.fileSelection) || !relativePath(p.fileSelection.path)) return
      fileSelections.push(p.fileSelection)
      continue
    }
    const ref = p.fileRef
    if (!files.references || !channel.fileGrant || !channel.uploads || !record(ref) ||
        typeof p.name !== "string" || !p.name || !relativePath(ref.path) ||
        typeof ref.serverId !== "string" || !ref.serverId || (files.serverId && ref.serverId !== files.serverId) ||
        ref.sessionId !== session || ref.machineId !== files.machineId || ref.userId !== files.userId ||
        (p.browserAnnotation != null && (!files.annotations || !record(p.browserAnnotation)))) return
    const { serverId, userId, machineId, sessionId, path } = ref
    attachments.push({ name: p.name, fileRef: { serverId, userId, machineId, sessionId, path },
      ...(p.browserAnnotation ? { browserAnnotation: p.browserAnnotation } : {}) })
  }
  const text = texts.join("\n\n")
  if (!text.trim() && (quotes.length || (!attachments.length && !fileSelections.length))) return
  return { text, quotes, attachments, fileSelections }
}

export function steerWaitReason(messages: readonly Message[], awaiting?: "permission" | "question", compacting?: boolean,
  language = "zh-CN", subjects?: ScheduleSubjects) {
  if (awaiting === "permission") return { key: "waitApproval" } as const
  if (awaiting === "question") return { key: "waitQuestion" } as const
  if (compacting) return { key: "waitCompact" } as const
  const last = messages.findLast(m => m.role === "assistant")
  const active = last?.parts.filter((p): p is ToolPart => p.type === "tool_call" &&
    (p.status === "in_progress" || p.status === "pending")) ?? []
  const parents = new Set(active.map(p => p.parentId))
  const call = active.find(p => !parents.has(p.id)) ?? active[0]
  if (!call || last?.endedAt !== undefined) return { key: "waitModel" } as const
  if (call.name === "Agent") {
    const task = record(call.input) && typeof call.input.description === "string" ? call.input.description : ""
    return { key: "waitAgent", task } as const
  }
  const { action, target } = traceToolSummary(call, language, subjects)
  const label = scheduleToolIdentity(call.name) ? scheduleToolText(language).use : action
  return { key: "waitTool", tool: [label, target].filter(Boolean).join(" ") } as const
}
