import assert from "node:assert/strict"
import test from "node:test"
import { deviceSkillLibrary, receiveDeviceSkills } from "../src/lib/device-skill-library.ts"
import { deviceConfigStore } from "../src/lib/device-config-store.ts"
import { bindComposerSkill, orderSkillChoices } from "../src/lib/device-skills.ts"
import { readGoalBudget, saveGoalBudget } from "../src/lib/device-goal.ts"

test("技能菜单跨字段匹配全角词，隐藏专家固定项，勾选时保留打开顺序", () => {
  const rows = ["10", "2", "8", "1"].map(id => ({ id, title: "周报" + id, description: "PDF 导出", enabled: id === "2", fixed: id === "1" }))
  const initial = new Map(rows.map(row => [row.id, row.id === "8"]))
  assert.deepEqual(orderSkillChoices(rows, "ＰＤＦ  周报", initial).map(row => row.id), ["8", "2", "10"])
  assert.deepEqual(orderSkillChoices(rows, "周报 缺失", initial), [])
})

const flushed = () => new Promise(resolve => setImmediate(resolve))
const key = "skill/server/weekly"
const state = (id, revision = 1, enabled = false) => ({ sessionId: id, instance: 1, configurationRevision: revision,
  preferencesRevision: revision, preferences: { enabled: { [key]: enabled } } })
const directory = (name = "weekly", revision = 1) => ({ viewRevision: revision,
  server: { skills: [{ id: "weekly", resourceId: key, version: "1", name, command_name: "weekly" }] }, resourceSkills: [] })

const settingsView = (revision, budget = 100) => ({
  ...directory("weekly", revision), goals: { default_token_budget: budget },
  resourcePreferences: { enabled: { [key]: true, "mcp/server/calendar": true }, connector_bindings: { calendar: "work" } },
  resourceSkills: [{ id: "skill/local/notes", name: "笔记" }],
  skillPackages: [{ resourceId: key, packageVersion: "1", status: "failed" }],
})

function idleQueue(t) {
  const callbacks = new Set()
  const request = globalThis.requestIdleCallback, cancel = globalThis.cancelIdleCallback
  globalThis.requestIdleCallback = fn => { callbacks.add(fn); return fn }
  globalThis.cancelIdleCallback = fn => callbacks.delete(fn)
  t.after(() => {
    if (request) globalThis.requestIdleCallback = request; else delete globalThis.requestIdleCallback
    if (cancel) globalThis.cancelIdleCallback = cancel; else delete globalThis.cancelIdleCallback
  })
  return () => { for (const fn of callbacks) fn(); callbacks.clear() }
}

test("普通首页先恢复只读预览；菜单、设置和核验共用设备首读，低版本的新连接仍能替换预览", async t => {
  const idle = idleQueue(t), next = Promise.withResolvers()
  let reads = 0, restores = 0, preview
  const configCache = {
    read: async () => { restores++; return structuredClone(preview) },
    save: value => { preview = structuredClone(value) },
  }
  const raw = settingsView(99, 800)
  raw.display = { tool_summaries: false, tool_use_summaries: true, auto_title: false, private: "禁止存储" }
  raw.server.connectors = [{ id: "calendar", name: "日历", authorization_mode: "none", credentials: [{ id: "work" }],
    tools: [{ name: "私有工具" }], icon_path: "/private", description: "内部说明" }]
  raw.server.skills[0].name_i18n = { "zh-CN": "周报" }
  raw.server.skills[0].content = "私有正文"
  raw.server.skills[0].description = "设备信息"
  raw.server.experts = [{ id: "expert" }]
  raw.expertSummaries = [{ id: "expert", name: "周报助手", description: "私有描述" }, { id: "local", name: "本地专家" }]
  raw.resourceRules = [{ id: "rule/server/format", referenceId: "format", name: "格式", required: false, content: "规则正文" }]
  raw.resourcePreferences.enabled["rule/server/format"] = true
  raw.resourcePreferences.enabled["skill/local/notes"] = true
  raw.server.skills.push({ id: "draft", resourceId: "skill/server/draft", name: "待审" })
  raw.resourcePreferences.enabled["skill/server/draft"] = true
  const first = deviceSkillLibrary({ canWrite: true, skillConfig: async () => raw, configCache })
  await first.readSettings()
  assert.deepEqual(preview, {
    budget: 800, skills: ["weekly", "draft"], connectors: ["calendar"],
    display: { tool_summaries: false, tool_use_summaries: true, auto_title: false },
    skillRows: [{ id: "weekly", name: "周报" }], connectorRows: [{ id: "calendar", name: "日历" }],
    experts: [{ id: "expert", name: "周报助手" }], rules: { available: ["format"], values: ["format"] },
    counts: { skills: 2, connectors: 1, rules: 1 },
  })
  assert.equal(preview.counts.skills, first.view("", "").catalog.catalog.filter(item => item.enabled).length)
  assert.equal(preview.counts.connectors, first.connectors("", "").connections.filter(item => item.selected).length)
  assert.equal(preview.counts.rules, first.rules("", "").items.filter(item => item.selected).length)
  const channel = { canWrite: true, configCache, skillConfig: async () => { reads++; return next.promise } }
  const lib = deviceSkillLibrary(channel), store = deviceConfigStore(channel)
  t.after(lib.watch("", undefined, true))
  await flushed()
  assert.equal(reads, 0)
  assert.equal(lib.settingsSnapshot().cached, true)
  assert.equal(lib.settingsSnapshot().budget, 800)
  assert.equal(lib.settingsSnapshot().connectors.bindings.size, 0)
  assert.equal(store.getState().source, "cache")
  assert.deepEqual(store.getState().config, preview)
  assert.deepEqual(lib.settingsSnapshot().display, preview.display)
  assert.equal(lib.settingsSnapshot(), lib.settingsSnapshot())
  assert.deepEqual(lib.ruleDefaults(), { available: new Set(["format"]), values: new Set(["format"]) })
  assert.equal(lib.connectors("", "").connections.length, 0)
  assert.equal(lib.expertIdentity("", "expert").name, "周报助手")
  assert.equal(lib.expertIdentity("", "expert").listed, undefined)
  assert.equal(lib.view("", "").catalog, undefined)
  assert.equal(lib.draftResourcesGuard()(), false)
  await assert.rejects(lib.changeSkillDefault("weekly", false), /不允许/)
  await assert.rejects(lib.changeConnectorDefault({ service: { id: "calendar" } }, false), /不允许/)
  lib.loadForMenu(); await flushed(); assert.equal(reads, 1)
  t.after(lib.watch("")); idle()
  const verified = lib.readSettings()
  await flushed(); assert.equal(reads, 1); assert.equal(restores, 1)
  next.resolve({ ...settingsView(1, 200), display: { tool_use_summaries: false, auto_title: "false" } })
  assert.equal((await verified).budget, 200)
  assert.equal(lib.settingsSnapshot().cached, undefined)
  assert.equal(lib.settingsSnapshot().connectors.bindings.get("calendar"), "work")
  assert.equal(preview.budget, 200)
  assert.equal(store.getState().source, "device")
  assert.equal(store.getState().config.counts.skills, 1)
  assert.deepEqual(store.getState().config.display, { tool_use_summaries: false })
})

