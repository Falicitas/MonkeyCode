import type { ChatModel } from "./device-models"
import type { CanvasItem, CanvasSnapshot } from "./device-canvas"

export const videoModes = {
  text_to_video: "文生视频", reference_image_to_video: "参考素材", image_to_video: "首帧",
  last_frame_to_video: "尾帧", first_last_to_video: "首尾帧",
}
export const videoRoles = {
  first_frame: "首帧", last_frame: "尾帧", reference_image: "参考图", reference_video: "参考视频", reference_audio: "参考音频",
}
type Mode = keyof typeof videoModes
export type VideoRole = keyof typeof videoRoles
type Row = Record<string, unknown>
type Params = { aspect_ratio?: string; resolution?: string; duration_seconds?: number; generate_audio?: boolean; seed?: number }
type Reference = { role: VideoRole; source_path: string }
export type VideoRequest = { kind: "video"; nodeId: string; model: string; mode: Mode; prompt: string; parameters: Params; references: Reference[] }
export type VideoDraft = {
  model?: string; mode?: Mode; prompt?: string; params?: Params; seed?: string
  refs?: { id: string; role: VideoRole; source: string }[]
}
const row = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v)
const rows = (v: unknown) => Array.isArray(v) ? v.filter(row) : []
const strings = (v: unknown) => Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []
const modeNames = Object.keys(videoModes) as Mode[]
const frameRoles: Partial<Record<Mode, VideoRole[]>> = {
  image_to_video: ["first_frame"], last_frame_to_video: ["last_frame"], first_last_to_video: ["first_frame", "last_frame"],
}

export function videoConfig(value: unknown) {
  if (!row(value) || !Array.isArray(value.params)) return
  const modes = modeNames.filter(mode => strings(value.modes).includes(mode))
  if (!modes.length) return
  return {
    modes, params: rows(value.params), rules: rows(value.param_rules),
    defaults: row(value.defaults) ? value.defaults : {}, limits: row(value.limits) ? value.limits : {},
    references: rows(value.references), referenceModes: rows(value.reference_modes),
    required: Array.isArray(value.prompt_required_when) ? rows(value.prompt_required_when) : undefined,
    max: typeof value.prompt_max_characters === "number" && Number.isSafeInteger(value.prompt_max_characters) && value.prompt_max_characters > 0
      ? value.prompt_max_characters : 2000,
  }
}
export type VideoConfig = NonNullable<ReturnType<typeof videoConfig>>

export function existingVideoDraft(snapshot: CanvasSnapshot, id: string): VideoDraft {
  const node = snapshot.rawNodes?.get(id)
  const value = node?.parameters
  if (node?.type !== "video" || !row(value)) return {}
  return {
    model: typeof value.model === "string" ? value.model : undefined,
    params: {
      ...(typeof value.aspectRatio === "string" && { aspect_ratio: value.aspectRatio }),
      ...(typeof value.resolution === "string" && { resolution: value.resolution }),
      ...(typeof value.durationSeconds === "number" && { duration_seconds: value.durationSeconds }),
      ...(typeof value.generateAudio === "boolean" && { generate_audio: value.generateAudio }),
      ...(typeof value.seed === "number" && { seed: value.seed }),
    },
  }
}

function matches(condition: Row, mode: Mode, context: Row) {
  return (!condition.modes || strings(condition.modes).includes(mode)) &&
    (!condition.param_equals || (row(condition.param_equals) && Object.entries(condition.param_equals).every(([k, v]) => context[k] === v)))
}

// 基础参数、模式限制和所有命中的条件取交集，不把模型没声明的字段补进请求。
function allowed(config: VideoConfig, mode: Mode, context: Row, name: keyof Params, value: unknown) {
  const param = config.params.find(p => p.name === name)
  if (!param || (param.type === "integer" ? !Number.isSafeInteger(value) : typeof value !== param.type)) return false
  const limits = config.limits[mode]
  const limit = row(limits) && limits[name]
  const rules = config.rules.filter(rule => rule.name === name && row(rule.when) && matches(rule.when, mode, context))
  return [param, ...(row(limit) ? [limit] : []), ...rules].every(rule => {
    if (Array.isArray(rule.choices) && !rule.choices.includes(value)) return false
    if (typeof value !== "number") return true
    return !(typeof rule.min === "number" && value < rule.min || typeof rule.max === "number" && value > rule.max ||
      typeof rule.step === "number" && (rule.step <= 0 || value % rule.step !== 0))
  })
}

