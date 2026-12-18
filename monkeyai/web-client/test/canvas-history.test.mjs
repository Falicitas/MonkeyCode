import assert from "node:assert/strict"
import test from "node:test"
import { canvasHistory, canvasHistoryShortcut } from "../src/lib/canvas-history.ts"
import { canvasSnapshot, moveCanvasItems, resizeCanvasItem } from "../src/lib/device-canvas.ts"

const image = { id: "a", type: "image", x: 10, y: 20, width: 120, height: 100 }
const initial = canvasSnapshot({ document: { id: "c", revision: 1, nodes: [image,
  { ...image, id: "g", type: "group", x: -10 }, { ...image, id: "b", groupId: "g" },
] } }, "c")

function commit(history, before, edit, direction) {
  const id = "op-" + before.revision
  history.prepare(before, edit.operation, direction)(id)
  history.finish(id, before.revision + 1)
  return { revision: before.revision + 1, items: edit.items }
}

test("多选平移及分组只占一步；撤销、重做都使用当前版本并还原成员坐标", () => {
  const history = canvasHistory()
  const changed = commit(history, initial, moveCanvasItems(initial, ["a", "b"], 24, -19))
  const undo = history.peek(changed, "undo")
  assert.equal(undo.revision, changed.revision)
  assert.deepEqual(undo.operation.operations.map(op => op.nodeId), ["g", "a"])
  assert.deepEqual(undo.items, initial.items)
  const restored = commit(history, changed, undo, "undo")
  assert.equal(history.peek(restored, "undo"), undefined)
  const redo = history.peek(restored, "redo")
  assert.deepEqual(redo.items, changed.items)
  const repeated = commit(history, restored, redo, "redo")
  assert.equal(history.peek(repeated, "redo"), undefined)
  assert.deepEqual(history.peek(repeated, "undo").items, initial.items)
})

test("重放尺寸不改变默认长边，撤销后另做修改清空重做记录", () => {
  const history = canvasHistory()
  const changed = commit(history, initial, resizeCanvasItem(initial, "a", 25, -20))
  const undo = history.peek(changed, "undo")
  assert.deepEqual(undo.operation.operations[0], { type: "node.resize", nodeId: "a", width: 120, height: 100 })
  const restored = commit(history, changed, undo, "undo")
  assert.deepEqual(history.peek(restored, "redo").operation.operations[0], { type: "node.resize", nodeId: "a", width: 145, height: 80 })
  const fresh = commit(history, restored, moveCanvasItems(restored, ["a"], 5, 0))
  assert.equal(history.peek(fresh, "redo"), undefined)
  assert.equal(history.peek(fresh, "undo").operation.operations[0].type, "node.move")
})

test("未确认或错误编号不推进历史，失败保留可撤销项，旧版本和锁定作品拒绝回放", () => {
  const history = canvasHistory()
  const edit = moveCanvasItems(initial, ["a"], 40, 0)
  const changed = commit(history, initial, edit)
  const undo = history.peek(changed, "undo")
  history.prepare(changed, undo.operation, "undo")("waiting")
  history.finish("wrong", 3)
  assert.equal(history.peek(changed, "undo"), undefined)
  history.finish("waiting")
  assert.deepEqual(history.peek(changed, "undo"), undo)
  for (const key of ["locked", "busy"]) {
    const items = changed.items.map(item => ({ ...item, [key]: true }))
    assert.equal(history.peek({ ...changed, items }, "undo"), undefined)
  }
  const external = { ...changed, revision: 9 }
  assert.equal(history.peek(external, "undo"), undefined)
  const after = commit(history, external, moveCanvasItems(external, ["a"], 10, 0))
  const restored = commit(history, after, history.peek(after, "undo"), "undo")
  assert.equal(history.peek(restored, "undo"), undefined)
})

test("每块画布的历史上限为 80 步", () => {
  const history = canvasHistory()
  let snapshot = initial
  for (let i = 0; i < 81; i++) snapshot = commit(history, snapshot, moveCanvasItems(snapshot, ["a"], 1, 0))
  for (let i = 0; i < 80; i++) snapshot = commit(history, snapshot, history.peek(snapshot, "undo"), "undo")
  assert.equal(history.peek(snapshot, "undo"), undefined)
  assert.equal(snapshot.items[0].x, image.x + 1)
})

test("画布历史采用客户端的 Command / Ctrl 快捷键，不接管其他组合", () => {
  assert.equal(canvasHistoryShortcut({ key: "z", metaKey: true }), "undo")
  assert.equal(canvasHistoryShortcut({ key: "Z", ctrlKey: true, shiftKey: true }), "redo")
  assert.equal(canvasHistoryShortcut({ key: "y", ctrlKey: true }), "redo")
  assert.equal(canvasHistoryShortcut({ key: "y", metaKey: true }), undefined)
  assert.equal(canvasHistoryShortcut({ key: "z", ctrlKey: true, altKey: true }), undefined)
  assert.equal(canvasHistoryShortcut({ key: "z" }), undefined)
})
