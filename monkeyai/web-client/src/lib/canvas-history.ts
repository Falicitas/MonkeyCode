import { deleteCanvasItems, withCanvasTitle, type CanvasBatch, type CanvasEdit, type CanvasSnapshot } from "./device-canvas.ts"
import { changesMembership, projectMembership } from "./canvas-groups.ts"
import { canTransform, reverseTransform } from "./canvas-transform.ts"

export type HistoryDirection = "undo" | "redo"
type Entry = Record<HistoryDirection, CanvasBatch> & { added?: CanvasSnapshot["items"] }

// 只保留本次改动的字段，不保留整份画布和媒体资源。
function historyEntry(before: CanvasSnapshot, batch: CanvasBatch): Entry | undefined {
  if (changesMembership(batch)) {
    const result = projectMembership(before, batch)
    return result && { undo: result.inverse, redo: batch }
  }
  const undo: CanvasBatch = { type: "node.batch", operations: [] }
  const redo: CanvasBatch = { type: "node.batch", operations: [] }
  const deleted = batch.operations.flatMap(op => op.type === "node.delete" ? [op.nodeId] : [])
  if (deleted.length) {
    if (deleted.length !== batch.operations.length) return
    const edit = deleteCanvasItems(before, deleted)
    if (!edit || edit.operation.operations.length !== deleted.length) return
    const added = before.items.filter(node => deleted.includes(node.id))
    // 组必须先创建，才能把原成员按原始归属恢复。只保留设备同版快照中的被删节点。
    const ordered = [...added].sort((a, b) => Number(b.type === "group") - Number(a.type === "group"))
    for (const item of ordered) {
      const node = before.rawNodes?.get(item.id)
      if (!node) return
      undo.operations.push({ type: "node.create", node })
    }
    return { added, undo, redo: edit.operation }
  }
  for (const op of batch.operations) {
    if (op.type === "node.create" || op.type === "node.delete") return
    const node = before.items.find(item => item.id === op.nodeId)
    if (!node) return
    const { nodeId } = op
    if (op.type === "node.move") {
      undo.operations.unshift({ type: op.type, nodeId, x: node.x, y: node.y })
      redo.operations.push(op)
    } else if (op.type === "node.update") {
      if (node.type !== op.patch.type) return
      if ("title" in op.patch) {
        undo.operations.unshift({ type: op.type, nodeId, patch: { type: node.type, title: node.rawTitle ?? null } })
      } else if ("content" in op.patch) {
        if (node.content === undefined) return
        undo.operations.unshift({ type: op.type, nodeId, patch: { type: "text", content: node.content, contentFormat: node.contentFormat ?? null } })
      } else if (op.patch.type === "image" && !("groupId" in op.patch) && canTransform(node)) {
        undo.operations.unshift({ type: op.type, nodeId, patch: reverseTransform(node, op.patch) })
      } else return
      redo.operations.push(op)
    } else {
      // 重放不是新的手动调整，不能改变后续新容器的默认长边。
      undo.operations.unshift({ type: "node.resize", nodeId, width: node.width, height: node.height })
      redo.operations.push({ type: op.type, nodeId, width: op.width, height: op.height })
    }
  }
  return { undo, redo }
}

