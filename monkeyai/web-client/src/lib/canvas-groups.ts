import type { CanvasBatch, CanvasEdit, CanvasItem, CanvasSnapshot } from "./device-canvas"

type Point = { x: number; y: number }
type Op = CanvasBatch["operations"][number]
const gap = 40
const validNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1e8
const validId = (id: unknown): id is string => typeof id === "string" && /^[a-z0-9_-]{1,128}$/i.test(id)
const batch = (operations: Op[]): CanvasBatch => ({ type: "node.batch", operations })
const blocked = (item: CanvasItem) => item.locked || item.busy

function members(snapshot: CanvasSnapshot, id: string) {
  const group = snapshot.items.find(n => n.id === id && n.type === "group" && !n.groupId)
  if (!snapshot.rawNodes || !group || blocked(group)) return
  const byId = new Map(snapshot.items.map(n => [n.id, n]))
  const items: CanvasItem[] = []
  // 保留文档顺序。设备删除组会级联删除仍在组中的全部内容，不能忽略隐藏成员。
  for (const [key, raw] of snapshot.rawNodes) {
    if (raw.groupId !== id) continue
    const item = byId.get(key)
    if (!item || item.groupId !== id || item.type === "group" || blocked(item) || raw.production) return
    items.push(item)
  }
  return { group, items }
}

function selected(snapshot: CanvasSnapshot, ids: string[], scope?: string) {
  const picks = new Set(ids)
  if (!snapshot.rawNodes || !picks.size || picks.size > 1023 || picks.size !== ids.length) return
  const items = snapshot.items.filter(n => picks.has(n.id))
  if (items.length !== picks.size || items.some(n => n.type === "group" || n.groupId !== scope || blocked(n) ||
    !snapshot.rawNodes?.has(n.id) || snapshot.rawNodes.get(n.id)?.production)) return
  return items
}

function membership(item: CanvasItem, groupId: string | null, position?: Point): Op {
  return { type: "node.update", nodeId: item.id, patch: { type: item.type, groupId, ...position } }
}

export function changesMembership(operation: CanvasBatch) {
  return operation.operations.some(op => op.type === "node.update" && "groupId" in op.patch)
}

// 只在设备的后续快照中确认了全部归属后处理选区。不能把不可见组员留作下一条消息的引用。
export function membershipSelection(snapshot: CanvasSnapshot, operation: CanvasBatch, selectedIds: string[], scope?: string) {
  if (!snapshot.rawNodes) return
  const updates = operation.operations.flatMap(op => op.type === "node.update" && "groupId" in op.patch
    ? [{ id: op.nodeId, group: op.patch.groupId ?? undefined }] : [])
  const nodes = new Map(snapshot.items.map(n => [n.id, n]))
  if (!updates.length || updates.some(change => !nodes.has(change.id) || nodes.get(change.id)?.groupId !== change.group ||
    !snapshot.rawNodes?.has(change.id) || (snapshot.rawNodes.get(change.id)?.groupId ?? undefined) !== change.group)) return
  const moved = new Set(updates.map(u => u.id))
  if (operation.operations.some(op => op.type === "node.delete") && !scope && moved.size <= 32 &&
    selectedIds.every(id => moved.has(id))) return [...moved]
  const kept = selectedIds.filter(id => !moved.has(id) || nodes.get(id)?.groupId === scope)
  if (kept.length !== selectedIds.length) return kept
}

