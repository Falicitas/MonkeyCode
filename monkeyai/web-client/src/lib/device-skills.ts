import type { DeviceChannel } from "./device-connection"
import { previewLimit } from "./device-config-cache.ts"
import { localizedResource } from "../i18n/language.ts"
import { expertDirectory, expertRole } from "./device-experts.ts"
import { connectorDirectory, connectorState } from "./device-connectors.ts"
import { ruleChoices, ruleDirectory, ruleIssues, ruleRefs } from "./device-rules.ts"
import { getSkillCatalogRevision } from "./workspace-skills.ts"
import { knowledgeDirectory, sessionKnowledge } from "./device-knowledge.ts"

type Row = Record<string, unknown>
const row = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v)
const rows = (v: unknown): Row[] => Array.isArray(v) ? v.filter(row) : []
const str = (v: unknown) => typeof v === "string" ? v : ""
const command = (v: unknown): v is string => typeof v === "string" && !!v && !/[\s/\\]/u.test(v)
const reserved = new Set(["compact", "goal"])
const synchronized = new WeakMap<DeviceChannel, number>()

export type DraftSkill = { id: string; command: string }
export type SkillChoices = Record<string, boolean>
export type SkillDisplay = { language: string; local: string; shared: (name: string) => string }
export type ComposerSkill = { id: string; title: string; description: string; command: string; fixed: boolean; enabled: boolean; prepareId?: string; version?: string; invokable: boolean; lookupName?: string; search?: string; issue?: string; originLabel?: string }
const skillNames = new Intl.Collator("zh-CN-u-co-pinyin", { numeric: true, sensitivity: "base" })
export function orderSkillChoices(items: ComposerSkill[], query: string, initial: ReadonlyMap<string, boolean>, locale?: string) {
  const names = locale ? new Intl.Collator(locale, { numeric: true, sensitivity: "base" }) : skillNames
  const words = query.normalize("NFKC").trim().toLocaleLowerCase().split(/\s+/u)
  return items.filter(skill => {
    if (skill.fixed) return false
    const text = (skill.search ?? [skill.command, skill.title, skill.description].join(" ")).normalize("NFKC").toLocaleLowerCase()
    return words.every(word => text.includes(word))
  }).sort((a, b) => Number(initial.get(b.id) ?? b.enabled) - Number(initial.get(a.id) ?? a.enabled)
    || names.compare(a.title, b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export function draftChoices(value: unknown): SkillChoices {
  return row(value) ? Object.fromEntries(Object.entries(value).filter((v): v is [string, boolean] => v[0].startsWith("skill/") && typeof v[1] === "boolean")) : {}
}
export function skillToken(text: string) {
  const match = /^(\s*)\/([^\s/\\]*)(?=\s|$)/u.exec(text)
  return match && { start: match[1].length, end: match[0].length, query: match[2] }
}
export function leadingCommand(text: string) { return skillToken(text)?.query ?? "" }
export function validDraftSkill(v: unknown, text: string): v is DraftSkill {
  return row(v) && !!str(v.id) && command(v.command) && v.command === leadingCommand(text)
}
export function slashQuery(text: string, caret: number, end: number, allowGoal = false) {
  const token = skillToken(text)
  return token && caret === end && caret === token.end &&
    (!reserved.has(token.query.toLowerCase()) || (allowGoal && token.query === "goal")) ? token.query : null
}
export function insertSkill(text: string, name: string) {
  const rest = text.replace(/^\s*\/[^\s/\\]*(?=\s|$)\s*/u, "")
  return "/" + name + " " + rest
}

export function skillState(value: unknown, session: string) {
  if (!row(value) || value.sessionId !== session || !row(value.preferences) || !row(value.preferences.enabled) ||
    typeof value.configurationRevision !== "number" || !Number.isSafeInteger(value.configurationRevision) || value.configurationRevision < 0) {
    throw new Error("无法确认当前会话的技能选择。")
  }
  const expert = row(value.expert) ? { id: value.expert.id, skills: rows(value.expert.skills) } : undefined
  // 旧设备的技能仍可浏览；没有可靠的实例和偏好版本时不能据此确认选库。
  const knowledge = typeof value.instance === "number" && Number.isSafeInteger(value.instance) && value.instance >= 0 &&
    typeof value.preferencesRevision === "number" && Number.isSafeInteger(value.preferencesRevision) && value.preferencesRevision >= 0
    ? sessionKnowledge(value.preferences, session, value.configurationRevision, value.instance) : undefined
  const runtime = new Map(rows(row(value.snapshot) ? value.snapshot.items : undefined).filter(s => s.kind === "skill" && typeof s.id === "string").map(s => [str(s.id), { source: str(s.source), reason: str(s.reason), enabled: s.enabled === true }]))
  return { expert, role: expertRole(value.expert), missingExpertKnowledge: value.preferences.missing_expert_knowledge === true,
    connectors: connectorState(value),
    ruleEnabled: ruleChoices(value.preferences.enabled), ruleRefs: ruleRefs(value.expert), ruleIssues: ruleIssues(value.snapshot),
    enabled: draftChoices(value.preferences.enabled), revision: value.configurationRevision, review: value.skillSelectionNeedsReview === true,
    runtime, error: str(value.error),
    knowledge,
    snapshotRevision: row(value.snapshot) && typeof value.snapshot.revision === "number" ? value.snapshot.revision : -1,
    snapshotVersion: row(value.snapshot) && typeof value.snapshot.state_version === "number" ? value.snapshot.state_version : -1,
    instance: typeof value.instance === "number" ? value.instance : 0,
    preferencesRevision: typeof value.preferencesRevision === "number" ? value.preferencesRevision : 0 }
}

export type SkillState = ReturnType<typeof skillState>

// 首页角标和完整菜单共用同一套可见性判断，角标不需要创建搜索文本或解析命令冲突。
function visitSkills(config: Row, visit: (s: Row, id: string, local?: Row) => void) {
  const compiled = new Map(rows(config.resourceSkills).map(s => [s.id, s]))
  for (const s of compiled.values()) if (!str(s.id).startsWith("skill/server/")) visit(s, str(s.id))
  for (const s of rows(row(config.server) ? config.server.skills : undefined)) {
    // 首版待审行没有正式包版本，不能作为设备能力，即便旧设备省略了审核字段。
    if (!str(s.id) || !str(s.version) || s.has_effective_content === false) continue
    const id = str(s.resourceId)
    if (id !== "skill/server/" + s.id) continue
    const cached = compiled.get(id)
    const local = s.ready !== false && cached?.version === s.version ? cached : undefined
    if (local?.error) continue
    visit(s, id, local)
  }
}

function skillTitle(s: Row) {
  return (row(s.name_i18n) && str(s.name_i18n["zh-CN"])) || str(s.title) || str(s.name)
}

export function homeSkills(config: SkillDirectory) {
  if (config.skillError) return
  const selected = new Set<string>()
  const names = new Map<string, string>()
  visitSkills(config, (s, id) => {
    if (!id || !str(s.name) || s.error) return
    if (config.resourcePreferences.enabled[id] === true) selected.add(id)
    if (id.startsWith("skill/server/") && names.size < previewLimit) names.set(str(s.id), skillTitle(s).slice(0, 256))
  })
  return { count: selected.size, rows: Array.from(names, ([id, name]) => ({ id, name })) }
}

export function projectSkills(config: unknown, state: ReturnType<typeof skillState> | undefined, expertId: string, choices?: SkillChoices, replaceDefaults = false, display?: SkillDisplay) {
  if (!row(config) || !row(config.server) || !Array.isArray(config.server.skills) || !Array.isArray(config.resourceSkills))
    throw new Error("设备未返回技能目录，请检查设备版本并刷新。")
  const status = row(config.resourceSyncStatus) ? config.resourceSyncStatus.skills : null
  if (row(status) && status.state === "error") throw new Error("设备未能同步账号技能，请刷新后重试。")
  const expert = state ? state.expert : rows(config.expertSummaries).find(e => e.id === expertId)
  const defaults = !replaceDefaults && row(config.resourcePreferences) && config.resourcePreferences.enabled
  const prefs = state?.enabled ?? { ...(defaults || {}), ...choices }
  const items = new Map<string, ComposerSkill>()
  function add(s: Row, id: string, name: unknown, fixed: boolean, prepareId?: string) {
    if (!id || !str(s.name) || s.error) return
    const runtime = state?.runtime.get(id)
    if (runtime?.reason === "workflow_internal") return
    fixed ||= runtime?.source === "active_expert"
    const restricted = runtime?.reason === "session_policy" || runtime?.reason === "filtered"
    const issue = restricted ? "会话策略受限" : runtime?.reason === "duplicate_skill_name" ? "命令同名" : undefined
    const names = row(s.name_i18n) ? s.name_i18n : {}, descriptions = row(s.description_i18n) ? s.description_i18n : {}
    const rawTitle = str(s.title) || str(s.name)
    const title = display ? localizedResource(names, display.language, rawTitle) : str(names["zh-CN"]) || rawTitle
    const description = display ? localizedResource(descriptions, display.language, str(s.description)) : str(descriptions["zh-CN"]) || str(s.description)
    const author = s.scope === "shared" && row(s.user) ? str(s.user.name) : ""
    const originLabel = s.origin === "local" ? display?.local ?? "设备本地" : author ? display?.shared(author) ?? "来自 " + author : undefined
    items.set(id, { id, title, description, lookupName: str(s.name), command: command(name) ? name : "", fixed, prepareId, issue, originLabel,
      ...(!fixed && id.startsWith("skill/server/") && { version: str(s.version) }),
      enabled: fixed || (prefs[id] ?? runtime?.enabled) === true,
      invokable: !issue && s.invokable !== false && (!!prepareId || command(name)),
      search: [title, description, s.name, s.description, name, ...Object.values(names), ...Object.values(descriptions)].filter(v => typeof v === "string").join(" ").toLowerCase() })
  }
  visitSkills(config, (s, id, local) => {
    if (!id.startsWith("skill/server/")) return add(s, id, s.commandName, false)
    const name = local?.commandName ?? s.command_name
    add({ ...s, invokable: local?.invokable ?? s.invokable }, id, name, false, !local || !command(name) ? str(s.id) : undefined)
  })
  for (const s of rows(row(expert) ? expert.skills : null)) add(s, str(s.id), s.name, true)
  // 显式命令按名字分派。固定技能优先于已启用项，歧义时不能替用户任选其一。
  const winners = new Map<string, { rank: number; count: number }>()
  const rank = (s: ComposerSkill) => s.fixed ? 2 : s.enabled ? 1 : 0
  for (const s of items.values()) {
    if (!s.invokable || !s.command) continue
    const key = s.command.toLowerCase(), prev = winners.get(key)
    if (!prev || rank(s) > prev.rank) winners.set(key, { rank: rank(s), count: 1 })
    else if (rank(s) === prev.rank) prev.count++
  }
  const catalog = [...items.values()]
  const commands = catalog.filter(s => {
    if (!s.invokable) return false
    if (!s.command) return true
    const key = s.command.toLowerCase(), winner = winners.get(key)!
    return !reserved.has(key) && winner.count === 1 && rank(s) === winner.rank
  })
  return { catalog, items: commands }
}

export type SkillCatalog = ReturnType<typeof projectSkills> & { state: SkillState | undefined }
type LiveCatalog = {
  forAction(id: string, expert: string, choices?: SkillChoices): Promise<SkillCatalog>
  reloadPackages(): Promise<void>
  change(id: string, change: { id: string; enabled: boolean }): Promise<void>
}
type ReadOptions = { signal?: AbortSignal; onCurrent?: (catalog: SkillCatalog) => void }
const skillReadTimeout = 15_000

async function withinSkillRead<T>(connection: AbortSignal | undefined, caller: AbortSignal | undefined, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  const canceled = () => new DOMException("已取消读取设备技能。", "AbortError")
  if (connection?.aborted || caller?.aborted) throw canceled()
  let expired = false
  const stopped = new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => {
    reject(expired ? new Error("设备未在 15 秒内返回技能目录，请检查连接后刷新。") : canceled())
  }, { once: true }))
  const timer = setTimeout(() => { expired = true; abort() }, skillReadTimeout)
  connection?.addEventListener("abort", abort, { once: true })
  caller?.addEventListener("abort", abort, { once: true })
  try { return await Promise.race([stopped, read(controller.signal)]) }
  finally {
    clearTimeout(timer)
    connection?.removeEventListener("abort", abort)
    caller?.removeEventListener("abort", abort)
    abort()
  }
}

export function catalogFields(config: unknown, knowledge?: ReturnType<typeof knowledgeDirectory>) {
  if (!row(config) || !row(config.server) || !Array.isArray(config.server.skills) || !Array.isArray(config.resourceSkills))
    throw new Error("设备未返回技能目录，请检查设备版本并刷新。")
  const skills = row(config.resourceSyncStatus) ? config.resourceSyncStatus.skills : undefined
  // 技能和规则分开同步。只把技能错误交给技能投影，不能丢弃有效的规则和专家目录。
  const skillError = row(skills) && skills.state === "error" ? "设备未能同步账号技能，请刷新后重试。" : ""
  return { viewRevision: typeof config.viewRevision === "number" ? config.viewRevision : 0,
    skillError, resourceSyncStatus: { skills },
    roles: expertDirectory(config),
    connectors: connectorDirectory(config),
    rules: ruleDirectory(config),
    knowledge: knowledge ?? knowledgeDirectory(config),
    resourceSkills: rows(config.resourceSkills), server: { skills: rows(config.server.skills) },
    resourcePreferences: { enabled: draftChoices(row(config.resourcePreferences) ? config.resourcePreferences.enabled : undefined) },
    expertSummaries: rows(config.expertSummaries).map(e => ({ id: e.id, skills: rows(e.skills) })) }
}
export type SkillDirectory = ReturnType<typeof catalogFields>

export function readResourceConfig(ch: DeviceChannel, sync: boolean, kind: "rule" | "connector" | "expert", onView: (view: unknown) => void, caller?: AbortSignal) {
  return withinSkillRead(ch.connectionSignal, caller, async signal => {
    if (!ch.skillConfig) throw new Error("未授权读取设备资源。")
    const config = await ch.skillConfig(sync, signal, kind)
    signal.throwIfAborted()
    onView(config)
    return catalogFields(config)
  })
}

export async function readSkillDirectory(ch: DeviceChannel, force = false, caller?: AbortSignal,
  onCurrent?: (config: SkillDirectory) => void, onView?: (config: unknown, knowledge: ReturnType<typeof knowledgeDirectory>) => void) {
  const readConfig = ch.skillConfig
  if (!readConfig) throw new Error("请先在「+ → 技能」中授权使用设备技能。")
  const revision = getSkillCatalogRevision()
  return withinSkillRead(ch.connectionSignal, caller, async signal => {
    const load = async (sync: boolean) => {
      const config = await readConfig(sync, signal)
      if (signal.aborted) throw new DOMException("已取消读取设备技能。", "AbortError")
      // 同一份设备配置里，技能同步失败不代表知识库偏好和专家摘要失效。
      const knowledge = row(config) ? knowledgeDirectory(config) : undefined
      if (knowledge) onView?.(config, knowledge)
      return { config, knowledge }
    }
    const dirty = revision > (synchronized.get(ch) ?? 0)
    if (!force && (!dirty || onCurrent)) {
      const { config, knowledge } = await load(false)
      const status = row(config) && row(config.resourceSyncStatus) && config.resourceSyncStatus.skills
      const initial = !synchronized.has(ch) && row(status) && (status.state === "idle" || status.state === "syncing")
      // 新连接不等于目录已过期；有本机快照就先用。仅导入、未初始化或显式刷新需要同步。
      if (!dirty && !initial) {
        const result = catalogFields(config, knowledge)
        synchronized.set(ch, Math.max(revision, synchronized.get(ch) ?? 0))
        return result
      }
      if (onCurrent && !(row(status) && status.state === "error")) onCurrent(catalogFields(config, knowledge))
    }
    if (signal.aborted) throw new DOMException("已取消读取设备技能。", "AbortError")
    const { config, knowledge } = await load(true)
    const result = catalogFields(config, knowledge)
    synchronized.set(ch, Math.max(revision, synchronized.get(ch) ?? 0))
    return result
  })
}

export function readSkillSession(ch: DeviceChannel, session: string, caller?: AbortSignal) {
  return withinSkillRead(ch.connectionSignal, caller, async signal => skillState(await ch.request("_monkeyai/session/resources", { sessionId: session }, signal), session))
}

// 实际发送或准备后核对目标。浏览菜单使用连接内的目录，不走这条写入前检查路径。
export async function readComposerSkills(ch: DeviceChannel, session: string, expert: string, force = false, choices?: SkillChoices, options: ReadOptions = {}): Promise<SkillCatalog> {
  if (!ch.skillConfig) throw new Error("请先在「+ → 技能」中授权使用设备技能。")
  let preview: SkillDirectory | undefined, state: SkillState | undefined, live = true
  const show = () => {
    if (live && preview && (!session || state) && !options.signal?.aborted) options.onCurrent?.({ ...projectSkills(preview, state, expert, choices), state })
  }
  try {
    const [config] = await Promise.all([readSkillDirectory(ch, force, options.signal, options.onCurrent && (value => { preview = value; show() })),
      session && readSkillSession(ch, session, options.signal).then(next => { state = next; show() })])
    return { ...projectSkills(config, state, expert, choices), state }
  } finally { live = false }
}

export async function resolveComposerSkill(ch: DeviceChannel, session: string, expert: string, skill: ComposerSkill, choices?: SkillChoices) {
  if (!ch.canWrite || !ch.skillConfig) throw new Error("当前连接不能使用技能。")
  if (skill.prepareId) await ch.request("_monkeyai/resources/skills/prepare", { id: skill.prepareId })
  const { items } = await readComposerSkills(ch, session, expert, false, choices)
  const item = items.find(s => s.id === skill.id)
  if (!item?.command || item.prepareId) throw new Error("此技能没有可用的独立命令，或与其他技能同名。")
  return { id: item.id, command: item.command }
}

// 发送前重新核对稳定 ID 和实际命令；失败时不要把 /命令降级为普通文本发送。
export async function bindComposerSkill(ch: DeviceChannel, session: string, expert: string, skill: DraftSkill | undefined, text: string, choices: SkillChoices | undefined, current: () => boolean, live?: LiveCatalog) {
  const changes = Object.entries(choices ?? {}).map(([id, enabled]) => ({ kind: "resource", id, enabled }))
  const name = leadingCommand(text).toLowerCase()
  if (!skill && (!name || reserved.has(name)) && !changes.length) return
  const read = () => live ? live.forAction(session, expert, choices) : readComposerSkills(ch, session, expert, false, choices)
  let { items, catalog, state } = await read()
  if (!current() || !ch.canWrite) throw new Error("草稿或会话已变化。")
  if (changes.some(change => change.enabled && !catalog.some(s => s.id === change.id))) throw new Error("已选技能不再可用，请在技能菜单重新选择。")
  const known = items.filter(s => s.command && s.command.toLowerCase() === name)
  const matches = known.length ? known : items.filter(s => !s.command && (s.lookupName || s.title).toLowerCase() === name)
  let item = skill ? items.find(s => s.id === skill.id && s.command === skill.command && s.command.toLowerCase() === name) : matches.length === 1 ? matches[0] : undefined
  if (!item && (skill || (name && !reserved.has(name) && catalog.some(s => (s.command || s.lookupName || s.title).toLowerCase() === name)))) throw new Error("技能不支持直接调用或命令名有冲突，请在技能菜单核对。")
  if (!item) return changes.length ? changes : undefined
  if (state?.review) throw new Error("旧会话的技能选择尚未确认，请在「+ → 技能」中确认。")
  // 命令名已确认的会话技能由设备在消息进入引擎前准备；没有命令名时才需要先解包核对。
  if (item.prepareId && (!session || !item.command)) {
    const id = item.id
    await ch.request("_monkeyai/resources/skills/prepare", { id: item.prepareId })
    if (!current()) throw new Error("草稿或会话已变化。")
    if (live) await live.reloadPackages()
    ;({ items, state } = await read())
    item = items.find(s => s.id === id && s.command.toLowerCase() === name && !s.prepareId)
    if (!item || !current()) throw new Error("技能命令已更新，请从输入框重新选择。")
  }
  const enable = { kind: "resource", id: item.id, enabled: true }
  if (!state) return item.enabled ? changes : [...changes.filter(c => c.id !== item.id), enable]
  if (state.review) throw new Error("旧会话的技能选择尚未确认，请在「+ → 技能」中确认。")
  if (!item.enabled) {
    const change = { id: item.id, enabled: true }
    if (live) await live.change(session, change)
    else await changeSessionSkills(ch, session, state, change)
  }
}

export async function changeSessionSkills(ch: DeviceChannel, session: string, state: ReturnType<typeof skillState>, change: { id: string; enabled: boolean } | "confirm") {
  if (!ch.canWrite || !session) throw new Error("此会话不可更改技能。")
  const selection = change === "confirm" ? { kind: "skill_selection", ids: Object.keys(state.enabled).filter(id => id.startsWith("skill/") && state.enabled[id] === true) } : { kind: "resource", ...change }
  const value = await ch.request("_monkeyai/session/resources/set", { sessionId: session, change: selection, _meta: { expectedRevision: state.revision } })
  const result = skillState(value, session)
  if (change === "confirm" ? result.review : (result.enabled[change.id] === true) !== change.enabled) throw new Error("设备未确认本次选择，请重新打开技能菜单核对。")
  return result
}