function replay(snapshot: CanvasSnapshot, operation: CanvasBatch, added?: CanvasSnapshot["items"]): CanvasEdit | undefined {
  if (changesMembership(operation)) return projectMembership(snapshot, operation)?.edit
  let items = snapshot.items
  for (const op of operation.operations) {
    if (op.type === "node.create") {
      const copy = added?.find(item => item.id === op.node.id)
      if (!copy || items.some(item => item.id === copy.id)) return
      items = [...items, copy]
      continue
    }
    const node = items.find(item => item.id === op.nodeId)
    if (!node || node.locked || node.busy) return
    if (op.type === "node.delete") {
      if (node.type === "group" && items.some(item => item.groupId === node.id)) return
      items = items.filter(item => item.id !== node.id)
    } else if (op.type === "node.resize") {
      items = items.map(item => item === node ? { ...item, width: op.width, height: op.height } : item)
    } else if (op.type === "node.update") {
      const patch = op.patch
      if (node.type !== patch.type || "groupId" in patch) return
      if (patch.type === "image" && !("title" in patch) && !canTransform(node)) return
      items = items.map(item => item !== node ? item : "title" in patch ? withCanvasTitle(node, patch.title)
        : patch.type === "image" ? { ...item, ...patch }
        : { ...item, content: patch.content, contentFormat: patch.contentFormat ?? undefined })
    } else {
      const dx = op.x - node.x, dy = op.y - node.y
      items = items.map(item => {
        if (item === node) return { ...item, x: op.x, y: op.y }
        if (node.type === "group" && item.groupId === node.id) return { ...item, x: item.x + dx, y: item.y + dy }
        return item
      })
    }
  }
  if (operation.operations.some(op => op.type === "node.create")) items = [...items].sort((a, b) => a.zIndex - b.zIndex)
  return { revision: snapshot.revision, items, operation }
}

export function canvasHistory() {
  const stacks: Record<HistoryDirection, Entry[]> = { undo: [], redo: [] }
  let revision: number | undefined
  let pending: { id: string; entry: Entry; direction?: HistoryDirection; base: number } | undefined

  function peek(snapshot: CanvasSnapshot, direction: HistoryDirection) {
    if (pending || snapshot.revision !== revision) return
    const entry = stacks[direction].at(-1)
    if (entry) return replay(snapshot, entry[direction], entry.added)
  }
  function prepare(before: CanvasSnapshot, operation: CanvasBatch, direction?: HistoryDirection) {
    const entry = direction ? stacks[direction].at(-1) : historyEntry(before, operation)
    if (!entry || (direction && (before.revision !== revision || entry[direction] !== operation)))
      throw new Error("画布历史已变化")
    const base = before.revision
    return (id: string) => { pending = { id, entry, direction, base } }
  }
  function finish(id: string, committed?: number) {
    if (!pending || pending.id !== id) return
    const { entry, direction, base } = pending
    pending = undefined
    if (committed === undefined || committed <= base) return
    // 其他窗口或专家改过画布后，不把旧坐标套用在新版本上。
    if (revision !== base) { stacks.undo.length = 0; stacks.redo.length = 0 }
    if (direction) stacks[direction].pop()
    else stacks.redo.length = 0
    const target = direction === "undo" ? stacks.redo : stacks.undo
    target.push(entry)
    if (target.length > 80) target.shift()
    revision = committed
  }
  // 副本的 HTML 入口、媒体源和分组由设备生成。仅用同版快照构造历史，不从原件猜测。
  function added(before: number, after: CanvasSnapshot, ids: string[]) {
    if (pending || !ids.length || after.revision <= before || (revision !== undefined && revision >= after.revision)) return
    const nodes = after.items.filter(node => ids.includes(node.id)).sort((a, b) => Number(b.type === "group") - Number(a.type === "group"))
    if (nodes.length !== ids.length) return
    const redo: CanvasBatch = { type: "node.batch", operations: [] }
    for (const item of nodes) {
      const node = after.rawNodes?.get(item.id)
      if (!node || node.id !== item.id || node.type !== item.type || node.production) return
      redo.operations.push({ type: "node.create", node })
    }
    if (revision !== before) stacks.undo.length = 0
    stacks.redo.length = 0
    stacks.undo.push({ added: nodes, redo, undo: { type: "node.batch", operations: [...nodes].reverse().map(node => ({ type: "node.delete", nodeId: node.id })) } })
    if (stacks.undo.length > 80) stacks.undo.shift()
    revision = after.revision
  }
  return { peek, prepare, finish, added }
}

export function canvasHistoryShortcut(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">): HistoryDirection | undefined {
  if (event.altKey || !(event.ctrlKey || event.metaKey)) return
  const key = event.key.toLowerCase()
  if (key === "z") return event.shiftKey ? "redo" : "undo"
  if (key === "y" && event.ctrlKey && !event.metaKey && !event.shiftKey) return "redo"
}
