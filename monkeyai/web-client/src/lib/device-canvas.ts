import { isRecord } from "./device-models.ts"
import { canAddMembers } from "./canvas-results.ts"
import type { ContainerKind } from "./canvas-create"
import { imageEffects, type ImageEffects } from "./canvas-image-export.ts"
import type { TransformPatch } from "./canvas-transform"

const labels = {
  image: "图片", html: "网页", video: "视频", audio: "音频", text: "文本", "media-project": "媒体项目", group: "分组",
}
type Kind = keyof typeof labels
type Point = { x: number; y: number }
type Size = { width: number; height: number }
export type CanvasView = Point & { scale: number }
export type CanvasText = { content: string; contentFormat?: "plain" | "markdown" }
export type TextVersion = CanvasText & { createdAt: number }
export const canvasTextLimit = 20_000
export type CanvasItem = Point & Size & {
  id: string
  type: Kind
  title: string
  rawTitle?: string
  zIndex: number
  rotation: number
  flipX: boolean
  flipY: boolean
  opacity: number
  effects?: ImageEffects | null
  source?: string
  preview?: string
  content?: string
  contentFormat?: CanvasText["contentFormat"]
  versions?: TextVersion[]
  fontSize?: number
  color?: string
  backgroundColor?: string
  empty: boolean
  busy: boolean
  locked: boolean
  groupId?: string
  durationMs?: number
  storyboard?: boolean
  layerGroupId?: string
  slideIndex?: number
  draft?: boolean
  contentWidth?: number
  contentHeight?: number
}
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 1e8
const color = (v: unknown) => typeof v === "string" && /^#[0-9a-f]{3,8}$/i.test(v) ? v : undefined

export function designCanvasId(payload: unknown) {
  if (!isRecord(payload)) return
  const id = payload.canvasId ?? (typeof payload.localDesignPath === "string" ? payload.localDesignPath.split("/").at(-1) : undefined)
  if (typeof id !== "string" || !/^[a-z0-9_-]{1,128}$/i.test(id)) return
  if (payload.localDesignPath && payload.localDesignPath !== ".monkeyai/design/" + id) return
  return id
}

function filePath(canvas: string, path: unknown) {
  if (typeof path !== "string" || /[\\:\p{Cc}]/u.test(path) || path.split("/").some(p => !p || p === "." || p === "..")) return
  return ".monkeyai/design/" + canvas + "/" + path
}

