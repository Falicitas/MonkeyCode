import assert from "node:assert/strict"
import test from "node:test"
import { centerView, fitCanvas, itemBounds, mapActivity, mapKey, mapPan, mapProjection, mapShapes, mapSize, overview, visibleRect } from "../src/lib/canvas-navigation.ts"

const size = { width: 600, height: 420 }
const view = { x: 100, y: 80, scale: 2 }
const box = { ...mapSize, left: 0, top: 0 }
const node = (id, patch = {}) => ({ id, type: "image", x: 0, y: 0, width: 120, height: 60, zIndex: 0, rotation: 0, ...patch })
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, a + " ≠ " + b)

test("小地图与主画布共用旋转边界，包含负坐标、屏外作品和当前视口", () => {
  const image = node("a", { rotation: 90, x: -400, y: -200 })
  const rect = itemBounds(image)
  close(rect.x, -370); close(rect.y, -230); close(rect.width, 60); close(rect.height, 120)
  const visible = visibleRect(view, size)
  assert.deepEqual(visible, { x: -50, y: -40, width: 300, height: 210 })
  const map = mapProjection(mapShapes([image]), visible)
  for (const area of [rect, visible]) {
    const r = map.project(area)
    assert.ok(r.x >= 26 && r.x + r.width <= 150.00001 && r.y >= 26 && r.y + r.height <= 106.00001)
    close(r.width / r.height, area.width / area.height)
  }
  const p = map.project(rect)
  const hit = map.pointer({ x: p.x + p.width / 2, y: p.y + p.height / 2 }, box)
  assert.equal(hit.hit, "a")
  assert.equal(hit.jump, false)
  close(hit.point.x, -340); close(hit.point.y, -170)
  assert.deepEqual(centerView({ x: -340, y: -170 }, size, 2), { x: 980, y: 550, scale: 2 })
})

test("所有容器按真实比例投影，巨型视频、空容器和小图片均能定位，投影不修改节点", () => {
  const items = [node("giant", { type: "video", x: 8830, y: -6553, width: 40221, height: 40221 }),
    node("small", { x: 606 }), node("empty", { empty: true, x: 1000 })]
  const before = structuredClone(items)
  const map = mapProjection(mapShapes(items), visibleRect(view, size))
  const ratio = map.project(items[0]).width / items[0].width
  for (const item of items) {
    const r = map.project(item)
    close(r.width, ratio * item.width)
    close(r.height, ratio * item.height)
    assert.equal(map.pointer({ x: r.x + r.width / 2, y: r.y + r.height / 2 }, box).hit, item.id)
  }
  assert.deepEqual(items, before)
})

test("重叠优先最上层，同层取后绘制的作品，容差不能抢走精确命中", () => {
  const shapes = mapShapes([node("front", { zIndex: 5, x: 10 }), node("back"), node("later", { zIndex: 5, x: 10 })])
  const map = mapProjection(shapes, visibleRect(view, size))
  const hit = x => map.pointer(map.project({ x, y: 20, width: 1, height: 1 }), box).hit
  assert.equal(hit(20), "later")
  assert.equal(hit(9), "back")
  assert.equal(hit(131), "later")
  assert.equal(hit(190), undefined)
})

test("视口内空白按下不跳转，外侧空白按下居中，窗口缩放后指针换算仍准确", () => {
  const map = mapProjection([], visibleRect(view, size))
  const scaled = { left: 25, top: 75, width: 88, height: 66 }
  const middle = map.pointer({ x: 69, y: 108 }, scaled)
  assert.equal(middle.jump, false)
  close(middle.point.x, 100); close(middle.point.y, 65)
  assert.equal(map.pointer({ x: 26, y: 76 }, scaled).jump, true)
  assert.equal(map.pointer({ x: 0, y: 0 }, { ...scaled, width: 0 }), undefined)
  const original = map.pointer({ x: 88, y: 66 }, box)
  close(middle.unitsX, original.unitsX * 2); close(middle.unitsY, original.unitsY * 2)
})

test("点击与拖动分开，越过阈值后回到起点也只平移；方向键不修改作品或缩放", () => {
  const drag = { view, start: { x: 5, y: 5 }, unitsX: 5, unitsY: 6, hit: "a", panning: false }
  assert.equal(mapPan(drag, { x: 7, y: 6 }), undefined)
  assert.deepEqual(mapPan(drag, { x: 9, y: 4 }), { x: 60, y: 92, scale: 2 })
  assert.deepEqual(mapPan({ ...drag, panning: true }, drag.start), view)
  assert.deepEqual(mapKey(view, "ArrowLeft"), { ...view, x: 180 })
  assert.deepEqual(mapKey(view, "ArrowDown"), { ...view, y: 0 })
  assert.equal(mapKey(view, "Delete"), undefined)
})

test("长网页增长保持首屏，长横排适应单页，普通组合和极小视口保持有效比例", () => {
  const page = node("web", { type: "html", width: 1440, height: 4000, x: -20, y: 230 })
  const first = overview([page], size, true)
  assert.deepEqual(overview([{ ...page, height: 40000 }], size, true), first)
  close(first.y + page.y * first.scale, 48)
  close(first.scale * page.width, size.width - 96)
  const deck = Array.from({ length: 20 }, (_, i) => node("p" + i, { x: i * 1968, width: 1920, height: 1080, type: "html", slideIndex: i + 1 }))
  assert.deepEqual(overview(deck, size, false), fitCanvas([deck[0]], size))
  assert.deepEqual(overview(deck, size, false, "p5"), fitCanvas([deck[5]], size))
  assert.ok(fitCanvas(deck, size).scale < 0.05)
  const pair = [node("a"), node("b", { y: 20000 })]
  assert.deepEqual(overview(pair, size, false, "b"), fitCanvas(pair, size))
  const huge = node("large", { width: 50000, height: 50000 })
  assert.deepEqual(overview([...pair, huge], size, false), fitCanvas(pair, size))
  assert.ok(overview([huge], { width: 1, height: 1 }, false).scale > 0)
})

test("进行中与刚结束的节点独立回显，联动锁定不算运行，删除和下一批清理旧标记", () => {
  const run = node("a", { busy: true }), sibling = node("b", { locked: true })
  const draft = node("slide", { type: "html", draft: true })
  let state = mapActivity({ active: new Set(), finished: new Set() }, [run, sibling, draft], true)
  assert.deepEqual([...state.active], ["a", "slide"])
  state = mapActivity(state, [node("a"), sibling, draft], true)
  assert.deepEqual([...state.finished], ["a"])
  state = mapActivity(state, [node("a"), sibling], false)
  assert.deepEqual([...state.finished], ["a"])
  state = mapActivity(state, [node("a"), { ...sibling, busy: true }], false)
  assert.equal(state.finished.size, 0)
  assert.deepEqual([...state.active], ["b"])
})