function slots(config: VideoConfig, mode: Mode) {
  const spec = config.referenceModes.find(item => item.mode === mode)
  const frames = frameRoles[mode] ?? []
  const required = [...new Set([...frames, ...strings(spec?.required_roles)])]
  const roles = mode === "text_to_video" ? [] : frames.length ? frames : spec
    ? [...new Set([...required, ...strings(spec.optional_roles)])] : ["reference_image"]
  const slots = roles.flatMap(role => {
    if (!Object.hasOwn(videoRoles, role)) return []
    const definition = config.references.find(ref => ref.role === role)
    const maximum = definition?.max_count
    if (typeof maximum !== "number" || !Number.isInteger(maximum) || maximum < 1) return []
    return [{ role: role as VideoRole, limit: frames.length ? 1 : Math.min(30, maximum), required: required.includes(role) }]
  })
  return { slots, valid: required.every(role => slots.some(s => s.role === role)) }
}

export function videoSettings(model: ChatModel, draft: VideoDraft) {
  const config = model.videoConfig
  if (!config || !model.ready || model.kind !== "video" || !model.id) return
  const mode = draft.mode && config.modes.includes(draft.mode) ? draft.mode : config.modes[0]
  const defaults = config.defaults[mode]
  const requested = draft.params ?? {}
  const context: Row = { ...(row(defaults) ? defaults : {}), ...requested }
  const params: Params = {}
  const supported = (name: keyof Params) => config.params.some(p => p.name === name)
  const choose = (name: "aspect_ratio" | "resolution") => {
    const values = strings(config.params.find(p => p.name === name)?.choices).filter(v => allowed(config, mode, context, name, v))
    const preferred = [requested[name], row(defaults) ? defaults[name] : undefined, values[0]].find(v => typeof v === "string" && values.includes(v))
    if (typeof preferred === "string") context[name] = params[name] = preferred
    return values
  }
  const resolutions = choose("resolution"), ratios = choose("aspect_ratio")
  const audio = [false, true].filter(v => allowed(config, mode, context, "generate_audio", v))
  if (audio.length) context.generate_audio = params.generate_audio = audio.includes(context.generate_audio === true) ? context.generate_audio === true : audio[0]
  const durations = Array.from({ length: 30 }, (_, i) => i + 1).filter(v => allowed(config, mode, context, "duration_seconds", v))
  if (durations.length) {
    const preferred = typeof context.duration_seconds === "number" ? context.duration_seconds : durations[0]
    params.duration_seconds = durations.reduce((a, b) => Math.abs(a - preferred) <= Math.abs(b - preferred) ? a : b)
  }
  const seed = supported("seed") ? draft.seed ?? (typeof context.seed === "number" ? String(context.seed) : "") : undefined
  if (seed?.trim()) params.seed = Number(seed)
  const references = slots(config, mode)
  const required = config.required?.some(condition => matches(condition, mode, params)) ?? true
  const valid = references.valid && config.params.every(p => {
    const key = p.name as keyof Params
    return (key === "seed" && params.seed === undefined) || (Object.hasOwn(params, key) && allowed(config, mode, params, key, params[key]))
  })
  return { mode, modes: config.modes, params, valid, required, max: config.max, ratios, resolutions, durations, audio, seed, slots: references.slots }
}

export function canGenerateVideo(snapshot: CanvasSnapshot, node: CanvasItem) {
  const clips = snapshot.rawNodes?.get(node.id)?.clips
  return node.type === "video" && !node.busy && !node.locked && !(Array.isArray(clips) && clips.length)
}

export function videoSource(item: CanvasItem, role: VideoRole, target: string) {
  const type = role === "reference_audio" ? "audio" : role === "reference_video" ? "video" : "image"
  return item.type === type && item.id !== target && !item.empty && !item.busy ? item.source : undefined
}

export function videoRequest(snapshot: CanvasSnapshot, node: CanvasItem, model: ChatModel, draft: VideoDraft): VideoRequest | undefined {
  const settings = videoSettings(model, draft), prompt = draft.prompt?.trim() ?? ""
  if (!snapshot.items.includes(node) || !canGenerateVideo(snapshot, node) || !settings?.valid ||
    (draft.model && draft.model !== model.id && draft.model !== model.upstream) || (draft.mode && draft.mode !== settings.mode) ||
    (!prompt && settings.required) || prompt.length > settings.max) return
  const references: Reference[] = []
  const chosen = draft.refs ?? []
  if (chosen.length > 30 || (settings.mode === "reference_image_to_video" && !chosen.length)) return
  for (const slot of settings.slots) {
    const assets = chosen.filter(ref => ref.role === slot.role)
    if ((slot.required && !assets.length) || assets.length > slot.limit || new Set(assets.map(a => a.id)).size !== assets.length) return
    for (const asset of assets) {
      const item = snapshot.items.find(candidate => candidate.id === asset.id)
      const path = item && videoSource(item, slot.role, node.id)
      if (!path || path !== asset.source) return
      references.push({ role: slot.role, source_path: path })
    }
  }
  if (references.length !== chosen.length) return
  return { kind: "video", nodeId: node.id, model: model.id, mode: settings.mode, prompt, parameters: settings.params, references }
}
