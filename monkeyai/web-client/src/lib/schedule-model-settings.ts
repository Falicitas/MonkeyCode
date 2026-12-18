import { isRecord, modelCategory, thinkingEfforts, thinkingFromLevel, thinkingLevel } from "./device-models.ts"
import { defaultDepth, readScheduleModels } from "./schedule-models.ts"
import type { ModelSummary } from "./device-config-cache.ts"

export const modelCategories = ["team", "mine", "shared"] as const
export type ModelCategory = typeof modelCategories[number]
const protocols = new Map([
  ["anthropic", "Anthropic"], ["openai_chat_completions", "OpenAI Chat"], ["openai_responses", "OpenAI Responses"],
  ["image_generation", "Image"], ["video_generation", "Video"],
])

function preference(thinking: unknown, id: string) {
  // 完整偏好表中的缺项才表示跟随推荐值，缺失整张表时不能确认清空操作。
  if (!isRecord(thinking)) return
  if (!Object.hasOwn(thinking, id)) return "default"
  const value = thinking[id]
  if (!isRecord(value) || typeof value.enabled !== "boolean") return
  const effort = value.effort
  if (effort !== undefined && (typeof effort !== "string" || !value.enabled || !thinkingEfforts.has(effort))) return
  return thinkingLevel({ enabled: value.enabled, effort })
}

const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined
const name = (s: unknown) => typeof s === "string" ? s.trim() : ""

// 设置目录也要保留未知用途、未就绪和当前任务无法使用的模型；不向界面转交整个设备配置。
export function readModelDirectory(view: unknown, user: string) {
  if (!isRecord(view) || !isRecord(view.models) || !Array.isArray(view.models.all)) throw new Error("invalid_models")
  const revision = view.viewRevision === undefined ? 0 : count(view.viewRevision)
  if (revision === undefined) throw new Error("invalid_model_revision")
  const catalog = readScheduleModels(view, user)
  const { models, defaults } = catalog
  const known = new Map(models.map(model => [model.id, model]))
  const { status, thinking } = view.models
  const rows = view.models.all.map((item: unknown) => {
    if (!isRecord(item) || typeof item.id !== "string") throw new Error("invalid_model_id")
    const id = item.id
    const model = known.get(id)
    const chat = model?.kind === "text" ? model : undefined
    const protocol = name(item.protocol)
    const group = modelCategory(item, user)
    const upstream = name(item.model)
    const native = chat?.levels ?? []
    const choices = chat?.recommended
      ? [...(native.includes("off") ? ["off"] : []), ...chat.recommended.levels] : native
    return {
      id, group, title: name(item.display_name) || id, chat: !!chat, ready: item.ready === true,
      protocol: protocols.get(protocol) ?? protocol, kind: name(item.kind) || "text",
      upstream: upstream.endsWith("@" + id) ? upstream.slice(0, -id.length - 1) : upstream,
      creator: isRecord(item.user) ? name(item.user.name) || name(item.user.email) : "",
      users: Array.isArray(item.shared_users) ? item.shared_users.length : 0,
      groups: Array.isArray(item.shared_groups) ? item.shared_groups.length : 0,
      rate: group === "team" && typeof item.credit_multiplier === "number" && Number.isFinite(item.credit_multiplier) && item.credit_multiplier >= 0 ? item.credit_multiplier : undefined,
      context: count(item.context_window_tokens), output: count(item.max_output_tokens),
      vision: typeof item.supports_vision === "boolean" ? item.supports_vision : undefined,
      choices, recommended: chat?.recommended, depth: chat && preference(thinking, id),
      scheduleModel: model, nativeDefault: item.supports_reasoning === false ? "none" : chat?.recommended?.level,
    }
  })
  const failed = isRecord(status) && !!status.error
  const loading = isRecord(status) && !failed && !rows.length && !status.fetchedAt && (status.state === "idle" || status.state === "syncing")
  return { revision, rows, current: defaults?.model, failed, loading, catalog }
}

export type ModelDirectory = ReturnType<typeof readModelDirectory>
export type ModelEntry = ModelDirectory["rows"][number]

