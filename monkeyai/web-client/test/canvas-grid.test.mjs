import test from "node:test"
import assert from "node:assert/strict"
import { evenGrid, gridCount, gridPixels, moveLine, validGrid } from "../src/lib/canvas-grid.ts"
import { cropRequest, imageDelta } from "../src/lib/canvas-crop.ts"
import { canvasSnapshot } from "../src/lib/device-canvas.ts"

const image = { id: "source", type: "image", x: 10, y: 20, width: 400, height: 200, source: "assets/images/a.png" }
const grid = { columns: [0.3, 0.7], rows: [0.4] }
const board = nodes => canvasSnapshot({ document: { id: "c", revision: 4, nodes } }, "c")

test("宫格按列和行独立均分，共九种规格；不接收越界、过密及乱序分割线", () => {
  for (let x = 2; x <= 4; x++) for (let y = 2; y <= 4; y++) {
    const value = evenGrid(x, y)
    assert.ok(validGrid(value))
    assert.equal(gridCount(value), x * y)
    assert.equal(value.columns[0], 1 / x)
    assert.equal(value.rows[0], 1 / y)
  }
  for (const rows of [[], [NaN], [0], [1], [-1], [0.5, 0.501], [0.6, 0.4], [0.1, 0.2, 0.3, 0.4]])
    assert.equal(validGrid({ ...grid, rows }), false)
})

test("拖动只改变当前分割线，保留相邻线间隔，翻转和旋转按图片坐标计算", () => {
  const delta = imageDelta({ ...image, rotation: 90, flipX: true }, 20, 40, 0.5)
  const next = moveLine(grid, "columns", 0, delta.x)
  assert.ok(Math.abs(next.columns[0] - 0.1) < 1e-8)
  assert.equal(next.columns[1], 0.7)
  assert.equal(moveLine(grid, "columns", 0, 2).columns[0], 0.7 - 0.02)
  assert.equal(moveLine(grid, "rows", 0, -1).rows[0], 0.02)
  assert.deepEqual(grid, { columns: [0.3, 0.7], rows: [0.4] })
})

test("奇数像素按同一条边界取整，不多切或漏切；已有裁剪按可见区域判定过小切片", () => {
  const sizes = gridPixels(image, grid, { width: 101, height: 59 })
  assert.deepEqual(sizes, { widths: [30, 41, 30], heights: [24, 35] })
  const small = { ...image, effects: { crop: { x: 0, y: 0, width: 0.2, height: 1 } } }
  assert.equal(gridPixels(small, grid, { width: 10, height: 50 }), undefined)
  assert.deepEqual(gridPixels(small, evenGrid(), { width: 10, height: 50 }).widths, [1, 1])
})

test("提交只携带来源编号和行列，过期或组剩余容量不足不能发起切图", () => {
  const edit = { nodeId: image.id, revision: 4, grid }
  assert.deepEqual(cropRequest(board([image]), edit), { nodeId: image.id, action: "grid_slice", ...grid })
  assert.equal(cropRequest(board([image]), { ...edit, revision: 3 }), undefined)
  assert.equal(cropRequest(board([image]), { ...edit, pen: {} }), undefined)
  const members = Array.from({ length: 1018 }, (_, i) => ({ ...image, id: i ? "p" + i : image.id, groupId: "g" }))
  const grouped = board([{ ...image, id: "g", type: "group" }, ...members])
  assert.equal(cropRequest(grouped, edit), undefined)
  assert.ok(cropRequest(grouped, { ...edit, grid: evenGrid() }))
})