test("首页空闲时自动刷新，卸载取消；迟到的预览和未确认的乐观开关均不覆盖设备快照", async t => {
  const idle = idleQueue(t), cache = Promise.withResolvers(), pending = Promise.withResolvers()
  let reads = 0, saved
  const channel = { canWrite: true, skillConfig: async () => { reads++; return settingsView(1) },
    configCache: { read: () => cache.promise, save: value => { saved = structuredClone(value) } }, request: () => pending.promise }
  const lib = deviceSkillLibrary(channel), store = deviceConfigStore(channel)
  const stop = lib.watch("", undefined, true)
  stop(); idle(); await flushed(); assert.equal(reads, 0)
  t.after(lib.watch("", undefined, true))
  idle(); await flushed(); assert.equal(reads, 1)
  cache.resolve({ budget: 555, counts: { skills: 55 } }); await flushed()
  assert.equal(lib.settingsSnapshot().budget, 100)
  assert.equal(store.getState().config.counts.skills, 1)
  const write = lib.changeSkillDefault("weekly", false)
  assert.equal(lib.settingsSnapshot().skills.defaults.has("weekly"), false)
  assert.deepEqual(saved.skills, ["weekly"])
  assert.deepEqual(store.getState().config.skills, ["weekly"])
  const confirmed = settingsView(2)
  confirmed.resourcePreferences.enabled[key] = false
  pending.resolve(confirmed); await write
  assert.deepEqual(saved.skills, [])
  assert.deepEqual(store.getState().config.skills, [])
  assert.equal(saved.counts.skills, 0)
})

test("临时读取失败保留不可写预览，权限拒绝清理磁盘并阻止在途响应回填", async t => {
  const pending = Promise.withResolvers()
  let reads = 0, saved = { budget: 123, counts: { skills: 3 } }
  const channel = { canWrite: true,
    configCache: { read: async () => saved, save: value => { saved = value }, remove: () => { saved = undefined } },
    skillConfig: async (_sync, _signal, kind) => {
      if (kind === "expert") throw Object.assign(new Error("授权失效"), { configAccessDenied: true })
      if (++reads === 1) throw new Error("网络错误")
      return pending.promise
    } }
  const lib = deviceSkillLibrary(channel), store = deviceConfigStore(channel)
  t.after(lib.watch("")); await flushed()
  assert.equal(lib.settingsSnapshot().failed, true)
  assert.equal(lib.settingsSnapshot().budget, 123)
  lib.refreshSettings(); await flushed(); assert.equal(reads, 2)
  await assert.rejects(lib.refreshExperts(), /授权失效/)
  pending.resolve(settingsView(5)); await flushed()
  assert.equal(store.getState().source, "denied")
  assert.equal(store.getState().config, undefined)
  assert.equal(lib.settingsSnapshot().budget, undefined)
  assert.equal(saved, undefined)
})

test("输入框与不同设置面板共享首读，重新打开同步取得偏好，断线和重连不沿用", async () => {
  const first = Promise.withResolvers(), controller = new AbortController(), reads = []
  const ch = { canWrite: true, connectionSignal: controller.signal, skillConfig: async sync => {
    reads.push(sync); return first.promise
  } }
  const lib = deviceSkillLibrary(ch), composer = lib.watch("")
  const panel = lib.watch(""), budget = readGoalBudget(ch, controller.signal)
  await flushed()
  assert.deepEqual(reads, [false]); assert.equal(lib.settingsSnapshot(), undefined)
  panel(); first.resolve(settingsView(1))
  assert.equal(await budget, 100)
  const current = lib.settingsSnapshot()
  assert.equal(current.connectors.enabled.has("calendar"), true)
  assert.equal(current.connectors.bindings.get("calendar"), "work")
  assert.deepEqual([...current.skills.defaults], ["weekly"])
  assert.deepEqual([...current.skills.failed], ["weekly"])
  assert.equal(current.skills.local[0].name, "笔记")
  assert.equal(current.server, undefined)
  composer()
  for (let i = 0; i < 3; i++) {
    const close = lib.watch("")
    assert.equal(lib.settingsSnapshot(), current)
    await flushed(); close()
  }
  assert.deepEqual(reads, [false])
  controller.abort()
  assert.equal(lib.settingsSnapshot(), undefined)
  assert.equal(deviceSkillLibrary({ ...ch, connectionSignal: new AbortController().signal }).settingsSnapshot(), undefined)
})