// 首次操作和撤销重做共用检查。必须先创建目标组、最后删除空组；逆操作严格反序。
export function projectMembership(snapshot: CanvasSnapshot, operation: CanvasBatch): { edit: CanvasEdit; inverse: CanvasBatch } | undefined {
  if (!snapshot.rawNodes || !operation.operations.length || operation.operations.length > 1024) return
  const items = new Map(snapshot.items.map(n => [n.id, n]))
  const counts = new Map<string, number>()
  const inverse: Op[] = []
  const touched = new Set<string>()
  function count(id: string) {
    if (!counts.has(id)) {
      const group = members(snapshot, id)
      if (!group) return
      counts.set(id, group.items.length)
    }
    return counts.get(id)
  }
  for (const op of operation.operations) {
    if (op.type === "node.create") {
      const { id, type, title, width, height, x, y, zIndex } = op.node
      if (type !== "group" || !validId(id) || items.has(id) || snapshot.rawNodes.has(id) || op.node.groupId ||
        op.node.locked || op.node.hidden || !validNumber(x) || !validNumber(y) || !validNumber(width) || !validNumber(height) ||
        width <= 0 || height <= 0 || !validNumber(zIndex) || !Number.isSafeInteger(zIndex)) return
      const rawTitle = typeof title === "string" ? title : undefined
      items.set(id, { id, type, x, y, width, height, zIndex, rawTitle, title: rawTitle?.trim() || "分组",
        rotation: 0, flipX: false, flipY: false, opacity: 1, empty: false, locked: false, busy: false })
      counts.set(id, 0)
      inverse.unshift({ type: "node.delete", nodeId: id })
      continue
    }
    const item = items.get(op.nodeId), raw = snapshot.rawNodes.get(op.nodeId)
    if (!item || blocked(item) || !raw || raw.type !== item.type || raw.production || touched.has(item.id)) return
    touched.add(item.id)
    if (op.type === "node.delete") {
      if (item.type !== "group" || count(item.id) !== 0 || [...items.values()].some(n => n.groupId === item.id)) return
      items.delete(item.id)
      inverse.unshift({ type: "node.create", node: raw })
      continue
    }
    if (op.type !== "node.update" || !("groupId" in op.patch) || item.type === "group" || op.patch.type !== item.type ||
      (raw.groupId ?? undefined) !== item.groupId) return
    const groupId = op.patch.groupId ?? undefined
    if (groupId === item.groupId) return
    if (item.groupId) {
      const n = count(item.groupId)
      if (!n) return
      counts.set(item.groupId, n - 1)
    }
    if (groupId !== undefined) {
      const n = count(groupId)
      if (!validId(groupId) || items.get(groupId)?.type !== "group" || n === undefined || n >= 1023) return
      counts.set(groupId, n + 1)
    }
    const x = op.patch.x ?? item.x, y = op.patch.y ?? item.y
    if (!validNumber(x) || !validNumber(y)) return
    items.set(item.id, { ...item, groupId, x, y })
    inverse.unshift(membership(item, item.groupId ?? null, op.patch.x !== undefined || op.patch.y !== undefined ? { x: item.x, y: item.y } : undefined))
  }
  return { edit: { revision: snapshot.revision, items: [...items.values()].sort((a, b) => a.zIndex - b.zIndex), operation }, inverse: batch(inverse) }
}

export function canGroup(snapshot: CanvasSnapshot, ids: string[]) {
  return ids.length >= 2 && !!selected(snapshot, ids)
}

export function createGroup(snapshot: CanvasSnapshot, ids: string[], scale: number, id: string) {
  const nodes = selected(snapshot, ids)
  if (!nodes || nodes.length < 2 || !Number.isFinite(scale) || scale <= 0) return
  const prefix = nodes.every(n => n.storyboard) ? "分镜组 " : "容器组 "
  const titles = new Set([...snapshot.rawNodes!.values()].filter(n => n.type === "group").map(n => n.title))
  let index = 1
  while (titles.has(prefix + index)) index++
  const zoom = Math.max(scale, 0.05)
  const node = { type: "group", id, title: prefix + index,
    x: Math.min(...nodes.map(n => n.x)), y: Math.min(...nodes.map(n => n.y)),
    width: Math.min(4096, 300 / zoom), height: Math.min(3072, 220 / zoom),
    zIndex: snapshot.items.reduce((max, n) => Math.max(max, n.zIndex), 0) + 1 }
  return projectMembership(snapshot, batch([{ type: "node.create", node }, ...nodes.map(n => membership(n, id))]))?.edit
}

