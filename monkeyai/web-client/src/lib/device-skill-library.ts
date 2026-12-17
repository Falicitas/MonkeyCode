import type { DeviceChannel } from "./device-connection"
import { expertView } from "./device-experts.ts"
import { draftRuleChanges, projectRules, type RuleChoices } from "./device-rules.ts"
import { catalogFields, changeSessionSkills, projectSkills, readResourceConfig, readSkillDirectory, readSkillSession, skillState, type ComposerSkill, type SkillCatalog, type SkillChoices, type SkillDirectory, type SkillState } from "./device-skills.ts"
import { changeKey, confirmedConnector, connectorDependencies, connectorTarget, connectorTools, loadedConnector, projectConnectors, replaceConnectorChange, type ConnectorChange, type ConnectorView, type Dependencies } from "./device-connectors.ts"
import type { ConnectorClient } from "./workspace-connectors"
import { getSkillCatalogRevision, subscribeSkillCatalog } from "./workspace-skills.ts"
import { confirmsKnowledge, draftKnowledge, sameKnowledge, selectKnowledge, type knowledgeDirectory, type KnowledgeScope } from "./device-knowledge.ts"

type ResourceVersion = Pick<SkillState, "instance" | "revision" | "preferencesRevision">
const validVersion = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0
function coversVersion(state: ResourceVersion, floor: ResourceVersion) {
  return state.revision >= floor.revision && (state.instance > floor.instance ||
    (state.instance === floor.instance && state.preferencesRevision >= floor.preferencesRevision))
}

type SessionEntry = {
  state?: SkillState; pending?: Promise<void>; error?: string; wanted: number; read: number; observed?: number
  ruleWriting?: string; ruleUnknown?: boolean; connectorUnknown?: boolean
  invalidated?: ResourceVersion
  savingKnowledge?: boolean
  knowledgeReview?: { target?: { base: KnowledgeScope; ids: string[] }; manual?: boolean; prior?: SkillState }
}
const message = (err: unknown) => err instanceof Error ? err.message : "读取设备技能失败，请刷新。"
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)