export function canvasSnapshot(result: unknown, canvas: string): CanvasSnapshot {
  if (!isRecord(result) || !isRecord(result.document) || result.document.id !== canvas ||
    designCanvasId({ canvasId: canvas }) !== canvas || !Array.isArray(result.document.nodes)) throw new Error("画布身份不匹配")
  const revision = result.document.revision ?? 0
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) throw new Error("画布版本无效")
  const busy = new Set(isRecord(result.activity) && Array.isArray(result.activity.tasks)
    ? result.activity.tasks.filter(isRecord).map(task => task.nodeId) : [])
  if (Array.isArray(result.generationTasks)) {
    for (const task of result.generationTasks) {
      if (isRecord(task) && task.status === "running" && isRecord(task.request)) busy.add(task.request.nodeId)
    }
  }
  const nodes = result.document.nodes.filter(isRecord)
  const hidden = new Set(nodes.filter(node => node.hidden === true).map(node => node.id))
  // 组的移动会同时写入所有成员，包括未显示的成员。
  const locked = new Set<unknown>()
  for (const node of nodes) {
    if (node.locked === true || busy.has(node.id) || (node.type === "html" && node.draft === true)) {
      locked.add(node.id)
      if (node.groupId) locked.add(node.groupId)
    }
  }
  const items: CanvasItem[] = []
  const seen = new Set<string>()
  for (const node of nodes) {
    const { id, x, y, width, height } = node
    if (node.type === "text" && isRecord(node.production) && node.production.id === id &&
      isRecord(node.production.source) && node.sourceNodeId === node.production.source.nodeId) continue
    if (typeof id !== "string" || !id || seen.has(id) || hidden.has(id) || hidden.has(node.groupId) ||
      typeof node.type !== "string" || !Object.hasOwn(labels, node.type) || !finite(x) || !finite(y) ||
      !finite(width) || !finite(height) || width <= 0 || height <= 0) continue
    seen.add(id)
    const type = node.type as Kind
    const source = type === "html" ? filePath(canvas, node.entry) : ["image", "video", "audio"].includes(type) ? filePath(canvas, node.source) : undefined
    const preview = filePath(canvas, node.preview) ?? (type === "image" ? source : undefined)
    const rawTitle = typeof node.title === "string" ? node.title : undefined
    const slideIndex = type === "html" && finite(node.slideIndex) ? node.slideIndex : undefined
    const title = displayTitle(type, slideIndex, rawTitle)
    items.push({
      id, type, x, y, width, height, title, source, preview,
      zIndex: finite(node.zIndex) ? node.zIndex : 0,
      rotation: type === "image" && finite(node.rotation) ? node.rotation : 0,
      effects: imageEffects(node),
      flipX: node.flipX === true, flipY: node.flipY === true,
      opacity: finite(node.opacity) ? Math.max(0, Math.min(1, node.opacity)) : 1,
      empty: node.empty === true, busy: busy.has(id),
      locked: locked.has(id) || (!!node.groupId && locked.has(node.groupId)),
      groupId: typeof node.groupId === "string" ? node.groupId : undefined,
      ...(type === "media-project" && finite(node.durationMs) && node.durationMs > 0 && { durationMs: node.durationMs }),
      ...(type === "text" && node.textRole === "storyboard" && { storyboard: true }),
      layerGroupId: typeof node.layerGroupId === "string" ? node.layerGroupId : undefined,
      slideIndex, rawTitle,
      ...(type === "html" && {
        draft: node.draft === true,
        contentWidth: finite(node.contentWidth) && node.contentWidth > 0 ? node.contentWidth : undefined,
        contentHeight: finite(node.contentHeight) && node.contentHeight > 0 ? node.contentHeight : undefined,
      }),
      content: type === "text" && typeof node.content === "string" ? node.content : undefined,
      contentFormat: type === "text" && (node.contentFormat === "markdown" || node.contentFormat === "plain") ? node.contentFormat : undefined,
      versions: type === "text" && Array.isArray(node.versions) ? node.versions.slice(-10).flatMap((version): TextVersion[] => {
        if (!isRecord(version) || typeof version.content !== "string" || typeof version.createdAt !== "number" ||
          !Number.isFinite(new Date(version.createdAt).getTime())) return []
        return [{ content: version.content, contentFormat: version.contentFormat === "markdown" ? "markdown" : "plain", createdAt: version.createdAt }]
      }) : undefined,
      fontSize: finite(node.fontSize) && node.fontSize > 0 ? node.fontSize : undefined,
      color: color(node.color), backgroundColor: color(node.backgroundColor),
    })
  }
  const containerLongEdges: Partial<Record<ContainerKind, number>> = {}
  const stored = result.document.containerLongEdges
  if (isRecord(stored)) {
    for (const type of ["image", "video", "text", "media-project", "html"] as const) {
      const value = stored[type]
      if (finite(value) && value > 0) containerLongEdges[type] = value
    }
  }
  const rawNodes = new Map(nodes.flatMap(node => typeof node.id === "string" ? [[node.id, node] as const] : []))
  const imageUnavailable = isRecord(result.features) && isRecord(result.features.imageProcessing) && result.features.imageProcessing.state === "unavailable"
  return { revision, items: items.sort((a, b) => a.zIndex - b.zIndex), containerLongEdges, rawNodes, imageUnavailable }
}