test("普通聊天的同步状态广播仅使目录失效；会话修订只补当前会话，打开菜单才读一次全量", async t => {
  const idle = idleQueue(t)
  let reads = 0, sessions = 0
  const ch = { canWrite: true, skillConfig: async () => settingsView(++reads),
    request: async () => state("s", ++sessions) }
  const lib = deviceSkillLibrary(ch)
  const close = lib.watch("s", 1, true)
  idle(); await flushed()
  assert.deepEqual([reads, sessions], [1, 1])
  const guard = lib.draftResourcesGuard()
  for (let n = 0; n < 4; n++) {
    receiveDeviceSkills(ch, "_monkeyai/config/changed", {})
    await flushed()
  }
  assert.equal(guard(), false)
  close()
  t.after(lib.watch("s", 2, true))
  await flushed()
  assert.deepEqual([reads, sessions], [1, 2])
  t.after(lib.watch("s", 2))
  lib.loadForMenu(); await flushed()
  assert.deepEqual([reads, sessions], [2, 2])
  receiveDeviceSkills(ch, "_monkeyai/config/changed", {})
  await flushed()
  assert.equal(reads, 3)
})

test("空闲时的在途通知不追加全量；发送前重新核对，不能用已撤回的命令", async t => {
  const idle = idleQueue(t), first = Promise.withResolvers()
  let reads = 0
  const ch = { canWrite: true, skillConfig: async () => ++reads === 1 ? first.promise : {
    ...directory("撤回", 2), server: { skills: [] } } }
  const lib = deviceSkillLibrary(ch)
  t.after(lib.watch("", undefined, true))
  idle(); await flushed()
  receiveDeviceSkills(ch, "_monkeyai/config/changed", {})
  first.resolve(directory()); await flushed()
  assert.equal(reads, 1)
  await assert.rejects(bindComposerSkill(ch, "", "", { id: key, command: "weekly" }, "/weekly", {}, () => true, lib), /不支持|冲突|重新选择/)
  assert.equal(reads, 2)
})

test("自动重连后普通聊天先恢复只读预览，不重复下载全量或索取 ACP 资源；主动使用立即读取", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 })
  let reads = 0, sessions = 0
  const ch = { canWrite: true, configWarmupAt: 31000,
    configCache: { read: async () => ({ counts: { skills: 2 }, budget: 123 }), save() {} },
    skillConfig: async () => settingsView(++reads), request: async () => state("s", ++sessions) }
  const lib = deviceSkillLibrary(ch)
  t.after(lib.watch("s", 1, true))
  await flushed()
  assert.equal(lib.settingsSnapshot()?.cached, true)
  receiveDeviceSkills(ch, "_monkeyai/config/changed", {})
  t.mock.timers.tick(31000); await flushed()
  assert.deepEqual([reads, sessions], [0, 0])
  assert.equal(lib.view("s", "").catalog, undefined)
  t.after(lib.watch("s", 1))
  await flushed()
  assert.deepEqual([reads, sessions], [1, 1])
  assert.equal(lib.settingsSnapshot().budget, 100)
})

test("自动重连无预览时稳定后再预取，菜单不等待，离开后取消，未确认的选库立即核对", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 })
  const reads = [], sessions = []
  function start(id) {
    const ch = { canWrite: true, configWarmupAt: 31000, skillConfig: async () => { reads.push(id); return settingsView(1) },
      request: async () => { sessions.push(id); return state(id) } }
    return deviceSkillLibrary(ch)
  }
  const ordinary = start("idle"), active = start("menu"), closed = start("closed"), review = start("review")
  t.after(ordinary.watch("idle", 1, true))
  t.after(active.watch("menu", 1, true))
  closed.watch("closed", 1, true)()
  review.resumeKnowledgeReviews(new Set(["review"]))
  t.after(review.watch("review", 1, true))
  await flushed()
  assert.deepEqual(sessions, ["review"])
  active.loadForMenu(); await flushed()
  t.mock.timers.tick(29999); await flushed()
  assert.deepEqual(reads, ["menu"])
  t.mock.timers.tick(1); await flushed()
  assert.deepEqual(reads, ["menu", "idle", "review"])
  assert.deepEqual(sessions, ["review", "menu", "idle"])
})

