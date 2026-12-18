import type { CanvasSnapshot, CanvasView } from "./device-canvas"

export const containers = {
  image: { tool: "canvas_create_image", title: "图片容器" },
  video: { tool: "canvas_create_video", title: "视频容器" },
  "media-project": { tool: "canvas_create_media_project", title: "视频工程" },
  text: { tool: "canvas_create_text", title: "文本容器" },
  html: { tool: "canvas_create_html", title: "网页原型容器" },
} as const
export type ContainerKind = keyof typeof containers
export type CanvasCreation = { kind: ContainerKind; args: Record<string, unknown> }
type Size = { width: number; height: number }
type Point = { x: number; y: number }

// 在屏幕坐标中为工具栏和生成输入框留位，最后一次性换算到画布坐标。
export function blankContainer(kind: ContainerKind, snapshot: CanvasSnapshot, view: CanvasView, viewport: Size,
  origin?: Point, deck = false, groupId?: string): CanvasCreation {
  const scale = Math.max(view.scale, 0.01)
  const { width: w, height: h } = viewport
  const square = kind === "image" || kind === "video" || kind === "text"
  const slide = kind === "html" && deck
  const longEdge = snapshot.containerLongEdges?.[kind]
  let width: number, height: number, pad = 24, top = Math.min(72, h * 0.2), bottom = 24
  if (square) {
    bottom += 12 + Math.min(280, Math.max(1, Math.min(h * 0.6, h - 48)))
    const available = Math.max(1, h - top - bottom)
    const screen = Math.min(available, Math.min(w, h) * 0.44)
    const extra = Math.max(0, (available - screen) / 2)
    if (kind === "video") { top += extra; bottom += extra }
    else top = Math.min(60, h * 0.2)
    width = height = longEdge ?? Math.max(1, Math.floor(Math.min(screen / scale, 4096)))
    const group = Math.max(width * scale, Math.min(620, Math.max(520, width * scale), w - 48))
    pad += (group - width * scale) / 2
  } else {
    if (!slide) {
      pad = Math.max(24, w * 0.14)
      const extra = Math.max(0, (h - top - bottom - h * 0.6) / 2)
      top += extra; bottom += extra
    }
    const base = slide ? [1920, 1080] : [1440, 900]
    const fit = Math.min(1, Math.max(1, Math.min(w * 0.72, w - pad * 2)) / (base[0] * scale),
      Math.max(1, Math.min(h * 0.72, h - top - bottom)) / (base[1] * scale))
    width = longEdge ?? Math.max(1, Math.floor(base[0] * fit))
    height = longEdge ? longEdge * base[1] / base[0] : Math.max(1, Math.floor(base[1] * fit))
  }
  const desired = origin ?? { x: (w - width * scale) / 2, y: (h - height * scale) / 2 }
  const x = (Math.max(pad, Math.min(desired.x, w - pad - width * scale)) - view.x) / scale
  const y = (Math.max(top, Math.min(desired.y, h - bottom - height * scale)) - view.y) / scale
  return { kind, args: {
    title: containers[kind].title, x, y, width, height,
    ...(groupId && { groupId }),
    ...(kind === "text" && { fontSize: Math.min(500, 14 / scale) }),
    ...(kind === "html" && { language: "zh-CN" }),
    ...(kind === "media-project" && { projectKind: "video", initialTrackName: "视频轨道 1" }),
  } }
}
