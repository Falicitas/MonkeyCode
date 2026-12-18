import type { CanvasItem } from "./device-canvas"
import { isRecord } from "./device-models.ts"

export const exportFormats = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" } as const
export type ImageFormat = keyof typeof exportFormats
type Point = { x: number; y: number }
type Box = Point & { width: number; height: number }
type Mark = { color: string } & (
  | { kind: "brush"; points: Point[]; size: number; opacity: number }
  | (Box & { kind: "text"; text: string; fontWeight: number; fontSize: number })
  | (Box & { kind: "rectangle" | "ellipse" | "line" | "arrow"; strokeWidth: number })
)
export type ImageEffects = { crop?: Box; mask?: Point[]; markups?: Mark[] }
const between = (v: unknown, min: number, max: number): v is number => typeof v === "number" && v >= min && v <= max
function point(value: unknown, min: number, max: number): value is Point & Record<string, unknown> {
  return isRecord(value) && between(value.x, min, max) && between(value.y, min, max)
}
function validMark(mark: unknown): mark is Mark {
  if (!isRecord(mark) || typeof mark.color !== "string" || !/^#[a-f0-9]{6}$/i.test(mark.color)) return false
  if (mark.kind === "brush") return between(mark.size, 0.002, 0.25) && between(mark.opacity, 0, 1) &&
    Array.isArray(mark.points) && mark.points.length > 0 && mark.points.length <= 2000 && mark.points.every(p => point(p, -1, 2))
  if (!point(mark, -1, 2) || !between(mark.width, -2, 2) || !between(mark.height, -2, 2)) return false
  if (mark.kind === "text") return typeof mark.text === "string" && mark.text.length <= 200 && mark.width > 0 && mark.height > 0 &&
    between(mark.fontSize, 0.02, 0.3) && (mark.fontWeight === 400 || mark.fontWeight === 600 || mark.fontWeight === 700)
  return ["rectangle", "ellipse", "line", "arrow"].includes(String(mark.kind)) && between(mark.strokeWidth, 0.002, 0.25)
}

// null 表示设备图层数据不完整，不能静默省略蒙版、裁剪或标注后导出。
export function imageEffects(node: Record<string, unknown>): ImageEffects | null | undefined {
  const { crop, mask, markups } = node
  if (node.type !== "image" || (crop === undefined && mask === undefined && markups === undefined)) return
  const result: ImageEffects = {}
  if (crop !== undefined) {
    if (!isRecord(crop) || !point(crop, 0, 1) || !between(crop.width, 0, 1) || !between(crop.height, 0, 1) ||
      !crop.width || !crop.height || crop.x + crop.width > 1.000001 || crop.y + crop.height > 1.000001) return null
    result.crop = { x: crop.x, y: crop.y, width: crop.width, height: crop.height }
  }
  if (mask !== undefined) {
    if (!Array.isArray(mask) || mask.length < 3 || mask.length > 256 || !mask.every(p => point(p, 0, 1))) return null
    result.mask = mask
  }
  if (markups !== undefined) {
    if (!Array.isArray(markups) || markups.length > 200 || !markups.every(validMark)) return null
    result.markups = markups
  }
  return result
}

export function paintMarks(ctx: CanvasRenderingContext2D, marks: Mark[], width: number, height: number) {
  const edge = Math.min(width, height)
  for (const mark of marks) {
    ctx.save()
    ctx.lineCap = "round"
    ctx.lineJoin = "round"
    ctx.fillStyle = ctx.strokeStyle = mark.color
    ctx.globalAlpha = mark.kind === "brush" ? mark.opacity : 1
    ctx.beginPath()
    if (mark.kind === "brush") {
      ctx.lineWidth = mark.size * edge
      if (mark.points.length === 1) {
        ctx.arc(mark.points[0].x * width, mark.points[0].y * height, ctx.lineWidth / 2, 0, 2 * Math.PI)
        ctx.fill()
      } else {
        mark.points.forEach((p, i) => i ? ctx.lineTo(p.x * width, p.y * height) : ctx.moveTo(p.x * width, p.y * height))
        ctx.stroke()
      }
    } else {
      const x = mark.x * width, y = mark.y * height, w = mark.width * width, h = mark.height * height
      if (mark.kind === "text") {
        const size = Math.max(1, mark.fontSize * height)
        ctx.font = mark.fontWeight + " " + size + "px sans-serif"
        ctx.textAlign = "left"
        ctx.textBaseline = "alphabetic"
        const text = "\u2068" + mark.text + "\u2069"
        const metrics = ctx.measureText(text)
        const ascent = metrics.actualBoundingBoxAscent || size * 0.832
        const descent = metrics.actualBoundingBoxDescent ?? size * 0.111
        ctx.rect(x, y, w, h)
        ctx.clip()
        ctx.fillText(text, x + (metrics.actualBoundingBoxLeft ?? -size * 0.038), y + (h + ascent - descent) / 2)
      } else {
        ctx.lineWidth = mark.strokeWidth * edge
        if (mark.kind === "rectangle") ctx.rect(x, y, w, h)
        else if (mark.kind === "ellipse") ctx.ellipse(x + w / 2, y + h / 2, Math.abs(w) / 2, Math.abs(h) / 2, 0, 0, Math.PI * 2)
        else { ctx.moveTo(x, y); ctx.lineTo(x + w, y + h) }
        ctx.stroke()
        if (mark.kind === "arrow") {
          const angle = Math.atan2(h, w), length = Math.max(10, ctx.lineWidth * 3.5), spread = Math.PI / 7
          ctx.beginPath()
          ctx.moveTo(x + w - length * Math.cos(angle - spread), y + h - length * Math.sin(angle - spread))
          ctx.lineTo(x + w, y + h)
          ctx.lineTo(x + w - length * Math.cos(angle + spread), y + h - length * Math.sin(angle + spread))
          ctx.stroke()
        }
      }
    }
    ctx.restore()
  }
}

export function renderArtwork(canvas: HTMLCanvasElement, image: HTMLImageElement, item: CanvasItem, format: ImageFormat) {
  if ((item.type !== "image" && item.type !== "html") || item.empty || item.busy || item.effects === null ||
    !image.naturalWidth || !image.naturalHeight) throw new Error("图片或画布数据不可用")
  const { crop = { x: 0, y: 0, width: 1, height: 1 }, mask, markups } = item.effects ?? {}
  const width = Math.max(1, Math.round(image.naturalWidth * crop.width))
  const height = Math.max(1, Math.round(image.naturalHeight * crop.height))
  const angle = item.rotation * Math.PI / 180
  const sin = Math.abs(Math.sin(angle)), cos = Math.abs(Math.cos(angle))
  const outWidth = Math.ceil(width * cos + height * sin - 1e-8), outHeight = Math.ceil(width * sin + height * cos - 1e-8)
  if (outWidth * outHeight > 20_000_000) throw new Error("导出尺寸超过 2000 万像素")
  canvas.width = outWidth
  canvas.height = outHeight
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("浏览器无法绘制图片")
  if (format === "jpg") { ctx.fillStyle = "white"; ctx.fillRect(0, 0, outWidth, outHeight) }
  ctx.translate(outWidth / 2, outHeight / 2)
  ctx.rotate(angle)
  ctx.scale(item.flipX ? -1 : 1, item.flipY ? -1 : 1)
  ctx.save()
  ctx.globalAlpha = item.opacity
  if (mask) {
    ctx.beginPath()
    mask.forEach((p, i) => {
      const x = (p.x - 0.5) * width, y = (p.y - 0.5) * height
      if (i) ctx.lineTo(x, y)
      else ctx.moveTo(x, y)
    })
    ctx.closePath()
    ctx.clip()
  }
  ctx.drawImage(image, crop.x * image.naturalWidth, crop.y * image.naturalHeight,
    crop.width * image.naturalWidth, crop.height * image.naturalHeight, -width / 2, -height / 2, width, height)
  ctx.restore()
  if (markups?.length) {
    ctx.translate(-width / 2, -height / 2)
    paintMarks(ctx, markups, width, height)
  }
}

export async function exportArtwork(image: HTMLImageElement, item: CanvasItem, format: ImageFormat, signal: AbortSignal) {
  signal.throwIfAborted()
  const canvas = document.createElement("canvas")
  const mime = exportFormats[format]
  try {
    renderArtwork(canvas, image, item, format)
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mime, 0.95))
    signal.throwIfAborted()
    if (!blob?.size || blob.type !== mime) throw new Error("浏览器不支持导出 " + format.toUpperCase())
    return blob
  } finally { canvas.width = canvas.height = 0 }
}
