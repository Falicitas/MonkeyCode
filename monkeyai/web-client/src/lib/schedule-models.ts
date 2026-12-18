import { catalogModel, isRecord, thinkingEfforts, type ChatModel, type Selection } from "./device-models.ts"
import type { SchedulePlan } from "./device-schedules.ts"
import { pinnedSchedule } from "./schedule-draft.ts"

export type ScheduleModels = {
  models: ChatModel[]
  defaults?: Selection
  defaultDepths?: Map<string, string>
}

// 设备偏好只用来解释“默认”，绝不写进计划。旧目录没有推荐档位时沿用引擎原生档位。
export function defaultDepth(native: string[], level: string | undefined, saved: unknown) {
  const enabled = isRecord(saved) ? saved.enabled : undefined
  if (isRecord(saved) && enabled === true && typeof saved.effort === "string" && thinkingEfforts.has(saved.effort)) return saved.effort
  if (enabled === false && native.includes("off")) return "off"
  if (level === "none") {
    if (enabled === true) return "on"
    if (native.includes("off")) return "off"
  } else if (level) return level
  const fallback = level === "none" || enabled === false ? "low" : "medium"
  return native.includes(fallback) ? fallback : native.find(v => v !== "off") || "on"
}

export function readScheduleModels(view: unknown, user: string): ScheduleModels {
  const catalog = isRecord(view) && view.models
  if (!isRecord(catalog) || !Array.isArray(catalog.all)) throw new Error("设备模型目录不可用")
  const id = (value: unknown) => typeof value === "string" && value ? value : undefined
  const defaults = {
    model: id(catalog.default_model_id),
    mediaModels: { image: id(catalog.default_image_model_id), video: id(catalog.default_video_model_id) },
  }
  const defaultDepths = new Map<string, string>()
  let host: string | undefined
  if (isRecord(catalog.status) && typeof catalog.status.gatewayBaseUrl === "string") {
    try { host = new URL(catalog.status.gatewayBaseUrl).hostname.toLowerCase() } catch { /* 仅按型号匹配。 */ }
  }
  const models: ChatModel[] = []
  const ids = new Set<string>()
  for (const item of catalog.all) {
    if (!isRecord(item) || typeof item.id !== "string" || !item.id.trim() || ids.has(item.id)) throw new Error("invalid_model_id")
    ids.add(item.id)
    const [model] = catalogModel(item, user, host, "schedule")
    if (!model) continue
    if (model.kind === "text") {
      const saved = isRecord(catalog.thinking) && Object.hasOwn(catalog.thinking, model.id) ? catalog.thinking[model.id] : undefined
      const level = item.supports_reasoning === false ? "none" : model.recommended?.level
      defaultDepths.set(model.id, defaultDepth(model.levels, level, saved))
    }
    models.push(model)
  }
  return { models, defaults, defaultDepths }
}

export function validScheduleEffort(plan: SchedulePlan) {
  return pinnedSchedule(plan) || plan.effort === "default" || thinkingEfforts.has(plan.effort)
}

export function scheduleModelView(plan: SchedulePlan, catalog: ScheduleModels, media: boolean) {
  const { defaults, defaultDepths } = catalog
  const models = media ? catalog.models : catalog.models.filter(model => model.kind === "text")
  const value: Selection = { model: plan.model || defaults?.model }
  // 生成时可以回退到首个可用模型，但保存会校验每个明确指定的编号。
  // 不能给替代项打勾，也不能用账号公开目录推断设备默认值或判定旧模型失效。
  function mediaValue(kind: "image" | "video") {
    const explicit = plan.mediaModels?.[kind]
    if (explicit || !defaults) return explicit || undefined
    const available = models.filter(m => m.kind === kind && m.ready)
    return (available.find(m => m.id === defaults.mediaModels?.[kind]) ?? available[0])?.id
  }
  if (media) value.mediaModels = { image: mediaValue("image"), video: mediaValue("video") }
  const kinds = (["text", "image", "video"] as const).filter(kind => kind === "text" ||
    (media && (plan.mediaModels?.[kind] || models.some(m => m.kind === kind && m.ready))))
  const unavailable = defaults && !pinnedSchedule(plan) ? kinds.filter(kind => {
    const id = kind === "text" ? plan.model : plan.mediaModels?.[kind]
    return !!id && !models.some(m => m.kind === kind && m.id === id && m.ready)
  }) : []
  const current = models.find(m => m.kind === "text" && m.id === value.model)
  const recommended = current?.recommended?.levels ?? current?.levels ?? []
  const levels = ["default", ...recommended.filter(level => thinkingEfforts.has(level))]
  // 旧任务的合法选择可继续用，不能因目录更新或切换模型重置，也不能变成其他任务的新选项。
  if (thinkingEfforts.has(plan.effort) && !levels.includes(plan.effort)) levels.push(plan.effort)
  return { models, value, levels, defaultLevel: current && defaultDepths?.get(current.id), kinds, unavailable }
}

// 缺少媒体能力时保存会在本地被拒绝。只有独立任务可以主动移除，不能改写原聊天的配置。
export function scheduleModelRepair(plan: SchedulePlan, initial: SchedulePlan, media: boolean, error: string) {
  const pinned = pinnedSchedule(plan)
  if (!media && (pinned ? initial : plan).mediaModels) {
    return { reason: "mediaUnsupported", action: pinned ? undefined : "removeMedia" } as const
  }
  if (pinned || (error !== "invalidModel" && error !== "invalidEffort")) return
  return { reason: error, action: error === "invalidEffort" && plan.effort !== "default" ? "resetEffort" : "select" } as const
}

export function scheduleModelChange(plan: SchedulePlan, selection: Selection): Partial<SchedulePlan> {
  if (pinnedSchedule(plan)) return {}
  if (selection.model !== undefined) return { model: selection.model }
  if (!selection.mediaModels) return {}
  const mediaModels = { ...plan.mediaModels, ...selection.mediaModels }
  if (!mediaModels.image) delete mediaModels.image
  if (!mediaModels.video) delete mediaModels.video
  return { mediaModels: mediaModels.image || mediaModels.video ? mediaModels : undefined }
}
