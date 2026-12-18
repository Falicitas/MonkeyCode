import assert from "node:assert/strict"
import test from "node:test"
import { canvasSnapshot } from "../src/lib/device-canvas.ts"
import { canvasMedia } from "../src/lib/canvas-media.ts"
import { orderedPages, pageTarget, reopenPage, pageTurn, pageFrame, pageImage, pageMarker, pageSource, readPageMarkers } from "../src/lib/canvas-pages.ts"
import { mapPageCss, pageDocument } from "../src/lib/canvas-page-document.ts"

const raw = (id, patch = {}) => ({ id, type: "html", title: "页面", x: 0, y: 0, width: 800, height: 450,
  entry: "artifacts/" + id + "/index.html", ...patch })
const view = (...nodes) => canvasSnapshot({ document: { id: "board", nodes, revision: 2 } }, "board").items
const page = view(raw("cover"))[0]
const device = download => ({ download, design: { supports: tool => tool === "canvas_get" } })
const ids = nodes => nodes.map(n => n.id)

test("连续浏览只接受本节点已提交的可见网页；没有预览图也可从页面入口读取", () => {
  const items = view(raw("cover"), raw("hidden", { hidden: true }), raw("empty", { empty: true }),
    raw("draft", { draft: true, preview: "previews/p.png" }), raw("wrong", { entry: "artifacts/cover/index.html" }),
    raw("file", { entry: "private/index.html" }), raw("other", { type: "image" }))
  assert.deepEqual(ids(orderedPages(items, false)), ["cover"])
  assert.deepEqual(ids(orderedPages([{ ...page, busy: true }], true)), [])
  assert.equal(canvasMedia(items.find(p => p.id === "draft")), undefined)
  assert.equal(canvasMedia(page), undefined)
})

test("幻灯片按明确页码优先、再按几何顺序；网页保留原顺序，翻页不改画布选区", () => {
  const items = view(raw("last", { y: 1000 }), raw("second", { slideIndex: 2 }), raw("third", { x: 500 }), raw("first", { slideIndex: 1 }))
  const before = structuredClone(items)
  const deck = orderedPages(items, true)
  assert.deepEqual(ids(deck), ["first", "second", "third", "last"])
  assert.deepEqual(ids(orderedPages(items, false)), ["last", "second", "third", "first"])
  assert.equal(pageTarget(deck), undefined)
  assert.equal(pageTarget(deck, "second", "first").id, "second")
  assert.equal(pageTarget(deck, "gone", "third").id, "third")
  assert.equal(pageTarget([page]).id, page.id)
  assert.equal(reopenPage(deck, "second", "first", "first"), "second")
  assert.equal(reopenPage(deck, "second", "first", "third"), "third")
  assert.equal(reopenPage(deck, "removed", "first", "first"), "first")
  assert.equal(reopenPage(deck, "removed"), undefined)
  assert.deepEqual(items, before)
})

test("旧模板识别页签与页脚，补齐无标记封面；不覆盖显式序号", () => {
  const items = view(raw("two"), raw("cover"), raw("three", { slideIndex: 3 }))
  const pageTwo = pageMarker('<section data-label="02 Overview">正文</section><footer>01 / 03</footer>')
  assert.deepEqual(pageTwo, { page: 2, total: 3 })
  assert.deepEqual(pageMarker("<footer>03&nbsp;/ 11</footer>"), { page: 3, total: 11 })
  assert.equal(pageMarker("报告 2026"), undefined)
  assert.equal(pageMarker("4 / 3"), undefined)
  assert.deepEqual(ids(orderedPages(items, true, new Map([["two", pageTwo], ["three", { page: 1 }]]))), ["cover", "two", "three"])
})