// defaults 只包含当前模型的思考偏好，没有全量配置的 viewRevision。
export function compactModelDirectory(rows: ModelEntry[], view: unknown): ModelDirectory {
  if (!isRecord(view) || view.sessionId || view.status !== "ready") throw new Error("invalid_model_defaults")
  const model = isRecord(view.model) ? view.model : undefined
  const current = name(model?.id) || undefined
  if (view.model != null && !current) throw new Error("invalid_model_defaults")
  const ready = view.modelsReady === undefined ? !!current : view.modelsReady === true
  const thinking = !model || !Object.hasOwn(model, "thinking") ? undefined
    : current && model.thinking != null ? { [current]: model.thinking } : {}
  const media = isRecord(view.mediaModels) ? view.mediaModels : {}
  const mediaId = (item: unknown) => isRecord(item) ? name(item.id) || undefined : undefined
  const defaults = { model: current, mediaModels: { image: mediaId(media.image), video: mediaId(media.video) } }
  // 局部视图没有其他模型的已存偏好，不用推荐值冒充设备设置。
  const defaultDepths = new Map<string, string>()
  const models = rows.flatMap(({ scheduleModel: item, nativeDefault }) => {
    if (!item) return []
    if (item.kind === "text" && item.id === current && thinking)
      defaultDepths.set(item.id, defaultDepth(item.levels, nativeDefault, model?.thinking))
    return [{ ...item, ready }]
  })
  return {
    current, revision: 0, failed: false, loading: false,
    catalog: { models, defaults, defaultDepths },
    rows: rows.map(row => ({ ...row, ready, depth: row.chat && row.id === current ? preference(thinking, row.id) : undefined })),
  }
}

const modelOrder = new Intl.Collator("zh-CN-u-co-pinyin", { numeric: true, sensitivity: "base" })
const normalize = (value: string) => value.normalize("NFKC").trim().toLocaleLowerCase()

// 首屏摘要不包含设备默认项、可用性和思考偏好，不能用于写入。
export function modelPreviewRows(models: ModelSummary[]) {
  return models.map(({ id, name, group, kind }) => ({
    id, title: name, kind,
    group: (group === "我的模型" ? "mine" : group === "分享给我" ? "shared" : "team") as ModelCategory,
  }))
}

type DirectoryRow = ModelEntry | ReturnType<typeof modelPreviewRows>[number]
export function filterModelDirectory<T extends DirectoryRow>(rows: T[], query: string) {
  const needle = normalize(query), terms = needle.split(/\s+/u)
  const result: Record<ModelCategory, T[]> = { team: [], mine: [], shared: [] }
  const ranks = new Map<string, number>()
  for (const row of rows) {
    const title = normalize(row.title)
    const text = normalize("upstream" in row ? [row.upstream, row.protocol, row.creator, row.id].join(" ") : row.id)
    if (!terms.every(term => title.includes(term) || text.includes(term))) continue
    ranks.set(row.id, !needle || title === needle ? 0 : title.startsWith(needle) ? 1 : title.includes(needle) ? 2 : 3)
    result[row.group].push(row)
  }
  for (const group of modelCategories) result[group].sort((a, b) => ranks.get(a.id)! - ranks.get(b.id)! ||
    modelOrder.compare(a.title, b.title) || a.id.localeCompare(b.id))
  return result
}

type Update = { id: string; depth?: string }
function allowed(directory: ModelDirectory, { id, depth }: Update) {
  const row = directory.rows.find(item => item.id === id)
  if (!row?.chat || !row.ready) return
  if (depth === undefined) return directory.current !== id ? row : undefined
  if (directory.current === id && row.depth && row.depth !== depth && row.choices.length &&
      (depth === "default" || row.choices.includes(depth))) return row
}