test("空闲失效后打开设置：旧值只可预览，重验完成前不允许发出默认写入", async t => {
  const idle = idleQueue(t), fresh = Promise.withResolvers()
  let reads = 0, writes = 0
  const ch = { canWrite: true, skillConfig: async () => ++reads === 1 ? settingsView(1) : fresh.promise,
    request: async () => { writes++; return settingsView(3) } }
  const lib = deviceSkillLibrary(ch)
  t.after(lib.watch("", undefined, true))
  idle(); await flushed()
  receiveDeviceSkills(ch, "_monkeyai/config/changed", {})
  assert.equal(lib.settingsSnapshot().cached, true)
  assert.equal(lib.settingsSnapshot().budget, 100)
  assert.equal(lib.settingsSnapshot().connectors.bindings.size, 0)
  assert.equal(lib.settingsSnapshot(), lib.settingsSnapshot())
  t.after(lib.watch(""))
  await flushed()
  assert.equal(lib.settingsSnapshot().cached, true)
  await assert.rejects(lib.changeSkillDefault("weekly", false), /不允许|核对/)
  assert.equal(writes, 0)
  fresh.resolve(settingsView(2, 200)); await flushed()
  assert.equal(lib.settingsSnapshot().budget, 200)
  assert.equal(lib.settingsSnapshot().cached, undefined)
  assert.equal(lib.settingsSnapshot().connectors.bindings.get("calendar"), "work")
  assert.equal(reads, 2)
})

test("独立专家菜单与普通聊天并存：菜单打开跟随撤回，关闭后通知不再拉取全量", async t => {
  const idle = idleQueue(t)
  let reads = 0
  const ch = { canWrite: true, request: async () => state("s"), skillConfig: async () => {
    const experts = reads === 0 ? [{ id: "writer", name: "写作" }] : []
    return { ...directory("weekly", ++reads), server: { skills: [], experts }, expertSummaries: experts }
  } }
  const lib = deviceSkillLibrary(ch)
  t.after(lib.watch("s", 1, true))
  idle(); await flushed()
  const close = lib.watch("s", 1)
  await flushed()
  assert.equal(reads, 1)
  assert.ok(lib.experts("s", "").roles.some(row => row.id === "writer"))
  receiveDeviceSkills(ch, "_monkeyai/config/changed", {})
  await flushed()
  assert.equal(lib.experts("s", "").roles.some(row => row.id === "writer"), false)
  close()
  receiveDeviceSkills(ch, "_monkeyai/config/changed", {})
  await flushed()
  assert.equal(reads, 2)
})

test("空闲首读期间的失效通知不能被旧回包覆盖，设置面板要等最新目录", async t => {
  const idle = idleQueue(t), first = Promise.withResolvers(), second = Promise.withResolvers()
  let reads = 0
  const ch = { canWrite: true, skillConfig: async () => ++reads === 1 ? first.promise : second.promise }
  const lib = deviceSkillLibrary(ch)
  t.after(lib.watch("", undefined, true))
  idle(); await flushed()
  receiveDeviceSkills(ch, "_monkeyai/config/changed", {})
  t.after(lib.watch("")); await flushed()
  first.resolve(settingsView(1)); await flushed()
  assert.equal(lib.settingsSnapshot()?.cached, true)
  second.resolve(settingsView(2)); await flushed()
  assert.equal(lib.settingsSnapshot().cached, undefined)
  assert.equal(lib.settingsSnapshot().viewRevision, 2)
  assert.equal(reads, 2)
})

test("变更通知合并刷新，保留上次展示值；失败可重试，较旧的响应不能覆盖新设置", async t => {
  const next = Promise.withResolvers()
  let value = settingsView(1), reads = 0
  const ch = { canWrite: true, skillConfig: async () => {
    reads++
    if (!value) throw new Error("读取失败")
    return value
  } }
  const lib = deviceSkillLibrary(ch)
  t.after(lib.watch("")); await flushed()
  const before = lib.settingsSnapshot()
  value = next.promise
  receiveDeviceSkills(ch, "_monkeyai/config/changed", {})
  receiveDeviceSkills(ch, "_monkeyai/config/changed", {})
  await flushed(); assert.equal(reads, 2); assert.equal(lib.settingsSnapshot(), before)
  value = settingsView(3, 300)
  await lib.refreshExperts()
  next.resolve(settingsView(2, 200)); await flushed()
  assert.equal(lib.settingsSnapshot().budget, 300)
  value = undefined
  receiveDeviceSkills(ch, "_monkeyai/config/changed", {})
  await flushed()
  assert.equal(lib.settingsSnapshot().failed, true)
  assert.equal(lib.settingsSnapshot().budget, 300)
  value = { ...settingsView(4, 400), resourcePreferences: { enabled: {} } }
  lib.refreshSettings(); await flushed()
  assert.equal(lib.settingsSnapshot().failed, undefined)
  assert.equal(lib.settingsSnapshot().budget, 400)
  assert.equal(lib.settingsSnapshot().connectors, undefined)
  assert.equal(lib.settingsSnapshot().skills.defaults.size, 0)
  ch.skillConfig = async () => { throw Object.assign(new Error("授权失效"), { configAccessDenied: true }) }
  lib.refreshSettings(); await flushed()
  assert.equal(lib.settingsSnapshot().failed, true)
  assert.equal(lib.settingsSnapshot().budget, undefined)
  assert.equal(lib.settingsSnapshot().skills, undefined)
})

