import type { ChatModel } from "./device-models"
import type { CanvasEdit, CanvasItem, CanvasSnapshot } from "./device-canvas"

export type ImageConfig = {
  qualities: string[]
  ratios: string[]
  allowed: Record<string, string[]>
  defaultQuality?: string
  defaultRatio?: string
  operations: string[]
}
export type ImageRequest = {
  kind: "image"; nodeId: string; prompt: string; model: string
  parameters: { aspect_ratio: string; quality: string; count: 1 }
}
export const imagePromptLimit = 20000
const strings = (value: unknown) => Array.isArray(value) ? [...new Set(value.filter((s): s is string => typeof s === "string"))] : []

export function imageConfig(value: unknown): ImageConfig | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return
  const config = value as Record<string, unknown>
  const ratios = strings(config.aspect_ratios).filter(r => /^[1-9]\d{0,3}:[1-9]\d{0,3}$/.test(r))
  const qualities = strings(config.qualities).filter(q => ["1K", "2K", "4K"].includes(q))
  if (!ratios.length || !qualities.length) return
  const allowed: Record<string, string[]> = {}
  const restrictions = config.allowed_aspect_ratios
  if (restrictions && typeof restrictions === "object") {
    for (const [q, list] of Object.entries(restrictions)) {
      if (qualities.includes(q)) allowed[q] = ratios.filter(r => strings(list).includes(r))
    }
  }
  return {
    ratios, qualities, allowed,
    defaultQuality: typeof config.default_quality === "string" ? config.default_quality : undefined,
    defaultRatio: typeof config.default_aspect_ratio === "string" ? config.default_aspect_ratio : undefined,
    operations: config.operations === undefined ? ["generate", "edit"] : strings(config.operations),
  }
}

export function imageOptions(node: CanvasItem, model: ChatModel, quality?: string, ratio?: string) {
  const config = model.imageConfig
  if (!config || !model.ready || model.kind !== "image" || !config.operations.includes(node.empty ? "generate" : "edit")) return
  const qualities = config.qualities.filter(q => (config.allowed[q] ?? config.ratios).length)
  const selected = [quality, config.defaultQuality, ...qualities].find(q => q && qualities.includes(q))
  if (!selected) return
  const ratios = config.allowed[selected] ?? config.ratios
  const distance = (r: string) => {
    const [w, h] = r.split(":").map(Number)
    return Math.abs(Math.log(node.width / node.height / (w / h)))
  }
  const closest = ratios.reduce((a, b) => distance(a) <= distance(b) ? a : b)
  const aspectRatio = ratio && ratios.includes(ratio) ? ratio : closest
  return { qualities, ratios, quality: selected, aspectRatio, approximate: !ratio && distance(closest) > 0.015 }
}

export function canGenerateImage(snapshot: CanvasSnapshot, node: CanvasItem) {
  return node.type === "image" && !node.busy && !node.locked && !node.layerGroupId && !snapshot.imageUnavailable &&
    (node.empty || (!!node.source && !/\.gif$/i.test(node.source)))
}

export function imageRequest(snapshot: CanvasSnapshot, node: CanvasItem, model: ChatModel, prompt: string, quality: string, ratio: string): ImageRequest | undefined {
  const options = imageOptions(node, model, quality, ratio)
  if (!snapshot.items.includes(node) || !canGenerateImage(snapshot, node) || !prompt.trim() || prompt.length > imagePromptLimit ||
    !model.id || !options || options.quality !== quality || options.aspectRatio !== ratio) return
  return { kind: "image", nodeId: node.id, model: model.id, prompt: prompt.trim(), parameters: { quality, aspect_ratio: ratio, count: 1 } }
}

export function resizeMediaRatio(snapshot: CanvasSnapshot, node: CanvasItem, ratio: string): CanvasEdit | undefined {
  if (!snapshot.items.includes(node) || node.busy || node.locked || !["image", "video"].includes(node.type) ||
    !/^[1-9]\d{0,3}:[1-9]\d{0,3}$/.test(ratio)) return
  const [w, h] = ratio.split(":").map(Number)
  const area = node.width * node.height
  const width = Math.round(Math.sqrt(area * w / h)), height = Math.round(Math.sqrt(area * h / w))
  if (!width || !height || (width === node.width && height === node.height)) return
  const x = Math.round(node.x + (node.width - width) / 2), y = Math.round(node.y + (node.height - height) / 2)
  return {
    revision: snapshot.revision,
    items: snapshot.items.map(item => item === node ? { ...item, x, y, width, height } : item),
    operation: { type: "node.batch", operations: [
      { type: "node.move", nodeId: node.id, x, y },
      { type: "node.resize", nodeId: node.id, width, height },
    ] },
  }
}
