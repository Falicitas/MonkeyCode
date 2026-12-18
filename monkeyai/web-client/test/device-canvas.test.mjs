import test from "node:test"
import assert from "node:assert/strict"
import { canvasSnapshot, designCanvasId, duplicateCanvasItems, fitCanvas, moveCanvasItems, resizeCanvasItem, zoomCanvas } from "../src/lib/device-canvas.ts"
import { projectSession, sessionFieldFeed } from "../src/lib/device-workspace.ts"

const image = { id: "n", type: "image", source: "assets/images/n.png", x: -120, y: 60, width: 300, height: 100, zIndex: 2 }
const document = { id: "c-1", revision: 3, nodes: [image] }

test("多选按用户顺序复制，仅完整选中分组时提交一次组编号", () => {
  const nodes = [image, { ...image, id: "group", type: "group" }, { ...image, id: "a", groupId: "group" }, { ...image, id: "b", groupId: "group" }]
  const snapshot = canvasSnapshot({ document: { ...document, nodes } }, document.id)
  assert.deepEqual(duplicateCanvasItems(snapshot, ["b", "n"]), { revision: 3, duplicate: ["b", "n"] })
  assert.deepEqual(duplicateCanvasItems(snapshot, ["a", "n", "b"]).duplicate, ["group", "n"])
  const hidden = canvasSnapshot({ document: { ...document, nodes: [...nodes, { ...image, hidden: true, groupId: "group", id: "hidden" }] } }, document.id)
  assert.deepEqual(duplicateCanvasItems(hidden, ["a", "b"]).duplicate, ["a", "b"])
  for (const ids of [[], ["missing"], ["a", "a"]]) assert.equal(duplicateCanvasItems(snapshot, ids), undefined)
  const busy = canvasSnapshot({ document: { ...document, nodes }, activity: { tasks: [{ nodeId: "a" }] } }, document.id)
  assert.equal(duplicateCanvasItems(busy, ["n", "b"]), undefined)
})

test("画布由当前会话能力负载标识，普通媒体能力和跨画布路径不生效", () => {
  const payload = { canvasId: "c-1", localDesignPath: ".monkeyai/design/c-1" }
  assert.equal(designCanvasId(payload), "c-1")
  assert.equal(designCanvasId({ localDesignPath: payload.localDesignPath }), "c-1")
  assert.equal(designCanvasId({ profile: "media" }), undefined)
  assert.equal(designCanvasId({ ...payload, canvasId: "c-2" }), undefined)
  assert.equal(designCanvasId({ canvasId: "../c-1" }), undefined)
  const session = { capabilities: { design: payload }, expertId: "monkeyai-design", configurationRevision: 5 }
  assert.equal(projectSession(session, 1).canvasId, "c-1")
  const fields = sessionFieldFeed()
  fields.snapshot(session, 1)
  assert.equal(fields.update({ state: { expertId: "", configurationRevision: 6 }, eventSeq: 2 }).canvasId, "c-1")
  assert.equal(fields.update({ state: { status: "idle", configurationRevision: 4, capabilities: { design: { canvasId: "old" } } }, eventSeq: 3 }).canvasId, "c-1")
  assert.throws(() => canvasSnapshot({ document }, "c-2"))
  assert.throws(() => canvasSnapshot({ document: { ...document, revision: -1 } }, "c-1"))
})

test("画布尊重真实位置、图层和隐藏分组，网页只取设备生成的预览", () => {
  const result = canvasSnapshot({ document: { ...document, nodes: [
    image,
    { ...image, id: "slide", zIndex: 1, type: "html", entry: "artifacts/slide/index.html", slideIndex: 2, preview: "previews/slide.webp" },
    { ...image, id: "group", type: "group", hidden: true },
    { ...image, id: "child", groupId: "group" },
    { ...image, id: "bad", x: Infinity },
  ] }, activity: { tasks: [{ nodeId: "n", kind: "generating" }] } }, "c-1")
  assert.deepEqual(result.items.map(item => item.id), ["slide", "n"])
  assert.equal(result.items[0].title, "第 2 页")
  assert.equal(result.items[0].preview, ".monkeyai/design/c-1/previews/slide.webp")
  assert.equal(result.items[1].preview, ".monkeyai/design/c-1/assets/images/n.png")
  assert.equal(result.items[1].x, -120)
  assert.equal(result.items[1].busy, true)
})

test("画布文件不能指向上级、绝对路径或外站，网页入口不会被当作图片预览", () => {
  for (const path of ["../private.png", "/tmp/file.png", "https://example.invalid/img.png", "a//b.png", "C:/temp/file.png", "a\\b.png"]) {
    const { items } = canvasSnapshot({ document: { ...document, nodes: [{ ...image, source: path, preview: path }] } }, "c-1")
    assert.equal(items[0].preview, undefined)
    assert.equal(items[0].source, undefined)
  }
  const { items } = canvasSnapshot({ document: { ...document, nodes: [{ ...image, type: "html", entry: "artifacts/n/index.html" }] } }, "c-1")
  assert.equal(items[0].preview, undefined)
})

