import assert from "node:assert/strict"
import test from "node:test"
import { canvasSnapshot } from "../src/lib/device-canvas.ts"
import { cropRatio, cropRatios, cropRequest, cropResult, dragCrop, fitCrop, handles, imageDelta, initialCrop, validCrop } from "../src/lib/canvas-crop.ts"

const photo = { id: "poster", type: "image", title: "海报", x: 20, y: 20, width: 400, height: 800,
  source: "assets/images/cover.png", crop: { x: 0.25, y: 0, width: 0.5, height: 1 }, flipX: true, rotation: 90 }
const board = (patch = {}, extra = {}) => canvasSnapshot({ document: { id: "c", revision: 5, nodes: [{ ...photo, ...patch }] }, ...extra }, "c")
const input = { revision: 5, nodeId: "poster", crop: initialCrop }
const close = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-8, value + " != " + expected)

test("裁剪比例采用画布像素宽高，横竖图与八个手柄始终保持比例及图内边界", () => {
  assert.deepEqual(Object.keys(cropRatios), ["适应（原始）", "自定义", "16:9", "4:3", "2.35:1", "2:1", "1.85:1", "9:16", "3:4", "5.8寸", "1:1", "1:2"])
  for (const node of [photo, { ...photo, width: 900, height: 300 }]) {
    for (const [preset, actual] of Object.entries(cropRatios)) {
      const ratio = cropRatio(node, preset)
      const initial = fitCrop(initialCrop, 0.8, 0.8, ratio)
      assert.ok(validCrop(initial))
      for (const handle of Object.keys(handles)) {
        for (const n of [-2, -0.1, 0, 0.2, 1]) {
          const box = dragCrop(initial, handle, { x: n, y: n }, ratio)
          assert.ok(validCrop(box))
          if (actual) close(box.width * node.width / (box.height * node.height), actual)
          if (handle.includes("w")) close(box.x + box.width, initial.x + initial.width)
          if (handle.includes("n")) close(box.y + box.height, initial.y + initial.height)
        }
      }
    }
  }
})

test("选框移动夹紧边缘，缩放、旋转和翻转一起逆算，不修改现有裁剪", () => {
  const before = structuredClone(initialCrop)
  const delta = imageDelta(photo, 80, 40, 0.5)
  close(delta.x, -0.2)
  close(delta.y, -0.2)
  const result = dragCrop(initialCrop, "move", delta, 0)
  assert.deepEqual(result, { x: 0, y: 0, width: 0.8, height: 0.8 })
  const flipped = imageDelta({ ...photo, flipX: false, flipY: true }, 80, 40, 0.5)
  close(flipped.x, 0.2); close(flipped.y, 0.2)
  assert.deepEqual(initialCrop, before)
  const resized = fitCrop(initialCrop, 0.4, 0.6, 0)
  close(resized.x, 0.3); close(resized.y, 0.2)
})

test("二次裁剪只使用当前可见区域，拒绝空图、锁定、失效版本、越界与未就绪设备", () => {
  assert.deepEqual(cropRequest(board(), input), { nodeId: "poster", action: "crop", crop: initialCrop, resultTitle: "海报 · 裁剪" })
  for (const patch of [{ revision: 4 }, { nodeId: "other" }, ...[{ x: -0.1 }, { width: 0 }, { height: Infinity }, { y: 0.8 }].map(p => ({ crop: { ...initialCrop, ...p } }))])
    assert.equal(cropRequest(board(), { ...input, ...patch }), undefined)
  for (const snapshot of [board({ locked: true }), board({ empty: true }), board({ type: "video" }), board({ groupId: "missing" }),
    board({}, { features: { imageProcessing: { state: "unavailable" } } }), board({}, { activity: { tasks: [{ nodeId: photo.id }] } })])
    assert.equal(cropRequest(snapshot, input), undefined)
})

test("结果必须是同组的独立图片，不允许返回原件、异组作品或同文件别名", () => {
  const output = { ...photo, id: "out", source: "assets/images/out.png" }
  const check = patch => cropResult(canvasSnapshot({ document: { id: "c", nodes: [photo, { ...output, ...patch }] } }, "c"), photo.id, "out")
  assert.equal(check({}).id, "out")
  for (const patch of [{ id: photo.id }, { type: "text" }, { empty: true }, { source: photo.source }, { groupId: "elsewhere" }])
    assert.equal(check(patch), undefined)
})
