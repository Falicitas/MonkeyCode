import assert from "node:assert/strict"
import test from "node:test"
import { canvasSnapshot, canvasTextConflict, editCanvasText } from "../src/lib/device-canvas.ts"
import { canvasHistory } from "../src/lib/canvas-history.ts"

const note = { type: "text", id: "note", title: "文稿", x: 30, y: 60, width: 300, height: 180,
  content: "原稿", contentFormat: "plain", fontSize: 28 }
const snapshot = (patch = {}, revision = 2) => canvasSnapshot({ document: { id: "board", revision, nodes: [{ ...note, ...patch }] } }, "board")
const draft = { content: "## 新标题\n\n**加粗内容**", contentFormat: "markdown" }

test("保存文本只改写正文和格式，不回退编辑期间变更的位置和字体", () => {
  const original = snapshot().items[0]
  const current = snapshot({ x: 90, fontSize: 36 }, 8)
  const edit = editCanvasText(current, original, draft)
  assert.deepEqual(edit.operation, { type: "node.batch", operations: [{ type: "node.update", nodeId: "note", patch: { type: "text", ...draft } }] })
  assert.equal(edit.revision, 8)
  assert.deepEqual(edit.items[0], { ...current.items[0], ...draft })
  assert.equal(current.items[0].content, note.content)
})

test("版本先进入草稿，保留最近十个有效版本，明确保存才生成修改", () => {
  const versions = Array.from({ length: 12 }, (_, index) => ({ content: "版本" + index, contentFormat: "markdown", createdAt: index }))
  const current = snapshot({ versions })
  const item = current.items[0]
  assert.deepEqual(item.versions, versions.slice(2))
  const earlier = item.versions[0]
  assert.equal(item.content, "原稿")
  const edit = editCanvasText(current, item, earlier)
  assert.equal(edit.items[0].content, "版本2")
  assert.equal(edit.items[0].createdAt, undefined)
  assert.equal(edit.operation.operations[0].patch.createdAt, undefined)
})

test("被删除、格式改变、外部修改、锁定以及超长内容均不覆盖原稿", () => {
  const original = snapshot().items[0]
  assert.ok(canvasTextConflict(original, undefined))
  for (const patch of [{ id: "other" }, { content: "设备新稿" }, { contentFormat: "markdown" }, { locked: true }, { type: "image" }]) {
    assert.equal(editCanvasText(snapshot(patch), original, draft), undefined)
  }
  assert.equal(editCanvasText(snapshot(), original, note), undefined)
  assert.equal(editCanvasText(snapshot(), original, { ...draft, content: "字".repeat(20001) }), undefined)
  assert.ok(editCanvasText(snapshot(), original, { ...draft, content: "字".repeat(20000) }))
  assert.ok(editCanvasText(snapshot(), original, { ...draft, content: "" }))
})

test("已保存的白板可撤销与重做，旧版缺失格式标记按原样恢复", () => {
  const history = canvasHistory(), before = snapshot({ contentFormat: undefined })
  const edit = editCanvasText(before, before.items[0], draft)
  history.prepare(before, edit.operation)("save")
  history.finish("save", 3)
  const after = { ...edit, revision: 3 }
  const undo = history.peek(after, "undo")
  assert.deepEqual(undo.operation.operations[0].patch, { type: "text", content: note.content, contentFormat: null })
  assert.deepEqual(undo.items, before.items)
  history.prepare(after, undo.operation, "undo")("undo")
  history.finish("undo", 4)
  assert.deepEqual(history.peek({ ...before, revision: 4 }, "redo").items, edit.items)
})