test("适应画布计入旋转，缩放不改变指针所对的世界坐标", () => {
  const size = { width: 600, height: 420 }
  const fit = fitCanvas([{ ...image, rotation: 90 }], size)
  assert.equal(fit.scale, 1)
  assert.equal(fit.x + (image.x + 150) * fit.scale, 300)
  assert.equal(fit.y + (image.y + 50) * fit.scale, 198)
  const p = { x: 80, y: 120 }, zoom = zoomCanvas(fit, 1.25, p)
  for (const axis of ["x", "y"]) assert.equal((p[axis] - fit[axis]) / fit.scale, (p[axis] - zoom[axis]) / zoom.scale)
  assert.equal(zoomCanvas(fit, 100, p).scale, 8)
  assert.deepEqual(fitCanvas([], size), { x: 300, y: 210, scale: 1 })
})

test("调整尺寸从按下时的宽高独立计算，保留位置和原始版本，松手只提交一次手动调整", () => {
  const snapshot = canvasSnapshot({ document: { ...document, nodes: [{ ...image, width: 120 }, { ...image, id: "other" }] } }, "c-1")
  const preview = resizeCanvasItem(snapshot, "n", -28, -28)
  assert.deepEqual(preview.items[0], { ...snapshot.items[0], width: 92, height: 72 })
  assert.equal(preview.items[1], snapshot.items[1])
  assert.equal(preview.revision, document.revision)
  assert.deepEqual(preview.operation, { type: "node.batch", operations: [
    { type: "node.resize", nodeId: "n", width: 92, height: 72, userInitiated: true },
  ] })
  const next = resizeCanvasItem(snapshot, "n", 20, -80)
  assert.equal(next.items[0].width, 140)
  assert.equal(next.items[0].height, 40)
  assert.equal(snapshot.items[0].width, 120)
  assert.equal(snapshot.items[0].height, 100)
})

test("尺寸到达下限或指针未移动时不提交，锁定、生成中和失效节点不可调节", () => {
  const snapshot = canvasSnapshot({ document: { ...document, nodes: [
    { ...image, width: 40, height: 40 }, { ...image, id: "locked", locked: true },
    { ...image, id: "group", type: "group" }, { ...image, id: "busy" },
  ] }, activity: { tasks: [{ nodeId: "busy", kind: "processing" }] } }, "c-1")
  for (const id of ["locked", "busy", "group", "removed"]) assert.equal(resizeCanvasItem(snapshot, id, 15, 20), undefined)
  for (const [dx, dy] of [[-3, -10], [0, 0], [Infinity, 0], [1, NaN]])
    assert.equal(resizeCanvasItem(snapshot, "n", dx, dy), undefined)
  const resized = resizeCanvasItem(snapshot, "n", -10, 5)
  assert.deepEqual([resized.items[0].width, resized.items[0].height], [40, 45])
})

test("移动使用世界坐标，多选一次提交，组与组员不重复平移，原始快照不变", () => {
  const snapshot = canvasSnapshot({ document: { ...document, nodes: [image,
    { ...image, id: "g", type: "group", x: 200 },
    { ...image, id: "child", groupId: "g", x: 240 },
    { ...image, id: "other", groupId: "g", x: 280 },
  ] } }, "c-1")
  const result = moveCanvasItems(snapshot, ["child", "other", "n"], 8.5, -12)
  assert.equal(result.revision, 3)
  assert.deepEqual(result.operation, { type: "node.batch", operations: [
    { type: "node.move", nodeId: "g", x: 208.5, y: 48 },
    { type: "node.move", nodeId: "n", x: -111.5, y: 48 },
  ] })
  assert.deepEqual(result.items.map(item => item.x), [-111.5, 208.5, 248.5, 288.5])
  assert.deepEqual(snapshot.items.map(item => item.x), [-120, 200, 240, 280])
  assert.equal(moveCanvasItems(snapshot, ["n"], 0, 0), undefined)
  assert.equal(moveCanvasItems(snapshot, ["n"], Infinity, 1), undefined)
  assert.equal(moveCanvasItems(snapshot, ["missing", "n"], 1, 2), undefined)
})

test("锁定、生成、处理中或 HTML 草稿节点都阻止整组移动，包括隐藏的成员", () => {
  for (const [change, extra] of [
    [{ locked: true }, {}], [{ type: "html", draft: true }, {}],
    [{}, { activity: { tasks: [{ nodeId: "member", kind: "processing" }] } }],
    [{}, { generationTasks: [{ status: "running", request: { nodeId: "member" } }] }],
  ]) {
    const snapshot = canvasSnapshot({ ...extra, document: { ...document, nodes: [image,
      { ...image, type: "group", id: "g" }, { ...image, id: "visible", groupId: "g" },
      { ...image, ...change, id: "member", groupId: "g", hidden: true },
    ] } }, "c-1")
    assert.equal(moveCanvasItems(snapshot, ["visible"], 2, 4), undefined)
    assert.equal(moveCanvasItems(snapshot, ["n", "g"], 2, 4), undefined)
    assert.ok(moveCanvasItems(snapshot, ["n"], 2, 4))
  }
})