test("保存目标兼容局部回执；连接器确认复用通知在途读取，不重放修改", async t => {
  const next = Promise.withResolvers(), signal = new AbortController().signal
  let reads = 0, writes = 0
  const ch = { canWrite: true, skillConfig: async () => ++reads === 1 ? settingsView(1) : next.promise,
    request: async (method, params) => {
      writes++
      if (method === "_monkeyai/config/goals/set") return { goals: params }
      assert.equal(method, "_monkeyai/resources/preferences/change")
      receiveDeviceSkills(ch, "_monkeyai/config/changed", {})
      return { _meta: { configRead: { viewRevision: 3 } } }
    } }
  const lib = deviceSkillLibrary(ch)
  t.after(lib.watch("")); await flushed()
  await saveGoalBudget(ch, 200, signal)
  assert.equal(lib.settingsSnapshot().budget, 200)
  assert.equal(lib.settingsSnapshot().connectors.enabled.has("calendar"), true)
  const saving = lib.changeConnectorDefault({ service: { id: "calendar" } }, false)
  const preview = lib.settingsSnapshot()
  assert.equal(preview.connectors.enabled.has("calendar"), false)
  assert.deepEqual([...preview.connectors.pending], ["calendar"])
  await flushed(); assert.equal(reads, 2)
  assert.equal(lib.settingsSnapshot(), preview)
  const after = settingsView(4, 200)
  after.resourcePreferences.enabled["mcp/server/calendar"] = false
  next.resolve(after)
  await saving
  assert.equal(lib.settingsSnapshot().connectors.pending, undefined)
  assert.equal(lib.settingsSnapshot().connectors.enabled.has("calendar"), false)
  assert.equal(reads, 2); assert.equal(writes, 2)
})

test("多个技能分别乐观切换，重开面板和中途刷新不闪回，失败只撤销本项且不重放", async t => {
  const weekly = Promise.withResolvers(), notes = Promise.withResolvers(), writes = []
  let view = settingsView(1)
  const ch = { canWrite: true, skillConfig: async () => view, request: async (method, { change }) => {
    assert.equal(method, "_monkeyai/resources/preferences/change")
    writes.push(change)
    return change.id === key ? weekly.promise : notes.promise
  } }
  const lib = deviceSkillLibrary(ch), close = lib.watch("")
  await flushed()
  const baseline = lib.settingsSnapshot()
  const off = lib.changeSkillDefault("weekly", false)
  const on = lib.changeSkillDefault("skill/local/notes", true)
  await lib.changeSkillDefault("weekly", false)
  assert.deepEqual([...baseline.skills.defaults], ["weekly"])
  assert.deepEqual([...lib.settingsSnapshot().skills.defaults], ["skill/local/notes"])
  assert.deepEqual([...lib.settingsSnapshot().skills.pending], ["weekly", "skill/local/notes"])
  close()
  t.after(deviceSkillLibrary(ch).watch(""))
  view = settingsView(2, 200)
  receiveDeviceSkills(ch, "_monkeyai/config/changed", {})
  await flushed()
  assert.equal(lib.settingsSnapshot().budget, 200)
  assert.deepEqual([...lib.settingsSnapshot().skills.defaults], ["skill/local/notes"])
  view = settingsView(3, 300)
  view.resourcePreferences.enabled["skill/local/notes"] = true
  notes.resolve(view); await on
  assert.deepEqual([...lib.settingsSnapshot().skills.pending], ["weekly"])
  weekly.reject(new Error("写入失败"))
  await assert.rejects(off, /写入失败/); await flushed()
  assert.deepEqual([...lib.settingsSnapshot().skills.defaults], ["weekly", "skill/local/notes"])
  assert.equal(lib.settingsSnapshot().skills.pending, undefined)
  assert.equal(lib.settingsSnapshot().budget, 300)
  assert.deepEqual(writes, [{ kind: "resource", id: key, enabled: false }, { kind: "resource", id: "skill/local/notes", enabled: true }])
})

test("个人连接器绑定先预览，不能用预览值确认写入，失败后恢复设备实际绑定", async t => {
  const binding = Promise.withResolvers(), writes = []
  const row = { personal: true, service: { id: "calendar", credentials: [{ id: "home", authorization_status: "authorized", gatewayAvailable: true }] } }
  const ch = { canWrite: true, skillConfig: async () => settingsView(1), request: async (method, params) => {
    writes.push(method)
    return params.connectorId ? binding.promise : settingsView(2)
  } }
  const lib = deviceSkillLibrary(ch)
  t.after(lib.watch("")); await flushed()
  const change = lib.changeConnectorDefault(row, true, "home")
  assert.equal(lib.settingsSnapshot().connectors.bindings.get("calendar"), "home")
  assert.equal((await lib.readSettings()).connectors.bindings.get("calendar"), "work")
  assert.deepEqual(writes, ["_monkeyai/preferences/connector-credential/set"])
  binding.resolve({ connectorId: "calendar", credentialId: "home" })
  await assert.rejects(change, /未确认默认设置/); await flushed()
  assert.equal(lib.settingsSnapshot().connectors.bindings.get("calendar"), "work")
  assert.equal(lib.settingsSnapshot().connectors.pending, undefined)
  assert.deepEqual(writes, ["_monkeyai/preferences/connector-credential/set", "_monkeyai/resources/preferences/change"])
})

test("断线清除待确认的默认值，旧回执不能恢复预览", async () => {
  const reply = Promise.withResolvers(), connection = new AbortController()
  const ch = { canWrite: true, connectionSignal: connection.signal, skillConfig: async () => settingsView(1), request: () => reply.promise }
  const lib = deviceSkillLibrary(ch)
  await lib.readSettings()
  const change = lib.changeSkillDefault("weekly", false)
  assert.equal(lib.settingsSnapshot().skills.defaults.has("weekly"), false)
  connection.abort()
  assert.equal(lib.settingsSnapshot(), undefined)
  reply.resolve(settingsView(2))
  await assert.rejects(change, { name: "AbortError" })
  assert.equal(lib.settingsSnapshot(), undefined)
})

