import type { DeviceChannel } from "./device-connection"
import type { DeviceSchedules } from "./device-schedules"
import { readModelDirectory, type ModelDirectory } from "./schedule-model-settings.ts"
import { createSelector } from "@reduxjs/toolkit"
import { previewLimit, type DeviceConfigPreview, type DisplayPreferences } from "./device-config-cache.ts"
import { configActions, deviceConfigStore, type DefaultEdit, type DeviceConfigState } from "./device-config-store.ts"
import { checkedDefault, defaultCheck, defaultReceipt, selectedDefaults, type DefaultChange, type DefaultWriter } from "./device-defaults.ts"
import { expertView } from "./device-experts.ts"
import { resourceObserver, resourceSummary, type ResourceSummary } from "./device-resource-view.ts"
import { draftRuleChanges, projectRules, type RuleChoices } from "./device-rules.ts"
import { catalogFields, changeSessionSkills, homeSkills, projectSkills, readResourceConfig, readSkillDirectory, readSkillSession, skillState, type ComposerSkill, type SkillCatalog, type SkillChoices, type SkillDirectory, type SkillDisplay, type SkillState } from "./device-skills.ts"
import { changeKey, confirmedConnector, connectorDependencies, connectorTarget, connectorTools, loadedConnector, needsScheduleConnector, projectConnectors, replaceConnectorChange, type ConnectorChange, type ConnectorView, type Dependencies } from "./device-connectors.ts"
import { changeConnectorDefault, connectorDefaults, type ConnectorClient, type ConnectorDefaults, type ConnectorRow } from "./workspace-connectors.ts"
import type { ScheduleConnector, ScheduleConnectorTarget } from "./schedule-connector"
import { defaultSkillIds, failedSkillPackages, getSkillCatalogRevision, localSkillRows, subscribeSkillCatalog } from "./workspace-skills.ts"
import { confirmsKnowledge, draftKnowledge, sameKnowledge, selectKnowledge, type knowledgeDirectory, type KnowledgeScope } from "./device-knowledge.ts"

type ResourceVersion = Pick<SkillState, "instance" | "revision" | "preferencesRevision">
type ScheduleConnectorEdit = {
  source: DeviceSchedules
  user: string
  apply: (next: ConnectorChange[]) => boolean
}
const validVersion = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0
function coversVersion(state: ResourceVersion, floor: ResourceVersion) {
  return state.revision >= floor.revision && (state.instance > floor.instance ||
    (state.instance === floor.instance && state.preferencesRevision >= floor.preferencesRevision))
}

type SessionEntry = {
  id: string
  summary?: ResourceSummary & { pushed: boolean }
  editors?: number
  schedule?: { target: ScheduleConnectorTarget; controller?: AbortController; menu?: ScheduleConnector | null; failed?: boolean }
  state?: SkillState; pending?: Promise<void>; error?: string; wanted: number; read: number; observed?: number
  ruleWriting?: string; ruleUnknown?: boolean; connectorUnknown?: boolean
  skillWrites?: { ids: Set<string>; tail: Promise<void> }
  invalidated?: ResourceVersion
  savingKnowledge?: boolean
  knowledgeReview?: { target?: { base: KnowledgeScope; ids: string[] }; manual?: boolean; prior?: SkillState }
}
const message = (err: unknown) => err instanceof Error ? err.message : "读取设备技能失败，请刷新。"
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)

// 和输入框共享一次读取，但不缓存配置原文、网关或凭证。各分区独立校验。
type DeviceSettings = {
  viewRevision: number
  cached?: boolean
  budget?: number | null
  display?: DisplayPreferences
  connectors?: ConnectorDefaults & Editing
  skills?: { defaults: Set<string>; local: ReturnType<typeof localSkillRows>; failed: Set<string> } & Editing
  failed?: boolean
}

