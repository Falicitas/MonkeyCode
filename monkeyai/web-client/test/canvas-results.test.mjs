import assert from "node:assert/strict"
import test from "node:test"
import { canvasSnapshot, duplicateCanvasItems, moveCanvasItems } from "../src/lib/device-canvas.ts"
import { canAddMembers, canvasScope, manuscriptTarget, outsideView, recentResults, resultView } from "../src/lib/canvas-results.ts"
import { blankContainer } from "../src/lib/canvas-create.ts"
import { canvasHistory } from "../src/lib/canvas-history.ts"

const size = { width: 800, height: 600 }, view = { x: 0, y: 0, scale: 1 }
const image = (id, patch = {}) => ({ id, type: "image", source: "assets/images/" + id + ".png", x: 5000, y: 100, width: 320, height: 240, ...patch })
const text = (id, patch = {}) => image(id, { type: "text", content: "分镜文稿", textRole: "storyboard", ...patch })
const group = (id, patch = {}) => image(id, { type: "group", title: "角色图", ...patch })
const board = (revision, ...nodes) => canvasSnapshot({ document: { id: "board", revision, nodes } }, "board")
const ids = items => items.map(n => n.id)

test("首次打开、移位改名、空占位和内部制作记录不宣布新结果，忽略迟到版本", () => {
  const tracker = recentResults()
  const first = board(1, image("old"))
  tracker.observe(first)
  assert.deepEqual(tracker.destinations(first.items, view, size), [])
  const next = board(2, image("old", { x: 9000, title: "改名" }), image("placeholder", { empty: true }),
    text("internal", { sourceNodeId: "old", production: { id: "internal", source: { nodeId: "old" } } }),
    text("empty", { content: "  " }), text("hidden", { hidden: true }), image("draft", { type: "html" }))
  assert.equal(tracker.observe(next), undefined)
  assert.equal(tracker.observe(board(1, text("stale"))), undefined)
  assert.deepEqual(tracker.destinations(next.items, view, size), [])
  const filled = board(3, image("old"), image("placeholder"))
  tracker.observe(filled)
  assert.equal(tracker.destinations(filled.items, view, size)[0].target.id, "placeholder")
  const deleted = board(4, image("old"))
  tracker.observe(deleted)
  assert.deepEqual(tracker.destinations(deleted.items, view, size), [])
})

test("隐藏再显示和撤销删除都不是新作品，设备未确认的乐观内容不触发跟随", () => {
  const tracker = recentResults()
  tracker.observe(board(1, text("original"), text("hidden", { hidden: true })))
  tracker.observe(board(2))
  const restored = board(3, text("original"), text("hidden"))
  assert.equal(tracker.observe(restored), undefined)
  assert.deepEqual(tracker.destinations(restored.items, view, size), [])
  const next = board(4, text("new"))
  assert.equal(tracker.observe({ ...next, rawNodes: undefined }), undefined)
  assert.equal(tracker.observe(next).id, "new")
})

test("仅显示视野外或过小的作品，定位和关闭后缩放不会重新唤出", () => {
  const tracker = recentResults()
  tracker.observe(board(1))
  const next = board(2, image("visible", { x: 100 }), image("other"), image("video", { type: "video", source: "assets/videos/clip.mp4" }))
  tracker.observe(next)
  const batch = tracker.destinations(next.items, view, size)
  assert.deepEqual(batch.map(b => b.target.id), ["other", "video"])
  tracker.consume(batch.at(-1).ids)
  const tiny = { x: 0, y: 100, scale: 0.03 }
  assert.deepEqual(tracker.destinations(next.items, tiny, size).map(b => b.target.id), ["visible", "other"])
  tracker.consume()
  assert.deepEqual(tracker.destinations(next.items, tiny, size), [])
  assert.equal(outsideView(next.items[0], view, size), false)
  assert.equal(outsideView(next.items[0], tiny, size), true)
  assert.equal(outsideView(next.items[0], view, size, "other"), true)
})

