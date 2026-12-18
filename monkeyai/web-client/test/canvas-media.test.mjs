import assert from "node:assert/strict"
import test from "node:test"
import { canvasMedia, loadCanvasMedia } from "../src/lib/canvas-media.ts"
import { canvasSnapshot } from "../src/lib/device-canvas.ts"

const root = ".monkeyai/design/board/"
const raw = { id: "cover", type: "image", title: "封面/设计.jpg", x: 10, y: 10, width: 400, height: 300,
  source: "assets/images/original.png", preview: "previews/cover.webp" }
const item = patch => canvasSnapshot({ document: { id: "board", nodes: [{ ...raw, ...patch }] } }, "board").items[0]
const channel = { design: { supports: tool => tool === "canvas_get" } }

test("画布图片优先下载原件，网页和幻灯片只读静态预览，不加载 HTML 入口", () => {
  assert.deepEqual(canvasMedia(item({})), { kind: "image", path: root + raw.source, mime: "image/png", filename: "封面_设计.png", previewOnly: false })
  const slide = { type: "html", entry: "artifacts/page/index.html", title: "第 1 页", slideIndex: 1 }
  assert.deepEqual(canvasMedia(item(slide)), { kind: "image", path: root + raw.preview, mime: "image/webp", filename: "第 1 页.webp", previewOnly: true })
  assert.equal(canvasMedia(item({ ...slide, preview: undefined })), undefined)
  assert.equal(canvasMedia(item({ ...slide, preview: slide.entry })), undefined)
})

test("空容器、生成中、非媒体、越界路径与类型不符的作品不暴露下载入口", () => {
  for (const patch of [{ empty: true }, { busy: true }, { type: "group" }, { type: "text" }, { type: "media-project" },
    { source: "../a.png" }, { source: root + "../other/x.png" }, { source: root + "app.js" }, { source: root + "file.mp4" },
    { source: root + "file.png", type: "audio" }]) {
    assert.equal(canvasMedia({ ...item({}), ...patch }), undefined)
  }
})

test("媒体预览按会话和文件类型有限读取，正确恢复音视频 MIME", async () => {
  for (const [type, source, mime] of [["audio", "assets/audio/a.M4A", "audio/mp4"], ["video", "assets/videos/v.webm", "video/webm"],
    ["video", "assets/videos/v.mp4", "video/mp4"], ["image", "assets/images/p.jpg", "image/jpeg"]]) {
    const media = canvasMedia(item({ type, source })), controller = new AbortController()
    const blob = await loadCanvasMedia({ ...channel, download: async (session, path, limit, signal) => {
      assert.equal(session, "s")
      assert.equal(path, root + source)
      assert.equal(limit, (type === "image" ? 32 : 128) * 1024 * 1024)
      assert.equal(signal, controller.signal)
      return new Blob(["data"])
    } }, "s", media, controller.signal)
    assert.equal(blob.type, mime)
    assert.equal(await blob.text(), "data")
  }
})

test("预览关闭或设备断开后丢弃迟到的文件，未授权不读取", async () => {
  const media = canvasMedia(item({}))
  let calls = 0
  for (const cancel of ["view", "device"]) {
    const view = new AbortController(), device = new AbortController()
    const read = { ...channel, connectionSignal: device.signal, download: async () => {
      calls++
      ;(cancel === "view" ? view : device).abort()
      return new Blob(["data"])
    } }
    await assert.rejects(loadCanvasMedia(read, "s", media, view.signal), { name: "AbortError" })
    await assert.rejects(loadCanvasMedia({ ...read, design: undefined }, "s", media, new AbortController().signal))
  }
  assert.equal(calls, 2)
})
