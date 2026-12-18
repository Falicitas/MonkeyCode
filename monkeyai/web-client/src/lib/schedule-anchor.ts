import { runReason, type ScheduleRun } from "./device-schedules.ts"
import type { HistoryRange, HistoryWindow, Message } from "./device-workspace.ts"

// 每次导航只接收第一份精确回执。相同链接再次点击是一次新的导航。
export function anchorRequest() {
  let handled = false
  return (run: ScheduleRun | undefined, messages: Message[]) => {
    if (!run || handled) return
    const id = run.anchor
    // sessionReady 早于附件准备和首条消息绑定，启动中的空锚点不是一次定位结果。
    if (!id?.trim() && (run.status === "running" || run.status === "waiting" || run.status === "created")) return
    handled = true
    if (!id?.trim()) return { kind: "missing" as const, detail: runReason(run) }
    const loaded = messages.some(m => m.id === id && !m.deferredSteps && (m.parts.length || m.references?.length))
    return { kind: loaded ? "loaded" as const : "jump" as const, id }
  }
}

export function extendRange(previous: HistoryRange, page: HistoryRange, direction: "older" | "newer"): HistoryRange {
  if (!previous[direction] || previous[direction] === page[direction]) throw new Error("历史游标未推进。")
  const older = direction === "older"
  const known = new Set(previous.messages.map(m => m.id))
  const added = page.messages.filter(m => !known.has(m.id))
  if (!added.length && page[direction]) throw new Error("没有读到新的历史消息。")
  return {
    messages: older ? [...added, ...previous.messages] : [...previous.messages, ...added],
    older: older ? page.older : previous.older,
    newer: older ? previous.newer : page.newer,
  }
}

// 只在有相同消息或相邻游标时接入实时末页。不能把有缺口的两段聊天拼成连续对话。
export function scheduleViewport(range: HistoryRange, live: HistoryWindow) {
  const positions = new Map(range.messages.map((m, i) => [m.id, i]))
  const first = live.messages.findIndex(m => positions.has(m.id))
  if (first >= 0) {
    const seam = positions.get(live.messages[first].id)!
    // 实时页可能比定位页更早返回。只有连续重合，且实时页覆盖到定位页末尾时才能替换。
    const count = range.messages.length - seam
    if ((!first || !seam) && live.messages.length - first >= count &&
        live.messages.every((m, i) => positions.get(m.id) === (i >= first && i < first + count ? seam + i - first : undefined))) {
      return { messages: seam ? [...range.messages.slice(0, seam), ...live.messages] : live.messages, detached: false }
    }
  } else if (range.newer && range.newer === live.older) {
    return { messages: [...range.messages, ...live.messages], detached: false }
  }
  return { messages: range.messages, detached: true }
}