test("同一连接反复打开 / 和技能面板不读取，切会话只读自己的选择，重连不复用旧授权", async () => {
  const reads = [], sessions = [], abort = new AbortController()
  const ch = { canWrite: true, connectionSignal: abort.signal, skillConfig: async sync => { reads.push(sync); return directory() },
    request: async (method, { sessionId }) => { assert.equal(method, "_monkeyai/session/resources"); sessions.push(sessionId); return state(sessionId) } }
  const lib = deviceSkillLibrary(ch)
  const home = lib.watch(""); const a = lib.watch("a"); await flushed()
  for (let i = 0; i < 8; i++) {
    assert.equal(lib.view("", "", { [key]: true }).catalog.items[0].enabled, true)
    assert.equal(lib.view("a", "").catalog.catalog[0].enabled, false)
  }
  a(); home(); const b = lib.watch("b"); await flushed(); b()
  const again = lib.watch("a"); await flushed()
  assert.deepEqual(reads, [false]); assert.deepEqual(sessions, ["a", "b"])
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", state("a", 7, true))
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", state("a", 6, false))
  assert.equal(lib.view("a", "").catalog.items[0].enabled, true); assert.equal(lib.view("b", "").catalog.items[0].enabled, false)
  abort.abort(); again(); assert.equal(lib.view("a", "").catalog, undefined)
  assert.equal(deviceSkillLibrary({ ...ch, connectionSignal: new AbortController().signal }).view("a", "").catalog, undefined)
})

test("并发通知合并、在途目录变化补读，旧会话响应不得盖过推送；只浏览不会启用或下载", async () => {
  const first = Promise.withResolvers(), oldSession = Promise.withResolvers(), reads = []
  const ch = { canWrite: true, skillConfig: async sync => { reads.push(sync); return reads.length === 1 ? first.promise : directory("更新后的技能", 2) },
    request: async method => { assert.equal(method, "_monkeyai/session/resources"); return oldSession.promise } }
  const lib = deviceSkillLibrary(ch), unwatch = lib.watch("s")
  await flushed(); assert.deepEqual(reads, [false]); assert.equal(lib.view("s", "").loading, true)
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", state("s", 2, true))
  receiveDeviceSkills(ch, "_monkeyai/config/changed", {}); receiveDeviceSkills(ch, "_monkeyai/config/changed", {})
  first.resolve(directory()); oldSession.resolve(state("s")); await flushed()
  assert.deepEqual(reads, [false, false]); const current = lib.view("s", "")
  assert.equal(current.catalog.items[0].title, "更新后的技能"); assert.equal(current.catalog.items[0].enabled, true)
  receiveDeviceSkills(ch, "_monkeyai/resources/skills/packages/changed", { items: [{ status: "downloading" }] })
  await flushed(); assert.equal(reads.length, 2)
  lib.refresh("s"); await flushed(); assert.equal(reads.at(-1), true)
  unwatch()
})

test("首次解析命令只准备选中的包，使用包中命令名；再选已就绪技能不再下载", async () => {
  const calls = [], config = directory("封面技能")
  delete config.server.skills[0].command_name
  const ch = { canWrite: true, skillConfig: async () => config, request: async (method, p) => {
    calls.push([method, p]); assert.equal(method, "_monkeyai/resources/skills/prepare")
    config.resourceSkills = [{ id: key, version: "1", commandName: "make-cover", name: "封面", invokable: true }]; return {}
  } }
  const lib = deviceSkillLibrary(ch), close = lib.watch(""); await flushed()
  const changes = {}, choose = () => lib.prepare("", "", changes, lib.view("", "", changes).catalog.items[0], (id, enabled) => { changes[id] = enabled }, () => true)
  assert.deepEqual(await choose(), { id: key, command: "make-cover" }); assert.deepEqual(changes, { [key]: true })
  await choose(); assert.deepEqual(calls, [["_monkeyai/resources/skills/prepare", { id: "weekly" }]])
  close()
})

test("已知命令的选择、启用和发送共用已确认的状态；目录撤回后原草稿不可误发", async () => {
  let reads = 0, available = true
  const requests = []
  const ch = { canWrite: true, skillConfig: async () => { reads++; return available ? directory() : { ...directory(), server: { skills: [] } } },
    request: async (method, params) => {
      requests.push(method)
      if (method === "_monkeyai/session/resources") return state("s")
      assert.equal(method, "_monkeyai/session/resources/set"); assert.deepEqual(params.change, { kind: "resource", id: key, enabled: true })
      assert.equal(params._meta.expectedRevision, 1); return state("s", 2, true)
    } }
  const lib = deviceSkillLibrary(ch), close = lib.watch("s"); await flushed()
  const chosen = await lib.prepare("s", "", undefined, lib.view("s", "").catalog.items[0], () => assert.fail(), () => true)
  const bind = () => bindComposerSkill(ch, "s", "", chosen, "/weekly 写周报", undefined, () => true, lib)
  await bind(); await bind()
  assert.deepEqual(requests, ["_monkeyai/session/resources", "_monkeyai/session/resources/set"]); assert.equal(reads, 1)
  available = false; receiveDeviceSkills(ch, "_monkeyai/config/changed", {})
  await assert.rejects(bind(), /不支持|冲突|重新选择/); assert.equal(reads, 2)
  close()
})

