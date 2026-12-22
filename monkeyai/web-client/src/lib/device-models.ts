import catalog from "./device-engine-models.json" with { type: "json" }
import type { DeviceChannel } from "./device-connection"
import { imageConfig, type ImageConfig } from "./canvas-image.ts"
import { videoConfig, type VideoConfig } from "./canvas-video.ts"

export type Thinking = { enabled: boolean; effort?: string }
export type Selection = {
  model?: string
  thinking?: Thinking
  mediaModels?: { image?: string; video?: string }
}
export type ModelState = Selection & {
  revision: number
  context?: { used: number; size: number }
}
export type ChatModel = {
  kind: "text" | "image" | "video"
  imageConfig?: ImageConfig
  videoConfig?: VideoConfig
  upstream: string
  owner: string
  rate?: number
  window: number
  ready: boolean
  id: string
  name: string
  group: string
  levels: string[]
  usesScheduleFallback?: boolean
  recommended?: { levels: string[]; level: string }
}
export type NewModelDraft = Pick<Selection, "model" | "mediaModels"> & {
  depths?: Record<string, Thinking>
}

export function thinkingLevel(thinking: Thinking) {
  return thinking.enabled ? (thinking.effort ?? "on") : "off"
}

export function thinkingFromLevel(level: string): Thinking {
  if (level === "off") return { enabled: false }
  if (level === "on") return { enabled: true }
  return { enabled: true, effort: level }
}

// 目录也供定时任务使用，保留原生能力，只在对话中应用服务端配置。
export function chatLevels(model: ChatModel) {
  if (!model.recommended) return model.usesScheduleFallback ? [...model.levels, "max"] : model.levels
  return model.levels.includes("off") ? ["off", ...model.recommended.levels] : model.recommended.levels
}

export function newModelSelection(
  models: ChatModel[],
  draft: NewModelDraft
): Selection {
  const available = models.filter((m) => m.ready && m.kind === "text")
  // 远程目录不提供账号或专家的默认模型；未指定时沿用客户端的目录顺序回退。
  const chat = available.find((m) => m.id === draft.model) ?? available[0]
  const selection: Selection = {}
  if (chat) {
    selection.model = chat.id
    const levels = chatLevels(chat)
    const preference =
      draft.depths && Object.hasOwn(draft.depths, chat.id)
        ? draft.depths[chat.id]
        : undefined
    const preferred = preference && thinkingLevel(preference)
    const configured = chat.recommended?.level === "none" ? "off" : chat.recommended?.level
    const fallback = preferred === "off" ? "low" : "medium"
    const level =
      [preferred, configured, fallback].find((l) => l && levels.includes(l)) ??
      levels.find((l) => l !== "off") ??
      levels[0]
    if (level) selection.thinking = thinkingFromLevel(level)
  }
  for (const kind of ["image", "video"] as const) {
    const id = draft.mediaModels?.[kind]
    if (id && models.some((m) => m.kind === kind && m.ready && m.id === id))
      (selection.mediaModels ??= {})[kind] = id
  }
  return selection
}

const protocols: Record<string, string> = {
  anthropic: "anthropic",
  openai_responses: "openai-responses",
  openai_chat_completions: "openai-chat",
}
type Capability = {
  context_window?: number
  supports_images?: boolean
  max_output?: number
  thinking_control?: string
  thinking_efforts?: string[]
  protocols?: Record<string, Capability>
}
const entries: Record<string, Capability> = catalog.models
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v)

export const thinkingEfforts: ReadonlySet<string> = new Set(["minimal", "low", "medium", "high", "xhigh", "max"])

// 推荐档位和原生档位分开；目录撤下某个选项不代表旧计划必须改档。
function recommended(value: unknown) {
  if (!isRecord(value)) return
  const { supported_efforts: levels, default_effort: level } = value
  if (!Array.isArray(levels) || !levels.every(v => thinkingEfforts.has(v)) || new Set(levels).size !== levels.length ||
      typeof level !== "string" || (level !== "none" && !levels.includes(level))) return
  return { levels, level }
}

export function modelState(s: Record<string, unknown>): ModelState {
  const revision = s.configurationRevision ?? 0
  if (
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  )
    throw new Error("会话配置版本无效。")
  const t = s.thinking
  return {
    revision,
    mediaModels: {
      image:
        typeof s.mediaImageModelId === "string"
          ? s.mediaImageModelId
          : undefined,
      video:
        typeof s.mediaVideoModelId === "string"
          ? s.mediaVideoModelId
          : undefined,
    },
    context:
      isRecord(s.context) &&
      typeof s.context.used === "number" &&
      s.context.used > 0
        ? { used: s.context.used, size: Number(s.context.window) || 0 }
        : undefined,
    model: typeof s.model === "string" ? s.model : undefined,
    thinking:
      isRecord(t) && typeof t.enabled === "boolean"
        ? {
            enabled: t.enabled,
            effort: typeof t.effort === "string" ? t.effort : undefined,
          }
        : undefined,
  }
}
// 选择器和设备模型管理共用客户端的资源归属规则，不能把本机或分享模型标成团队计费项。
export function modelCategory(item: Record<string, unknown>, user: string): "team" | "mine" | "shared" {
  if (item.origin === "local") return "mine"
  if (item.origin === "builtin" || item.ownership_type === "system") return "team"
  if (item.ownership_type === "user") return user && isRecord(item.user) && item.user.id === user ? "mine" : "shared"
  return item.scope === "mine" || item.scope === "shared" ? item.scope : "team"
}

