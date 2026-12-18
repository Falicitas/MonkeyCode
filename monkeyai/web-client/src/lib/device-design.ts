import type { DeviceChannel } from "./device-connection"
import { designId } from "./device-experts.ts"
import { isRecord } from "./device-models.ts"
import type { DesignPreferences, DesignResource } from "./design-resources"

const invoke = "_monkeyai/capabilities/invoke"
const writeServer = "monkeyai-design-write"

export const designTypes = {
  poster: "image", logo: "image", image: "image", prototype: "prototype", pptx: "slide_deck", video: "video",
} as const
export type DesignCategory = keyof typeof designTypes
export function isDesignCategory(value: unknown): value is DesignCategory {
  return typeof value === "string" && Object.hasOwn(designTypes, value)
}

export function designTask(category?: DesignCategory, preferences?: DesignPreferences, template?: DesignResource<"template">) {
  return {
    ...(category && { designType: designTypes[category], designTypeSource: "user", initialArtifactType: category }),
    templateRef: category && template ? template.ref : null,
    designSystemRef: preferences?.["design-system"]?.ref ?? null,
    styleRef: preferences?.style?.ref ?? null, mediaModelId: null,
  }
}

export type DesignMode = "full" | "images" | false
export function supportsCategory(mode: DesignMode, category?: DesignCategory) {
  return !!mode && (!category || mode === "full" || designTypes[category] === "image")
}

function designMode(design: unknown): DesignMode {
  if (!isRecord(design) || !Array.isArray(design.servers) ||
    !design.servers.includes(designId) || !design.servers.includes(writeServer)) return false
  // 引擎允许在首次创建会话时启动。
  if (design.state === "degraded" || (design.available === false && design.reason !== "engine_not_started")) return false
  // 旧设备不按工具声明能力；此时只有同时注册读写服务才支持设计。
  if (design.remoteTools !== undefined) {
    const tools = isRecord(design.remoteTools) && design.remoteTools[designId]
    if (!Array.isArray(tools) || !tools.includes("design_catalog")) return false
    if (tools.includes("canvas_create_image") && !tools.includes("canvas_create_video")) return "images"
  }
  return "full"
}

export function deviceDesign(ch: DeviceChannel, meta: unknown, canReadFiles: boolean) {
  if (!ch.canWrite || !ch.fileGrant || !canReadFiles || !isRecord(meta)) return
  const { capabilityWrites: writes, operations } = meta
  if (!isRecord(writes) || writes.version !== 2 || typeof writes.maxBytes !== "number" ||
    !Number.isSafeInteger(writes.maxBytes) || writes.maxBytes <= 0 || writes.maxBytes > 20 * 1024 * 1024 ||
    !isRecord(operations) || operations.version !== 1 || !Array.isArray(operations.methods) ||
    !operations.methods.every(m => typeof m === "string") || !operations.methods.includes(invoke)) return

  let status = isRecord(meta.capabilities) && meta.capabilities.design
  let active = designMode(status)
  let revision = -1
  const listeners = new Set<() => void>()
  function update(snapshot: unknown, initialRead = false) {
    if (ch.connectionSignal?.aborted || !isRecord(snapshot) || !Array.isArray(snapshot.capabilities) ||
      typeof snapshot.revision !== "number" || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0 ||
      snapshot.revision < revision || (initialRead && snapshot.revision === revision)) return
    revision = snapshot.revision
    status = snapshot.capabilities.find(c => isRecord(c) && c.id === "design")
    const next = designMode(status)
    if (active === next) return
    active = next
    for (const listener of listeners) listener()
  }
  // 握手和首个快照之间可能已有注册变化；同版本优先实时通知。
  void ch.request("_monkeyai/capabilities/list", {}, ch.connectionSignal).then(
    snapshot => update(snapshot, true),
    () => { /* 旧设备保留握手结果。 */ }
  )
  return {
    maxBytes: writes.maxBytes,
    mode: () => !ch.connectionSignal?.aborted && active,
    available: () => !!active && !ch.connectionSignal?.aborted,
    supports(name: string) {
      if (!active || !isRecord(status) || ch.connectionSignal?.aborted) return false
      if (status.remoteTools === undefined) return true
      const tools = isRecord(status.remoteTools) && status.remoteTools[designId]
      return Array.isArray(tools) && tools.includes(name)
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    update,
  }
}

export function requireDesign(ch: DeviceChannel, category?: DesignCategory) {
  if (!supportsCategory(ch.design?.mode() ?? false, category)) throw new Error("设计专家不可用。")
}
