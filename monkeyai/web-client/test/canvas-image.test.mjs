import assert from "node:assert/strict"
import test from "node:test"
import { catalogModel } from "../src/lib/device-models.ts"
import { canvasSnapshot } from "../src/lib/device-canvas.ts"
import { imageOptions, imageRequest, resizeMediaRatio } from "../src/lib/canvas-image.ts"

const config = {
  qualities: ["1K", "2K", "4K"], aspect_ratios: ["1:1", "4:3", "3:4", "16:9"],
  default_quality: "2K", default_aspect_ratio: "1:1", operations: ["generate", "edit"],
  allowed_aspect_ratios: { "2K": ["1:1", "16:9"], "4K": [] },
}
const image = { id: "n", type: "image", empty: true, x: 40, y: 30, width: 320, height: 240, source: "assets/images/a.png" }
const snapshot = (patch = {}, extra = {}) => canvasSnapshot({ ...extra, document: { id: "c", revision: 5, nodes: [{ ...image, ...patch }] } }, "c")
const model = (patch = {}) => catalogModel({ kind: "image", id: "model", image_config: { ...config, ...patch } }, "u")[0]

test("图片参数按画质过滤，优先就近匹配容器比例，换模型不沿用无效参数", () => {
  const node = snapshot().items[0]
  const options = imageOptions(node, model(), "1K")
  assert.deepEqual(options.qualities, ["1K", "2K"])
  assert.equal(options.aspectRatio, "4:3")
  const high = imageOptions(node, model(), "2K", "4:3")
  assert.deepEqual(high.ratios, ["1:1", "16:9"])
  assert.ok(high.ratios.includes(high.aspectRatio))
  const changed = imageOptions(node, model({ qualities: ["1K"], aspect_ratios: ["3:4"] }), "2K", "16:9")
  assert.equal(changed.quality, "1K")
  assert.equal(changed.aspectRatio, "3:4")
  assert.equal(imageOptions(node, model({ operations: ["edit"] })), undefined)
  assert.equal(imageOptions(snapshot({ empty: false }).items[0], model({ operations: ["generate"] })), undefined)
  assert.equal(imageOptions(node, model({ aspect_ratios: [] })), undefined)
})

test("生成只使用明确选择的模型、质量、比例和当前节点；空内容与非法组合不提交", () => {
  const view = snapshot(), node = view.items[0]
  const request = (text, quality = "1K", ratio = "4:3") => imageRequest(view, node, model(), text, quality, ratio)
  assert.deepEqual(request("  水彩插画  "), { kind: "image", nodeId: "n", prompt: "水彩插画", model: "model",
    parameters: { quality: "1K", aspect_ratio: "4:3", count: 1 } })
  assert.equal(request(""), undefined)
  assert.equal(request("字".repeat(20001)), undefined)
  assert.equal(request("照片", "2K"), undefined)
  assert.equal(request("照片", "4K", "1:1"), undefined)
  assert.equal(imageRequest(view, { ...node }, model(), "图", "1K", "4:3"), undefined)
})

test("分层、动图、设备不可用、锁定和在途图片不允许生成", () => {
  for (const view of [snapshot({ layerGroupId: "layer" }), snapshot({ empty: false, source: "a.gif" }), snapshot({ locked: true }),
    snapshot({}, { features: { imageProcessing: { state: "unavailable" } } }),
    snapshot({}, { generationTasks: [{ status: "running", request: { nodeId: "n" } }] })]) {
    assert.equal(imageRequest(view, view.items[0], model(), "编辑", "1K", "1:1"), undefined)
  }
})

test("比例切换保持容器中心，位置和尺寸同批提交，不修改手动尺寸偏好", () => {
  const view = snapshot(), item = view.items[0]
  const edit = resizeMediaRatio(view, item, "3:4")
  assert.deepEqual(edit.operation.operations, [
    { type: "node.move", nodeId: "n", x: 80, y: -10 },
    { type: "node.resize", nodeId: "n", width: 240, height: 320 },
  ])
  assert.equal(resizeMediaRatio(view, item, "4:3"), undefined)
  assert.equal(resizeMediaRatio(view, item, "0:1"), undefined)
})