test("会话连续勾选不同技能只锁各自行，按回执版本串行，取消选择不重拉目录", async t => {
  const ids = [key, "skill/local/a", "skill/local/b", "skill/local/c"]
  const config = { ...directory(), resourceSkills: ids.slice(1).map(id => ({ id, name: id })) }
  const writes = [], first = Promise.withResolvers()
  let revision = 1, enabled = {}, configs = 0, reads = 0
  const ch = { canWrite: true, skillConfig: async () => { configs++; return config }, request: async (method, params) => {
    if (method === "_monkeyai/session/resources") { reads++; return state("s") }
    assert.equal(method, "_monkeyai/session/resources/set")
    const { id, enabled: selected } = params.change
    writes.push([id, selected, params._meta.expectedRevision])
    if (writes.length === 1) await first.promise
    enabled = { ...enabled, [id]: selected }
    return { ...state("s", ++revision), preferences: { enabled } }
  } }
  const lib = deviceSkillLibrary(ch)
  t.after(lib.watch("s", 1)); await flushed()
  const changes = ids.map(id => lib.change("s", { id, enabled: true }))
  await flushed()
  assert.deepEqual([...lib.pendingSkills("s")], ids)
  assert.equal(lib.pendingSkills("other"), undefined)
  assert.deepEqual(writes, [[key, true, 1]])
  await assert.rejects(lib.change("s", { id: key, enabled: true }), /保存/)
  first.resolve(); await Promise.all(changes)
  assert.deepEqual(writes, ids.map((id, i) => [id, true, i + 1]))
  assert.equal(lib.pendingSkills("s"), undefined)
  assert.equal(lib.view("s", "").catalog.catalog.filter(s => s.enabled).length, ids.length)
  await lib.change("s", { id: key, enabled: false })
  assert.deepEqual(writes.at(-1), [key, false, 5])
  assert.equal(lib.view("s", "").catalog.catalog.filter(s => s.enabled).length, ids.length - 1)
  assert.equal(configs, 1); assert.equal(reads, 1)
})

test("轻量摘要在技能回执前到达：下一项等详情核对，不拿预览版本写入", async t => {
  const other = "skill/local/b", first = Promise.withResolvers(), detail = Promise.withResolvers()
  const summary = n => ({ sessionId: "s", instance: 1, configurationRevision: n, summarySeq: n, status: "ready" })
  const writes = []
  let reads = 0
  const ch = { canWrite: true, resourceViews: true, skillConfig: async () => ({ ...directory(), resourceSkills: [{ id: other, name: "B" }] }),
    request: async (method, params) => {
      if (method === "_monkeyai/session/subscribe") return summary(1)
      if (method === "_monkeyai/session/resources") return ++reads === 1 ? state("s") : detail.promise
      writes.push([params.change.id, params._meta.expectedRevision])
      return writes.length === 1 ? first.promise : { ...state("s", 3), preferences: { enabled: { [key]: true, [other]: true } } }
    } }
  const lib = deviceSkillLibrary(ch)
  t.after(lib.watch("s", 1)); await flushed()
  const a = lib.change("s", { id: key, enabled: true }); await flushed()
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", summary(2)); await flushed()
  assert.equal(lib.checkingSkillSelection("s"), true)
  assert.equal(lib.menuPreview("s", "").skills.state.revision, 1)
  const b = lib.change("s", { id: other, enabled: true })
  first.resolve(state("s", 2, true)); await a
  assert.deepEqual(writes, [[key, 1]])
  assert.deepEqual([...lib.pendingSkills("s")], [other])
  detail.resolve(state("s", 2, true)); await b
  assert.deepEqual(writes, [[key, 1], [other, 2]])
  assert.equal(lib.checkingSkillSelection("s"), false)
  assert.equal(lib.pendingSkills("s"), undefined)
  assert.equal(reads, 2)
})

for (const switched of [false, true]) test("技能写入结果不明只重读不重放，" + (switched ? "会话实例变化取消后续项" : "核对后继续其他项"), async t => {
  const other = "skill/local/b", writes = []
  let reads = 0
  const ch = { canWrite: true, skillConfig: async () => ({ ...directory(), resourceSkills: [{ id: other, name: "B" }] }),
    request: async (method, params) => {
      if (method === "_monkeyai/session/resources") return ++reads === 1 ? state("s") : { ...state("s", 4, true), instance: switched ? 2 : 1 }
      writes.push([params.change.id, params._meta.expectedRevision])
      if (writes.length === 1) throw new Error("回执超时")
      return { ...state("s", 5), preferences: { enabled: { [key]: true, [other]: true } } }
    } }
  const lib = deviceSkillLibrary(ch)
  t.after(lib.watch("s", 1)); await flushed()
  const a = lib.change("s", { id: key, enabled: true }), b = lib.change("s", { id: other, enabled: true })
  const results = await Promise.allSettled([a, b])
  assert.deepEqual(results.map(r => r.status), ["rejected", switched ? "rejected" : "fulfilled"])
  assert.deepEqual(writes, switched ? [[key, 1]] : [[key, 1], [other, 4]])
  assert.equal(lib.pendingSkills("s"), undefined)
  assert.equal(reads, 2)
})