// 只向当前设备发送明确的默认项操作。目录版本是读视图序号，不是写入的 CAS 版本。
export function scheduleModelSettings(user: string, connection: AbortSignal,
  config: (sync: boolean, signal: AbortSignal, fresh: boolean) => Promise<unknown>,
  request: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  browse?: (sync: boolean, signal: AbortSignal, fresh: boolean) => Promise<ModelDirectory>,
) {
  const issued = new WeakSet<ModelDirectory>()
  const listeners = new Set<() => void>()
  let writing = false, minimum = 0
  const changed = () => { if (!connection.aborted) for (const fn of listeners) fn() }
  async function read(signal: AbortSignal, sync: boolean, fresh: boolean) {
    connection.throwIfAborted()
    signal.throwIfAborted()
    const view = await config(sync, signal, fresh)
    connection.throwIfAborted()
    signal.throwIfAborted()
    if (!isRecord(view) || (count(view.viewRevision) ?? 0) < minimum) throw new Error("stale_model_directory")
    return view
  }
  async function load(signal: AbortSignal, sync = false, fresh = false) {
    if (browse) {
      connection.throwIfAborted()
      signal.throwIfAborted()
      const result = await browse(sync, signal, fresh)
      connection.throwIfAborted()
      signal.throwIfAborted()
      issued.add(result)
      if (sync) changed()
      return result
    }
    const view = await read(signal, sync, fresh)
    const result = readModelDirectory(view, user)
    if (result.revision < minimum) throw new Error("stale_model_directory")
    minimum = result.revision
    issued.add(result)
    if (sync) changed()
    return result
  }
  async function change(base: ModelDirectory, edit: Update, signal: AbortSignal) {
    const old = allowed(base, edit)
    if (!old || !issued.has(base) || writing) throw new Error("invalid_model_choice")
    const { id, depth } = edit
    writing = true
    try {
      const before = await load(signal, false, true)
      const row = allowed(before, edit)
      if (!row || base.current !== before.current || old.protocol !== row.protocol || old.upstream !== row.upstream ||
          old.title !== row.title || (depth !== undefined && old.depth !== row.depth) || old.group !== row.group) {
        changed()
        return { data: before, status: "changed" } as const
      }
      connection.throwIfAborted()
      signal.throwIfAborted()
      let rejected = false, defaultAcknowledged = false
      try {
        if (depth !== undefined) {
          await request("_monkeyai/preferences/model-thinking/set", { model: id, thinking: depth === "default" ? null : thinkingFromLevel(depth) })
        } else {
          const reply = await request("_monkeyai/config/models/default", { id })
          const ref = isRecord(reply) && isRecord(reply._meta) && reply._meta.configRead
          const revision = count(isRecord(ref) ? ref.viewRevision : isRecord(reply) ? reply.viewRevision : undefined)
          defaultAcknowledged = isRecord(ref) ? ref.version === 1 && revision !== undefined && revision >= minimum
            : isRecord(reply) && isRecord(reply.models) && reply.models.default_model_id === id && (revision ?? 0) >= minimum
          if (defaultAcknowledged && revision !== undefined) minimum = revision
        }
      } catch (err) {
        rejected = isRecord(err) && (err.code === -32600 || err.code === -32601 || err.code === -32602)
      }
      // 写后只读查证，即使没有回执也绝不重发。读取错误不能退回写前的偏好冒充当前值。
      const data = await load(signal, false, true).catch(() => undefined)
      const current = data?.rows.find(item => item.id === id)
      // DefaultID 在原模型下架时也会回退到目录首项；只有生效值不能证明设备记住了这项选择。
      // thinking 是直接读取的偏好表，与模型推荐档位独立，能精确核对写入及清空。
      const applied = data?.current === id && current?.chat && current.ready && current.group === row.group &&
        current.protocol === row.protocol && current.upstream === row.upstream && (depth === undefined ? defaultAcknowledged : current.depth === depth)
      changed()
      return { data, status: rejected ? "rejected" : applied ? "saved" : "unknown" } as const
    } finally {
      writing = false
    }
  }
  return {
    load, change,
    // 从设置内其他分区进入模型管理同样刷新任务的“跟随默认”展示，不能把偏好写进草稿。
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    async catalog(signal: AbortSignal) {
      if (browse) return (await load(signal)).catalog
      const view = await read(signal, false, false)
      const revision = view.viewRevision === undefined ? 0 : count(view.viewRevision)
      if (revision === undefined || revision < minimum) throw new Error("stale_model_directory")
      // 选择器和管理页共用一个设备目录。只有解析成功的快照才能推进版本下限。
      const catalog = readScheduleModels(view, user)
      minimum = revision
      return catalog
    },
  }
}

export type ScheduleModelSettings = ReturnType<typeof scheduleModelSettings>
