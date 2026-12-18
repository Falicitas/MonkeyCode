import type { DeviceChannel } from "./device-connection"
import { runStatus } from "./device-schedules.ts"
import { readHistoryRange, type Message } from "./device-workspace.ts"
import { noticePresentation, noticeTarget, type ScheduleResult } from "./schedule-notices.ts"

// 工具调用前的说明、思考、工具输出与交付文件名都不是最终回答。
function finalReply(message?: Message) {
  if (!message || message.deferredSteps || message.endedAt === undefined) return ""
  const start = message.parts.findLastIndex(p => p.type === "tool_call") + 1
  return message.parts.slice(start).flatMap(p => p.type === "text" ? [p.text] : []).join(" ").trim()
}

type ReplyPreview = { session: string; operation: string; phase: string; anchor?: string; answer?: string }

export async function readResultPreview(channel: DeviceChannel, row: ScheduleResult | ReplyPreview, signal: AbortSignal) {
  if ("operation" in row) {
    if (row.phase !== "status_success" || !row.session || !row.operation || !row.anchor || !row.answer) return ""
    return readAnswer(channel, row.session, row.anchor, signal, row)
  }
  const { notice } = row
  const { session } = notice
  if (!channel.schedules || !session || !notice.plan || noticePresentation(notice)?.tone !== "success") return ""
  const run = await noticeTarget(channel.schedules, notice, signal)
  if (!run?.anchor?.trim() || run.notStarted || runStatus(run) !== "idle" || run.detail === "adaptive_decision_missing") return ""
  return readAnswer(channel, session, run.anchor, signal)
}

async function readAnswer(channel: DeviceChannel, session: string, anchor: string, signal: AbortSignal, activity?: ReplyPreview) {
  // 原聊天可能已开始下一轮。以该次运行的用户消息为起点，不用会话末页猜答案。
  let page = await readHistoryRange(channel, session, { messageId: anchor }, signal, "result")
  let index = page.messages.findIndex(m => m.id === anchor)
  const input = page.messages[index]
  if (!input || input.role !== "user" || input.steer || (activity && input.queueMessageId !== activity.operation)) return ""
  let user = input, reply: Message | undefined
  // 同轮插话可能让最终回答换号。只显示进度读取已经确认结束的那一条。
  const result = () => activity && reply?.id !== activity.answer ? "" : finalReply(reply)
  const cursors = new Set<string>(), seen = new Set([input.id])
  for (;;) {
    // 只有交付工具会带 turnId。普通轮次和同轮插话分别按设备的 u-/a- 消息对核对。
    for (const message of page.messages.slice(index + 1)) {
      if (seen.has(message.id)) throw new Error("重复的历史消息。")
      seen.add(message.id)
      if (message.role === "user" && !message.steer) return result()
      if (input.turnId && message.turnId && input.turnId !== message.turnId) return ""
      if (message.role === "user") {
        user = message
        reply = undefined
      } else {
        if (reply || !user.id.startsWith("u-") || message.id !== "a-" + user.id.slice(2)) return ""
        reply = message
      }
    }
    if (!page.newer) return result()
    // 页面过大时输入和回答可能分开。超出预览范围仍可打开完整聊天，不展示半途的说明。
    if (cursors.has(page.newer) || !page.messages.length) throw new Error("历史游标未推进。")
    if (cursors.size >= 8) return ""
    cursors.add(page.newer)
    page = await readHistoryRange(channel, session, { cursor: page.newer, direction: "newer" }, signal, "result")
    index = -1
  }
}

// 浮层一次可能有 50 条结果。仅排入可见行，关闭或滚出时撤销等待读取和在途请求。
export function resultPreviewQueue(channel: DeviceChannel, activities?: () => readonly ReplyPreview[]) {
  const waiting = new Set<() => void>()
  let active = 0
  function advance() {
    if (channel.connectionSignal?.aborted) return
    for (const start of waiting) {
      if (active >= 2) break
      waiting.delete(start)
      active++
      start()
    }
  }
  return (row: ScheduleResult | ReplyPreview, show: (markdown: string | null) => void) => {
    const controller = new AbortController()
    const current = () => !controller.signal.aborted && !channel.connectionSignal?.aborted &&
      ("operation" in row ? activities?.().includes(row) : channel.schedules?.results?.snapshot().includes(row))
    async function start() {
      try {
        if (!current()) return
        const reply = await readResultPreview(channel, row, controller.signal)
        if (current()) show(reply)
      } catch {
        if (current()) show(null)
      } finally {
        active--
        queueMicrotask(advance)
      }
    }
    waiting.add(start)
    queueMicrotask(advance)
    return () => { waiting.delete(start); controller.abort() }
  }
}