test("幻灯片使用内容原始尺寸等比居中；手机切换不改变桌面和幻灯片的原始尺寸", () => {
  const slide = view(raw("p", { contentWidth: 1920, contentHeight: 1080 }))[0]
  assert.deepEqual(pageFrame(slide, 960, 640, true, true), { width: 1920, height: 1080, scale: 0.5, left: 0, top: 50 })
  assert.deepEqual(pageFrame(page, 960, 640, false, true), { width: 390, height: 640, left: 285, top: 0, scale: 1 })
  assert.equal(pageFrame(page, 300, 640, false, true).width, 300)
  assert.equal(pageFrame(page, 960, 640, false, false).width, 960)
  for (const key of ["ArrowUp", "ArrowDown", " "]) assert.equal(pageTurn(key, false), 0)
  for (const key of ["ArrowUp", "PageUp", "ArrowLeft"]) assert.equal(pageTurn(key, true), -1)
  for (const key of ["ArrowDown", "PageDown", "ArrowRight", " "]) assert.equal(pageTurn(key, true), 1)
})

test("页面图片仅允许自身目录，拒绝跨作品路径、外部链接、反斜线和编码穿越", () => {
  assert.deepEqual(pageImage(page, "./images/封面%201.png?rev=3"),
    { path: ".monkeyai/design/board/artifacts/cover/images/封面 1.png", mime: "image/png" })
  for (const ref of ["/secret.png", "../another/a.png", "x/%2E%2E/foo.png", "%2Fdata.png", "x%5Cy.png", "file:///a.jpg",
    "https://example.com/a.png", "//example.com/a.png", "x%252Fy.png", "x.js", "#logo", "a%00.png", "../data.json"])
    assert.equal(pageImage(page, ref), undefined, ref)
  assert.equal(mapPageCss('/* url(a) */ .a{background:url("logo.png");content:"url(x)";filter:url(#blur)}', s => "local:" + s),
    '/* url(a) */ .a{background:url("local:logo.png");content:"url(x)";filter:url(#blur)}')
  const frame = pageDocument("<main>封面</main>", true)
  assert.ok(frame.indexOf("Content-Security-Policy") < frame.indexOf("<main>"))
  for (const rule of ["script-src 'none'", "connect-src 'none'", "default-src 'none'", "img-src data:", "base-uri 'none'", "form-action 'none'"])
    assert.ok(frame.includes(rule))
})

test("按设备会话限量读取 HTML；拒绝无权限、过大、已关闭和切换设备后的迟到内容", async () => {
  const abort = new AbortController()
  let reads = 0
  const ch = device(async (session, path, limit, signal) => {
    reads++
    assert.equal(session, "s")
    assert.equal(path, ".monkeyai/design/board/artifacts/cover/index.html")
    assert.equal(limit, 2 * 1024 * 1024)
    assert.equal(signal, abort.signal)
    return new Blob(["页面内容"])
  })
  assert.equal(await pageSource(ch, "s", page, abort.signal), "页面内容")
  await assert.rejects(pageSource({ ...ch, design: undefined }, "s", page, abort.signal))
  await assert.rejects(pageSource(ch, "s", { ...page, draft: true }, abort.signal))
  assert.equal(reads, 1)
  await assert.rejects(pageSource(device(async () => ({ size: 3 * 1024 * 1024 })), "s", page, abort.signal), /不可用/)
  await assert.rejects(pageSource({ ...ch, connectionSignal: AbortSignal.abort() }, "s", page, abort.signal), { name: "AbortError" })
  await assert.rejects(pageSource(device(async () => { abort.abort(); return new Blob(["过期"]) }), "s", page, abort.signal), { name: "AbortError" })
})

test("仅给未编页的旧幻灯片补读标记，坏页不拖垮整稿", async () => {
  const pages = view(raw("one", { slideIndex: 1 }), raw("unavailable"), raw("two"))
  const reads = []
  const markers = await readPageMarkers(device(async (_, path) => {
    reads.push(path)
    if (path.includes("unavailable")) throw new Error("不可用")
    return new Blob(["2 / 3"])
  }), "s", pages, new AbortController().signal)
  assert.equal(reads.length, 2)
  assert.deepEqual([...markers], [["two", { page: 2, total: 3 }]])
})