export function catalogModel(
  item: unknown,
  user: string,
  gatewayHost?: string,
  purpose: "chat" | "schedule" = "chat"
): ChatModel[] {
  if (!isRecord(item) || typeof item.id !== "string" || !item.id.trim()) return []
  const kind = item.kind === "" || item.kind == null ? "text" : item.kind
  if (
    (kind !== "text" && kind !== "image" && kind !== "video") ||
    (kind === "text" &&
      (typeof item.protocol !== "string" ||
        !Object.hasOwn(protocols, item.protocol) ||
        (purpose === "chat" && Number(item.context_window_tokens) <= 0)))
  )
    return []
  const category = modelCategory(item, user)
  const model = String(item.model ?? item.id),
    suffix = "@" + item.id,
    upstream = model.endsWith(suffix) ? model.slice(0, -suffix.length) : model
  let entry = Object.hasOwn(entries, upstream) ? entries[upstream] : undefined
  if (!entry) {
    const key = Object.keys(entries)
      .filter((k) => k.startsWith("model:"))
      .sort((a, b) => b.length - a.length)
      .find((k) =>
        new RegExp(
          "^" +
            k
              .slice(6)
              .split("*")
              .map((s) =>
                Array.from(s, (c) =>
                  c === "?"
                    ? "."
                    : String.fromCharCode(92) +
                      "u" +
                      c.charCodeAt(0).toString(16).padStart(4, "0")
                ).join("")
              )
              .join(".*") +
            "$",
          "i"
        ).test(upstream)
      )
    if (key) entry = entries[key]
    else if (gatewayHost) entry = entries["host:" + gatewayHost]
  }
  const cap = {
      ...entry,
      ...entry?.protocols?.[protocols[String(item.protocol)]],
    },
    efforts = cap.thinking_efforts ?? [
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      ...(purpose === "chat" ? ["max"] : []),
    ]
  const levels = [
    ...(["effort", "always"].includes(cap.thinking_control ?? "")
      ? []
      : ["off"]),
    ...(efforts.length ? efforts : ["on"]),
  ]
  return [
    {
      id: item.id,
      kind,
      ...(item.kind === "image" && { imageConfig: imageConfig(item.image_config) }),
      ...(item.kind === "video" && { videoConfig: videoConfig(item.video_config) }),
      upstream,
      ready: item.ready === undefined || item.ready === true,
      owner: isRecord(item.user)
        ? String(item.user.name || item.user.email || "")
        : "",
      rate: category === "team" && typeof item.credit_multiplier === "number" &&
        Number.isFinite(item.credit_multiplier) && item.credit_multiplier >= 0 ? item.credit_multiplier : undefined,
      window: Number(item.context_window_tokens) || 0,
      name: String(item.display_name || item.id),
      group: category === "team" ? "系统模型" : category === "mine" ? "我的模型" : "分享给我",
      levels,
      ...(purpose === "schedule" && !cap.thinking_efforts && { usesScheduleFallback: true }),
      recommended: item.supports_reasoning === false ? undefined : recommended(item.reasoning),
    },
  ]
}
export async function switchSetting(
  ch: DeviceChannel,
  id: string,
  state: ModelState,
  change: Selection
) {
  if (!ch.canWrite) throw new Error("需要会话控制权限。")
  const media = change.mediaModels
  const result = await ch.request(
    media
      ? "_monkeyai/session/media-models/set"
      : change.model
        ? "_monkeyai/session/model/set"
        : "_monkeyai/session/thinking/set",
    {
      sessionId: id,
      ...(media ?? change),
      _meta: {
        expectedRevision: state.revision,
        operationId: crypto.randomUUID(),
      },
    }
  )
  if (
    !isRecord(result) ||
    !isRecord(result._meta) ||
    typeof result._meta.configurationRevision !== "number" ||
    !Number.isSafeInteger(result._meta.configurationRevision) ||
    result._meta.configurationRevision < state.revision
  )
    throw new Error("设备未确认配置，请重新读取。")
  if (media) {
    if (
      typeof result.mediaImageModelId !== "string" ||
      typeof result.mediaVideoModelId !== "string" ||
      (media.image !== undefined && result.mediaImageModelId !== media.image) ||
      (media.video !== undefined && result.mediaVideoModelId !== media.video)
    )
      throw new Error("设备未确认媒体模型，请重新读取。")
    return {
      ...state,
      revision: result._meta.configurationRevision,
      mediaModels: {
        image: result.mediaImageModelId,
        video: result.mediaVideoModelId,
      },
    }
  }
  if (
    (change.model && result.model !== change.model) ||
    !("thinking" in result)
  )
    throw new Error("设备未确认配置，请重新读取。")
  const next = modelState({
    model: result.model ?? state.model,
    thinking: result.thinking,
    configurationRevision: result._meta.configurationRevision,
  })
  return {
    ...state,
    model: next.model,
    thinking: next.thinking,
    revision: next.revision,
  }
}
