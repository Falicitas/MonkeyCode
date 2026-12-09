import type { DeviceChannel } from "./device-connection"
import { changeSessionSkills, projectSkills, readSkillDirectory, readSkillSession, skillState, type ComposerSkill, type SkillCatalog, type SkillChoices, type SkillDirectory, type SkillState } from "./device-skills.ts"
import { getSkillCatalogRevision, subscribeSkillCatalog } from "./workspace-skills.ts"

type SessionEntry = { state?: SkillState; pending?: Promise<void>; error?: string; wanted: number; read: number; observed?: number }
const message = (err: unknown) => err instanceof Error ? err.message : "读取设备技能失败，请刷新。"
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)

// 目录属于已授权的设备连接，使用偏好属于会话。关闭菜单不会丢失两者，断线后绝不沿用。
class DeviceSkillLibrary {
  private config?: SkillDirectory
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
  private listeners = new Set<() => void>()
  private readonly ch: DeviceChannel
  constructor(ch: DeviceChannel) {
    this.ch = ch
    ch.connectionSignal?.addEventListener("abort", () => {
      this.unsubscribeImport?.(); this.active.clear(); this.sessions.clear(); this.config = undefined; this.emit()
    }, { once: true })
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
  private setConfig(value: SkillDirectory) {
    if (!this.config || value.viewRevision >= this.config.viewRevision) this.config = value
  }
  private loadDirectory() {
    if (this.pending || this.read === this.wanted) return this.pending
    const version = this.wanted, sync = this.sync
    this.sync = false; this.configError = ""
    this.pending = readSkillDirectory(this.ch, sync, undefined, value => {
      if (!this.ch.connectionSignal?.aborted) { this.setConfig(value); this.emit() }
    }).then(value => {
      if (!this.ch.connectionSignal?.aborted) this.setConfig(value)
    }).catch(err => {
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
    const previous = entry.state
    if (previous && (next.instance < previous.instance || next.revision < previous.revision)) return
    if (previous && previous.instance === next.instance) {
      if (next.preferencesRevision < previous.preferencesRevision) next = { ...next, enabled: previous.enabled, preferencesRevision: previous.preferencesRevision }
      if (next.snapshotRevision >= 0 && (next.snapshotRevision < previous.snapshotRevision || (next.snapshotRevision === previous.snapshotRevision && next.snapshotVersion < previous.snapshotVersion)))
        next = { ...next, runtime: previous.runtime, snapshotRevision: previous.snapshotRevision, snapshotVersion: previous.snapshotVersion }
    }
    entry.state = next; entry.error = undefined; entry.read = entry.wanted
  }
  private loadSession(id: string) {
    const entry = this.entry(id)
    if (entry.pending || entry.read === entry.wanted) return entry.pending
    const version = entry.wanted, prior = entry.state
    entry.error = undefined
    entry.pending = readSkillSession(this.ch, id).then(next => {
      if (entry.state === prior || next.revision > (entry.state?.revision ?? -1)) this.accept(entry, next)
    }).catch(err => {
      if (entry.state === prior) { entry.state = undefined; entry.error = message(err) }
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
  view(id: string, expert: string, choices?: SkillChoices) {
    const entry = id ? this.sessions.get(id) : undefined
    const catchingUp = !!entry && (entry.state?.revision ?? -1) < (entry.observed ?? -1)
    const error = this.configError || entry?.error || (catchingUp && !entry.pending && entry.read === entry.wanted ? "会话技能选择正在更新，请刷新后再试。" : "")
    const catalog: SkillCatalog | undefined = !catchingUp && this.config && (!id || entry?.state)
      ? { ...projectSkills(this.config, entry?.state, expert, choices), state: entry?.state } : undefined
    return { catalog, error, loading: !!this.pending || !!entry?.pending || (!error && !catalog) }
  }
  refresh(id: string) {
    this.wanted++; this.sync = true
    if (id) this.entry(id).wanted++
    this.schedule()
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
    if (method === "_monkeyai/session/deleted") { if (this.sessions.delete(id)) this.emit(); return }
    const entry = this.sessions.get(id) ?? (this.active.has(id) ? this.entry(id) : undefined)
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
