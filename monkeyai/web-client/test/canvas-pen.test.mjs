import test from "node:test"
import assert from "node:assert/strict"
import { editAnchor, penOutline, penPoints, penTarget, snapAnchor, validPenPath } from "../src/lib/canvas-pen.ts"
import { cropRequest } from "../src/lib/canvas-crop.ts"
import { canvasSnapshot } from "../src/lib/device-canvas.ts"

const point = (x, y) => ({ x, y })
const anchor = (x, y) => ({ point: point(x, y) })
const triangle = { closed: true, anchors: [anchor(0, 0), anchor(1, 0), anchor(0.5, 1)] }

test("锚点按屏幕像素吸附边界，按住修饰键切换角点移动和拉出曲线", () => {
  assert.deepEqual(snapAnchor(point(1.04, 0.02), 200, 100), point(1, 0))
  assert.deepEqual(snapAnchor(point(0.1, 0.9), 100, 100), point(0.1, 0.9))
  const base = anchor(0.5, 0.5)
  assert.equal(penTarget(base, false, false), "point")
  assert.equal(penTarget(base, false, true), "curve")
  assert.equal(penTarget(base, true, false), "curve")
  assert.equal(penTarget(base, true, true), "point")
  assert.equal(penTarget({ ...base, handleIn: point(0.1, 0.1) }, true, false), "point")
})

test("曲线两端镜像联动，可单独调整手柄，移动锚点保留相对位置且手柄可伸出画面", () => {
  const base = anchor(0.5, 0.5)
  const curved = editAnchor(base, "curve", point(1.5, -0.25))
  assert.deepEqual(curved, { ...base, handleIn: point(-0.5, 1.25), handleOut: point(1.5, -0.25) })
  const moved = editAnchor(curved, "point", point(0.75, 1.5))
  assert.deepEqual(moved, { point: point(0.75, 1), handleIn: point(-0.25, 1.75), handleOut: point(1.75, 0.25) })
  const single = editAnchor(moved, "handleIn", point(-6, 9), true)
  assert.deepEqual(single.handleOut, moved.handleOut)
  assert.deepEqual(single.handleIn, point(-4, 5))
  assert.deepEqual(base, anchor(0.5, 0.5))
})

test("开放路径不自动闭合，拒绝越界、共线、过小和超过 128 个锚点的路径", () => {
  assert.ok(penOutline(triangle).endsWith("C 0.5 1 0 0 0 0 Z"))
  assert.ok(!penOutline({ ...triangle, closed: false }).endsWith("Z"))
  assert.ok(validPenPath(triangle))
  assert.equal(validPenPath({ ...triangle, closed: false }), false)
  for (const anchors of [[], triangle.anchors.slice(1), [anchor(0, 0), anchor(0.5, 0.5), anchor(1, 1)],
    [anchor(0, 0), anchor(0.0001, 0), anchor(0, 1)], [anchor(0, 0), anchor(NaN, 0), anchor(0, 1)],
    [anchor(0, 0), anchor(1, 0), { ...anchor(0, 1), handleOut: point(6, 0) }], Array(129).fill(anchor(0, 0))])
    assert.equal(penPoints({ anchors, closed: true }), undefined)
  const curved = [anchor(0, 0), { ...anchor(0.5, 0), handleOut: point(0.5, 1) }, anchor(1, 0)]
  assert.ok(validPenPath({ anchors: curved, closed: true }))
})

test("抠图只提交白名单路径和来源编号，不混用矩形裁剪或重复套用旧裁剪", () => {
  const photo = { id: "p", type: "image", title: "花", source: "assets/images/p.png", x: 0, y: 0, width: 800, height: 450,
    crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 }, rotation: 90, flipX: true }
  const board = canvasSnapshot({ document: { id: "c", revision: 5, nodes: [photo] } }, "c")
  const edit = { nodeId: "p", revision: 5, pen: { ...triangle, anchors: triangle.anchors.map(a => ({ ...a, extra: "不发送" })) } }
  assert.deepEqual(cropRequest(board, edit), { action: "pen_cutout", nodeId: "p", resultTitle: "花 · 钢笔抠图", path: triangle.anchors })
  assert.equal(cropRequest(board, { ...edit, crop: photo.crop }), undefined)
  assert.equal(cropRequest(board, { ...edit, revision: 4 }), undefined)
  assert.equal(cropRequest(board, { ...edit, pen: { ...triangle, closed: false } }), undefined)
})
