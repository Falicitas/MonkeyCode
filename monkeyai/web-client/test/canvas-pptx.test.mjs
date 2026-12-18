import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { canvasSnapshot } from "../src/lib/device-canvas.ts"
import { deckReport, readPresentation, slideDeck } from "../src/lib/canvas-pptx.ts"

const slide = (index, patch = {}) => ({ type: "html", id: "s" + index, slideIndex: index,
  entry: "artifacts/s" + index + "/index.html", x: 0, y: 0, width: 1920, height: 1080, ...patch })
const snapshot = (...nodes) => canvasSnapshot({ document: { id: "deck", revision: 5, nodes } }, "deck")
const bytes = new Uint8Array([1, 5, 9, 3])
const validation = { version: 1, status: "passed", checkedSlides: 2, totalSlides: 2,
  outputDigest: createHash("sha256").update(bytes).digest("hex"), issues: [] }
const output = { workspacePath: "presentation.pptx", slideCount: 2, validationAccepted: true, validation }

test("只允许导出页码连续且已提交的可见幻灯片，普通网页与隐藏页不参加计数", () => {
  const deck = snapshot(slide(2), slide(1), slide(3, { hidden: true }), slide(4, { slideIndex: undefined }))
  assert.deepEqual(slideDeck(deck), { ready: true, count: 2, revision: 5 })
  for (const invalid of [snapshot(), snapshot(slide(1), slide(3)), snapshot(slide(1, { draft: true })),
    snapshot(slide(1, { empty: true })), snapshot(slide(1, { entry: "../a.html" })), snapshot(slide(1), slide(1, { id: "other" }))]) {
    assert.equal(slideDeck(invalid).ready, false)
  }
})

test("可编辑版导出不接受路径、页数、校验状态或摘要不一致的结果", () => {
  assert.equal(deckReport(output, 2).status, "passed")
  for (const patch of [{ workspacePath: "other.pptx" }, { slideCount: 1 }, { validationAccepted: false },
    { validation: undefined }, { validation: { ...validation, checkedSlides: 1 } }, { validation: { ...validation, outputDigest: "" } }]) {
    assert.throws(() => deckReport({ ...output, ...patch }, 2))
  }
  for (const status of ["warning", "failed", "unavailable"]) {
    const report = deckReport({ ...output, validationAccepted: false, validation: { ...validation, status, issues: [{ slide: 2, message: "排版问题" }] } }, 2)
    assert.equal(report.status, status)
    assert.equal(report.issues[0].slide, 2)
  }
})

test("下载只读会话已有交付文件，不发起生成；新导出检查摘要，取消后不交付迟到文件", async () => {
  const calls = [], controller = new AbortController()
  const channel = { download: async (...args) => { calls.push(args); return new Blob([bytes]) } }
  const report = deckReport(output, 2)
  assert.equal((await readPresentation(channel, "s", controller.signal)).size, bytes.length)
  assert.equal((await readPresentation(channel, "s", controller.signal, report)).size, bytes.length)
  await assert.rejects(readPresentation(channel, "s", controller.signal, { ...report, digest: "a".repeat(64) }), /文件已变化/)
  await assert.rejects(readPresentation(channel, "s", controller.signal, { ...report, status: "failed" }), /未通过/)
  assert.equal(calls.length, 3)
  assert.deepEqual(calls[0], ["s", "presentation.pptx", undefined, controller.signal])
  await assert.rejects(readPresentation({ download: async () => { controller.abort(); return new Blob([bytes]) } }, "s", controller.signal), { name: "AbortError" })
})
