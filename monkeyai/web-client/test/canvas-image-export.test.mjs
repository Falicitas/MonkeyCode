import test from "node:test"
import assert from "node:assert/strict"
import { canvasSnapshot } from "../src/lib/device-canvas.ts"
import { exportArtwork, renderArtwork } from "../src/lib/canvas-image-export.ts"

const original = { naturalWidth: 2160, naturalHeight: 2880 }
function artwork(patch = {}) {
  const node = { type: "image", id: "p", source: "assets/images/p.png", x: 0, y: 0, width: 108, height: 144, ...patch }
  return canvasSnapshot({ document: { id: "board", nodes: [node] } }, "board").items[0]
}

function surface() {
  const calls = []
  const ctx = Object.fromEntries(["translate", "rotate", "scale", "fillRect", "beginPath", "moveTo", "lineTo", "closePath",
    "clip", "save", "restore", "drawImage", "rect", "fillText", "ellipse", "stroke", "arc", "fill"].map(name =>
    [name, (...args) => calls.push([name, ...args])]))
  ctx.measureText = () => ({ actualBoundingBoxAscent: 20, actualBoundingBoxDescent: 4, actualBoundingBoxLeft: 1 })
  const canvas = { getContext: () => ctx }
  return { canvas, calls, ctx }
}

test("以源文件像素绘制，只有 JPG 铺白底，PNG 和 WebP 保留透明度", () => {
  for (const format of ["png", "jpg", "webp"]) {
    const { canvas, calls, ctx } = surface()
    renderArtwork(canvas, original, artwork({ opacity: 0.6 }), format)
    assert.deepEqual([canvas.width, canvas.height], [2160, 2880])
    assert.equal(calls.some(([op]) => op === "fillRect"), format === "jpg")
    if (format === "jpg") assert.equal(ctx.fillStyle, "white")
    assert.equal(ctx.globalAlpha, 0.6)
    assert.equal(calls.find(([op]) => op === "drawImage")[1], original)
  }
})

test("裁剪后再旋转翻转，直角旋转不产生多余像素，蒙版在绘制原图之前生效", () => {
  const { canvas, calls } = surface()
  renderArtwork(canvas, original, artwork({ rotation: 90, flipX: true,
    crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }, mask: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0.5, y: 1 }] }), "png")
  assert.deepEqual([canvas.width, canvas.height], [1440, 1080])
  assert.deepEqual(calls.find(([op]) => op === "rotate"), ["rotate", Math.PI / 2])
  assert.deepEqual(calls.find(([op]) => op === "scale"), ["scale", -1, 1])
  assert.ok(calls.findIndex(([op]) => op === "clip") < calls.findIndex(([op]) => op === "drawImage"))
  assert.deepEqual(calls.find(([op]) => op === "drawImage").slice(2), [540, 720, 1080, 1440, -540, -720, 1080, 1440])
})

test("画笔、形状、反向箭头和文字按可见区域叠加，原始标注不变", () => {
  const { canvas, calls } = surface()
  const box = { x: 0.1, y: 0.1, width: 0.4, height: 0.2, color: "#233445" }
  const markups = [
    { kind: "brush", points: [{ x: 0.2, y: 0.3 }], size: 0.02, opacity: 0.5, color: "#112233" },
    { ...box, kind: "rectangle", strokeWidth: 0.01 }, { ...box, kind: "ellipse", strokeWidth: 0.01 },
    { ...box, kind: "arrow", width: -0.1, strokeWidth: 0.01 },
    { ...box, kind: "text", fontSize: 0.05, fontWeight: 600, text: "新品" },
  ]
  const before = structuredClone(markups)
  renderArtwork(canvas, { naturalWidth: 800, naturalHeight: 600 }, artwork({ markups }), "webp")
  assert.deepEqual(calls.find(([op]) => op === "arc").slice(1, 4), [160, 180, 6])
  assert.deepEqual(calls.find(([op]) => op === "ellipse").slice(1, 5), [240, 120, 160, 60])
  assert.deepEqual(calls.find(([op]) => op === "fillText"), ["fillText", "\u2068新品\u2069", 81, 128])
  assert.equal(calls.filter(([op]) => op === "stroke").length, 4)
  assert.deepEqual(markups, before)
})

test("超限、异常裁剪或标注不完整时拒绝导出，不能静默回退原图", () => {
  const { canvas, calls } = surface()
  assert.throws(() => renderArtwork(canvas, { naturalWidth: 5000, naturalHeight: 5000 }, artwork(), "png"), /2000 万/)
  for (const patch of [{ crop: { x: 0.5, y: 0, width: 1, height: 1 } }, { mask: [] }, { markups: [{ kind: "unsupported" }] }, { empty: true }]) {
    assert.throws(() => renderArtwork(canvas, original, artwork(patch), "png"), /不可用/)
  }
  assert.equal(calls.length, 0)
})

test("浏览器回退为其他格式、编码失败或中途取消时不交付，编码结束释放画布", async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "document")
  const { canvas } = surface()
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => canvas } })
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, "document", descriptor); else delete globalThis.document })
  const controller = new AbortController()
  const encode = () => exportArtwork(original, artwork(), "webp", controller.signal)
  canvas.toBlob = done => done(null)
  await assert.rejects(encode(), /不支持/)
  canvas.toBlob = done => done(new Blob(["wrong"], { type: "image/png" }))
  await assert.rejects(encode(), /不支持/)
  canvas.toBlob = (done, type) => done(new Blob(["encoded"], { type }))
  assert.equal((await encode()).type, "image/webp")
  canvas.toBlob = (done, type) => { controller.abort(); done(new Blob(["encoded"], { type })) }
  await assert.rejects(encode(), { name: "AbortError" })
  assert.deepEqual([canvas.width, canvas.height], [0, 0])
})