export type CanvasSnapshot = {
  revision: number; items: CanvasItem[]; containerLongEdges?: Partial<Record<ContainerKind, number>>
  rawNodes?: Map<string, Record<string, unknown>>
  imageUnavailable?: boolean
}
type CanvasOperation =
  | { type: "node.create"; node: Record<string, unknown> }
  | { type: "node.delete"; nodeId: string }
  | { type: "node.move"; nodeId: string; x: number; y: number }
  | { type: "node.resize"; nodeId: string; width: number; height: number; userInitiated?: true }
  | { type: "node.update"; nodeId: string; patch: { type: "text"; content: string; contentFormat: "plain" | "markdown" | null } }
  | { type: "node.update"; nodeId: string; patch: { type: Kind; title: string | null } }
  | { type: "node.update"; nodeId: string; patch: TransformPatch }
  | { type: "node.update"; nodeId: string; patch: { type: Kind; groupId: string | null; x?: number; y?: number } }
export type CanvasBatch = { type: "node.batch"; operations: CanvasOperation[] }
export type CanvasEdit = CanvasSnapshot & { operation: CanvasBatch }
export type CanvasDuplicate = { revision: number; duplicate: string[] }

// 普通多选只删除点名的作品。只有显式点名分组时，才连同成员一起删除。
export function deleteCanvasItems(snapshot: CanvasSnapshot, ids: string[]): CanvasEdit | undefined {
  const selected = new Set(ids)
  if (!selected.size || selected.size !== ids.length || !snapshot.rawNodes) return
  const groups = new Set(snapshot.items.filter(item => item.type === "group" && selected.has(item.id)).map(item => item.id))
  if (groups.size) {
    for (const [id, node] of snapshot.rawNodes) {
      if (typeof node.groupId === "string" && groups.has(node.groupId)) selected.add(id)
    }
  }
  if (selected.size > 1024) return
  const targets = snapshot.items.filter(item => selected.has(item.id))
  // 缺少原始节点就无法撤销；也不能借分组删除不可见、被锁定或正在制作的成员。
  if (targets.length !== selected.size || targets.some(item => {
    const raw = snapshot.rawNodes?.get(item.id)
    return item.locked || item.busy || !raw || raw.id !== item.id || raw.type !== item.type || !!raw.production
  })) return
  const ordered = [...selected].sort((a, b) => Number(groups.has(a)) - Number(groups.has(b)))
  return {
    revision: snapshot.revision,
    items: snapshot.items.filter(item => !selected.has(item.id)),
    operation: { type: "node.batch", operations: ordered.map(nodeId => ({ type: "node.delete", nodeId })) },
  }
}

export function duplicateCanvasItems(snapshot: CanvasSnapshot, ids: string[], groupId?: string): CanvasDuplicate | undefined {
  const selected = new Set(ids)
  if (!selected.size || selected.size > 128 || selected.size !== ids.length) return
  if (groupId && !canAddMembers(snapshot, groupId, ids.length)) return
  const roots = new Set<string>()
  for (const id of ids) {
    const item = snapshot.items.find(node => node.id === id)
    if (!item || item.busy || item.locked) return
    if (groupId) {
      if (item.groupId !== groupId || item.type === "group") return
      roots.add(id)
      continue
    }
    // 只在明确选齐所有成员时按组复制，不夹带未选或隐藏的作品。
    const group = item.groupId && snapshot.items.find(node => node.id === item.groupId && node.type === "group")
    const whole = group && snapshot.rawNodes && [...snapshot.rawNodes.values()].every(node =>
      node.groupId !== group.id || (typeof node.id === "string" && selected.has(node.id)))
    roots.add(group && whole ? group.id : item.id)
  }
  return { revision: snapshot.revision, duplicate: [...roots] }
}

function displayTitle(type: Kind, slideIndex?: number, title?: string) {
  return title?.trim() || (slideIndex !== undefined ? "第 " + slideIndex + " 页" : labels[type])
}

export function withCanvasTitle(item: CanvasItem, title: string | null): CanvasItem {
  const rawTitle = title ?? undefined
  return { ...item, rawTitle, title: displayTitle(item.type, item.slideIndex, rawTitle) }
}

