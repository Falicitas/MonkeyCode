import test from "node:test"
import assert from "node:assert/strict"
import { canvasSnapshot, deleteCanvasItems } from "../src/lib/device-canvas.ts"
import { canvasHistory } from "../src/lib/canvas-history.ts"

const rect = { x: 20, y: 50, width: 320, height: 160 }
const group = { ...rect, id: "group", type: "group", zIndex: 0 }
const text = { ...rect, id: "note", type: "text", groupId: "group", content: "", contentFormat: "markdown", zIndex: 1 }
const page = { ...rect, id: "page", type: "html", groupId: "group", entry: "artifacts/page/index.html", zIndex: 2 }
const photo = { ...rect, id: "image", type: "image", source: "assets/images/cover.png", zIndex: 3 }
const read = (member = page, extra = {}) => canvasSnapshot({ document: { id: "board", revision: 4, nodes: [group, text, member, photo] }, ...extra }, "board")

test("删除空白文本、单独成员或多选作品均不连带未选节点，选齐成员也保留分组", () => {
  const snapshot = read()
  const single = deleteCanvasItems(snapshot, ["note"])
  assert.deepEqual(single.operation.operations, [{ type: "node.delete", nodeId: "note" }])
  assert.deepEqual(single.items.map(node => node.id), ["group", "page", "image"])
  const selection = deleteCanvasItems(snapshot, ["page", "note"])
  assert.deepEqual(selection.items.map(node => node.id), ["group", "image"])
  assert.deepEqual(selection.operation.operations.map(op => op.nodeId), ["page", "note"])
  assert.equal(snapshot.items.length, 4)
})

test("明确删除分组时先删成员，整批撤销先恢复分组，再恢复原始正文、路径和层级", () => {
  const snapshot = read(), history = canvasHistory()
  const edit = deleteCanvasItems(snapshot, ["group", "note"])
  assert.deepEqual(edit.operation.operations.map(op => op.nodeId), ["note", "page", "group"])
  assert.deepEqual(edit.items.map(node => node.id), ["image"])
  history.prepare(snapshot, edit.operation)("delete")
  history.finish("delete", 5)
  const after = { revision: 5, items: edit.items }
  const undo = history.peek(after, "undo")
  assert.deepEqual(undo.operation.operations, [group, text, page].map(node => ({ type: "node.create", node })))
  assert.deepEqual(undo.items, snapshot.items)
  history.prepare(after, undo.operation, "undo")("restore")
  history.finish("restore", 6)
  const redo = history.peek({ ...snapshot, revision: 6 }, "redo")
  assert.deepEqual(redo.items, edit.items)
  assert.deepEqual(redo.operation, edit.operation)
  assert.equal(history.peek({ ...snapshot, revision: 7 }, "redo"), undefined)
})

test("成员隐藏、被锁定、正在生成或无法恢复时不删除整个分组", () => {
  for (const snapshot of [read({ ...page, hidden: true }), read({ ...page, locked: true }), read({ ...page, draft: true }),
    read(page, { activity: { tasks: [{ nodeId: "page", kind: "generating" }] } }), { ...read(), rawNodes: undefined }]) {
    assert.equal(deleteCanvasItems(snapshot, ["group"]), undefined)
    assert.equal(deleteCanvasItems(snapshot, ["image", "page"]), undefined)
  }
  for (const ids of [[], ["missing"], ["note", "note"]]) assert.equal(deleteCanvasItems(read(), ids), undefined)
})

test("失败或未确认的删除不进入撤销记录，外部变动后不还原旧快照", () => {
  const snapshot = read(), edit = deleteCanvasItems(snapshot, ["image"]), history = canvasHistory()
  history.prepare(snapshot, edit.operation)("failed")
  history.finish("failed")
  assert.equal(history.peek(snapshot, "undo"), undefined)
  history.prepare(snapshot, edit.operation)("saved")
  const after = { items: edit.items, revision: 5 }
  assert.equal(history.peek(after, "undo"), undefined)
  history.finish("saved", 5)
  assert.deepEqual(history.peek(after, "undo").operation.operations, [{ type: "node.create", node: photo }])
  assert.equal(history.peek({ ...after, revision: 6 }, "undo"), undefined)
})