export function dissolveGroup(snapshot: CanvasSnapshot, groupId: string) {
  const current = members(snapshot, groupId)
  if (!current) return
  const updates = current.items.map(n => membership(n, null))
  return projectMembership(snapshot, batch([...updates, { type: "node.delete", nodeId: groupId }]))?.edit
}

export function transferMembers(snapshot: CanvasSnapshot, ids: string[], from?: string, to?: string) {
  if (from === to) return
  const nodes = selected(snapshot, ids, from)
  const destination = members(snapshot, (to ?? from)!)
  if (!nodes || !destination || (to && destination.items.length + nodes.length > 1023)) return
  const { group, items } = destination
  let x = group.x, y = group.y
  if (to && items.length) {
    x = Math.max(...items.map(n => n.x + n.width)) + gap
    y = Math.min(...items.map(n => n.y))
  } else if (!to) {
    x += group.width + gap
    const outside = snapshot.items.filter(n => !n.groupId && n.id !== from).sort((a, b) => a.x - b.x)
    for (const other of outside) {
      if (x >= other.x && x < other.x + other.width && y >= other.y && y < other.y + other.height) x = other.x + other.width + gap
    }
  }
  const dx = x - Math.min(...nodes.map(n => n.x)), dy = y - Math.min(...nodes.map(n => n.y))
  return projectMembership(snapshot, batch(nodes.map(n => membership(n, to ?? null, { x: n.x + dx, y: n.y + dy }))))?.edit
}

export function groupAt(items: CanvasItem[], point: Point) {
  // 快照按图层升序；不能穿透顶层的锁定分组。
  return items.findLast(n => n.type === "group" && point.x >= n.x && point.x <= n.x + n.width &&
    point.y >= n.y && point.y <= n.y + n.height)
}

// undefined 表示普通平移，null 表示拖放被拒绝，不能退化成把作品移到锁定组卡片下面。
export function groupDrop(snapshot: CanvasSnapshot, gesture: { revision: number; ids: string[]; scope?: string },
  currentScope: string | undefined, point: Point, overBreadcrumb: boolean) {
  if (snapshot.revision !== gesture.revision || currentScope !== gesture.scope) return null
  const target = currentScope ? undefined : groupAt(snapshot.items, point)
  if (!target && !(currentScope && overBreadcrumb)) return
  const moving = snapshot.items.filter(item => gesture.ids.includes(item.id))
  if (moving.some(n => n.type === "group")) return
  const edit = transferMembers(snapshot, gesture.ids, currentScope, target?.id)
  return edit ? { id: target?.id ?? currentScope, edit } : null
}

export function arrangeGroup(snapshot: CanvasSnapshot, groupId: string): CanvasEdit | undefined {
  const group = members(snapshot, groupId)
  if (!group || group.items.length < 2 || group.items.length > 1023) return
  const order = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" })
  const nodes = group.items.sort((a, b) => order.compare(a.rawTitle?.trim() ?? "", b.rawTitle?.trim() ?? ""))
  const columns = Math.ceil(Math.sqrt(nodes.length)), widths = Array<number>(columns).fill(0)
  nodes.forEach((n, i) => { widths[i % columns] = Math.max(widths[i % columns], n.width) })
  const left = Math.min(...nodes.map(n => n.x)), positions = new Map<string, Point>()
  let y = Math.min(...nodes.map(n => n.y))
  for (let start = 0; start < nodes.length; start += columns) {
    let x = left, height = 0
    for (const [i, node] of nodes.slice(start, start + columns).entries()) {
      if (!validNumber(x) || !validNumber(y)) return
      if (node.x !== x || node.y !== y) positions.set(node.id, { x, y })
      x += widths[i] + gap
      height = Math.max(height, node.height)
    }
    y += height + gap
  }
  if (!positions.size) return
  return { revision: snapshot.revision, items: snapshot.items.map(n => positions.has(n.id) ? { ...n, ...positions.get(n.id) } : n),
    operation: batch([...positions].map(([nodeId, pos]) => ({ type: "node.move", nodeId, ...pos }))) }
}