test("多个分组按到达次序合并，组内取最后完成的成员，不按图层顺序或视口重新排序", () => {
  const tracker = recentResults()
  tracker.observe(board(1))
  const items = board(2, image("cat", { groupId: "roles", zIndex: 50 }), image("girl", { groupId: "roles" }),
    group("roles", { x: 8000 }), image("room", { groupId: "scenes" }), group("scenes", { x: 12000 }))
  tracker.observe(items)
  const list = (x = 0, scope) => tracker.destinations(items.items, { ...view, x }, size, scope)
  assert.deepEqual(list().map(b => b.location.id), ["roles", "scenes"])
  assert.equal(list(-7900).at(-1).target.id, "room")
  tracker.consume(list().at(-1).ids)
  assert.equal(list(0, "scenes").at(-1).target.id, "girl")
  tracker.consume(list(0, "scenes").at(-1).ids)
  assert.deepEqual(list(0, "roles"), [])
  assert.deepEqual(list(), [])
})

test("文稿首次就绪只跟随最后一项，收纳时只对准当前层级，绝不自动退出组", () => {
  const tracker = recentResults()
  tracker.observe(board(1, text("old")))
  const next = board(2, text("old"), text("first"), text("last"))
  const ready = tracker.observe(next)
  assert.equal(ready.id, "last")
  assert.equal(tracker.observe(next), undefined)
  assert.equal(manuscriptTarget(ready, next.items, view, size).id, "last")
  assert.equal(manuscriptTarget(ready, next.items, { ...view, x: -4900 }, size), undefined)
  assert.equal(manuscriptTarget(ready, next.items, view, size, "different"), undefined)
  const collected = board(3, group("shots"), text("last", { groupId: "shots" }))
  const member = tracker.observe(collected)
  assert.equal(manuscriptTarget(member, collected.items, view, size).id, "shots")
  assert.equal(manuscriptTarget(member, collected.items, view, size, "shots").id, "last")
  assert.equal(manuscriptTarget(member, collected.items, view, size, "another"), undefined)
  assert.equal(manuscriptTarget(member, collected.items, view, { width: 1, height: 1 }), undefined)
})

test("媒体工程有实际时长后才算结果，超大作品定位完整且不放大小图", () => {
  const tracker = recentResults()
  tracker.observe(board(1, image("project", { type: "media-project", durationMs: 0 })))
  const after = board(2, image("project", { type: "media-project", durationMs: 7200, width: 1920, height: 1080 }))
  tracker.observe(after)
  const result = tracker.destinations(after.items, view, size)[0].target
  const target = resultView(result, size)
  assert.equal(target.center.x, 5960)
  assert.ok(target.scale * 1920 <= 752 && target.scale * 1080 <= 432)
  const small = board(3, image("tiny")).items[0]
  assert.equal(resultView(small, size).scale, 1)
  const rotated = board(4, image("rotated", { width: 1600, height: 400, rotation: 90 })).items[0]
  assert.equal(resultView(rotated, size).scale, (size.height - 168) / 1600)
})

test("主画布只显示分组卡；进入后新建、复制、拖动与撤销只针对本组成员", () => {
  const initial = board(1, group("g"), image("a", { groupId: "g" }), image("b", { groupId: "g" }), image("outside"))
  assert.deepEqual(ids(canvasScope(initial.items)), ["g", "outside"])
  assert.deepEqual(ids(canvasScope(initial.items, "g")), ["a", "b"])
  assert.equal(canAddMembers(initial, "g"), true)
  assert.equal(canAddMembers(initial, "g", 1022), false)
  assert.equal(blankContainer("image", initial, view, size, undefined, false, "g").args.groupId, "g")
  assert.deepEqual(duplicateCanvasItems(initial, ["a", "b"], "g").duplicate, ["a", "b"])
  assert.equal(duplicateCanvasItems(initial, ["outside"], "g"), undefined)
  assert.equal(moveCanvasItems(initial, ["outside"], 5, 0, "g"), undefined)
  const edit = moveCanvasItems(initial, ["a"], 5, -4, "g")
  assert.deepEqual(edit.operation.operations, [{ type: "node.move", nodeId: "a", x: 5005, y: 96 }])
  assert.deepEqual(edit.items.map(n => n.x), [5000, 5005, 5000, 5000])
  const history = canvasHistory()
  history.prepare(initial, edit.operation)("move")
  history.finish("move", 2)
  assert.deepEqual(history.peek({ ...edit, revision: 2 }, "undo").items, initial.items)
  const locked = board(2, group("g"), image("a", { groupId: "g" }), image("hidden", { hidden: true, locked: true, groupId: "g" }))
  assert.equal(canAddMembers(locked, "g"), false)
  assert.equal(moveCanvasItems(locked, ["a"], 5, -4, "g"), undefined)
})
