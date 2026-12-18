import test from "node:test"
import assert from "node:assert/strict"
import { blankContainer } from "../src/lib/canvas-create.ts"
import { canvasSnapshot } from "../src/lib/device-canvas.ts"

const view = { x: 0, y: 0, scale: 1 }, viewport = { width: 1000, height: 700 }
const empty = { revision: 1, items: [] }

test("网页、视频、图片按客户端视口边距落位，不重复折算缩放和平移", () => {
  assert.deepEqual(blankContainer("html", empty, view, viewport, { x: 700, y: 500 }).args,
    { title: "网页原型容器", language: "zh-CN", x: 188, y: 164, width: 672, height: 420 })
  const size = { width: 1600, height: 1000 }, point = { x: 50, y: 50 }
  assert.deepEqual(blankContainer("video", empty, { ...view, scale: 0.5 }, size, point).args,
    { title: "视频容器", x: 128, y: 316, width: 880, height: 880 })
  assert.deepEqual(blankContainer("image", empty, { ...view, scale: 0.5 }, size, point).args,
    { title: "图片容器", x: 128, y: 120, width: 880, height: 880 })
  assert.deepEqual(blankContainer("image", empty, { x: 200, y: -100, scale: 2 }, { width: 800, height: 600 }, { x: -1800, y: 1900 }).args,
    { title: "图片容器", x: -11, y: 86, width: 106, height: 106 })
})

test("手动调整的长边由设备恢复，幻灯片保持 16:9，网页及视频工程保持 16:10", () => {
  const containerLongEdges = { image: 720, video: 720, text: 720, html: 720, "media-project": 720 }
  const snap = canvasSnapshot({ document: { id: "c", nodes: [], containerLongEdges } }, "c")
  for (const scale of [0.01, 0.5, 1, 4]) {
    for (const [kind, height, slide] of [["image", 720], ["video", 720], ["text", 720], ["html", 450], ["html", 405, true], ["media-project", 450]]) {
      const args = blankContainer(kind, snap, { ...view, scale }, viewport, undefined, slide).args
      assert.deepEqual([args.width, args.height], [720, height])
      assert.ok(Number.isFinite(args.x) && Number.isFinite(args.y))
    }
  }
})

test("工程只创建视频轨道，文本字号跟随缩放但不超过设备上限", () => {
  const project = blankContainer("media-project", empty, view, viewport)
  assert.equal(project.args.projectKind, "video")
  assert.equal(project.args.initialTrackName, "视频轨道 1")
  assert.equal(blankContainer("text", empty, { ...view, scale: 2 }, viewport).args.fontSize, 7)
  const text = blankContainer("text", empty, { ...view, scale: 0.01 }, viewport)
  assert.equal(text.args.fontSize, 500)
  assert.equal(text.args.width, 4096)
})