type Editing = { pending?: Set<string>; issues?: Map<string, DefaultEdit["status"]> }
type Patch = { resource: string; revision: number; enabled?: boolean; binding?: string }
const skillResource = (id: string) => id.startsWith("skill/local/") ? id : "skill/server/" + id
const skillId = (resource: string) => resource.replace(/^skill\/server\//, "")
const connectorId = (resource: string) => resource.slice("mcp/server/".length)

function toggle(values: Set<string>, id: string, enabled: boolean) {
  if (enabled) values.add(id)
  else values.delete(id)
}

// 单项回执不是全量快照：不能抬高整个目录的版本，也不能覆盖其他在途修改。
function patchSettings(base: DeviceSettings, { resource, enabled, binding }: Patch): DeviceSettings {
  if (resource.startsWith("skill/") && base.skills && enabled !== undefined) {
    const defaults = new Set(base.skills.defaults)
    toggle(defaults, skillId(resource), enabled)
    return { ...base, skills: { ...base.skills, defaults } }
  }
  if (resource.startsWith("mcp/server/") && base.connectors) {
    const next = new Set(base.connectors.enabled), bindings = new Map(base.connectors.bindings)
    if (enabled !== undefined) toggle(next, connectorId(resource), enabled)
    if (binding) bindings.set(connectorId(resource), binding)
    return { ...base, connectors: { ...base.connectors, enabled: next, bindings } }
  }
  return base
}

function patchDirectory(base: SkillDirectory, { resource, enabled, binding }: Patch): SkillDirectory {
  if (resource.startsWith("mcp/server/")) {
    const current = base.connectors.prefs
    const prefs = { ...current, enabled: new Map(current.enabled) }
    if (enabled !== undefined) prefs.enabled.set(resource, enabled)
    if (binding && current.bindings.get(connectorId(resource)) !== binding) {
      prefs.bindings = new Map(current.bindings).set(connectorId(resource), binding)
      prefs.tools = new Map(current.tools)
      prefs.tools.delete("server/" + connectorId(resource))
    }
    return { ...base, connectors: { ...base.connectors, prefs } }
  }
  if (enabled === undefined) return base
  if (resource.startsWith("rule/"))
    return { ...base, rules: { ...base.rules, enabled: { ...base.rules.enabled, [resource]: enabled } } }
  return { ...base, resourcePreferences: { enabled: { ...base.resourcePreferences.enabled, [resource]: enabled } } }
}

function goalBudget(goals: unknown) {
  const value = object(goals) ? goals.default_token_budget : undefined
  return value === null || (validVersion(value) && value > 0) ? value : undefined
}

function displayPreferences(value: unknown) {
  if (!object(value)) return
  const result: DisplayPreferences = {}
  for (const key of ["tool_summaries", "tool_use_summaries", "auto_title"] as const) {
    if (typeof value[key] === "boolean") result[key] = value[key]
  }
  return result
}

// 只保留设置开关和普通新会话的展示信息。设备本地路径、账号绑定和资源正文不落盘。
function displayFields(settings: DeviceSettings, config?: SkillDirectory): DeviceConfigPreview {
  const result: DeviceConfigPreview = {
    budget: settings.budget,
    display: settings.display,
    skills: settings.skills && [...settings.skills.defaults].filter(id => !id.startsWith("skill/local/")),
    connectors: settings.connectors && [...settings.connectors.enabled],
    counts: {},
  }
  if (!config) return result
  if (!config.roles.error) {
    result.experts = []
    for (const [id, role] of config.roles.roles) if (role.server) result.experts.push({ id, name: role.name })
  }
  if (!config.rules.error) {
    const available = new Set<string>(), values = new Set<string>()
    let count = 0
    for (const item of config.rules.items) {
      const selected = item.required || config.rules.enabled[item.id] === true
      if (selected) count++
      if (item.local) continue
      if (!item.required) available.add(item.ref)
      if (selected) values.add(item.ref)
    }
    result.rules = { available: [...available], values: [...values] }
    result.counts.rules = count
  }
  const { local, services, prefs, error } = config.connectors
  if (!error) {
    const keys = new Set([...local.map(item => item.key), ...services.map(item => "server/" + item.id)])
    result.counts.connectors = [...keys].filter(key => prefs.enabled.get("mcp/" + key)).length
    result.connectorRows = services.slice(0, previewLimit).map(({ id, name }) => ({ id, name: name.slice(0, 256) }))
  }
  const skills = homeSkills(config)
  result.counts.skills = skills?.count
  result.skillRows = skills?.rows
  return result
}

// 仅在设置页边界派生 Set/Map，Redux 状态与 action 保持可序列化。
const cachedSettings = createSelector(
  [(state: DeviceConfigState, _failed?: boolean, stale?: boolean) => state.source === "cache" || stale ? state.config : undefined,
    (_state: DeviceConfigState, failed?: boolean) => failed],
  (data, failed): DeviceSettings | undefined => data && ({
    cached: true, failed, viewRevision: 0, budget: data.budget, display: data.display,
    skills: data.skills && { defaults: new Set(data.skills), local: [], failed: new Set() },
    connectors: data.connectors && { enabled: new Set(data.connectors), bindings: new Map() },
  })
)

// 目录和使用偏好属于当前授权连接。持久化预览不参与版本比较、发送或写入确认。
class DeviceSkillLibrary {
  private modelDirectory?: ModelDirectory
  private modelGeneration = 0
  async sharedModels() {
    if (this.pending) await this.pending
    if (!this.ch.connectionSignal?.aborted && !this.settings?.failed && !this.catalogDirty && !this.defaultNotices && !this.checkingDefaults)
      return this.modelDirectory
  }
  private rememberModels(directory?: ModelDirectory) {
    this.modelGeneration++
    this.modelDirectory = directory && !directory.failed && !directory.loading ? directory : undefined
  }
  async loadModels(read: () => Promise<ModelDirectory>, fresh = false) {
    this.rememberModels()
    const generation = this.modelGeneration
    const directory = await read()
    if (generation !== this.modelGeneration) {
      if (!fresh && this.modelDirectory) return this.modelDirectory
      throw new Error("stale_model_directory")
    }
    this.rememberModels(directory)
    return directory
  }
  private config?: SkillDirectory
  private settings?: DeviceSettings
  private readonly store: ReturnType<typeof deviceConfigStore>
  private previewRequested = false
  private configReads = new AbortController()
  private readonly bindings = new Map<string, string>()
  private readonly patches = new Map<string, Patch>()
  private preview?: { base: DeviceSettings; edits: DefaultEdit[]; value: DeviceSettings }
  private confirmedExperts?: Set<string>
  private expertRefresh?: Promise<SkillDirectory>
  private expertError = ""
  private draftExpert?: { id: string; version: string; skills: Record<string, unknown>[]; rules?: Set<string>; connectors?: Dependencies; knowledge?: string[] }
  private draftConfig?: ReturnType<typeof knowledgeDirectory>
  private configError = ""
  private wanted = 1
  private read = 0
  private sync = false
  private pending?: Promise<void>
  private queued = false
  private directoryQueued = false
  private foreground = 0
  private staleSettings = false
  private version = 0
  private imported = getSkillCatalogRevision()
  private unsubscribeImport?: () => void
  private active = new Map<string, number>()
  private sessions = new Map<string, SessionEntry>()
  private interruptedKnowledge?: Set<string>
  private listeners = new Set<() => void>()
  private readonly ch: DeviceChannel
  private readonly observe: ReturnType<typeof resourceObserver>
  constructor(ch: DeviceChannel) {
    this.ch = ch
    this.observe = resourceObserver(ch, (id, value) => this.receiveSummary(id, value))
    this.store = deviceConfigStore(ch)
    ch.connectionSignal?.addEventListener("abort", () => {
      this.configReads.abort()
      for (const [id, entry] of this.sessions) {
        entry.schedule?.controller?.abort()
        if (entry.savingKnowledge || entry.knowledgeReview) this.interruptedKnowledge?.add(id)
      }
      this.unsubscribeImport?.(); this.active.clear(); this.sessions.clear(); this.checks.clear()
      this.bindings.clear(); this.patches.clear(); this.preview = undefined
      this.config = undefined; this.settings = undefined; this.draftConfig = undefined; this.draftExpert = undefined; this.confirmedExperts = undefined
      this.emit()
    }, { once: true })
  }
  // 仅在同一账号、同一设备页面的重连间传递待核对的会话号，不继承选择或版本。
  resumeKnowledgeReviews(interrupted: Set<string>) {
    if (this.ch.connectionSignal?.aborted) return
    this.interruptedKnowledge = interrupted
    for (const id of interrupted) this.entry(id).knowledgeReview ??= {}
    interrupted.clear()
  }
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  subscribeSettings = (fn: () => void) => {
    const unsubscribe = this.subscribe(fn), unsubscribeEdits = this.store.subscribe(fn)
    return () => { unsubscribe(); unsubscribeEdits() }
  }
  snapshot = () => this.version
  private restorePreview() {
    const { configCache, canWrite } = this.ch
    if (!configCache || !canWrite || this.previewRequested || this.settings || this.config) return
    this.previewRequested = true
    const { signal } = this.configReads
    void configCache.read().then(data => {
      if (!data || signal.aborted || this.config || !this.ch.canWrite || !this.ch.skillConfig) return
      if (this.settings && (!this.settings.failed || this.settings.viewRevision)) return
      this.store.dispatch(configActions.hydrated(data))
      this.emit()
    }).catch(() => { /* 缓存不可用不影响设备读取。 */ })
  }
  private savePreview(config?: SkillDirectory) {
    if (!this.settings || this.settings.failed || this.ch.connectionSignal?.aborted || !this.ch.canWrite) return
    const data = displayFields(this.settings, config)
    this.store.dispatch(configActions.received(data))
    this.ch.configCache?.save(data)
  }
  ruleDefaults() {
    const rules = this.store.getState().config?.rules
    return rules && { available: new Set(rules.available), values: new Set(rules.values) }
  }
  // 只有设置页叠加待确认的修改；回执校验和会话资源始终读取设备的真实状态。
  settingsSnapshot = () => {
    const base = this.settings
    if (this.staleSettings && !base?.failed) return cachedSettings(this.store.getState(), undefined, true)
    if (!base || base.failed) return cachedSettings(this.store.getState(), base?.failed) ?? base
    const { edits } = this.store.getState()
    if (!edits.length) return base
    if (this.preview?.base === base && this.preview.edits === edits) return this.preview.value
    const value = { ...base }
    for (const { resource, status, enabled } of edits) {
      if (resource.startsWith("rule/")) continue
      const skill = resource.startsWith("skill/"), id = skill ? skillId(resource) : connectorId(resource)
      const kind = skill ? "skills" : "connectors"
      if (status !== "failed") Object.assign(value, patchSettings(value, { resource, enabled, revision: 0, binding: this.bindings.get(resource) }))
      const part = value[kind]
      if (!part) continue
      if (part === base[kind]) Object.assign(value, { [kind]: { ...part } })
      const state = value[kind]!
      if (status === "saving") (state.pending ??= new Set()).add(id)
      else (state.issues ??= new Map()).set(id, status)
    }
    this.preview = { base, edits, value }
    return value
  }
  private patch(patch: Patch) {
    const key = patch.binding ? "binding/" + patch.resource : patch.resource
    const revision = this.patches.get(key)?.revision ?? 0
    if (!this.settings || this.settings.failed || this.configReads.signal.aborted) return
    if (patch.revision && patch.revision <= Math.max(this.config?.viewRevision ?? 0, revision)) return
    if (patch.revision) this.patches.set(key, patch)
    else this.patches.delete(key)
    this.settings = patchSettings(this.settings, patch)
    if (this.config) this.config = patchDirectory(this.config, patch)
  }
  private readonly preparing = new Set<string>()
  private defaultNotices = 0
  private compactWrites = 0
  private checkingDefaults = false
  private catalogDirty = false
  // 只对跨窗口或未与写入配对的通知读取摘要。它不包含账号凭据，也不是新目录。
  private reconcileDefaults() {
    const views = this.ch.defaultViews, { signal } = this.configReads
    if (!views || !this.defaultNotices || this.compactWrites || this.checkingDefaults || signal.aborted) return
    this.checkingDefaults = true
    this.defaultNotices = 0
    const base = this.config
    void views.read(undefined, signal).then(value => {
      if (signal.aborted || this.defaultNotices || !base) return
      if (base !== this.config || this.compactWrites) { this.defaultNotices++; return }
      const skills = selectedDefaults(value, "skill"), connectors = selectedDefaults(value, "connector"),
        rules = selectedDefaults(value, "rule"), books = selectedDefaults(value, "kb")
      const apply = (resource: string, before: boolean, after: boolean) => {
        if (before !== after) this.patch({ resource, enabled: after, revision: 0 })
      }
      if (skills) {
        for (const id of new Set([...Object.keys(base.resourcePreferences.enabled), ...skills]))
          apply(id, !!base.resourcePreferences.enabled[id], skills.has(id))
      }
      if (connectors) for (const { id } of base.connectors.services) {
        const key = "mcp/server/" + id
        apply(key, !!base.connectors.prefs.enabled.get(key), connectors.has(key))
      }
      if (rules) for (const item of base.rules.items) {
        if (!item.required) apply(item.id, !!base.rules.enabled[item.id], rules.has(item.id))
      }
      const ids = base.knowledge.defaults
      if (!skills || !connectors || !rules || !books || !ids || ids.length !== books.size || ids.some(id => !books.has("kb/server/" + id)))
        this.catalogDirty = true
      this.savePreview(this.config)
      this.emit()
    }).catch(error => {
      if (signal.aborted) return
      if (this.rejectDenied(error)) this.emit()
      else this.catalogDirty = true
    }).finally(() => {
      this.checkingDefaults = false
      this.reconcileDefaults()
    })
  }
  async retryDefault(kind: "skill" | "connector" | "rule", id: string) {
    const resource = kind === "skill" ? skillResource(id) : kind === "rule" ? "rule/server/" + id : "mcp/server/" + id
    const edit = this.store.getState().edits.find(item => item.resource === resource)
    if (edit?.status !== "unknown") return
    const { signal } = this.configReads
    this.store.dispatch(configActions.editing({ ...edit, status: "saving" }))
    if (kind === "rule") this.emit()
    let actual: boolean | undefined
    try { actual = await this.checkDefault(resource, signal) }
    catch (error) { if (!signal.aborted) this.rejectDenied(error) }
    if (!signal.aborted) this.store.dispatch(actual === edit.enabled ? configActions.settled(resource)
      : configActions.editing({ ...edit, status: actual === undefined ? "unknown" : "failed" }))
    this.emit()
  }
  private async checkDefault(resource: string, signal: AbortSignal) {
    const check = defaultCheck(resource), before = this.config
    const value = await this.ch.defaultViews?.read(check, signal)
    signal.throwIfAborted()
    const selected = checkedDefault(value, check)
    if (selected === undefined || before !== this.config) return
    this.patch({ resource, enabled: selected, revision: 0 })
    this.savePreview(this.config)
    return selected
  }
  private async writeDefault(resource: string, enabled: boolean, row?: ConnectorRow, accountId?: string) {
    const { ch } = this, { signal } = this.configReads
    const current = this.store.getState().edits.find(item => item.resource === resource)
    if (current && current.status !== "failed") return
    ch.connectionSignal?.throwIfAborted()
    const rule = resource.startsWith("rule/")
    if (!ch.canWrite || !ch.skillConfig || !this.settings || this.settings.failed || this.staleSettings ||
      !(rule ? this.config?.rules : row ? this.settings.connectors : this.settings.skills))
      throw new Error("当前设备不允许修改默认设置。")
    const change: DefaultChange = { kind: "resource", id: resource, enabled }
    if (accountId && enabled && row?.personal) this.bindings.set(resource, accountId)
    const edit = (status: DefaultEdit["status"]) => this.store.dispatch(configActions.editing({ resource, enabled, status }))
    edit("saving")
    // 乐观阶段仅唤醒设置订阅，不让后台输入框同步重算整个技能目录。
    if (rule) this.emit()
    let write: DefaultWriter | undefined, sent = false, bound = 0, confirmed = false
    const start = this.config?.viewRevision ?? 0
    const send: DefaultWriter = async (item, caller) => {
      signal.throwIfAborted()
      if (enabled && resource.startsWith("skill/server/")) this.preparing.add(resource)
      sent = true
      return write!(item, caller)
    }
    const confirm = async (reply: unknown) => {
      signal.throwIfAborted()
      if (!write) {
        if (rule) await this.refreshRules("", false)
        else await this.confirmSettings(reply)
      } else {
        const revision = defaultReceipt(reply, change)
        if (!revision || revision <= Math.max(start, bound)) throw new Error("设备尚未确认这项设置。")
        this.patch({ resource, revision, enabled })
        confirmed = true
        this.savePreview(this.config)
      }
      return this.settings?.connectors
    }
    try {
      if (ch.defaultViews) write = await ch.defaultViews.connect()
      if (write) this.compactWrites++
      signal.throwIfAborted()
      const timeout = AbortSignal.timeout(30_000)
      if (row) {
        await changeConnectorDefault(ch, row, enabled, timeout, accountId, confirm, write ? {
          write: send,
          bound: revision => {
            signal.throwIfAborted()
            if (revision <= start) throw new Error("默认账号回执已过期。")
            bound = revision
            this.patch({ resource, revision, binding: accountId })
          },
        } : undefined)
      } else {
        const reply = write ? await send(change, timeout)
          : await ch.request("_monkeyai/resources/preferences/change", { change }, timeout)
        await confirm(reply)
        const actual = rule ? this.config?.rules.enabled[resource] : this.settings?.skills?.defaults.has(skillId(resource))
        if (actual !== enabled) throw new Error("设备未确认默认设置。")
      }
    } catch (error) {
      signal.throwIfAborted()
      if (this.rejectDenied(error)) throw error
      if (write && sent && !confirmed && !(object(error) && error.rejected === true)) {
        // 回执丢失不代表保存失败。仅核对这一项，不重放修改。
        let actual: boolean | undefined
        try { actual = await this.checkDefault(resource, signal) }
        catch (err) { if (!signal.aborted && this.rejectDenied(err)) throw err }
        signal.throwIfAborted()
        if (actual === enabled) { confirmed = true; return }
        edit(actual === undefined ? "unknown" : "failed")
      } else {
        edit("failed")
        if (!write && !rule && !(object(error) && error.rejected === true)) this.refreshSettings()
      }
      throw error
    } finally {
      if (!confirmed || !enabled) this.preparing.delete(resource)
      if (write) {
        this.compactWrites--
        if (confirmed && this.defaultNotices) this.defaultNotices--
        this.reconcileDefaults()
      }
      this.bindings.delete(resource)
      if (!signal.aborted && this.store.getState().edits.some(item => item.resource === resource && item.status === "saving"))
        this.store.dispatch(configActions.settled(resource))
      this.emit()
    }
  }
  changeSkillDefault(id: string, enabled: boolean) {
    return this.writeDefault(skillResource(id), enabled)
  }
  changeConnectorDefault(row: ConnectorRow, enabled: boolean, accountId?: string) {
    return this.writeDefault("mcp/server/" + row.service.id, enabled, row, accountId)
  }
  private acceptSettings = (view: unknown) => {
    if (!object(view) || this.ch.connectionSignal?.aborted) return
    const viewRevision = validVersion(view.viewRevision) ? view.viewRevision : 0
    if (this.settings && viewRevision < this.settings.viewRevision) return
    const next: DeviceSettings = { viewRevision, budget: goalBudget(view.goals), display: displayPreferences(view.display) }
    const user = this.ch.schedules?.scope[1]
    if (user && view.models) {
      try { this.rememberModels(readModelDirectory(view, user)) }
      catch { this.rememberModels() }
    }
    try { next.connectors = connectorDefaults(view) } catch { /* 旧设备可能不支持默认绑定。 */ }
    try {
      next.skills = { defaults: defaultSkillIds(view), local: localSkillRows(view), failed: failedSkillPackages(view) }
    } catch { /* 技能偏好损坏不影响预算和连接器。 */ }
    this.settings = next
    for (const patch of this.patches.values()) if (patch.revision > viewRevision) this.settings = patchSettings(this.settings, patch)
    this.store.dispatch(configActions.refreshed())
  }
  refreshSettings = () => { this.wanted++; this.schedule() }
  private invalidateCatalog() {
    // 定时同步状态与目录变化共用空通知。普通聊天只记失效，设置页、菜单和显式草稿及时刷新。
    if (!this.foreground) {
      this.catalogDirty = true
      // 旧的默认值仅供预览。请求开始时会消费失效标记，直到最新回包才允许修改。
      if (!this.staleSettings) { this.staleSettings = true; this.emit() }
      return
    }
    this.wanted++
    this.schedule()
  }
  loadForMenu() { if (!this.read || this.catalogDirty) this.schedule() }
  async readSettings(minimum = 0) {
    const ch = this.ch
    if (!ch.skillConfig || ch.connectionSignal?.aborted) throw new Error("设备连接已断开。")
    if (!this.pending && (this.settings?.failed || (this.settings?.viewRevision ?? 0) < minimum)) this.wanted++
    // 写入期间可能已有通知触发了回读，先等它；版本不足时只补读一次。
    for (let attempt = 0; attempt < 2; attempt++) {
      const joining = !!this.pending
      await this.loadDirectory()
      ch.connectionSignal?.throwIfAborted()
      if (this.catalogDirty || this.read !== this.wanted) continue
      if (!this.settings || this.settings.failed) break
      if (this.settings.viewRevision >= minimum) return this.settings
      if (!joining) break
      if (attempt === 0) this.wanted++
    }
    throw new Error("设备配置尚未确认，请刷新核对。")
  }
  async confirmSettings(reply: unknown) {
    this.ch.connectionSignal?.throwIfAborted()
    const ref = object(reply) && object(reply._meta) && reply._meta.configRead
    if (object(ref) && validVersion(ref.viewRevision) && ref.viewRevision > 0) {
      // 运行端先分配回执序号，通知触发的新快照序号更大；相等时仍回读核对。
      if (!this.pending && this.settings?.viewRevision === ref.viewRevision) this.wanted++
      return this.readSettings(ref.viewRevision)
    }
    if (object(reply) && object(reply.goals) && !object(reply.resourcePreferences)) {
      // 兼容仅返回目标分区的设备，不能清除已确认的其他偏好。
      const budget = goalBudget(reply.goals)
      if (budget === undefined) throw new Error("goal_settings_unavailable")
      const viewRevision = validVersion(reply.viewRevision) ? reply.viewRevision : (this.settings?.viewRevision ?? 0)
      if (!this.settings || viewRevision >= this.settings.viewRevision) {
        this.settings = { ...this.settings, viewRevision, budget }
        this.savePreview(this.config)
        this.emit()
      }
      return this.settings
    }
    if (object(reply) && object(reply.resourcePreferences)) {
      this.acceptSettings(reply)
      if (object(reply.server) && Array.isArray(reply.server.skills) && Array.isArray(reply.resourceSkills)) {
        this.setConfig(catalogFields(reply))
        this.configError = ""
      } else this.savePreview()
      this.emit()
      if (this.settings && !this.settings.failed) return this.settings
    }
    // 没有版本和完整视图的回执不能用写入前的缓存确认。
    this.wanted++
    return this.readSettings()
  }
  private emit() { this.version++; for (const fn of this.listeners) fn() }
  private entry(id: string) {
    let item = this.sessions.get(id)
    if (!item) { item = { id, wanted: 1, read: 0 }; this.sessions.set(id, item) }
    return item
  }
  private schedule(directory = true) {
    if (!this.active.size || this.ch.connectionSignal?.aborted) return
    this.directoryQueued ||= directory
    if (this.queued) return
    this.queued = true
    queueMicrotask(() => {
      this.queued = false
      const load = this.directoryQueued
      this.directoryQueued = false
      if (!this.active.size || this.ch.connectionSignal?.aborted) return
      if (load) void this.loadDirectory()
      for (const id of this.active.keys()) if (id) {
        const entry = this.entry(id)
        if (!this.ch.resourceViews || entry.editors || entry.knowledgeReview || entry.ruleUnknown || entry.connectorUnknown)
          void this.loadSession(id)
      }
    })
  }
  private setKnowledgeDirectory(value: ReturnType<typeof knowledgeDirectory>) {
    if (!this.draftConfig || value.viewRevision >= this.draftConfig.viewRevision) this.draftConfig = value
  }
  private setConfig(value: SkillDirectory) {
    if (this.ch.connectionSignal?.aborted || (this.config && value.viewRevision < this.config.viewRevision)) return
    for (const [key, patch] of this.patches) {
      if (patch.revision > value.viewRevision) value = patchDirectory(value, patch)
      else this.patches.delete(key)
    }
    if (value.viewRevision !== this.config?.viewRevision) this.checks.clear()
    this.config = value
    this.savePreview(value)
    // 专家、规则和连接器刷新也会返回完整设备配置，选库必须跟随同一版目录。
    this.setKnowledgeDirectory(value.knowledge)
    if (value.roles.complete) this.confirmedExperts = value.roles.present
    if (this.draftExpert) {
      const role = value.roles.roles.get(this.draftExpert.id)
      if (!role?.inspect || role.issue || role.version !== this.draftExpert.version) this.draftExpert = undefined
    }
  }
  // 仅补齐已由设备确认可选、但尚未准备的草稿专家，不能改变既有会话的固定资源。
  previewExpert(id: string, version: string, skills: {id: string; name: string; description?: string; command_name?: string}[], rules?: {id:string}[], connectors?: unknown[], knowledge?: string[]) {
    const role = this.config?.roles.roles.get(id)
    if (!version || this.ch.connectionSignal?.aborted || role?.issue || role?.version !== version) return
    this.draftExpert = { id, version, rules: rules && new Set(rules.map(r => r.id)), skills: skills.map(s => ({id: "skill/server/" + s.id, name: s.command_name || s.name, title: s.name, description: s.description})) }
    if (connectors) this.draftExpert.connectors = connectorDependencies(connectors)
    if (knowledge) this.draftExpert.knowledge = knowledge
    this.emit()
  }
  private loadDirectory() {
    if (this.catalogDirty) { this.catalogDirty = false; this.wanted++ }
    if (this.pending || this.read === this.wanted) return this.pending
    const version = this.wanted, sync = this.sync
    let received = false
    this.sync = false; this.configError = ""
    const { signal } = this.configReads
    this.pending = readSkillDirectory(this.ch, sync, signal, value => {
      if (!signal.aborted) { this.setConfig(value); this.emit() }
    }, (view, value) => {
      if (signal.aborted) return
      received = true
      this.acceptSettings(view)
      this.setKnowledgeDirectory(value)
    }).then(value => {
      if (!signal.aborted) this.setConfig(value)
    }).catch(err => {
      if (signal.aborted) return
      if (!this.rejectDenied(err) && !received) {
        this.draftConfig = undefined
        this.settings = { viewRevision: 0, ...this.settings, failed: true }
      }
      this.config = undefined; this.configError = message(err)
    }).finally(() => {
      if (this.wanted === version && !this.catalogDirty) this.staleSettings = false
      this.pending = undefined; this.read = version; this.emit()
      if (this.wanted !== version) this.schedule()
    })
    this.emit()
    return this.pending
  }
  private rejectDenied(err: unknown) {
    if (!object(err) || err.configAccessDenied !== true || this.ch.connectionSignal?.aborted) return false
    // 同一授权下尚未返回的配置或本地预览也不能再回填。
    this.configReads.abort()
    this.configReads = new AbortController()
    this.ch.configCache?.remove()
    this.store.dispatch(configActions.denied())
    this.rememberModels()
    this.bindings.clear(); this.patches.clear(); this.preparing.clear(); this.defaultNotices = 0; this.catalogDirty = false
    this.staleSettings = false
    this.preview = undefined
    this.config = undefined; this.draftConfig = undefined; this.draftExpert = undefined; this.confirmedExperts = undefined
    this.configError = message(err)
    this.settings = { viewRevision: 0, failed: true }
    return true
  }
  private accept(entry: SessionEntry, next: SkillState) {
    if (next.revision < (entry.observed ?? 0)) return
    if (entry.summary && next.instance < entry.summary.instance) return
    if (entry.invalidated && !coversVersion(next, entry.invalidated)) return
    const previous = entry.state ?? entry.knowledgeReview?.prior
    if (previous && (next.instance < previous.instance || next.revision < previous.revision)) return
    if (previous && previous.instance === next.instance) {
      if (next.preferencesRevision < previous.preferencesRevision) {
        if (entry.connectorUnknown || entry.ruleUnknown) return
        next = { ...next, enabled: previous.enabled, connectors: previous.connectors, ruleEnabled: previous.ruleEnabled,
          preferencesRevision: previous.preferencesRevision,
          knowledge: next.revision === previous.revision ? previous.knowledge : undefined }
      }
      // 同一配置版本只允许补充运行状态，迟到的回执不能改写先到的选库推送。
      if (!entry.invalidated && next.revision === previous.revision && previous.knowledge && next.knowledge && !sameKnowledge(next.knowledge, previous.knowledge))
        next = { ...next, knowledge: previous.knowledge }
      if (next.snapshotRevision >= 0 && (next.snapshotRevision < previous.snapshotRevision || (next.snapshotRevision === previous.snapshotRevision && next.snapshotVersion < previous.snapshotVersion)))
        next = { ...next, runtime: previous.runtime, connectors: { ...previous.connectors, prefs: next.connectors.prefs, dependencies: next.connectors.dependencies }, ruleIssues: previous.ruleIssues, snapshotRevision: previous.snapshotRevision, snapshotVersion: previous.snapshotVersion }
    }
    if (next.knowledge) entry.invalidated = undefined
    const target = entry.knowledgeReview?.target
    if (target && confirmsKnowledge(next.knowledge, target.base, target.ids)) entry.knowledgeReview = undefined
    entry.schedule?.controller?.abort()
    entry.schedule = this.ch.scheduleConnector && validVersion(next.instance) && next.instance > 0 && !next.connectors.updating && !next.error
      ? { target: { sessionId: entry.id, instance: next.instance, revision: next.revision } } : undefined
    entry.state = next; entry.error = undefined; entry.ruleUnknown = false; entry.connectorUnknown = false
    if (!entry.knowledgeReview?.manual) entry.read = entry.wanted
  }
  private loadSession(id: string) {
    const entry = this.entry(id)
    if (entry.pending || entry.read === entry.wanted) return entry.pending
    const version = entry.wanted, prior = entry.state, summary = entry.summary
    const checking = entry.knowledgeReview?.manual ? entry.knowledgeReview : undefined
    if (checking) checking.manual = false
    entry.error = undefined
    entry.pending = readSkillSession(this.ch, id).then(async next => {
      // 工具是否可用会单独推进 summarySeq，详情却不携带它。跨通道发生变化时
      // 不能拿在途回包确认新状态；合并为一次补读，仅首次同版订阅回执除外。
      const latest = entry.summary
      if (latest && latest !== summary && (summary || latest.pushed ||
        next.instance < latest.instance || next.revision < latest.revision)) {
        if (this.sessions.get(id) !== entry || this.ch.connectionSignal?.aborted) return
        next = await readSkillSession(this.ch, id)
      }
      if (entry.summary && (entry.summary !== latest || next.instance < entry.summary.instance || next.revision < entry.summary.revision)) {
        throw new Error("会话资源已更新，请重新核对。")
      }
      if (entry.state === prior || next.revision > (entry.state?.revision ?? -1)) this.accept(entry, next)
      // 主动核对以实际读回为准。若中途收到推送，读回仍须与最新选择一致。
      if (checking && checking === entry.knowledgeReview && !entry.invalidated && next.knowledge && entry.state &&
        next.revision >= (entry.observed ?? 0) && next.preferencesRevision >= entry.state.preferencesRevision &&
        sameKnowledge(entry.state.knowledge, next.knowledge)) entry.knowledgeReview = undefined
    }).catch(err => {
      if (entry.state === prior) {
        // 读失败后不再展示旧范围，但不能丢失防止版本回退的依据。
        if (entry.knowledgeReview && prior) entry.knowledgeReview.prior = prior
        entry.state = undefined; entry.error = message(err)
      }
    }).finally(() => {
      entry.pending = undefined; entry.read = version; this.emit()
      if (entry.wanted !== version) this.schedule(false)
    })
    this.emit()
    return entry.pending
  }
  private checkImport = () => {
    const revision = getSkillCatalogRevision()
    if (revision !== this.imported) { this.imported = revision; this.wanted++; this.schedule() }
  }
  private receiveSummary(id: string, value: unknown, pushed = false) {
    const entry = this.sessions.get(id)
    if (!entry || !this.active.has(id) || this.ch.connectionSignal?.aborted) return
    const next = resourceSummary(value, id), previous = entry.summary
    if (!next || next.revision < Math.max(entry.observed ?? 0, entry.state?.revision ?? 0) ||
      next.instance < (entry.state?.instance ?? 0) || (previous && (next.instance < previous.instance ||
        (next.instance === previous.instance && next.seq <= previous.seq)))) return
    entry.summary = { ...next, pushed }
    entry.observed = next.revision
    // 摘要不携带完整选择。需要编辑时按最新版本核对，空闲推送不产生新的大回包。
    if (!entry.pending && (entry.state || entry.error)) {
      entry.wanted++
      if (entry.editors || entry.knowledgeReview) this.schedule(false)
    }
    if (entry.state && next.instance > entry.state.instance) {
      entry.schedule?.controller?.abort()
      entry.schedule = undefined
      entry.state = undefined
    }
    this.emit()
  }
  resourceCounts(id: string, revision = 0) {
    const entry = this.sessions.get(id), summary = entry?.summary
    if (summary && summary.revision >= Math.max(revision, entry?.state?.revision ?? 0, entry?.observed ?? 0)) return summary.counts
  }
  watch(id: string, revision?: number, background = false) {
    if (!this.ch.skillConfig || this.ch.connectionSignal?.aborted) return () => {}
    this.restorePreview()
    if (id && typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0) {
      const entry = this.entry(id)
      // 历史快照先报告了配置变化，而资源推送可能还在路上。只补读这条会话，不重拉目录。
      if (revision > Math.max(entry.observed ?? -1, entry.state?.revision ?? -1)) {
        entry.observed = revision
        if (entry.state || entry.pending || entry.error) entry.wanted++
      }
    }
    const compact = !!id && this.ch.resourceViews
    if (compact) {
      const entry = this.entry(id)
      if (!this.active.has(id)) this.observe(id, true)
      if (!background) entry.editors = (entry.editors ?? 0) + 1
    }
    this.active.set(id, (this.active.get(id) ?? 0) + 1)
    if (!background) this.foreground++
    this.unsubscribeImport ??= subscribeSkillCatalog(this.checkImport)
    this.checkImport()
    // 重连先让出带宽给历史和交互；缓存只能显示，不能确认命令、选库或偏好写入。
    let cancel: (() => void) | undefined
    if (compact && background) {
      if (this.sessions.get(id)?.knowledgeReview) this.schedule(false)
    } else if (background && !this.read && !this.pending) {
      if (id && this.sessions.get(id)?.knowledgeReview) this.schedule(false)
      const start = () => {
        cancel = undefined
        if (this.read || this.pending) return
        if (id && this.ch.configWarmupAt && this.store.getState().source === "cache") return
        this.schedule()
      }
      const delay = (this.ch.configWarmupAt ?? 0) - Date.now()
      if (delay > 0) {
        const handle = setTimeout(start, delay)
        cancel = () => clearTimeout(handle)
      } else if (typeof requestIdleCallback === "function" && typeof cancelIdleCallback === "function") {
        const handle = requestIdleCallback(start, { timeout: 800 })
        cancel = () => cancelIdleCallback(handle)
      } else {
        const handle = setTimeout(start, 32)
        cancel = () => clearTimeout(handle)
      }
    } else this.schedule(!background)
    return () => {
      cancel?.()
      if (!background) this.foreground--
      const n = this.active.get(id) ?? 0
      if (n <= 1) this.active.delete(id); else this.active.set(id, n - 1)
      if (compact) {
        const entry = this.sessions.get(id)
        if (!background && entry?.editors) entry.editors--
        if (n === 1) this.observe(id, false)
      }
      if (!this.active.size) { this.unsubscribeImport?.(); this.unsubscribeImport = undefined }
    }
  }
  expertIdentity(session: string, id: string, revision = 0) {
    const entry = session ? this.sessions.get(session) : undefined
    const state = entry?.state, summary = entry?.summary
    const current = state && state.revision >= revision ? state : undefined
    const useSummary = summary && summary.revision >= Math.max(revision, entry?.observed ?? 0) &&
      (!current || summary.revision > current.revision || summary.instance > current.instance)
    const role = useSummary ? summary.role : current?.role
    const activeId = role?.id ?? (useSummary ? "" : id)
    const view = expertView(this.config?.roles, activeId, role, !useSummary && current?.missingExpertKnowledge, this.ch.design?.available())
    if (!this.config && !role && activeId) view.name = this.store.getState().config?.experts?.find(row => row.id === activeId)?.name ?? view.name
    return view
  }
  experts(session: string, id: string, revision = 0) {
    const view = this.expertIdentity(session, id, revision)
    const activeId = view.id
    if (session && activeId && activeId !== "monkeyai-design" && this.confirmedExperts && !this.config?.roles.complete) {
      view.deleted = !this.confirmedExperts.has(activeId)
    }
    const error = this.configError ? "设备目录加载失败" : this.expertError || view.error
    // 已有聊天只订阅摘要时不会预取目录，不能让设计偏好一直等待一个未发出的请求。
    const needsDirectory = !session || !this.ch.resourceViews || !!this.sessions.get(session)?.editors
    const loading = !!this.pending || !!this.expertRefresh || (needsDirectory && !this.config && !error)
    return { ...view, error, refreshing: !!this.expertRefresh, loading }
  }
  async refreshExperts() {
    const ch = this.ch
    if (!ch.skillConfig || ch.connectionSignal?.aborted) throw new Error("设备连接已断开。")
    // 管理页变更和选择器手动刷新共享状态。旧目录可回显，但不能确认新选择。
    const { signal } = this.configReads
    const request = readResourceConfig(ch, true, "expert", this.acceptSettings, signal)
    this.expertRefresh = request
    this.expertError = ""
    this.emit()
    try {
      const directory = await request
      signal.throwIfAborted()
      if (this.expertRefresh !== request) return
      this.setConfig(directory)
      this.configError = ""
    } catch (error) {
      if (!signal.aborted && !this.rejectDenied(error) && this.expertRefresh === request) this.expertError = "设备专家目录刷新失败"
      throw error
    } finally {
      if (this.expertRefresh === request) {
        this.expertRefresh = undefined
        this.emit()
      }
    }
  }
  // 历史可能比资源回执先升版。仅供菜单在补读期间原位展示，发送和写入仍只认已追上版本的视图。
  menuPreview(id: string, expert: string, revision = 0) {
    const entry = this.sessions.get(id), state = entry?.state, config = this.config
    if (!id || !entry || !state || !config || !this.ch.skillConfig || !this.ch.canWrite || this.ch.connectionSignal?.aborted ||
      entry.invalidated || entry.error || entry.ruleUnknown || entry.connectorUnknown || entry.knowledgeReview ||
      state.error || (state.expert?.id ?? "") !== expert) return
    const observed = entry.observed ?? 0
    if (state.revision >= Math.max(revision, observed)) return
    // watch 在渲染后才收到历史版本；若补读已结束却仍落后，交回原来的错误和重试入口。
    if (revision <= observed && !entry.pending && entry.read === entry.wanted) return
    const connectors = !this.connectorError && !config.connectors.error
      ? projectConnectors(config.connectors, expert, [], state.connectors) : undefined
    return {
      rules: !this.ruleError && !config.rules.error ? projectRules(config.rules, expert, undefined, state) : undefined,
      connectors: connectors && { ...connectors, checks: this.connectorChecks(id, connectors) },
      skills: config.skillError ? undefined : { ...projectSkills(config, state, expert), state },
      knowledge: state.knowledge,
    }
  }
  // 来源聊天的显式开关只需与目录核对。不要激活会话、带入默认偏好或暴露连接信息。
  scheduleDirectory() {
    const config = this.config
    const loading = this.read !== this.wanted || !!this.pending || !!this.ruleRefresh || !!this.connectorRefresh || (!config && !this.configError)
    return {
      loading,
      rules: config && !loading && !this.ruleError && !config.rules.error ? config.rules.items : undefined,
      local: config && !loading && !this.connectorError && config.connectors.localComplete
        ? config.connectors.local.map(row => row.key) : undefined,
    }
  }
  rules(id: string, expert: string, choices?: RuleChoices, revision = 0, frozen = false) {
    const entry = id ? this.sessions.get(id) : undefined
    const directory = this.config?.rules
    const state = entry?.state
    const stale = id && (!state || state.revision < Math.max(revision, entry?.observed ?? 0) || entry?.ruleUnknown)
    const preview = this.draftExpert?.id === expert ? this.draftExpert.rules : undefined
    const loading = !!this.pending || !!entry?.pending || !!this.ruleRefresh || (!directory && !this.configError)
    const error = this.configError
      ? "设备规则读取失败"
      : this.ruleError ||
        directory?.error ||
        (entry?.error || entry?.ruleUnknown || (!loading && stale) ? "未确认当前会话的规则，请刷新。" : "")
    const items = directory && !stale
      ? projectRules(frozen && !id ? { ...directory, enabled: {} } : directory, expert, choices, state, preview) : []
    return {
      items,
      loading,
      error,
      writing: entry?.ruleWriting,
      unconfirmed: !!entry?.ruleUnknown,
      changingDefault: this.ruleDefault,
      defaultEdits: !id ? this.store.getState().edits.filter(e => e.resource.startsWith("rule/")) : [],
    }
  }
  private ruleDefault?: string
  private ruleRefresh?: Promise<void>
  private ruleError = ""
  openRules(session: string) {
    if (this.ch.connectionSignal?.aborted) return
    this.loadForMenu()
    const entry = this.sessions.get(session)
    if (session && entry && !entry.pending && !entry.ruleWriting) {
      entry.wanted++
      void this.loadSession(session)
    }
    if (this.config?.rules.error && !this.pending && !this.ruleRefresh) void this.refreshRules().catch(() => {})
  }
  async refreshRules(session = "", sync = true) {
    const ch = this.ch
    if (!ch.skillConfig || ch.connectionSignal?.aborted) throw new Error("设备连接已断开。")
    if (!this.ruleRefresh) {
      const { signal } = this.configReads
      this.ruleRefresh = readResourceConfig(ch, sync, "rule", this.acceptSettings, signal)
        .then((directory) => {
          signal.throwIfAborted()
          this.setConfig(directory)
          this.configError = ""
          this.ruleError = ""
          if (this.config?.rules.error) throw new Error(this.config.rules.error)
        })
        .catch((err) => {
          this.rejectDenied(err)
          this.ruleError = "设备规则同步失败，请刷新。"
          throw err
        })
        .finally(() => {
          this.ruleRefresh = undefined
          this.emit()
        })
      this.emit()
    }
    await this.ruleRefresh
    if (session) {
      const entry = this.entry(session)
      await entry.pending
      if (ch.connectionSignal?.aborted || this.sessions.get(session) !== entry) return
      entry.wanted++
      await this.loadSession(session)
    }
  }
  async changeRuleDefault(id: string, enabled: boolean) {
    const ch = this.ch,
      view = this.rules("", "")
    const item = view.items.find((r) => r.id === id)
    if (
      this.ruleDefault ||
      view.loading ||
      view.error ||
      !item ||
      item.local ||
      item.required ||
      !ch.skillConfig ||
      !ch.canWrite ||
      ch.connectionSignal?.aborted
    )
      throw new Error("当前不能修改这条规则的默认设置。")
    this.ruleDefault = id
    try {
      await this.writeDefault(id, enabled)
    } catch {
      if (ch.defaultViews) throw new Error("默认规则设置未确认。")
      this.ruleError = "默认设置未确认，请刷新核对。"
      throw new Error(this.ruleError)
    } finally {
      this.ruleDefault = undefined
      this.emit()
    }
  }
  refreshDirtyCatalog() {
    if (this.catalogDirty) return this.readSettings()
  }
  // 核对其他资源期间，只关注草稿目录和专家，不受其他会话的运行状态推送影响。
  draftResourcesGuard() {
    const config = this.config, expert = this.draftExpert
    return () => !!config && this.config === config && this.draftExpert === expert && !this.catalogDirty && this.read === this.wanted
  }
  async draftRules(choices: RuleChoices) {
    await this.ruleRefresh
    await this.loadDirectory()
    if (
      this.ch.connectionSignal?.aborted ||
      !this.ch.canWrite ||
      !this.config ||
      this.configError ||
      this.ruleError ||
      this.ruleDefault ||
      this.catalogDirty ||
      this.read !== this.wanted
    )
      throw new Error("未能确认草稿规则，请刷新核对。")
    return draftRuleChanges(this.config.rules, choices)
  }
  async changeRule(session: string, id: string, enabled: boolean, revision: number) {
    const entry = this.sessions.get(session),
      before = entry?.state,
      view = this.rules(session, "", undefined, revision)
    const item = view.items.find((r) => r.id === id)
    if (
      !session ||
      !entry ||
      !before ||
      view.error ||
      view.loading ||
      view.writing ||
      !item ||
      item.required ||
      !this.ch.canWrite ||
      this.ch.connectionSignal?.aborted
    )
      throw new Error("当前会话不能修改这条规则。")
    entry.ruleWriting = id
    this.emit()
    try {
      const raw = await this.ch.request("_monkeyai/session/resources/set", {
        sessionId: session,
        change: { kind: "resource", id, enabled },
        _meta: { expectedRevision: before.revision },
      })
      const next = skillState(raw, session)
      if (
        this.ch.connectionSignal?.aborted ||
        this.sessions.get(session) !== entry ||
        next.revision < before.revision ||
        next.ruleEnabled[id] !== enabled
      )
        throw new Error()
      this.accept(entry, next)
      if (entry.state?.ruleEnabled[id] !== enabled) throw new Error()
      return next.revision
    } catch {
      // 不重试写操作；只读当前会话，未取得快照时不允许按猜测的选择发消息。
      if (!this.ch.connectionSignal?.aborted && this.sessions.get(session) === entry) {
        entry.ruleUnknown = true
        entry.wanted++
        this.schedule()
      }
      throw new Error("规则修改结果未确认，请核对当前会话。")
    } finally {
      entry.ruleWriting = undefined
      this.emit()
    }
  }
  private connectorRefresh?: Promise<void>
  private connectorError = ""
  private connectorWrite?: string
  get connectorUpdating() { return !!this.connectorWrite }
  private checks = new Map<string, number | false>()
  private connectorChecks(session: string, view: ConnectorView) {
    return new Map(view.connections.map(c => [c.key, this.checks.get(JSON.stringify([session, c.key, c.account?.id]))]))
  }
  connectors(session: string, expert: string, changes: ConnectorChange[] = [], revision = 0, frozen = false) {
    const entry = this.sessions.get(session),
      state = entry?.state,
      directory = this.config?.connectors
    const stale =
      !!session && (!state || state.revision < Math.max(revision, entry?.observed ?? 0) || entry?.connectorUnknown)
    const loading =
      !!this.pending || !!entry?.pending || !!this.connectorRefresh || (!directory && !this.configError)
    const error =
      this.connectorError ||
      directory?.error ||
      (this.configError
        ? "设备连接器读取失败"
        : entry?.error || (!loading && stale)
          ? "当前会话的连接器尚未确认。"
          : "")
    const preview = !session && this.draftExpert?.id === expert ? this.draftExpert.connectors : undefined
    const incomplete = !!this.ch.scheduleConnector && !!state && !!directory && !error && !stale &&
      needsScheduleConnector(directory, state.connectors)
    const schedule = incomplete && !entry?.invalidated ? entry?.schedule : undefined
    const source = schedule?.menu !== undefined && state ? { ...state.connectors, schedule: schedule.menu } : state?.connectors
    const view =
      directory && !stale
        ? projectConnectors(directory, expert, changes, source, preview, frozen)
        : { connections: [], builtin: [] }
    const hasSchedule = incomplete || view.connections.some(c => c.deviceSchedule)
    const updatingSchedule = hasSchedule && !!state?.connectors.updating
    return {
      ...view,
      catalogReady: directory?.catalogReady === true,
      scheduleTarget: schedule?.target,
      schedulePending: updatingSchedule || (!!schedule && !schedule.failed && schedule.menu === undefined),
      scheduleFailed: !!schedule?.failed || (hasSchedule && !updatingSchedule && (!!state?.error || !!entry?.invalidated)),
      loading,
      error,
      checks: this.connectorChecks(session, view),
      writing: this.connectorWrite,
      unconfirmed: !!entry?.connectorUnknown,
      updating: state?.connectors.updating,
    }
  }
  // 仅在已有会话的连接器菜单展开时读取。关闭、实例切换和同版本的新快照都会废弃在途结果。
  loadScheduleConnector(target: ScheduleConnectorTarget) {
    const entry = this.sessions.get(target.sessionId), slot = entry?.schedule, read = this.ch.scheduleConnector
    if (!entry || !slot || slot.target !== target || !read || entry.pending || this.ch.connectionSignal?.aborted ||
        this.connectors(entry.id, "").scheduleTarget !== target) return
    slot.controller?.abort()
    const controller = new AbortController()
    slot.controller = controller
    slot.failed = false
    slot.menu = undefined
    this.emit()
    void read(target, controller.signal).then(menu => {
      if (!controller.signal.aborted) slot.menu = menu
    }, () => {
      if (!controller.signal.aborted) slot.failed = true
    }).finally(() => {
      if (!controller.signal.aborted) this.emit()
    })
    return () => controller.abort()
  }
  openConnectors(session: string) {
    if (this.ch.connectionSignal?.aborted) return
    this.loadForMenu()
    const entry = this.sessions.get(session)
    if (session && entry && !entry.pending && !this.connectorWrite) {
      entry.wanted++
      void this.loadSession(session)
    }
    if (this.config?.connectors.error && !this.pending && !this.connectorRefresh)
      void this.refreshConnectors().catch(() => {})
  }
  async refreshConnectors(session = "", sync = true) {
    const ch = this.ch
    if (!ch.skillConfig || !ch.canWrite || ch.connectionSignal?.aborted) throw new Error("设备资源未授权。")
    if (!this.connectorRefresh) {
      const { signal } = this.configReads
      this.connectorRefresh = readResourceConfig(ch, sync, "connector", this.acceptSettings, signal)
        .then((directory) => {
          signal.throwIfAborted()
          this.setConfig(directory)
          this.configError = ""
          this.connectorError = ""
          if (this.config?.connectors.error) throw new Error(this.config.connectors.error)
        })
        .catch((err) => {
          this.rejectDenied(err)
          this.connectorError = "设备连接器同步失败，请刷新。"
          throw new Error(this.connectorError)
        })
        .finally(() => {
          this.connectorRefresh = undefined
          this.emit()
        })
      this.emit()
    }
    await this.connectorRefresh
    if (session) await this.readConnections(session)
  }
  private async readConnections(session: string) {
    const entry = this.entry(session)
    await entry.pending
    if (this.sessions.get(session) !== entry || this.ch.connectionSignal?.aborted)
      throw new Error("设备或会话已切换。")
    entry.wanted++
    await this.loadSession(session)
    if (!entry.state || entry.error || entry.connectorUnknown) throw new Error("请重新核对会话连接器。")
  }
  private async validateConnector(
    view: ConnectorView,
    change: ConnectorChange,
    client: ConnectorClient,
    signal: AbortSignal
  ) {
    if (change.kind === "mcp_tool") {
      const item = view.connections.find((c) => c.key === change.server)
      if (item?.lookup) {
        item.tools = item.project(await connectorTools(client, item, signal), true)
        item.lookup = undefined
      }
    }
    return connectorTarget(view, change)
  }
  async draftConnectors(expert: string, changes: ConnectorChange[], client: ConnectorClient) {
    await this.connectorRefresh
    await this.loadDirectory()
    const config = this.config,
      view = this.connectors("", expert, changes)
    if (
      !this.ch.canWrite ||
      !this.ch.skillConfig ||
      !config ||
      view.error ||
      view.writing ||
      this.ch.connectionSignal?.aborted
    )
      throw new Error("请在「＋ → 连接器」中刷新或清除选择。")
    const signal = this.ch.connectionSignal ?? new AbortController().signal
    for (const c of changes) {
      // 已显式关闭的服务可保留工具偏好，但仍需确认工具属于当前凭证。
      if (c.kind === "mcp_tool") {
        const s = view.connections.find((s) => s.key === c.server)
        if (s && !s.selected && changes.some((v) => v.kind === "resource" && v.id === s.change.id && !v.enabled))
          s.selected = true
      }
      const item = await this.validateConnector(view, c, client, signal)
      if (
        item?.personal &&
        (c.kind === "mcp_tool" || (c.kind === "resource" && c.enabled)) &&
        !changes.some((v) => v.kind === "connector_credential" && v.connectorId === item.server)
      )
        throw new Error("草稿未绑定凭证，请在「＋ → 连接器」中重新选择。")
    }
    const unresolved = this.connectors("", expert, changes).connections.find((c) => c.selected && c.authIssue)
    if (unresolved) throw new Error(unresolved.name + "：" + unresolved.authIssue + "，请在「＋ → 连接器」中处理。")
    if (this.config !== config || this.catalogDirty || this.read !== this.wanted || signal.aborted)
      throw new Error("连接器目录已更新，请重新核对。")
    return changes
  }
  // 定时任务只记住用户亲自选的凭据。设备端的默认开关和聊天偏好是另外两种写入。
  private async rememberScheduleCredential(
    { connectorId, credentialId }: Extract<ConnectorChange, { kind: "connector_credential" }>,
    before: SkillDirectory, current: () => boolean, apply: () => boolean, signal: AbortSignal
  ) {
    const ch = this.ch, previous = before.connectors.prefs.bindings.get(connectorId)
    const minimum = before.viewRevision + 1
    const unconfirmed = () => new Error("schedule_credential_unconfirmed")
    const resume = ch.deferConfigNotifications?.()
    let refresh = previous !== credentialId
    let reply: unknown
    try {
      try {
        reply = await ch.request("_monkeyai/preferences/connector-credential/set", { connectorId, credentialId }, signal)
      } catch (error) {
        // 明确拒绝不按成功处理。传输中断则只能核对，不能再次写入。
        if (signal.aborted || (object(error) && typeof error.code === "number")) {
          refresh = false
          throw unconfirmed()
        }
      }
      if (object(reply) && reply.connectorId === connectorId && reply.credentialId === credentialId &&
          validVersion(reply.viewRevision) && reply.viewRevision >= minimum) {
        // 广播通常先于回执。先让仍有效的草稿落笔，不能让自己的刷新作废来源资源预览。
        const settings = this.settings, viewRevision = reply.viewRevision
        if (!current() || this.config !== before || this.read !== this.wanted || !settings?.connectors ||
            settings.viewRevision !== before.viewRevision || !apply()) throw unconfirmed()
        // 回执仅改变默认绑定，不能把计划里的启用状态写入新聊天偏好。换号时只有该服务的工具例外失效。
        const directory = before.connectors, tools = new Map(directory.prefs.tools)
        if (previous !== credentialId) tools.delete("server/" + connectorId)
        const bindings = new Map(settings.connectors.bindings).set(connectorId, credentialId)
        this.settings = { ...settings, viewRevision, connectors: { ...settings.connectors, bindings } }
        this.setConfig({ ...before, viewRevision, connectors: {
          ...directory, prefs: { ...directory.prefs, tools, bindings: new Map(bindings) },
        } })
        refresh = false
        return
      }
    } finally {
      resume?.()
      if (refresh && !signal.aborted && this.read === this.wanted) this.refreshSettings()
    }
    // 旧绑定碰巧相同、明确矛盾的回执、同名但已换版或已撤销的账号均不能确认本次选择。
    if (signal.aborted || previous === credentialId || !current() || (object(reply) &&
        ((reply.connectorId !== undefined && reply.connectorId !== connectorId) ||
         (reply.credentialId !== undefined && reply.credentialId !== credentialId) ||
         (reply.viewRevision !== undefined && (!validVersion(reply.viewRevision) || reply.viewRevision < minimum)))))
      throw unconfirmed()
    const settings = await this.readSettings(minimum).catch(() => undefined)
    const after = this.config
    const account = (dir: SkillDirectory) => dir.connectors.services.find(c => c.id === connectorId && c.mode === "independent")
      ?.accounts.find(a => a.id === credentialId)
    const tested = account(before), actual = after && account(after)
    if (!settings || !after?.connectors.catalogReady || after.viewRevision !== settings.viewRevision ||
        settings.connectors?.bindings.get(connectorId) !== credentialId || !tested || !actual ||
        tested.revision !== actual.revision || JSON.stringify(tested.version) !== JSON.stringify(actual.version) ||
        this.read !== this.wanted || !current() || !apply()) throw unconfirmed()
  }
  async changeConnector(
    session: string,
    expert: string,
    choices: ConnectorChange[],
    revision: number,
    change: ConnectorChange,
    client: ConnectorClient,
    current: () => boolean,
    requiredTool?: string,
    frozen = false,
    plan?: ScheduleConnectorEdit
  ) {
    const ch = this.ch,
      entry = this.sessions.get(session),
      before = entry?.state,
      view = this.connectors(session, expert, choices, revision, frozen)
    const scope = plan?.source.scope.slice()
    const active = () => current() && (!plan || (!session && !!plan.user && plan.source === ch.schedules &&
      scope?.[1] === plan.user && scope.every((part, index) => part === plan.source.scope[index]) &&
      !!ch.canWrite && !!ch.skillConfig && !ch.connectionSignal?.aborted))
    if (
      !active() ||
      (plan && !view.catalogReady) ||
      !ch.canWrite ||
      !ch.skillConfig ||
      ch.connectionSignal?.aborted ||
      view.loading ||
      view.error ||
      view.writing ||
      entry?.ruleWriting ||
      (session && (!entry || !before))
    )
      throw new Error("当前无法修改连接器。")
    const signal = ch.connectionSignal ?? new AbortController().signal,
      dir = this.config
    const ensureCurrent = () => {
      if (
        !active() ||
        !ch.canWrite ||
        signal.aborted ||
        this.config !== dir ||
        this.catalogDirty ||
        this.read !== this.wanted ||
        (session &&
          (this.sessions.get(session) !== entry ||
            entry?.state?.revision !== before?.revision ||
            entry?.state?.instance !== before?.instance ||
            entry?.state?.preferencesRevision !== before?.preferencesRevision ||
            (entry?.observed ?? 0) > (before?.revision ?? 0)))
      )
        throw new Error("会话或连接器已变化，请重新选择。")
    }
    this.connectorWrite = changeKey(change)
    this.emit()
    try {
      const item = await this.validateConnector(view, change, client, signal)
      ensureCurrent()
      // 完整快照也可能在同一配置修订内更新工具策略；不能按点击前的开关状态继续提交。
      if (item?.deviceSchedule && (entry?.state !== before || view.schedulePending || view.scheduleFailed || entry?.invalidated || view.updating))
        throw new Error("请重新核对定时工具。")
      if (item?.deviceSchedule && view.scheduleTarget) {
        const slot = entry?.schedule, caller = slot?.controller?.signal, read = ch.scheduleConnector
        if (!read || !slot?.menu || slot.target !== view.scheduleTarget || !caller || caller.aborted)
          throw new Error("请重新核对定时工具。")
        // 当前控制通道只接受 expectedRevision。提交前还要核对内置目录，不能把旧工具写给同名新服务。
        const menu = slot.menu
        const fresh = await read(slot.target, caller).catch(() => null)
        ensureCurrent()
        const tool = change.kind === "mcp_tool" ? fresh?.tools.find(t => t.name === change.name) : undefined
        if (caller.aborted || entry?.schedule !== slot || entry.invalidated || !fresh ||
            fresh.revision !== menu.revision || fresh.locked || fresh.selected !== menu.selected ||
            (change.kind === "mcp_tool" && (!fresh.selected || !tool || tool.locked ||
              tool.selected !== menu.tools.find(old => old.name === change.name)?.selected))) {
          if (!caller.aborted && entry?.schedule === slot) { slot.menu = undefined; slot.failed = true }
          throw new Error("定时工具已变化，请重新核对。")
        }
      }
      if (
        item?.server &&
        (change.kind === "connector_credential" || (change.kind === "resource" && change.enabled))
      ) {
        const credential = change.kind === "connector_credential" ? change.credentialId : item.account?.id
        const slot = JSON.stringify([session, item.key, credential])
        let count: number
        try {
          count = (await connectorTools(client, item, signal, true, credential, requiredTool)).length
        } catch (e) {
          ensureCurrent()
          this.checks.set(slot, false)
          throw e
        }
        ensureCurrent()
        this.checks.set(slot, count)
      }
      if (!session) {
        const next = replaceConnectorChange(choices, change, item)
        // 普通聊天草稿只随 session/new 提交。启用或选工具也会固定账号，但不等于主动选择凭据。
        if (!plan) return next
        if (change.kind === "connector_credential") {
          if (!dir || !validVersion(dir.viewRevision) || this.connectorRefresh || this.pending ||
              !this.settings?.connectors || this.settings.viewRevision !== dir.viewRevision) throw new Error("schedule_credential_unconfirmed")
          await this.rememberScheduleCredential(change, dir, active, () => plan.apply(next), signal)
        } else if (!plan.apply(next)) throw new Error("连接器选择已变化。")
        return
      }
      if (!entry || !before) throw new Error("未确认当前会话。")
      const scheduleInstance = item?.deviceSchedule ? before.instance : undefined
      try {
        const raw = await ch.request(
          "_monkeyai/session/resources/set",
          { sessionId: session, change, _meta: { expectedRevision: before.revision } },
          signal
        )
        const next = skillState(raw, session)
        if (
          signal.aborted ||
          this.sessions.get(session) !== entry ||
          next.revision < before.revision ||
          next.instance < before.instance ||
          (scheduleInstance !== undefined && next.instance !== scheduleInstance) ||
          next.preferencesRevision < before.preferencesRevision ||
          !confirmedConnector(next.connectors, change)
        )
          throw new Error()
        this.accept(entry, next)
        if (
          !entry.state ||
          (scheduleInstance !== undefined && entry.state.instance !== scheduleInstance) ||
          !confirmedConnector(entry.state.connectors, change) ||
          entry.state.revision < (entry.observed ?? 0)
        )
          throw new Error()
      } catch {
        if (!signal.aborted && this.sessions.get(session) === entry) {
          entry.connectorUnknown = true
          entry.wanted++
          this.schedule()
        }
        throw new Error("连接器修改结果未确认，请核对当前会话。")
      }
    } finally {
      this.connectorWrite = undefined
      this.emit()
    }
  }
  async verifyConnector(
    session: string,
    key: string,
    current: () => boolean,
    requiredTool?: string,
    account?: string
  ) {
    const check = () => {
      const entry = this.sessions.get(session),
        state = entry?.state?.connectors
      const view = this.connectors(session, ""),
        item = view.connections.find((c) => c.key === key)
      return (
        current() &&
        !this.ch.connectionSignal?.aborted &&
        !!entry && !entry.pending && entry.read === entry.wanted &&
        !view.error &&
        !!state &&
        !!item &&
        (!account || item.account?.id === account) &&
        loadedConnector(state, item, requiredTool)
      )
    }
    await this.readConnections(session)
    if (check()) return
    // 设备可能先确认偏好，再异步发布实际引擎工具快照。只等待推送，不重放启用或消息。
    await new Promise<void>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer)
        stop()
        if (check()) resolve()
        else reject(new Error("尚未确认所需工具已加载，请稍后重新检查。"))
      }
      const timer = setTimeout(finish, 8000)
      const stop = this.subscribe(() => {
        if (!current() || this.ch.connectionSignal?.aborted || check()) finish()
      })
    })
  }
  view(id: string, expert: string, choices?: SkillChoices, replaceDefaults = false, display?: SkillDisplay) {
    const entry = id ? this.sessions.get(id) : undefined
    const catchingUp = !!entry && (entry.state?.revision ?? -1) < (entry.observed ?? -1)
    const error = this.configError || this.config?.skillError || entry?.error || (catchingUp && !entry.pending && entry.read === entry.wanted ? "会话技能选择正在更新，请刷新后再试。" : "")
    const draft = !id && this.draftExpert?.id === expert ? this.draftExpert : undefined
    const directory = draft && this.config ? { ...this.config, expertSummaries: [draft] } : this.config
    const catalog: SkillCatalog | undefined = !catchingUp && directory && !directory.skillError && (!id || entry?.state)
      ? { ...projectSkills(directory, entry?.state, expert, choices, replaceDefaults, display), state: entry?.state } : undefined
    return { catalog, error, loading: !!this.pending || !!entry?.pending || (!error && !catalog) }
  }
  refresh(id: string) {
    this.wanted++; this.sync = true
    if (id) this.entry(id).wanted++
    this.schedule()
  }
  knowledge(id: string, expert: string, choices?: string[], revision = 0) {
    const entry = id ? this.sessions.get(id) : undefined
    const state = entry?.state
    const connected = !!this.ch.skillConfig && !this.ch.connectionSignal?.aborted
    const loading = connected && (id ? !entry || !!entry.pending || entry.read !== entry.wanted : !!this.pending || this.read !== this.wanted)
    const preview = this.config?.knowledge === this.draftConfig && this.draftExpert?.id === expert ? this.draftExpert.knowledge : undefined
    const scope = !connected ? undefined : !id ? this.draftConfig && draftKnowledge(this.draftConfig, expert, choices, preview)
      : !entry?.invalidated && state && state.revision >= Math.max(revision, entry?.observed ?? 0) ? state.knowledge : undefined
    const error = !connected ? "当前连接无法读取知识库选择。" : loading || scope ? "" : id
      ? "未能确认会话的知识库范围，请刷新。" : "未能确认设备默认选择或专家关联的知识库，请刷新。"
    const review = !!entry?.knowledgeReview
    return { scope, loading, saving: !!entry?.savingKnowledge, review, error, issue: state?.error ?? "" }
  }
  async draftKnowledgeForSend(expert: string, choices: string[]) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (this.ch.connectionSignal?.aborted || !this.ch.skillConfig || !this.ch.canWrite) break
      await this.loadDirectory()
      const view = this.knowledge("", expert, choices)
      if (!view.loading && !this.catalogDirty) return view.scope
    }
  }
  refreshKnowledge(id: string) {
    if (id) {
      const entry = this.entry(id)
      entry.wanted++
      if (entry.knowledgeReview) entry.knowledgeReview.manual = true
    } else this.wanted++
    this.schedule()
  }
  async changeKnowledge(id: string, base: KnowledgeScope, ids: string[]) {
    const entry = this.sessions.get(id), state = entry?.state
    const view = this.knowledge(id, "")
    if (!id || !this.ch.canWrite || !entry || !state || view.loading || view.saving || !sameKnowledge(view.scope, base))
      throw new Error("会话或知识库范围已变化，请核对后再修改。")
    const change = selectKnowledge(base, ids)
    entry.savingKnowledge = true
    this.emit()
    try {
      const value = await this.ch.request("_monkeyai/session/resources/set", { sessionId: id, change, _meta: { expectedRevision: state.revision } })
      const next = skillState(value, id)
      if (this.ch.connectionSignal?.aborted || this.sessions.get(id) !== entry || next.preferencesRevision < state.preferencesRevision ||
        !next.knowledge || !confirmsKnowledge(next.knowledge, base, change.ids))
        throw new Error("设备未确认本次知识库选择。")
      this.accept(entry, next)
      if (!sameKnowledge(entry.state?.knowledge, next.knowledge)) throw new Error("会话配置已变化。")
      entry.knowledgeReview = undefined
      return next.revision
    } catch (error) {
      // 可能已经写入。仅补读原会话，不以新版本重发旧范围。
      if (this.sessions.get(id) === entry) {
        if (confirmsKnowledge(this.knowledge(id, "").scope, base, change.ids)) entry.knowledgeReview = undefined
        else {
          entry.knowledgeReview = { target: { base, ids: change.ids } }
          entry.wanted++; this.schedule()
        }
      }
      throw error
    } finally {
      entry.savingKnowledge = false
      this.emit()
    }
  }
  async forAction(id: string, expert: string, choices?: SkillChoices, replaceDefaults = false): Promise<SkillCatalog> {
    if (!this.ch.skillConfig || !this.ch.canWrite || this.ch.connectionSignal?.aborted) throw new Error("当前连接不能使用技能。")
    this.checkImport()
    const entry = id ? this.entry(id) : undefined
    // 读写之间若收到设备更新，追上这次更新；持续变化时不猜测，也不自动重放写入。
    for (let attempt = 0; attempt < 2; attempt++) {
      await Promise.all([this.loadDirectory(), id ? this.loadSession(id) : undefined])
      if (this.ch.connectionSignal?.aborted) break
      const result = this.view(id, expert, choices, replaceDefaults)
      if (result.error) throw new Error(result.error)
      if (result.catalog && !this.catalogDirty && this.read === this.wanted && (!entry || entry.read === entry.wanted)) return result.catalog
    }
    throw new Error("设备技能或会话选择已变化，请核对后再发送。")
  }
  async reloadPackages() {
    // 只读已下载的设备包，不再同步服务器，也不重新下载。
    const previous = this.pending
    if (previous) await previous
    this.wanted++
    await this.loadDirectory()
    if (!this.config || this.configError) throw new Error(this.configError || "未能确认设备技能。")
  }
  pendingSkills(id: string): ReadonlySet<string> | undefined {
    return this.sessions.get(id)?.skillWrites?.ids
  }
  checkingSkillSelection(id: string) {
    const entry = this.sessions.get(id)
    return !!entry?.pending && !!entry.state && !entry.invalidated && !this.pending
  }
  async change(id: string, change: { id: string; enabled: boolean } | "confirm") {
    const entry = this.entry(id), before = entry.state
    if (!before || this.ch.connectionSignal?.aborted) throw new Error("无法确认当前会话的技能。")
    // 只锁正在保存的行。同一会话共用配置版本，下一项必须等上一项确认后再取版本。
    const queue = entry.skillWrites ??= { ids: new Set<string>(), tail: Promise.resolve() }
    const key = change === "confirm" ? change : change.id
    if (queue.ids.has(key)) throw new Error("该技能正在保存。")
    queue.ids.add(key)
    const write = queue.tail.then(async () => {
      const current = () => this.sessions.get(id) === entry && !this.ch.connectionSignal?.aborted
      if (!current()) throw new Error("会话已切换。")
      if (entry.pending || entry.read !== entry.wanted) await this.loadSession(id)
      if (this.pending) await this.pending
      const state = entry.state
      if (!current() || !state || entry.invalidated || entry.pending || entry.read !== entry.wanted || state.instance !== before.instance ||
          state.expert?.id !== before.expert?.id || state.revision < (entry.observed ?? 0)) throw new Error("无法确认当前会话的技能。")
      if (change !== "confirm") {
        const view = this.view(id, "")
        const skill = view.catalog?.catalog.find(item => item.id === change.id)
        if (view.loading || view.error || !skill || skill.fixed || state.review) throw new Error("技能已变化，请重新选择。")
        if (skill.enabled === change.enabled) return
      }
      try {
        const next = await changeSessionSkills(this.ch, id, state, change)
        if (!current() || next.instance !== state.instance) throw new Error("会话已切换。")
        this.accept(entry, next)
        if (!entry.state || entry.state.instance !== before.instance || entry.state.revision < (entry.observed ?? 0) ||
            (change === "confirm" ? entry.state.review : (entry.state.enabled[key] === true) !== change.enabled))
          throw new Error("设备未确认本次选择。")
      } catch (err) {
        // 结果不明时只补读本会话，不重放写入，也不重拉设备目录。
        if (current()) { entry.wanted++; this.schedule(false) }
        throw err
      }
    })
    queue.tail = write.catch(() => {})
    this.emit()
    try { await write } finally {
      queue.ids.delete(key)
      if (!queue.ids.size) entry.skillWrites = undefined
      this.emit()
    }
  }
  private draftPackages = new Set<Promise<unknown>>()
  private draftReload?: Promise<void>
  async changeDraft(skill: ComposerSkill, enabled: boolean, save: (id: string, enabled: boolean) => void) {
    if (!this.ch.canWrite || !this.ch.skillConfig || this.ch.connectionSignal?.aborted || skill.fixed) throw new Error("当前连接不能更改技能。")
    save(skill.id, enabled)
    if (enabled && skill.prepareId) {
      const ready = this.ch.request("_monkeyai/resources/skills/prepare", { id: skill.prepareId })
      this.draftPackages.add(ready)
      try { await ready } finally { this.draftPackages.delete(ready) }
      // 同批准备的包共用一次目录刷新。刷新开始后才就绪的包不能复用这次读取。
      await (this.draftReload ??= Promise.allSettled(this.draftPackages).then(() => {
        this.draftReload = undefined
        return this.reloadPackages()
      }))
    }
  }
  async prepare(id: string, expert: string, choices: SkillChoices | undefined, picked: ComposerSkill, draftEnable: (key: string, enabled: boolean) => void, current: () => boolean, replaceDefaults = false, expectedVersion?: string) {
    const { items, state } = await this.forAction(id, expert, choices, replaceDefaults)
    const item = items.find(s => s.id === picked.id && (!picked.command || s.command === picked.command))
    if (state?.review) throw new Error("请先在「+ → 技能」中确认旧会话的选择。")
    if (!current() || !item || !this.ch.canWrite || !this.ch.skillConfig) throw new Error("技能或会话已变化，请重新选择。")
    if (expectedVersion && item.version !== expectedVersion) throw new Error("技能版本已变化。")
    if (!item.enabled) {
      if (id) await this.change(id, { id: item.id, enabled: true })
      else { draftEnable(item.id, true); choices = { ...choices, [item.id]: true } }
    }
    if (!current()) throw new Error("会话已切换。")
    let preparedCommand: string | undefined
    if (item.prepareId && (!item.command || !id)) {
      const receipt = await this.ch.request("_monkeyai/resources/skills/prepare", { id: item.prepareId })
      if (!current()) throw new Error("会话已切换。")
      // 普通连接仅收到 {}。有明细时还要比对包身份，不能拿另一个版本补全原草稿。
      if (expectedVersion && object(receipt) && ("id" in receipt || "version" in receipt || "command" in receipt)) {
        if (receipt.id !== item.prepareId || receipt.version !== expectedVersion || typeof receipt.command !== "string" || !receipt.command) throw new Error("未确认技能版本。")
        preparedCommand = receipt.command
      }
      await this.reloadPackages()
    }
    const catalog = expectedVersion ? await this.forAction(id, expert, choices, replaceDefaults) : this.view(id, expert, choices, replaceDefaults).catalog
    const resolved = catalog?.items.find(s => s.id === item.id)
    if (!resolved?.command || (item.command && item.command !== resolved.command)) throw new Error("技能命令已变化，或不能用 / 直接调用。")
    if (expectedVersion && (resolved.version !== expectedVersion || resolved.prepareId || !resolved.enabled ||
        (preparedCommand && resolved.command !== preparedCommand))) throw new Error("未确认技能版本或命令。")
    return { id: item.id, command: resolved.command }
  }
  receive(method: string, params: Record<string, unknown>) {
    if (this.ch.connectionSignal?.aborted) return
    if (method === "_monkeyai/config/changed") {
      this.rememberModels()
      if (this.ch.defaultViews && params.defaults === true && this.config) {
        this.defaultNotices++
        this.reconcileDefaults()
        return
      }
      // 绑定账号以及准备技能包完成时还会发无分区通知。保留失效信号，
      // 下次实际使用目录时再读，不让它抢在偏好回执之前触发全集下载。
      if (this.config && (this.preparing.size || (this.compactWrites && this.bindings.size))) {
        const [prepared] = this.preparing
        if (prepared && !this.bindings.size) this.preparing.delete(prepared)
        this.catalogDirty = true
        return
      }
      this.invalidateCatalog(); return
    }
    if (method === "_monkeyai/resources/skills/packages/changed") {
      if (this.ch.defaultViews && this.settings?.skills && this.config && Array.isArray(params.items)) {
        const skills = this.settings.skills, failed = new Set(skills.failed)
        let changed = false
        for (const p of params.items) {
          if (!object(p) || typeof p.resourceId !== "string" || !p.resourceId.startsWith("skill/server/") ||
            (p.status !== "ready" && p.status !== "failed")) continue
          const item = this.config.server.skills.find(s => s.resourceId === p.resourceId)
          if (!item || item.version !== p.packageVersion) continue
          changed = true
          toggle(failed, skillId(p.resourceId), p.status === "failed")
          if (p.status === "ready") this.catalogDirty = true
          else this.preparing.delete(p.resourceId)
        }
        if (!changed) return
        this.settings = { ...this.settings, skills: { ...skills, failed } }
        this.emit()
        return
      }
      // 进度字节变化不会改变命令名；只有包的最终状态才需要重新取目录。
      if (Array.isArray(params.items) && params.items.some(p => object(p) && (p.status === "ready" || p.status === "failed"))) this.invalidateCatalog()
      return
    }
    const id = params.sessionId
    if (typeof id !== "string" || !id) return
    if (method === "_monkeyai/session/deleted") {
      this.sessions.get(id)?.schedule?.controller?.abort()
      for (const slot of this.checks.keys()) if (JSON.parse(slot)[0] === id) this.checks.delete(slot)
      if (this.sessions.delete(id)) this.emit(); return
    }
    const entry = this.sessions.get(id) ?? (this.active.has(id) ? this.entry(id) : undefined)
    if (method === "_monkeyai/session/resources/invalidated" && entry) {
      // 设备无法推送完整偏好时只给版本下限。不能当成清空，也不能再按旧范围修改。
      const { instance, configurationRevision: revision, preferencesRevision } = params
      if (params.reason !== "resource_view_too_large" || !validVersion(instance) || !validVersion(revision) ||
        !validVersion(preferencesRevision) || revision < (entry.observed ?? 0)) return
      const floor = { instance, revision, preferencesRevision }
      const prior = entry.invalidated ?? entry.state ?? entry.knowledgeReview?.prior
      if (prior && (!coversVersion(floor, prior) || coversVersion(prior, floor))) return
      entry.invalidated = floor
      entry.schedule?.controller?.abort()
      entry.observed = revision
      entry.wanted++
      this.emit()
      if (this.active.has(id)) this.schedule(false)
      return
    }
    if (method === "_monkeyai/session/resources/changed" && entry) {
      if (this.ch.resourceViews) return this.receiveSummary(id, params, true)
      try { this.accept(entry, skillState(params, id)); this.emit() }
      catch { entry.wanted++; this.schedule(false) }
    }
  }
}

const libraries = new WeakMap<DeviceChannel, DeviceSkillLibrary>()
export function deviceSkillLibrary(ch: DeviceChannel) {
  let library = libraries.get(ch)
  if (!library) { library = new DeviceSkillLibrary(ch); libraries.set(ch, library) }
  return library
}
export function receiveDeviceSkills(ch: DeviceChannel, method: string, params: unknown) {
  if (object(params)) libraries.get(ch)?.receive(method, params)
  else if (method === "_monkeyai/config/changed") libraries.get(ch)?.receive(method, {})
}
