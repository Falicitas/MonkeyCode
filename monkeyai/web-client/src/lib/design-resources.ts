import type { DeviceChannel } from "./device-connection"
import type { DesignCategory } from "./device-design"
import { isRecord } from "./device-models.ts"

export const contexts = { deck: "演示文稿", document: "文档", image: "图像", prototype: "网页原型", video: "视频" }
export type StyleContext = keyof typeof contexts
export type ResourceKind = "style" | "design-system"
export type DesignResource<K extends ResourceKind | "template" = ResourceKind> = {
  ref: { kind: K; id: string; version: string; digest: string; publisherId?: string }
  name: string
  colors?: string[]
  context?: StyleContext
}
export type DesignOption = DesignResource & { description: string; previewUrl?: string; search: string }
export type DesignPreferences = Partial<Record<ResourceKind, DesignResource>>

export function styleContext(category?: DesignCategory): StyleContext | undefined {
  if (!category) return
  if (category === "pptx") return "deck"
  return category === "prototype" || category === "video" ? category : "image"
}

// 仅白名单字段可进入草稿；预览地址、临时令牌和详情内容不持久化。
export function designResource<K extends ResourceKind | "template">(value: unknown, kind: K): DesignResource<K> | undefined {
  if (!isRecord(value) || !isRecord(value.ref) || typeof value.name !== "string" || !value.name) return
  const { id, version, digest, publisherId } = value.ref
  if (value.ref.kind !== kind || typeof id !== "string" || !id || typeof version !== "string" || !version ||
    typeof digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(digest)) return
  const context = typeof value.context === "string" && Object.hasOwn(contexts, value.context)
    ? value.context as StyleContext : undefined
  const colors = Array.isArray(value.colors) ? value.colors.filter(c => typeof c === "string" && /^#(?:[a-f0-9]{3}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(c)).slice(0, 6) : []
  return {
    ref: { kind, id, version, digest, ...(typeof publisherId === "string" && publisherId && { publisherId }) },
    name: value.name, ...(context && { context }), ...(colors.length && { colors }),
  }
}

export function cleanPreferences(raw: unknown): DesignPreferences | undefined {
  if (!isRecord(raw)) return
  const style = designResource(raw.style, "style"), system = designResource(raw["design-system"], "design-system")
  if (style || system) return { style, "design-system": system }
}

export function zh(value: unknown) {
  if (!isRecord(value)) return ""
  const text = value["zh-CN"] ?? value.zh
  return typeof text === "string" ? text : ""
}

export async function loadDesignOptions(read: NonNullable<DeviceChannel["readDesign"]>, kind: ResourceKind, signal: AbortSignal, scope?: StyleContext) {
  const groups: (StyleContext | undefined)[] = kind !== "style" ? [undefined] : scope ? [scope] : Object.keys(contexts) as StyleContext[]
  const results = await Promise.allSettled(groups.map(async context => {
    const result = await read("design_catalog", context ? { resource: kind, designType: scope === "deck" ? "slide_deck" : "prototype", context } : { resource: kind }, signal)
    const entries = kind === "style" ? result.styles : result.designSystems
    if (!Array.isArray(entries) || (result.error && !entries.length)) throw new Error("设计目录不可用")
    const options: DesignOption[] = []
    for (const item of entries) {
      if (!isRecord(item)) continue
      const name = zh(item.localizedTitle) || zh(item.localizedLabel) || item.name
      const option = designResource({ ...item, name, context: item.context ?? context }, kind)
      if (!option) continue
      const description = zh(item.localizedDescription) || (option.context ? contexts[option.context] : "") ||
        (typeof item.category === "string" ? item.category : "") || (typeof item.description === "string" ? item.description : "")
      const variants = [item.localizedTitle, item.localizedLabel, item.localizedDescription].flatMap(v => isRecord(v) ? Object.values(v) : [])
      const search = [name, item.name, item.description, item.category, option.ref.id, description, ...variants]
        .filter(v => typeof v === "string").join(" ").normalize("NFKC").toLowerCase()
      options.push({ ...option, description, search, previewUrl: typeof item.previewUrl === "string" ? item.previewUrl : undefined })
    }
    return options
  }))
  signal.throwIfAborted()
  const items = new Map<string, DesignOption>()
  for (const result of results) if (result.status === "fulfilled") {
    for (const option of result.value) if (!items.has(option.ref.id)) items.set(option.ref.id, option)
  }
  return { items: [...items.values()], failed: results.some(r => r.status === "rejected") }
}

// 只缓存弹窗的完整目录，按设备连接隔离；不影响会话偏好和风格问答的实时读取。
type PickerOptions = Awaited<ReturnType<typeof loadDesignOptions>>
type PickerRead = NonNullable<DeviceChannel["readDesign"]>
const pickerCache = new WeakMap<PickerRead, Partial<Record<ResourceKind, { options: PickerOptions; expires: number }>>>()

export function cachedPickerOptions(read: PickerRead, kind: ResourceKind) {
  return pickerCache.get(read)?.[kind]?.options
}

export async function loadPickerOptions(read: PickerRead, kind: ResourceKind, signal: AbortSignal) {
  signal.throwIfAborted()
  const cached = pickerCache.get(read)?.[kind]
  if (cached && cached.expires > Date.now()) return cached.options
  const options = await loadDesignOptions(read, kind, signal)
  signal.throwIfAborted()
  if (!options.failed) {
    const entries = pickerCache.get(read) ?? {}
    entries[kind] = { options, expires: Date.now() + 60_000 }
    pickerCache.set(read, entries)
  }
  return options
}