test("草稿连选技能立即保留每项选择，同批准备只刷新一次目录，单项失败不重试", async t => {
  const packages = new Map(["a", "b", "c"].map(id => [id, Promise.withResolvers()]))
  const choices = {}, requests = []
  let reads = 0
  const lib = deviceSkillLibrary({ canWrite: true, skillConfig: async () => { reads++; return directory() },
    request: async (method, { id }) => {
      assert.equal(method, "_monkeyai/resources/skills/prepare")
      requests.push(id)
      return packages.get(id).promise
    } })
  t.after(lib.watch("")); await flushed()
  const save = (id, enabled) => { choices[id] = enabled }
  const changes = Promise.allSettled([...packages.keys()].map(id => lib.changeDraft({ id, prepareId: id }, true, save)))
  assert.deepEqual(choices, { a: true, b: true, c: true })
  packages.get("a").resolve(); await flushed()
  packages.get("b").reject(new Error("未准备好")); await flushed()
  assert.equal(reads, 1)
  packages.get("c").resolve()
  assert.deepEqual((await changes).map(r => r.status), ["fulfilled", "rejected", "fulfilled"])
  await lib.changeDraft({ id: "a", prepareId: "a" }, false, save)
  assert.deepEqual(choices, { a: false, b: true, c: true })
  assert.deepEqual(requests, ["a", "b", "c"])
  assert.equal(reads, 2)
})

test("历史先报告新配置修订时仅补读会话选择，不接受落后的回执", async () => {
  let configReads = 0, reads = 0
  const ch = { canWrite: true, skillConfig: async () => { configReads++; return directory() },
    request: async () => { reads++; return state("s", 1) } }
  const lib = deviceSkillLibrary(ch); const first = lib.watch("s", 1); await flushed(); first()
  const next = lib.watch("s", 4); await flushed()
  assert.equal(lib.menuPreview("s", "", 4), undefined)
  assert.equal(lib.view("s", "").catalog, undefined); assert.match(lib.view("s", "").error, /更新/)
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", state("s", 4, true))
  assert.equal(lib.view("s", "").catalog.items[0].enabled, true); assert.equal(lib.view("s", "").error, "")
  assert.equal(reads, 2); assert.equal(configReads, 1); next()
})

test("菜单在历史先升版时只读展示原会话四项选择，写入仍等确认，读回后切换到新版本", async t => {
  const rule = "rule/server/brief", book = "11111111-2222-3333-4444-555555555555"
  const config = directory()
  config.server.connectors = []
  config.mcp = [{ name: "local", enabled: true }]
  config.resourcePreferences = { enabled: {} }
  config.resourceRules = [{ id: rule, referenceId: "brief", name: "简短", content: "要点", required: false }]
  const snapshot = revision => ({ ...state("s", revision), expert: { id: "news", name: "资讯专家" }, preferences: {
    enabled: { [key]: true, [rule]: revision === 1, "mcp/local": true }, knowledge_base_ids: [book],
  } })
  const next = Promise.withResolvers(), controller = new AbortController()
  let reads = 0
  const ch = { canWrite: true, connectionSignal: controller.signal, skillConfig: async () => config,
    request: async method => { assert.equal(method, "_monkeyai/session/resources"); return ++reads === 1 ? snapshot(1) : next.promise } }
  const lib = deviceSkillLibrary(ch)
  t.after(lib.watch("s", 1)); await flushed()
  const preview = () => lib.menuPreview("s", "news", 2)
  assert.equal(lib.menuPreview("s", "news", 1), undefined)
  assert.equal(preview().rules[0].selected, true)
  t.after(lib.watch("s", 2)); await flushed()
  assert.equal(preview().skills.catalog[0].enabled, true)
  assert.equal(preview().skills.state.role.id, "news")
  assert.equal(lib.rules("s", "news").items.length, 0)
  assert.equal(lib.connectors("s", "news").connections.length, 0)
  assert.equal(preview().connectors.connections[0].selected, true)
  assert.deepEqual(preview().knowledge.ids, [book])
  assert.equal(lib.menuPreview("other", "news", 2), undefined)
  assert.equal(lib.menuPreview("s", "other", 2), undefined)
  assert.equal(lib.view("s", "").catalog, undefined)
  assert.equal(lib.knowledge("s", "").scope, undefined)
  await assert.rejects(lib.changeRule("s", rule, false, 2))
  next.resolve(snapshot(2)); await flushed()
  assert.equal(preview(), undefined)
  assert.equal(lib.rules("s", "").items[0].selected, false)
  assert.equal(reads, 2)
  receiveDeviceSkills(ch, "_monkeyai/session/resources/invalidated", { sessionId: "s", reason: "resource_view_too_large",
    instance: 1, configurationRevision: 3, preferencesRevision: 3 })
  assert.equal(lib.menuPreview("s", "news", 3), undefined)
  controller.abort()
  assert.equal(lib.menuPreview("s", "news", 4), undefined)
})

test("菜单补读失败后清除旧预览，用户刷新成功才恢复可写选择", async t => {
  const pending = Promise.withResolvers()
  let reads = 0
  const config = { ...directory(), resourceRules: [], resourcePreferences: { enabled: {} } }
  const ch = { canWrite: true, skillConfig: async () => config, request: async () => {
    reads++
    return reads === 1 ? state("s", 1, true) : reads === 2 ? pending.promise : state("s", 2, false)
  } }
  const lib = deviceSkillLibrary(ch)
  t.after(lib.watch("s", 1)); await flushed()
  t.after(lib.watch("s", 2)); await flushed()
  assert.equal(lib.menuPreview("s", "", 2).skills.catalog[0].enabled, true)
  pending.reject(new Error("无法读取会话")); await flushed()
  assert.equal(lib.menuPreview("s", "", 2), undefined)
  assert.equal(lib.view("s", "").catalog, undefined)
  assert.match(lib.rules("s", "").error, /刷新/)
  lib.refresh("s"); await flushed()
  assert.equal(lib.view("s", "").catalog.catalog[0].enabled, false)
  assert.equal(reads, 3)
})