// 目录属于已授权的设备连接，使用偏好属于会话。关闭菜单不会丢失两者，断线后绝不沿用。
class DeviceSkillLibrary {
  private config?: SkillDirectory
  private confirmedExperts?: Set<string>
  private draftExpert?: { id: string; version: string; skills: Record<string, unknown>[]; rules?: Set<string>; connectors?: Dependencies; knowledge?: string[] }
  private draftConfig?: ReturnType<typeof knowledgeDirectory>
  private configError = ""
  private wanted = 1
  private read = 0
  private sync = false
  private pending?: Promise<void>
  private queued = false
  private version = 0
  private imported = getSkillCatalogRevision()
  private unsubscribeImport?: () => void
  private active = new Map<string, number>()
  private sessions = new Map<string, SessionEntry>()
  private interruptedKnowledge?: Set<string>
  private listeners = new Set<() => void>()
  private readonly ch: DeviceChannel
  constructor(ch: DeviceChannel) {
    this.ch = ch
    ch.connectionSignal?.addEventListener("abort", () => {
      for (const [id, entry] of this.sessions) {
        if (entry.savingKnowledge || entry.knowledgeReview) this.interruptedKnowledge?.add(id)
      }
      this.unsubscribeImport?.(); this.active.clear(); this.sessions.clear(); this.checks.clear()
      this.config = undefined; this.draftConfig = undefined; this.draftExpert = undefined; this.confirmedExperts = undefined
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
  snapshot = () => this.version
  private emit() { this.version++; for (const fn of this.listeners) fn() }
  private entry(id: string) {
    let item = this.sessions.get(id)
    if (!item) { item = { wanted: 1, read: 0 }; this.sessions.set(id, item) }
    return item
  }
  private schedule() {
    if (this.queued || !this.active.size || this.ch.connectionSignal?.aborted) return
    this.queued = true
    queueMicrotask(() => {
      this.queued = false
      if (!this.active.size || this.ch.connectionSignal?.aborted) return
      void this.loadDirectory()
      for (const id of this.active.keys()) if (id) void this.loadSession(id)
    })
  }
  private setKnowledgeDirectory(value: ReturnType<typeof knowledgeDirectory>) {
    if (!this.draftConfig || value.viewRevision >= this.draftConfig.viewRevision) this.draftConfig = value
  }
  private setConfig(value: SkillDirectory) {
    if (this.config && value.viewRevision < this.config.viewRevision) return
    this.config = value
    // 专家、规则和连接器刷新也会返回完整设备配置，选库必须跟随同一版目录。
    this.setKnowledgeDirectory(value.knowledge)
    if (value.roles.complete) this.confirmedExperts = value.roles.present
    if (this.draftExpert && value.roles.roles.get(this.draftExpert.id)?.version !== this.draftExpert.version) this.draftExpert = undefined
  }
  // 仅补齐已由设备确认可选、但尚未准备的草稿专家，不能改变既有会话的固定资源。
  previewExpert(id: string, version: string, skills: {id: string; name: string; description?: string; command_name?: string}[], rules?: {id:string}[], connectors?: unknown[], knowledge?: string[]) {
    if (!version || this.ch.connectionSignal?.aborted || this.config?.roles.roles.get(id)?.version !== version) return
    this.draftExpert = { id, version, rules: rules && new Set(rules.map(r => r.id)), skills: skills.map(s => ({id: "skill/server/" + s.id, name: s.command_name || s.name, title: s.name, description: s.description})) }
    if (connectors) this.draftExpert.connectors = connectorDependencies(connectors)
    if (knowledge) this.draftExpert.knowledge = knowledge
    this.emit()
  }
  private loadDirectory() {
    if (this.pending || this.read === this.wanted) return this.pending
    const version = this.wanted, sync = this.sync
    let received = false
    this.sync = false; this.configError = ""
    this.pending = readSkillDirectory(this.ch, sync, undefined, value => {
      if (!this.ch.connectionSignal?.aborted) { this.setConfig(value); this.emit() }
    }, value => {
      if (this.ch.connectionSignal?.aborted) return
      received = true
      this.setKnowledgeDirectory(value)
    }).then(value => {
      if (!this.ch.connectionSignal?.aborted) this.setConfig(value)
    }).catch(err => {
      if (!received) this.draftConfig = undefined
      this.config = undefined; this.configError = message(err)
    }).finally(() => {
      this.pending = undefined; this.read = version; this.emit()
      if (this.wanted !== version) this.schedule()
    })
    this.emit()
    return this.pending
  }
  private accept(entry: SessionEntry, next: SkillState) {
    if (next.revision < (entry.observed ?? 0)) return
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
    entry.state = next; entry.error = undefined; entry.ruleUnknown = false; entry.connectorUnknown = false
    if (!entry.knowledgeReview?.manual) entry.read = entry.wanted
  }
  private loadSession(id: string) {
    const entry = this.entry(id)
    if (entry.pending || entry.read === entry.wanted) return entry.pending
    const version = entry.wanted, prior = entry.state
    const checking = entry.knowledgeReview?.manual ? entry.knowledgeReview : undefined
    if (checking) checking.manual = false
    entry.error = undefined
    entry.pending = readSkillSession(this.ch, id).then(next => {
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
      if (entry.wanted !== version) this.schedule()
    })
    this.emit()
    return entry.pending
  }
  private checkImport = () => {
    const revision = getSkillCatalogRevision()
    if (revision !== this.imported) { this.imported = revision; this.wanted++; this.schedule() }
  }
  watch(id: string, revision?: number) {
    if (!this.ch.skillConfig || this.ch.connectionSignal?.aborted) return () => {}
    if (id && typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0) {
      const entry = this.entry(id)
      // 历史快照先报告了配置变化，而资源推送可能还在路上。只补读这条会话，不重拉目录。
      if (revision > Math.max(entry.observed ?? -1, entry.state?.revision ?? -1)) {
        entry.observed = revision
        if (entry.state || entry.pending || entry.error) entry.wanted++
      }
    }
    this.active.set(id, (this.active.get(id) ?? 0) + 1)
    this.unsubscribeImport ??= subscribeSkillCatalog(this.checkImport)
    this.checkImport(); this.schedule()
    return () => {
      const n = this.active.get(id) ?? 0
      if (n <= 1) this.active.delete(id); else this.active.set(id, n - 1)
      if (!this.active.size) { this.unsubscribeImport?.(); this.unsubscribeImport = undefined }
    }
  }
  experts(session: string, id: string, revision = 0) {
    const state = session ? this.sessions.get(session)?.state : undefined
    const current = state && state.revision >= revision && state.expert?.id === id ? state : undefined
    const view = expertView(this.config?.roles, id, current?.role, current?.missingExpertKnowledge)
    if (session && id && id !== "monkeyai-design" && this.confirmedExperts && !this.config?.roles.complete) {
      view.deleted = !this.confirmedExperts.has(id)
    }
    return { ...view, error: this.configError ? "设备目录加载失败" : view.error, loading: !!this.pending || (!this.config && !this.configError) }
  }
  async refreshExperts() {
    if (!this.ch.skillConfig || this.ch.connectionSignal?.aborted) throw new Error("设备连接已断开。")
    const result = await this.ch.skillConfig(true, this.ch.connectionSignal, "expert")
    if (this.ch.connectionSignal?.aborted) return
    this.setConfig(catalogFields(result))
    this.configError = ""
    this.emit()
  }
  rules(id: string, expert: string, choices?: RuleChoices, revision = 0) {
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
    const items = directory && !stale ? projectRules(directory, expert, choices, state, preview) : []
    return {
      items,
      loading,
      error,
      writing: entry?.ruleWriting,
      unconfirmed: !!entry?.ruleUnknown,
      changingDefault: this.ruleDefault,
    }
  }
  private ruleDefault?: string
  private ruleRefresh?: Promise<void>
  private ruleError = ""
  openRules(session: string) {
    if (this.ch.connectionSignal?.aborted) return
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
      this.ruleRefresh = readResourceConfig(ch, sync, "rule")
        .then((directory) => {
          ch.connectionSignal?.throwIfAborted()
          this.setConfig(directory)
          this.configError = ""
          this.ruleError = ""
          if (this.config?.rules.error) throw new Error(this.config.rules.error)
        })
        .catch((err) => {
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
    this.emit()
    try {
      await ch.request(
        "_monkeyai/resources/preferences/change",
        { change: { kind: "resource", id, enabled } },
        ch.connectionSignal
      )
      await this.refreshRules("", false)
      if (this.config?.rules.enabled[id] !== enabled) throw new Error("未确认默认设置。")
    } catch {
      this.ruleError = "默认设置未确认，请刷新核对。"
      throw new Error(this.ruleError)
    } finally {
      this.ruleDefault = undefined
      this.emit()
    }
  }
  // 核对其他资源期间，只关注草稿目录和专家，不受其他会话的运行状态推送影响。
  draftResourcesGuard() {
    const config = this.config, expert = this.draftExpert
    return () => !!config && this.config === config && this.draftExpert === expert && this.read === this.wanted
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
  private checks = new Map<string, string>()
  connectors(session: string, expert: string, changes: ConnectorChange[] = [], revision = 0) {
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
    const view =
      directory && !stale
        ? projectConnectors(directory, expert, changes, state?.connectors, preview)
        : { connections: [], builtin: [] }
    const checks = new Map(
      view.connections.map((c) => [c.key, this.checks.get(JSON.stringify([session, c.key, c.account?.id]))])
    )
    return {
      ...view,
      loading,
      error,
      checks,
      writing: this.connectorWrite,
      unconfirmed: !!entry?.connectorUnknown,
      updating: state?.connectors.updating,
    }
  }
  openConnectors(session: string) {
    if (this.ch.connectionSignal?.aborted) return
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
      this.connectorRefresh = readResourceConfig(ch, sync, "connector")
        .then((directory) => {
          ch.connectionSignal?.throwIfAborted()
          this.setConfig(directory)
          this.configError = ""
          this.connectorError = ""
          if (this.config?.connectors.error) throw new Error(this.config.connectors.error)
        })
        .catch(() => {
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
    if (this.config !== config || this.read !== this.wanted || signal.aborted)
      throw new Error("连接器目录已更新，请重新核对。")
    return changes
  }
  async changeConnector(
    session: string,
    expert: string,
    choices: ConnectorChange[],
    revision: number,
    change: ConnectorChange,
    client: ConnectorClient,
    current: () => boolean,
    requiredTool?: string
  ) {
    const ch = this.ch,
      entry = this.sessions.get(session),
      before = entry?.state,
      view = this.connectors(session, expert, choices, revision)
    if (
      !current() ||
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
        !current() ||
        !ch.canWrite ||
        signal.aborted ||
        this.config !== dir ||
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
      if (
        item?.server &&
        (change.kind === "connector_credential" || (change.kind === "resource" && change.enabled))
      ) {
        const credential = change.kind === "connector_credential" ? change.credentialId : item.account?.id
        const slot = JSON.stringify([session, item.key, credential])
        try {
          const tools = await connectorTools(client, item, signal, true, credential, requiredTool)
          this.checks.set(slot, "已连接，" + tools.length + " 个工具")
        } catch (e) {
          this.checks.set(slot, "连接检查未通过")
          throw e
        }
        ensureCurrent()
      }
      // 草稿只随 session/new 提交，不写设备默认绑定。启用或选工具时固定实际核验的账号。
      if (!session) return replaceConnectorChange(choices, change, item)
      if (!entry || !before) throw new Error("未确认当前会话。")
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
          next.preferencesRevision < before.preferencesRevision ||
          !confirmedConnector(next.connectors, change)
        )
          throw new Error()
        this.accept(entry, next)
        if (
          !entry.state ||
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
  view(id: string, expert: string, choices?: SkillChoices) {
    const entry = id ? this.sessions.get(id) : undefined
    const catchingUp = !!entry && (entry.state?.revision ?? -1) < (entry.observed ?? -1)
    const error = this.configError || this.config?.skillError || entry?.error || (catchingUp && !entry.pending && entry.read === entry.wanted ? "会话技能选择正在更新，请刷新后再试。" : "")
    const draft = !id && this.draftExpert?.id === expert ? this.draftExpert : undefined
    const directory = draft && this.config ? { ...this.config, expertSummaries: [draft] } : this.config
    const catalog: SkillCatalog | undefined = !catchingUp && directory && !directory.skillError && (!id || entry?.state)
      ? { ...projectSkills(directory, entry?.state, expert, choices), state: entry?.state } : undefined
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
      if (!view.loading) return view.scope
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
  async forAction(id: string, expert: string, choices?: SkillChoices): Promise<SkillCatalog> {
    if (!this.ch.skillConfig || !this.ch.canWrite || this.ch.connectionSignal?.aborted) throw new Error("当前连接不能使用技能。")
    this.checkImport()
    const entry = id ? this.entry(id) : undefined
    // 读写之间若收到设备更新，追上这次更新；持续变化时不猜测，也不自动重放写入。
    for (let attempt = 0; attempt < 2; attempt++) {
      await Promise.all([this.loadDirectory(), id ? this.loadSession(id) : undefined])
      if (this.ch.connectionSignal?.aborted) break
      const result = this.view(id, expert, choices)
      if (result.error) throw new Error(result.error)
      if (result.catalog && this.read === this.wanted && (!entry || entry.read === entry.wanted)) return result.catalog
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
  async change(id: string, change: { id: string; enabled: boolean } | "confirm") {
    const entry = this.entry(id)
    if (!entry.state || this.ch.connectionSignal?.aborted) throw new Error("无法确认当前会话的技能。")
    try {
      const next = await changeSessionSkills(this.ch, id, entry.state, change)
      this.accept(entry, next); this.emit()
    } catch (err) {
      // 写入结果不明时只重读，不重放写入。
      entry.wanted++; this.schedule(); throw err
    }
  }
  async changeDraft(skill: ComposerSkill, enabled: boolean, save: (id: string, enabled: boolean) => void) {
    if (!this.ch.canWrite || !this.ch.skillConfig || this.ch.connectionSignal?.aborted || skill.fixed) throw new Error("当前连接不能更改技能。")
    save(skill.id, enabled)
    if (enabled && skill.prepareId) {
      await this.ch.request("_monkeyai/resources/skills/prepare", { id: skill.prepareId })
      await this.reloadPackages()
    }
  }
  async prepare(id: string, expert: string, choices: SkillChoices | undefined, picked: ComposerSkill, draftEnable: (key: string, enabled: boolean) => void, current: () => boolean) {
    const { items, state } = await this.forAction(id, expert, choices)
    const item = items.find(s => s.id === picked.id && (!picked.command || s.command === picked.command))
    if (state?.review) throw new Error("请先在「+ → 技能」中确认旧会话的选择。")
    if (!current() || !item || !this.ch.canWrite || !this.ch.skillConfig) throw new Error("技能或会话已变化，请重新选择。")
    if (!item.enabled) {
      if (id) await this.change(id, { id: item.id, enabled: true })
      else { draftEnable(item.id, true); choices = { ...choices, [item.id]: true } }
    }
    if (!current()) throw new Error("会话已切换。")
    if (item.prepareId && (!item.command || !id)) {
      await this.ch.request("_monkeyai/resources/skills/prepare", { id: item.prepareId })
      if (!current()) throw new Error("会话已切换。")
      await this.reloadPackages()
    }
    const resolved = this.view(id, expert, choices).catalog?.items.find(s => s.id === item.id)
    if (!resolved?.command || (item.command && item.command !== resolved.command)) throw new Error("技能命令已变化，或不能用 / 直接调用。")
    return { id: item.id, command: resolved.command }
  }
  receive(method: string, params: Record<string, unknown>) {
    if (this.ch.connectionSignal?.aborted) return
    if (method === "_monkeyai/config/changed") { this.wanted++; this.schedule(); return }
    if (method === "_monkeyai/resources/skills/packages/changed") {
      // 进度字节变化不会改变命令名；只有包的最终状态才需要重新取目录。
      if (Array.isArray(params.items) && params.items.some(p => object(p) && (p.status === "ready" || p.status === "failed"))) { this.wanted++; this.schedule() }
      return
    }
    const id = params.sessionId
    if (typeof id !== "string" || !id) return
    if (method === "_monkeyai/session/deleted") {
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
      entry.observed = revision
      entry.wanted++
      this.emit()
      if (this.active.has(id)) this.schedule()
      return
    }
    if (method === "_monkeyai/session/resources/changed" && entry) {
      try { this.accept(entry, skillState(params, id)); this.emit() }
      catch { entry.wanted++; this.schedule() }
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
}
