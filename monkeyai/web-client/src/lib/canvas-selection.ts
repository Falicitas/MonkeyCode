import type { DeviceChannel } from "./device-connection"
import { canvasSnapshot, type CanvasItem } from "./device-canvas.ts"
import { isRecord } from "./device-models.ts"
import type { ReferencedFile } from "./device-workspace"

export type CanvasReference = { id: string; title: string; nodeType: Exclude<CanvasItem["type"], "group"> }
export type CanvasPick = CanvasReference & { preview?: string; empty: boolean; groupId?: string }

export function canvasPick(item: CanvasItem): CanvasPick | undefined {
  if (item.type === "group" || !item.id || new TextEncoder().encode(item.id).length > 256) return
  return {
    id: item.id, title: [...item.title.trim()].slice(0, 256).join(""), nodeType: item.type, empty: item.empty,
    ...(item.groupId && { groupId: item.groupId }),
    preview: item.content?.trim().replace(/\s+/g, " ").slice(0, 160),
  }
}

export function toggleCanvasPick(selected: CanvasPick[], item: CanvasItem, multiple: boolean) {
  const pick = canvasPick(item)
  if (!pick) return selected
  if (selected.some(n => n.id === pick.id)) return multiple ? selected.filter(n => n.id !== pick.id) : selected.length === 1 ? [] : [pick]
  if (!multiple) return [pick]
  return selected.length < 32 ? [...selected, pick] : selected
}

export function canvasReferences(picks: CanvasPick[]): CanvasReference[] {
  return picks.map(({ id, title, nodeType }) => ({ id, title, nodeType }))
}

// 只更新已确认的显示信息，不改变选区或重新发送 canvas_select。
export function refreshCanvasPicks(picks: CanvasPick[], items: CanvasItem[]) {
  let changed = false
  const next = picks.map(pick => {
    const node = items.find(item => item.id === pick.id)
    const updated = node && canvasPick(node)
    if (!updated || pick.groupId !== updated.groupId || pick.nodeType !== updated.nodeType || pick.empty !== updated.empty ||
      (pick.title === updated.title && pick.preview === updated.preview)) return pick
    changed = true
    return updated
  })
  return changed ? next : picks
}

// 设备为每个观察端保存临时选区。串行写入，避免快速切换时旧回执覆盖最后一次选择。
const queues = new WeakMap<DeviceChannel, Map<string, Promise<void>>>()
export function syncCanvasSelection(channel: DeviceChannel, session: string, picks: CanvasPick[]) {
  let queue = queues.get(channel)
  if (!queue) { queue = new Map(); queues.set(channel, queue) }
  const nodeIds = picks.map(item => item.id), focusedNodeId = nodeIds.at(-1)
  const task = (queue.get(session) ?? Promise.resolve()).catch(() => {}).then(async () => {
    if (!channel.canWrite || !channel.readDesign || !channel.design?.supports("canvas_select") || !session ||
      nodeIds.length > 32 || new Set(nodeIds).size !== nodeIds.length) throw new Error("无法同步画布选区。")
    const result = await channel.readDesign("canvas_select", {
      sessionId: session, nodeIds, ...(focusedNodeId && { focusedNodeId }),
    }, channel.connectionSignal ?? new AbortController().signal)
    const selection = result.selection
    if (!isRecord(selection) || !Array.isArray(selection.nodeIds) || selection.focusedNodeId !== focusedNodeId ||
      selection.nodeIds.length !== nodeIds.length || selection.nodeIds.some((id, i) => id !== nodeIds[i]))
      throw new Error("画布选区未确认。")
  })
  queue.set(session, task)
  const clear = () => { if (queue.get(session) === task) queue.delete(session) }
  void task.then(clear, clear)
  return task
}

export async function prepareCanvasInput(channel: DeviceChannel, session: string, canvas: string, picks: CanvasPick[]) {
  const attachments: ReferencedFile[] = []
  if (!picks.length) {
    await syncCanvasSelection(channel, session, [])
    return { canvasNodes: [], attachments }
  }
  if (!channel.readDesign) throw new Error("画布不可用。")
  const result = await channel.readDesign("canvas_get", { sessionId: session }, channel.connectionSignal ?? new AbortController().signal)
  const { items } = canvasSnapshot(result, canvas)
  const current = picks.map(pick => {
    const node = items.find(item => item.id === pick.id)
    const next = node && canvasPick(node)
    if (!next || next.groupId !== pick.groupId || next.nodeType !== pick.nodeType || next.title !== pick.title || next.empty !== pick.empty)
      throw new Error("所选画布作品已变化，消息未发送。")
    return next
  })
  await syncCanvasSelection(channel, session, current)
  const images = current.filter(item => item.nodeType === "image" && !item.empty).map(item => item.id)
  if (images.length) {
    const files = channel.historyFiles
    if (!files?.references || !channel.styleWriter || !channel.design?.supports("canvas_selected_sources"))
      throw new Error("设备未开放画布图片引用。")
    const sources = await channel.styleWriter.sources(session, images)
    const pending = new Set(images)
    if (!Array.isArray(sources) || sources.length !== images.length) throw new Error("画布图片来源不完整。")
    for (const source of sources) {
      if (!isRecord(source) || !isRecord(source.fileRef) || typeof source.name !== "string" || !source.name ||
        typeof source.canvasNodeId !== "string" || !pending.delete(source.canvasNodeId)) throw new Error("画布图片不匹配。")
      const { serverId, userId, machineId, sessionId, path } = source.fileRef
      if (sessionId !== session || userId !== files.userId || machineId !== files.machineId || typeof serverId !== "string" ||
        !serverId || (files.serverId && serverId !== files.serverId) || typeof path !== "string" ||
        !path.startsWith(".monkeyai/design/" + canvas + "/") || /[\\:\p{Cc}]/u.test(path) ||
        path.split("/").some(p => !p || p === "." || p === "..")) throw new Error("画布图片不属于当前会话。")
      const original = items.find(node => node.id === source.canvasNodeId)?.source
      const marked = ".monkeyai/design/" + canvas + "/markup-views/" + source.canvasNodeId + "-"
      if (path !== original && !(path.startsWith(marked) && /^[0-9a-f]{16}\.png$/.test(path.slice(marked.length))))
        throw new Error("所选画布图片已变化，消息未发送。")
      // 远程队列拒收附件上的 canvasNodeId；选区随 canvasNodes 传，图片只使用设备签发的原会话引用。
      attachments.push({ name: source.name, fileRef: { serverId, userId, machineId, sessionId, path } })
    }
  }
  return { canvasNodes: canvasReferences(current), attachments }
}
