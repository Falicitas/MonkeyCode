import type { CanvasItem, CanvasSnapshot, CanvasView } from "./device-canvas"
import { itemBounds } from "./canvas-navigation.ts"

type Size = { width: number; height: number }
type Destination = { ids: string[]; target: CanvasItem; location: CanvasItem }

export function canvasScope(items: CanvasItem[], groupId?: string) {
  return items.filter(item => item.groupId === groupId)
}

export function canAddMembers(snapshot: CanvasSnapshot, groupId: string, count = 1) {
  const group = snapshot.items.find(n => n.id === groupId && n.type === "group" && !n.groupId)
  if (!group || group.locked || group.busy || !snapshot.rawNodes) return false
  let total = count
  for (const node of snapshot.rawNodes.values()) if (node.groupId === groupId) total++
  return total <= 1023
}

function hasResult(node: CanvasItem) {
  if (node.type === "group") return true
  if (node.type === "text") return !!node.content?.trim()
  if (node.type === "image" || node.type === "video") return !node.empty && !!node.source
  return node.type === "media-project" && !!node.durationMs
}

export function outsideView(item: CanvasItem, view: CanvasView, size: Size, groupId?: string) {
  if (item.groupId !== groupId) return true
  const rect = itemBounds(item)
  const x = view.x + rect.x * view.scale, y = view.y + rect.y * view.scale
  const w = rect.width * view.scale, h = rect.height * view.scale
  const visibleWidth = Math.max(0, Math.min(x + w, size.width - 16) - Math.max(x, 16))
  const visibleHeight = Math.max(0, Math.min(y + h, size.height - 72) - Math.max(y, 64))
  return visibleWidth < Math.min(w, 160) || visibleHeight < Math.min(h, 120) || Math.max(w, h) < 64
}

export function resultView(item: CanvasItem, size: Size) {
  const rect = itemBounds(item)
  const scale = Math.min(1, Math.max(1, size.width - 48) / rect.width, Math.max(1, size.height - 168) / rect.height)
  return { center: { x: item.x + item.width / 2, y: item.y + item.height / 2 }, scale }
}

// 仅观察设备确认过的版本；用文档顺序记录到达次序，不能因层级、缩放或改名而换序。
export function recentResults() {
  const known = new Map<string, string | undefined>()
  let revision = -1
  let pending: string[] = []
  const consumed = new Set<string>()
  return {
    observe(snapshot: CanvasSnapshot) {
      if (!snapshot.rawNodes || revision >= snapshot.revision) return
      const initial = revision < 0
      revision = snapshot.revision
      const nodes = new Map(snapshot.items.map(node => [node.id, node]))
      const ready = new Set<string>()
      const arrivals: CanvasItem[] = []
      for (const [id, raw] of snapshot.rawNodes) {
        const node = nodes.get(id)
        if (!node) {
          // 隐藏、删除以及随后的还原不是新增；空占位则等到首次填入内容再入列。
          known.set(id, typeof raw.groupId === "string" ? raw.groupId : undefined)
          continue
        }
        if (!hasResult(node)) continue
        ready.add(id)
        if (!initial && (!known.has(id) || known.get(id) !== node.groupId) && !consumed.has(id)) arrivals.push(node)
        known.set(id, node.groupId)
      }
      pending = [...new Set([...pending.filter(id => ready.has(id)), ...arrivals.map(n => n.id)])]
      return arrivals.findLast(n => n.type === "text")
    },
    destinations(items: CanvasItem[], view: CanvasView, size: Size, groupId?: string) {
      if (size.width < 64 || size.height < 64) return []
      const nodes = new Map(items.map(n => [n.id, n]))
      const batches = new Map<string, Destination>()
      for (const id of pending) {
        const node = nodes.get(id)
        if (!node || node.id === groupId || !hasResult(node)) continue
        const location = node.groupId && node.groupId !== groupId ? nodes.get(node.groupId) : node
        if (!location) continue
        const batch = batches.get(location.id)
        if (!batch) batches.set(location.id, { ids: [id], target: node, location })
        else {
          batch.ids.push(id)
          if (node.type !== "group") batch.target = node
        }
      }
      return [...batches.values()].filter(batch => outsideView(batch.location, view, size, groupId))
    },
    consume(ids = pending) {
      for (const id of ids) consumed.add(id)
      pending = pending.filter(id => !consumed.has(id))
    },
  }
}

export function manuscriptTarget(text: CanvasItem, items: CanvasItem[], view: CanvasView, size: Size, groupId?: string) {
  if (size.width < 64 || size.height < 64 || text.groupId !== groupId && groupId) return
  const target = text.groupId && !groupId ? items.find(n => n.id === text.groupId && n.type === "group") : text
  if (target && outsideView(target, view, size, groupId)) return target
}