export function renameCanvasItem(snapshot: CanvasSnapshot, original: CanvasItem, value: string): CanvasEdit | undefined {
  const title = value.trim()
  const item = snapshot.items.find(node => node.id === original.id)
  if (!title || title.length > 80 || !item || item.locked || item.busy || item.type !== original.type ||
    item.rawTitle !== original.rawTitle || title === item.title) return
  return {
    ...snapshot,
    items: snapshot.items.map(node => node === item ? withCanvasTitle(item, title) : node),
    operation: { type: "node.batch", operations: [{ type: "node.update", nodeId: item.id, patch: { type: item.type, title } }] },
  }
}

export function canvasTextConflict(original: CanvasItem, current?: CanvasItem) {
  return original.type !== "text" || !current || current.type !== "text" || current.id !== original.id || current.content === undefined ||
    current.content !== original.content || current.contentFormat !== original.contentFormat
}

export function editCanvasText(snapshot: CanvasSnapshot, original: CanvasItem, draft: CanvasText): CanvasEdit | undefined {
  const current = snapshot.items.find(item => item.id === original.id)
  if (!current || current.locked || current.busy || canvasTextConflict(original, current) || draft.content.length > canvasTextLimit ||
    (draft.content === current.content && draft.contentFormat === current.contentFormat)) return
  const patch = { type: "text" as const, content: draft.content, contentFormat: draft.contentFormat ?? null }
  return {
    ...snapshot,
    items: snapshot.items.map(node => node === current ? { ...current, content: draft.content, contentFormat: draft.contentFormat } : node),
    operation: { type: "node.batch", operations: [{ type: "node.update", nodeId: current.id, patch }] },
  }
}

export function moveCanvasItems(snapshot: CanvasSnapshot, ids: string[], dx: number, dy: number, groupId?: string) {
  if ((!dx && !dy) || !finite(dx) || !finite(dy) || !ids.length) return
  const nodes = new Map(snapshot.items.map(item => [item.id, item]))
  const roots = new Set<string>()
  const operation: CanvasBatch = { type: "node.batch", operations: [] }
  for (const id of ids) {
    const item = nodes.get(id)
    if (!item || item.locked || item.busy) return
    const parent = item.groupId ? nodes.get(item.groupId) : undefined
    if (item.groupId && (!parent || parent.type !== "group" || parent.locked || parent.busy)) return
    if (groupId && (item.groupId !== groupId || item.type === "group")) return
    const root = groupId ? item : parent ?? item
    if (roots.has(root.id)) continue
    const x = root.x + dx, y = root.y + dy
    if (!finite(x) || !finite(y)) return
    roots.add(root.id)
    operation.operations.push({ type: "node.move", nodeId: root.id, x, y })
  }
  const items = snapshot.items.map(item => roots.has(groupId ? item.id : item.groupId ?? item.id)
    ? { ...item, x: item.x + dx, y: item.y + dy } : item)
  return { revision: snapshot.revision, items, operation }
}

export function resizeCanvasItem(snapshot: CanvasSnapshot, id: string, dx: number, dy: number): CanvasEdit | undefined {
  const item = snapshot.items.find(node => node.id === id)
  if (!item || item.locked || item.busy || item.type === "group" || (!dx && !dy) || !finite(dx) || !finite(dy)) return
  const width = Math.max(40, item.width + dx), height = Math.max(40, item.height + dy)
  if (!finite(width) || !finite(height) || (width === item.width && height === item.height)) return
  return {
    revision: snapshot.revision,
    items: snapshot.items.map(node => node === item ? { ...node, width, height } : node),
    operation: { type: "node.batch", operations: [{ type: "node.resize", nodeId: id, width, height, userInitiated: true }] },
  }
}

export { fitCanvas } from "./canvas-navigation.ts"

export function zoomCanvas(view: CanvasView, factor: number, anchor: Point): CanvasView {
  const scale = Math.max(Math.min(0.02, view.scale), Math.min(8, view.scale * factor))
  return { scale, x: anchor.x - (anchor.x - view.x) * scale / view.scale, y: anchor.y - (anchor.y - view.y) * scale / view.scale }
}
