import type { CanvasEdit, CanvasItem, CanvasSnapshot } from "./device-canvas"

type Point = { x: number; y: number }
export type ImageTransform = Partial<Pick<CanvasItem, "rotation" | "opacity" | "flipX" | "flipY">>
export type TransformPatch = ImageTransform & { type: "image" }
export const originalTransform = { rotation: 0, opacity: 1, flipX: false, flipY: false }

export function normalizedAngle(angle: number) {
  return ((angle % 360) + 360) % 360
}

// 使用同一画布坐标系的两条半径。跨过 ±180° 时不会反向跳变，翻转不改变拖动方向。
export function rotationAt(node: CanvasItem, start: Point, end: Point) {
  const x = node.x + node.width / 2, y = node.y + node.height / 2
  if ((start.x === x && start.y === y) || (end.x === x && end.y === y)) return
  const delta = (Math.atan2(end.y - y, end.x - x) - Math.atan2(start.y - y, start.x - x)) * 180 / Math.PI
  return normalizedAngle(Math.round((node.rotation + delta) * 10) / 10)
}

export function canTransform(node: CanvasItem) {
  return node.type === "image" && !node.busy && !node.locked && !node.empty && !!node.source && node.effects !== null
}

// 只提交真正改变的字段，避免变换操作碰到原件、裁剪、蒙版、标注或其他图层。
export function transformImage(snapshot: CanvasSnapshot, node: CanvasItem, change: ImageTransform): CanvasEdit | undefined {
  if (!snapshot.items.includes(node) || !canTransform(node)) return
  const patch: TransformPatch = { type: "image" }
  for (const key of Object.keys(change)) {
    if (key === "rotation") {
      const value = change.rotation
      if (typeof value !== "number" || !Number.isFinite(value)) return
      const angle = normalizedAngle(value)
      if (angle !== normalizedAngle(node.rotation)) patch.rotation = angle
    } else if (key === "opacity") {
      const value = change.opacity
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) return
      if (value !== node.opacity) patch.opacity = value
    } else if (key === "flipX" || key === "flipY") {
      const value = change[key]
      if (typeof value !== "boolean") return
      if (value !== node[key]) patch[key] = value
    } else return
  }
  if (Object.keys(patch).length === 1) return
  return { revision: snapshot.revision, items: snapshot.items.map(item => item === node ? { ...item, ...patch } : item),
    operation: { type: "node.batch", operations: [{ type: "node.update", nodeId: node.id, patch }] } }
}

export function reverseTransform(item: CanvasItem, patch: TransformPatch): TransformPatch {
  return { type: "image",
    ...(patch.rotation !== undefined && { rotation: item.rotation }),
    ...(patch.flipX !== undefined && { flipX: item.flipX }),
    ...(patch.flipY !== undefined && { flipY: item.flipY }),
    ...(patch.opacity !== undefined && { opacity: item.opacity }),
  }
}

export function imagePresentation(item: CanvasItem) {
  const { crop, mask } = item.effects ?? {}
  return {
    transform: "scale(" + (item.flipX ? -1 : 1) + "," + (item.flipY ? -1 : 1) + ")",
    clipPath: mask && "polygon(" + mask.map(p => p.x * 100 + "% " + p.y * 100 + "%").join(",") + ")",
    crop: crop ? { left: -crop.x * 100 / crop.width + "%", top: -crop.y * 100 / crop.height + "%",
      width: 100 / crop.width + "%", height: 100 / crop.height + "%" } : undefined,
  }
}
