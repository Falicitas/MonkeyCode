export type PenPoint = { x: number; y: number }
export type PenAnchor = { point: PenPoint; handleIn?: PenPoint; handleOut?: PenPoint }
export type PenPath = { anchors: PenAnchor[]; closed: boolean }
export type PenTarget = "point" | "handleIn" | "handleOut" | "curve"
export const maxAnchors = 128
const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n))
const handle = (p: PenPoint) => ({ x: clamp(p.x, -4, 5), y: clamp(p.y, -4, 5) })

// 吸附距离按屏幕像素计算；锚点留在图内，曲线手柄可以拉到图外。
export function snapAnchor(p: PenPoint, width: number, height: number) {
  function snap(value: number, size: number) {
    const edge = Math.min(0.25, 8 / Math.max(1, size))
    return value <= edge ? 0 : value >= 1 - edge ? 1 : value
  }
  return { x: snap(p.x, width), y: snap(p.y, height) }
}

export function penTarget(anchor: PenAnchor, closed: boolean, alt: boolean): PenTarget {
  const corner = !anchor.handleIn && !anchor.handleOut
  return (closed && corner ? !alt : alt) ? "curve" : "point"
}

export function editAnchor(anchor: PenAnchor, target: PenTarget, to: PenPoint, independent = false): PenAnchor {
  const { point, handleIn, handleOut } = anchor
  if (target === "point") {
    const next = { x: clamp(to.x, 0, 1), y: clamp(to.y, 0, 1) }
    const move = (p: PenPoint) => handle({ x: p.x + (next.x - point.x), y: p.y + (next.y - point.y) })
    return { point: next, ...(handleIn && { handleIn: move(handleIn) }), ...(handleOut && { handleOut: move(handleOut) }) }
  }
  const key = target === "handleIn" ? "handleIn" : "handleOut"
  const other = key === "handleIn" ? "handleOut" : "handleIn"
  const end = handle(to)
  const mirrored = handle({ x: 2 * point.x - end.x, y: 2 * point.y - end.y })
  return { ...anchor, [key]: end, ...(!independent && { [other]: mirrored }) }
}

export function penOutline({ anchors, closed }: PenPath) {
  if (!anchors.length) return ""
  const xy = (p: PenPoint) => p.x + " " + p.y
  const commands = ["M " + xy(anchors[0].point)]
  for (let i = 1; i < anchors.length + Number(closed); i++) {
    const a = anchors[i - 1], b = anchors[i % anchors.length]
    commands.push("C " + [a.handleOut ?? a.point, b.handleIn ?? b.point, b.point].map(xy).join(" "))
  }
  if (closed) commands.push("Z")
  return commands.join(" ")
}

function cubic(a: number, b: number, c: number, d: number, t: number) {
  const u = 1 - t
  return u ** 3 * a + 3 * u ** 2 * t * b + 3 * u * t ** 2 * c + t ** 3 * d
}

function extrema(a: number, b: number, c: number, d: number) {
  const A = -a + 3 * b - 3 * c + d, B = 2 * (a - 2 * b + c), C = b - a
  if (Math.abs(A) < 1e-12) return Math.abs(B) < 1e-12 ? [] : [-C / B]
  const delta = B * B - 4 * A * C
  if (delta < 0) return []
  return [(-B + Math.sqrt(delta)) / (2 * A), (-B - Math.sqrt(delta)) / (2 * A)]
}

function within(p: PenPoint, min: number, max: number) {
  return !!p && [p.x, p.y].every(value => Number.isFinite(value) && value >= min && value <= max)
}

// 与设备的裁切校验一致：极值用于边界，每段 16 次采样用于计算有向面积。
export function validPenPath({ anchors, closed }: PenPath) {
  if (closed !== true || !Array.isArray(anchors) || anchors.length < 3 || anchors.length > maxAnchors ||
    anchors.some(a => !a || !within(a.point, 0, 1) || (a.handleIn !== undefined && !within(a.handleIn, -4, 5)) ||
      (a.handleOut !== undefined && !within(a.handleOut, -4, 5)))) return false
  let minX = 1, minY = 1, maxX = 0, maxY = 0, area = 0
  let last = anchors[0].point
  for (let i = 0; i < anchors.length; i++) {
    const start = anchors[i], end = anchors[(i + 1) % anchors.length]
    const a = start.point, b = start.handleOut ?? a, d = end.point, c = end.handleIn ?? d
    for (const t of [0, ...extrema(a.x, b.x, c.x, d.x), ...extrema(a.y, b.y, c.y, d.y)]) {
      if (t < 0 || t >= 1) continue
      const x = cubic(a.x, b.x, c.x, d.x, t), y = cubic(a.y, b.y, c.y, d.y, t)
      minX = Math.min(minX, x); maxX = Math.max(maxX, x)
      minY = Math.min(minY, y); maxY = Math.max(maxY, y)
    }
    for (let step = 1; step <= 16; step++) {
      const t = step / 16
      const x = cubic(a.x, b.x, c.x, d.x, t), y = cubic(a.y, b.y, c.y, d.y, t)
      area += last.x * y - last.y * x
      last = { x, y }
    }
  }
  return Math.min(maxX, 1) - Math.max(minX, 0) >= 0.001 && Math.min(maxY, 1) - Math.max(minY, 0) >= 0.001 && Math.abs(area) >= 0.000001
}

export function penPoints(path: PenPath): PenAnchor[] | undefined {
  if (!validPenPath(path)) return
  const copy = ({ x, y }: PenPoint) => ({ x, y })
  return path.anchors.map(a => ({ point: copy(a.point), ...(a.handleIn && { handleIn: copy(a.handleIn) }),
    ...(a.handleOut && { handleOut: copy(a.handleOut) }) }))
}
