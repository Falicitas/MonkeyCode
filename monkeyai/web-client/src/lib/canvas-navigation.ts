import type { CanvasItem, CanvasView } from "./device-canvas"

type Point = { x: number; y: number }
type Size = { width: number; height: number }
type Rect = Point & Size
type Shape = { id: string; zIndex: number; rect: Rect }
export const mapSize = { width: 176, height: 132 }
const padding = 26

export function itemBounds(item: CanvasItem): Rect {
  const angle = item.rotation * Math.PI / 180
  const sin = Math.abs(Math.sin(angle)), cos = Math.abs(Math.cos(angle))
  const width = cos * item.width + sin * item.height, height = cos * item.height + sin * item.width
  return { x: item.x + (item.width - width) / 2, y: item.y + (item.height - height) / 2, width, height }
}

function bounds(rects: Rect[]): Rect {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
  for (const r of rects) {
    x = Math.min(x, r.x); y = Math.min(y, r.y)
    right = Math.max(right, r.x + r.width); bottom = Math.max(bottom, r.y + r.height)
  }
  return { x, y, width: right - x, height: bottom - y }
}

export function centerView(point: Point, size: Size, scale: number): CanvasView {
  return { x: size.width / 2 - point.x * scale, y: size.height / 2 - point.y * scale, scale }
}

// 保留底部工具区的空间。长网页只适应宽度，不能让内容增长把首屏挤成一条线。
export function fitCanvas(items: CanvasItem[], size: Size, web = false): CanvasView {
  if (!items.length) return centerView({ x: 0, y: 0 }, size, 1)
  const area = bounds(items.map(itemBounds))
  const w = Math.max(1, size.width - 96), h = Math.max(1, size.height - 120)
  const scale = Math.min(4, w / Math.max(1, area.width), web ? Infinity : h / Math.max(1, area.height))
  const visible = Math.min(h, area.height * scale)
  return { x: size.width / 2 - (area.x + area.width / 2) * scale,
    y: Math.min(48, size.height / 2) + (h - visible) / 2 - area.y * scale, scale }
}

export function overview(items: CanvasItem[], size: Size, prototype: boolean, preferred?: string): CanvasView {
  if (prototype && items.every(n => n.type === "html" && n.slideIndex === undefined)) return fitCanvas(items, size, true)
  if (items.length < 2) return fitCanvas(items, size)
  // 异常巨大的单个容器不主导默认视图，但在小地图与“查看全部”中仍保留真实范围。
  const rects = items.map(itemBounds)
  const sides = rects.map(r => Math.max(r.width, r.height))
  const median = [...sides].sort((a, b) => a - b)[Math.floor((sides.length - 1) / 2)]
  const typical = items.filter((_, i) => median < 1 || sides[i] <= median * 12)
  const full = fitCanvas(typical, size)
  if (full.scale > 0.05 || typical.length < 2) return full
  const strip = [...typical].sort((a, b) => a.x - b.x || a.y - b.y)
  const first = strip[0]
  const horizontal = strip.every((item, i) => {
    if (!i) return true
    const prev = strip[i - 1], gap = item.x - prev.x - prev.width
    return Math.abs(item.width - first.width) <= first.width * 0.15 && Math.abs(item.height - first.height) <= first.height * 0.15 &&
      Math.abs(item.y - prev.y) <= first.height * 0.35 && gap >= -first.width * 0.05 && gap <= first.width
  })
  return horizontal ? fitCanvas([strip.find(item => item.id === preferred) ?? first], size) : full
}

export function visibleRect(view: CanvasView, size: Size): Rect {
  return { x: -view.x / view.scale, y: -view.y / view.scale, width: size.width / view.scale, height: size.height / view.scale }
}

export function mapShapes(items: CanvasItem[]): Shape[] {
  return items.map(item => ({ id: item.id, zIndex: item.zIndex, rect: itemBounds(item) })).sort((a, b) => a.zIndex - b.zIndex)
}

export function mapProjection(nodes: Shape[], visible: Rect) {
  const area = bounds([visible, ...nodes.map(n => n.rect)])
  const factor = Math.min((mapSize.width - 2 * padding) / Math.max(1, area.width), (mapSize.height - 2 * padding) / Math.max(1, area.height))
  const x = (mapSize.width - area.width * factor) / 2, y = (mapSize.height - area.height * factor) / 2
  function project(rect: Rect) {
    return { x: x + (rect.x - area.x) * factor, y: y + (rect.y - area.y) * factor,
      width: rect.width * factor, height: rect.height * factor }
  }
  function pointer(client: Point, box: Size & { left: number; top: number }) {
    if (!(box.width > 0 && box.height > 0)) return
    const unitsX = mapSize.width / box.width / factor, unitsY = mapSize.height / box.height / factor
    const point = { x: area.x + (client.x - box.left) * unitsX - x / factor,
      y: area.y + (client.y - box.top) * unitsY - y / factor }
    const contains = (rect: Rect, pad = 0) => point.x >= rect.x - pad && point.x <= rect.x + rect.width + pad &&
      point.y >= rect.y - pad && point.y <= rect.y + rect.height + pad
    // 按实际绘制顺序从顶层开始；先精确命中，只有落空才扩大微小目标的点击范围。
    const hit = nodes.findLast(n => contains(n.rect)) ?? nodes.findLast(n => contains(n.rect, 4 / factor))
    return { point, unitsX, unitsY, hit: hit?.id, jump: !hit && !contains(visible) }
  }
  return { project, pointer }
}

export type MapDrag = {
  id: number; start: Point; view: CanvasView; unitsX: number; unitsY: number; hit?: string; panning: boolean
}

export function mapPan(drag: MapDrag, client: Point) {
  const dx = client.x - drag.start.x, dy = client.y - drag.start.y
  if (!drag.panning && Math.hypot(dx, dy) < 4) return
  const { x, y, scale } = drag.view
  return { x: x - dx * drag.unitsX * scale, y: y - dy * drag.unitsY * scale, scale }
}

export function mapKey(view: CanvasView, key: string) {
  switch (key) {
    case "ArrowLeft": return { ...view, x: view.x + 80 }
    case "ArrowRight": return { ...view, x: view.x - 80 }
    case "ArrowUp": return { ...view, y: view.y + 80 }
    case "ArrowDown": return { ...view, y: view.y - 80 }
  }
}

export function mapActivity(previous: { active: Set<string>; finished: Set<string> }, items: CanvasItem[], running: boolean) {
  const active = new Set(items.filter(n => n.busy || (running && n.draft)).map(n => n.id))
  const restart = active.size > 0 && !previous.active.size
  const finished = new Set(items.filter(n => !active.has(n.id) && (previous.active.has(n.id) ||
    (!restart && previous.finished.has(n.id)))).map(n => n.id))
  return { active, finished }
}
