import assert from "node:assert/strict"
import test from "node:test"
import { canvasSnapshot } from "../src/lib/device-canvas.ts"
import { canvasHistory } from "../src/lib/canvas-history.ts"
import { canTransform, imagePresentation, normalizedAngle, originalTransform, rotationAt, transformImage } from "../src/lib/canvas-transform.ts"

const raw = { id: "photo", type: "image", x: -120, y: 20, width: 240, height: 160, source: "assets/images/flower.png",
  crop: { x: 0.25, y: 0.125, width: 0.5, height: 0.5 }, mask: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0.5, y: 1 }],
  markups: [{ id: "m", kind: "brush", color: "#aa2233", size: 0.02, opacity: 1, points: [{ x: 0.5, y: 0.5 }] }] }
const board = (patch = {}, extra = {}) => canvasSnapshot({ document: { id: "board", revision: 4, nodes: [
  { ...raw, ...patch }, { ...raw, id: "other", source: "assets/images/other.png" },
] }, ...extra }, "board")

test("以图片中心旋转，跨越零度和正负半圈均按同一方向旋转，指针在中心不产生提交", () => {
  const image = board({ rotation: 350, flipX: true }).items[0]
  assert.equal(rotationAt(image, { x: 100, y: 100 }, { x: 0, y: 200 }), 80)
  assert.equal(rotationAt(image, { x: 100, y: 100 }, { x: 0, y: 0 }), 260)
  assert.equal(rotationAt(image, { x: -100, y: 101 }, { x: -100, y: 99 }), 351.1)
  assert.equal(rotationAt(image, { x: 100, y: 100 }, { x: 0, y: 100 }), undefined)
  assert.equal(normalizedAngle(-450), 270)
  assert.equal(normalizedAngle(1080), 0)
})

test("水平翻转只提交当前图层的单个字段；保留原件、尺寸、裁剪、蒙版和标注", () => {
  const view = board({ layerGroupId: "layers" }), node = view.items[0]
  const edit = transformImage(view, node, { flipX: true })
  assert.deepEqual(edit.operation, { type: "node.batch", operations: [
    { type: "node.update", nodeId: "photo", patch: { type: "image", flipX: true } },
  ] })
  assert.deepEqual(edit.items[0], { ...node, flipX: true })
  assert.equal(edit.items[1], view.items[1])
  assert.equal(node.flipX, false)
  assert.deepEqual(imagePresentation(edit.items[0]), { transform: "scale(-1,1)", clipPath: "polygon(0% 0%,100% 0%,50% 100%)",
    crop: { left: "-50%", top: "-25%", width: "200%", height: "200%" } })
})

test("拖动预览不改原始版本，最终一次提交与一次撤销恢复原透明度和方向", () => {
  const view = board({ opacity: 0.35, rotation: -15, flipY: true }), node = view.items[0], history = canvasHistory()
  for (const opacity of [0.4, 0.5, 0.95, 1, 0]) {
    const preview = transformImage(view, node, { opacity })
    assert.equal(preview.items[0].opacity, opacity)
    assert.equal(view.items[0].opacity, 0.35)
    assert.equal(history.peek(view, "undo"), undefined)
  }
  const edit = transformImage(view, node, originalTransform)
  assert.deepEqual(edit.operation.operations[0].patch, { type: "image", opacity: 1, rotation: 0, flipY: false })
  history.prepare(view, edit.operation)("reset")
  const changed = { revision: 5, items: edit.items }
  assert.equal(history.peek(changed, "undo"), undefined)
  history.finish("reset", 5)
  const undo = history.peek(changed, "undo")
  assert.deepEqual(undo.items, view.items)
  assert.deepEqual(undo.operation.operations[0].patch, { type: "image", opacity: 0.35, rotation: -15, flipY: true })
  assert.equal(history.peek({ ...changed, revision: 6 }, "undo"), undefined)
  assert.equal(history.peek({ ...changed, items: [{ ...changed.items[0], busy: true }] }, "undo"), undefined)
  history.prepare(changed, undo.operation, "undo")("restore")
  history.finish("restore", 6)
  assert.deepEqual(history.peek({ ...view, revision: 6 }, "redo").items, edit.items)
})

test("空白、过期、锁定、生成中、异常效果和非图片节点不能被变换", () => {
  for (const view of [board({ empty: true }), board({ source: undefined }), board({ type: "video" }), board({ locked: true }),
    board({ mask: [] }), board({}, { activity: { tasks: [{ nodeId: "photo" }] } })]) {
    assert.equal(canTransform(view.items[0]), false)
    assert.equal(transformImage(view, view.items[0], { rotation: 90 }), undefined)
  }
  const view = board()
  assert.equal(transformImage(view, board().items[0], { flipY: true }), undefined)
  for (const patch of [{}, { opacity: -0.01 }, { opacity: 1.01 }, { opacity: NaN }, { rotation: Infinity },
    { flipY: "true" }, { source: "another.png" }, { rotation: 720 }, { flipX: false }, originalTransform])
    assert.equal(transformImage(view, view.items[0], patch), undefined)
})
