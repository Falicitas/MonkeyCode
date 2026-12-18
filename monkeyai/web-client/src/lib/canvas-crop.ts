import type { CanvasItem, CanvasSnapshot } from "./device-canvas"
import { canTransform } from "./canvas-transform.ts"
import { canAddMembers } from "./canvas-results.ts"
import { penPoints, type PenPath } from "./canvas-pen.ts"
import { gridCount, validGrid, type Grid } from "./canvas-grid.ts"

type Point = { x: number; y: number }
export type CropBox = Point & { width: number; height: number }
export type CutoutMode = "crop" | "pen" | "grid"
export type CutoutSelection = { crop: CropBox } | { pen: PenPath } | { grid: Grid }
export type CropEdit = { revision: number; nodeId: string } & CutoutSelection
export const cropRatios = {
  "适应（原始）": 0, "自定义": 0,
  "16:9": 16 / 9, "4:3": 4 / 3, "2.35:1": 2.35, "2:1": 2, "1.85:1": 1.85,
  "9:16": 9 / 16, "3:4": 3 / 4, "5.8寸": 9 / 19.5, "1:1": 1, "1:2": 0.5,
}
export type CropRatio = keyof typeof cropRatios
export const handles = { nw: "左上", n: "上", ne: "右上", e: "右", se: "右下", s: "下", sw: "左下", w: "左" }
export type CropHandle = keyof typeof handles | "move"
export const initialCrop: CropBox = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 }
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

export function validCrop(box: CropBox) {
  return [box.x, box.y, box.width, box.height].every(n => Number.isFinite(n) && n >= 0 && n <= 1) &&
    box.width > 0 && box.height > 0 && box.x + box.width <= 1.000001 && box.y + box.height <= 1.000001
}

export function cropRatio(item: CanvasItem, ratio: CropRatio) {
  return cropRatios[ratio] * item.height / item.width
}

export function fitCrop(box: CropBox, width: number, height: number, ratio: number): CropBox {
  let w = clamp(width, 0.01, 1), h = clamp(height, 0.01, 1)
  if (ratio > 0) {
    w = Math.min(w, ratio)
    h = w / ratio
  }
  return { x: clamp(box.x + (box.width - w) / 2, 0, 1 - w), y: clamp(box.y + (box.height - h) / 2, 0, 1 - h), width: w, height: h }
}

export function dragCrop(box: CropBox, handle: CropHandle, delta: Point, ratio: number): CropBox {
  if (handle === "move") return { ...box, x: clamp(box.x + delta.x, 0, 1 - box.width), y: clamp(box.y + delta.y, 0, 1 - box.height) }
  const west = handle.includes("w"), north = handle.includes("n")
  const maxW = west ? box.x + box.width : 1 - box.x, maxH = north ? box.y + box.height : 1 - box.y
  let width = clamp(box.width + (west ? -delta.x : handle.includes("e") ? delta.x : 0), 0.01, maxW)
  let height = clamp(box.height + (north ? -delta.y : handle.includes("s") ? delta.y : 0), 0.01, maxH)
  if (ratio > 0) {
    width = Math.min(handle === "n" || handle === "s" ? height * ratio : width, maxW, maxH * ratio)
    height = Math.min(maxH, width / ratio)
  }
  return { x: west ? Math.max(0, maxW - width) : box.x, y: north ? Math.max(0, maxH - height) : box.y, width, height }
}

// 先还原旋转，再还原翻转；设备会先处理原节点的 crop 和 mask，这里只换算当前可见区域。
export function imageDelta(node: CanvasItem, dx: number, dy: number, scale: number): Point {
  const angle = -node.rotation * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle)
  return { x: (dx * cos - dy * sin) * (node.flipX ? -1 : 1) / (scale * node.width),
    y: (dx * sin + dy * cos) * (node.flipY ? -1 : 1) / (scale * node.height) }
}

export function canCrop(snapshot: CanvasSnapshot, node: CanvasItem, count = 1) {
  return !snapshot.imageUnavailable && snapshot.items.includes(node) && canTransform(node) &&
    (!node.groupId || canAddMembers(snapshot, node.groupId, count))
}

export function cropRequest(snapshot: CanvasSnapshot, edit: CropEdit) {
  const node = snapshot.items.find(n => n.id === edit.nodeId)
  if (snapshot.revision !== edit.revision || !node || !canCrop(snapshot, node)) return
  if ("grid" in edit) {
    if ("crop" in edit || "pen" in edit || !validGrid(edit.grid) || !canCrop(snapshot, node, gridCount(edit.grid))) return
    return { nodeId: node.id, action: "grid_slice" as const, columns: [...edit.grid.columns], rows: [...edit.grid.rows] }
  }
  if ("pen" in edit) {
    if ("crop" in edit) return
    const path = penPoints(edit.pen)
    if (path) return { nodeId: node.id, action: "pen_cutout" as const, path, resultTitle: node.title + " · 钢笔抠图" }
    return
  }
  if (!validCrop(edit.crop)) return
  const { x, y, width, height } = edit.crop
  return { nodeId: node.id, action: "crop" as const, crop: { x, y, width, height }, resultTitle: node.title + " · 裁剪" }
}

export function cropResult(snapshot: CanvasSnapshot, sourceId: string, resultId: string) {
  const source = snapshot.items.find(n => n.id === sourceId)
  const result = snapshot.items.find(n => n.id === resultId)
  if (!source || source.type !== "image" || !result || result.type !== "image" || result.empty || !result.source ||
    source.id === result.id || source.source === result.source || result.groupId !== source.groupId) return
  return result
}
