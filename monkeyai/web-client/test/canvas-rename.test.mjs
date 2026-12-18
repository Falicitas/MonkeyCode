import assert from "node:assert/strict"
import test from "node:test"
import { canvasSnapshot, renameCanvasItem } from "../src/lib/device-canvas.ts"
import { canvasHistory } from "../src/lib/canvas-history.ts"
import { canvasPick, canvasReferences, refreshCanvasPicks } from "../src/lib/canvas-selection.ts"

const node = { type: "image", id: "cover", title: "封面", source: "assets/images/a.png", x: 10, y: 32, width: 200, height: 100 }
const read = (patch = {}) => canvasSnapshot({ document: { id: "board", revision: 7, nodes: [{ ...node, ...patch }] } }, "board")

test("重命名只写标题，保留原文件和最新位置，已选作品的引用同步更新", () => {
  const original = read().items[0], snapshot = read({ x: 42 })
  const picks = [canvasPick(original)]
  const edit = renameCanvasItem(snapshot, original, "  产品封面  ")
  assert.deepEqual(edit.operation.operations, [{ type: "node.update", nodeId: "cover", patch: { type: "image", title: "产品封面" } }])
  assert.equal(edit.revision, 7)
  assert.equal(edit.items[0].x, 42)
  assert.equal(edit.items[0].source, original.source)
  assert.equal(snapshot.items[0].title, "封面")
  assert.equal(refreshCanvasPicks(picks, snapshot.items), picks)
  const next = refreshCanvasPicks(picks, edit.items)
  assert.deepEqual(canvasReferences(next), [{ id: "cover", title: "产品封面", nodeType: "image" }])
  assert.equal(refreshCanvasPicks(next, []), next)
  assert.equal(refreshCanvasPicks(next, read({ type: "video" }).items), next)
})

test("拒绝空名、未修改、超过 80 个字符、版本冲突、锁定或已删除的作品", () => {
  const snapshot = read(), original = snapshot.items[0]
  for (const name of ["  ", "封面 ", "图".repeat(81)]) assert.equal(renameCanvasItem(snapshot, original, name), undefined)
  assert.ok(renameCanvasItem(snapshot, original, "图".repeat(80)))
  for (const patch of [{ title: "他人编辑" }, { locked: true }, { id: "new" }, { type: "text" }])
    assert.equal(renameCanvasItem(read(patch), original, "海报"), undefined)
})

test("撤销重命名恢复设备的原标题或自动页名，重做保留节点类型及正文", () => {
  for (const patch of [{ type: "text", content: "正文" }, { type: "html", slideIndex: 3, title: undefined }]) {
    const before = read(patch), history = canvasHistory()
    const edit = renameCanvasItem(before, before.items[0], "设计稿")
    history.prepare(before, edit.operation)("rename")
    history.finish("rename", 8)
    const saved = { ...edit, revision: 8 }
    const undo = history.peek(saved, "undo")
    assert.equal(undo.operation.operations[0].patch.title, patch.type === "html" ? null : "封面")
    assert.deepEqual(undo.items, before.items)
    if (patch.type === "html") assert.equal(undo.items[0].title, "第 3 页")
    history.prepare(saved, undo.operation, "undo")("undo")
    history.finish("undo", 9)
    assert.deepEqual(history.peek({ ...before, revision: 9 }, "redo").items, edit.items)
  }
})
