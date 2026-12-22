import test from "node:test"
import assert from "node:assert/strict"
import { setImmediate as tick } from "node:timers/promises"
import i18next from "i18next"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }
import {
  connectorCreationStep,
  connectorDirectory,
  connectorMenuRows,
  connectorState,
  matchesConnector,
  projectConnectors,
  connectorTarget,
  connectorTools,
  loadedConnector,
  replaceConnectorChange,
  readConnectorAccess,
  failedConnectorAccess,
  recoveryCandidates,
} from "../src/lib/device-connectors.ts"
import { deviceSkillLibrary, receiveDeviceSkills } from "../src/lib/device-skill-library.ts"
import { scheduleResources } from "../src/lib/schedule-resources.ts"
import { createDeviceInteractions } from "../src/lib/device-interactions.ts"
import { createSession, readHistory } from "../src/lib/device-workspace.ts"
import { composerDrafts, draftKey } from "../src/pages/client/composer-drafts.ts"
import { connectorClient } from "../src/lib/workspace-connectors.ts"
const kb = "c7b5d0e2-4a1f-4f3e-9b2a-0d6e8c5f1a73",
  key = "server/calendar",
  enabled = "mcp/" + key
const account = (id) => ({
  id,
  name: "工作账号" + id,
  revision: 2,
  authorization_status: "authorized",
  mcp_gateway: { url: "private-address" },
  tools: [{ name: "read" }, { name: "write" }],
})
const config = () => ({
  viewRevision: 2,
  resourceSkills: [],
  mcp: [{ name: "local", runtimeName: "local_123", env: { secret: "private-address" }, enabled: true }],
  capabilities: { browser: { servers: ["monkey_browser"], auto: true } },
  server: {
    skills: [],
    connectors: [
      {
        id: "calendar",
        runtimeName: "calendar_123",
        name: "日历",
        authorization_mode: "independent",
        credentials: [account("one"), account("two")],
      },
      { id: kb, runtimeName: "kb_runtime" },
    ],
  },
  resourcePreferences: { enabled: {}, connector_bindings: {}, tool_states: { [key]: { read: false } } },
  expertSummaries: [
    {
      id: "writer",
      name: "写作",
      connectors: [
        { connector_id: "calendar", required: true, tool_allowlist: ["read", "write"], tool_denylist: ["write"] },
      ],
    },
  ],
})
const toggle = { kind: "resource", id: enabled, enabled: true },
  choose = { kind: "connector_credential", connectorId: "calendar", credentialId: "two" },
  tool = { kind: "mcp_tool", server: key, name: "read", enabled: false }
const child = (name, parent = "calendar_123") => ({
  id: "mcp-tool/" + name,
  name,
  kind: "tool",
  parent_id: "mcp-server/" + parent,
  enabled: true,
  available: true,
})
const state = (revision = 2) => ({
  sessionId: "s",
  instance: 1,
  configurationRevision: revision,
  preferencesRevision: revision,
  preferences: {
    enabled: { [enabled]: true },
    connector_bindings: { calendar: "two" },
    tool_states: {},
    builtin_tools: { blacklist: ["Read"] },
  },
  connectors: [
    {
      id: "calendar",
      runtimeName: "calendar_123",
      credential_id: "two",
      tools: [{ name: "read" }, { name: "unsupported" }],
    },
  ],
  connectorIssues: [{ code: "tool_name_unsupported", connector_id: "calendar", tools: ["unsupported"] }],
  snapshot: {
    revision,
    items: [
      { id: "mcp-server/calendar_123", kind: "mcp_server", name: "calendar_123", available: true, enabled: true },
      child("read"),
      child("removed"),
      child("x", "kb_runtime"),
      child("list", "local_123"),
      { kind: "tool", name: "Read", id: "builtin-tool/Read" },
      { kind: "tool", name: "ToolSearch", id: "builtin-tool/ToolSearch" },
    ],
  },
})
const api = { check: async () => ({ toolCount: 2 }), inspect: async () => [{ name: "read" }, { name: "write" }] }
const fresh = () => true
test("设备只确认开关时不能续办：等待正确凭证和所需工具的实际可用推送", async () => {
  let active = state(),
    reads = 0
  active.updating = true
  const { lib, ch } = harness({
    request: async (m) => {
      assert.equal(m, "_monkeyai/session/resources")
      reads++
      return active
    },
  })
  lib.watch("s")
  await tick()
  let complete = false
  const verify = lib.verifyConnector("s", key, fresh, "read", "two").then(() => (complete = true))
  await tick()
  assert.equal(complete, false)
  active = state(3)
  active.preferences.connector_bindings.calendar = "one"
  active.connectors[0].credential_id = "one"
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", active)
  await tick()
  assert.equal(complete, false)
  active = state(4)
  active.snapshot.items[1].available = false
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", active)
  await tick()
  assert.equal(complete, false)
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", state(5))
  await verify
  assert.equal(complete, true)
  assert.equal(reads, 2)
})
for (const available of [false, true]) {
  test("轻量摘要先到、同版旧详情后到：" + (available ? "以新快照确认工具已就绪" : "不能用旧快照放行已不可用的工具"), async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const summary = summarySeq => ({ sessionId: "s", instance: 1, configurationRevision: 2, summarySeq, status: "ready" })
    const old = state(), latest = state(), delayed = Promise.withResolvers(), refreshed = Promise.withResolvers()
    old.snapshot.state_version = 1
    old.snapshot.items[1].available = !available
    latest.snapshot.state_version = 2
    latest.snapshot.items[1].available = available
    let reads = 0
    const { ch, lib } = harness({ resourceViews: true, request: async method => {
      if (method === "_monkeyai/session/subscribe") return summary(1)
      assert.equal(method, "_monkeyai/session/resources")
      return ++reads === 1 ? old : reads === 2 ? delayed.promise : refreshed.promise
    } })
    t.after(lib.watch("s", 2))
    await tick()
    assert.equal(reads, 1, "首次同版订阅回执不重复读取")
    let passed = false
    const verify = lib.verifyConnector("s", key, fresh, "read", "two").then(() => { passed = true }, e => e)
    await tick()
    assert.equal(reads, 2)
    for (const seq of [2, 3, 2, 3]) receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", summary(seq))
    delayed.resolve(old)
    await tick()
    assert.equal(passed, false)
    assert.equal(reads, 3, "同一批更新只补一次详情")
    refreshed.resolve(latest)
    await tick()
    t.mock.timers.tick(8001)
    const result = await verify
    assert.equal(passed, available)
    if (!available) assert.match(result.message, /尚未确认/)
    assert.equal(lib.view("s", "").catalog.state.snapshotVersion, 2)
    assert.equal(reads, 3)
  })
}

test("轻量摘要：首次推送先于订阅回执，补读期间再次变化时拒绝确认，不循环追读", async t => {
  const subscription = Promise.withResolvers(), first = Promise.withResolvers(), second = Promise.withResolvers()
  const summary = summarySeq => ({ sessionId: "s", instance: 1, configurationRevision: 2, summarySeq, status: "ready" })
  let reads = 0
  const { lib, ch } = harness({ resourceViews: true, request: async method => {
    if (method === "_monkeyai/session/subscribe") return subscription.promise
    assert.equal(method, "_monkeyai/session/resources")
    return ++reads === 1 ? state() : reads === 2 ? first.promise : second.promise
  } })
  t.after(lib.watch("s", 2))
  await tick()
  const verify = assert.rejects(lib.verifyConnector("s", key, fresh, "read", "two"), /重新核对/)
  await tick()
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", summary(2))
  subscription.resolve(summary(1))
  first.resolve(state()); await tick()
  assert.equal(reads, 3)
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", summary(3))
  second.resolve(state()); await verify; await tick()
  assert.equal(reads, 3)
  assert.ok(lib.connectors("s", "").error)
})

test("草稿目录无工具时使用所选凭证只读快照，多项共用同一次确认，已撤销工具拦截创建", async () => {
  const { lib, directory } = harness()
  directory.server.connectors[0].credentials[1].tools = []
  lib.watch("")
  await tick()
  let reads = 0
  const client = {
    check: assert.fail,
    inspect: assert.fail,
    toolSnapshot: async (service, signal, account) => {
      reads++
      assert.equal(account.id, "two")
      return [{ name: "read" }, { name: "write" }]
    },
  }
  await lib.draftConnectors("", [choose, tool, { ...tool, name: "write" }], client)
  assert.equal(reads, 1)
  await assert.rejects(lib.draftConnectors("", [choose, { ...tool, name: "gone" }], client), /工具不可用/)
})
test("只读设备、策略锁定及必需连接器拒绝修改；内置工具与服务开关分别按版本确认", async () => {
  let snapshot = state(),
    writes = []
  const { ch, lib } = harness({
    request: async (m, p) => {
      if (m === "_monkeyai/session/resources") return snapshot
      writes.push(p)
      snapshot = state(2 + writes.length)
      snapshot.preferences.builtin_tools = {}
      snapshot.preferences.enabled[enabled] = p.change.kind !== "resource"
      return snapshot
    },
  })
  lib.watch("s")
  await tick()
  ch.canWrite = false
  await assert.rejects(lib.changeConnector("s", "", [], 2, tool, api, fresh))
  ch.canWrite = true
  const banned = state()
  banned.expert = { connectors: [{ connector_id: "calendar", required: true }] }
  banned.snapshot.items[1].reason = "session_policy"
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", banned)
  for (const c of [
    tool,
    { ...toggle, enabled: false },
    { kind: "builtin_tool", name: "ToolSearch", enabled: false },
  ])
    await assert.rejects(lib.changeConnector("s", "", [], 2, c, api, fresh))
  const builtin = { kind: "builtin_tool", name: "Read", enabled: true }
  await lib.changeConnector("s", "", [], 2, builtin, api, fresh)
  await lib.changeConnector("s", "", [], 3, { ...toggle, enabled: false }, api, fresh)
  assert.deepEqual(
    writes.map((p) => [p.change, p._meta.expectedRevision]),
    [
      [builtin, 2],
      [{ ...toggle, enabled: false }, 3],
    ]
  )
})
function harness(overrides = {}) {
  let current = state(),
    directory = config()
  const calls = [],
    abort = new AbortController()
  const ch = {
    canWrite: true,
    connectionSignal: abort.signal,
    skillConfig: async () => directory,
    request: async (m, p) => {
      calls.push([m, p])
      if (m === "_monkeyai/session/resources") return current
      if (m === "_monkeyai/session/resources/set") {
        current = state(3)
        current.preferences.tool_states = { [key]: { read: false } }
        return current
      }
      if (m === "session/new") return { sessionId: "new" }
      assert.fail(m)
    },
    ...overrides,
  }
  const lib = deviceSkillLibrary(ch)
  return { lib, calls, ch, abort, directory }
}
const schedules = "desktop_schedules"
const scheduleSwitch = { kind: "resource", id: "mcp/" + schedules, enabled: false }
const cronSwitch = { kind: "mcp_tool", server: schedules, name: "CronCreate", enabled: false }
function withSchedules(revision) {
  const current = state(revision)
  current.snapshot.items.push(
    { kind: "mcp_server", id: "mcp-server/" + schedules, name: schedules, source: "mcp", enabled: true, available: true },
    ...["CronCreate", "CronList", "CronDelete"].map(name => ({ ...child(name, schedules), source: "mcp" }))
  )
  return current
}
test("会话定时服务切换十语时按译名、服务原名和全角工具关键词搜索，不改写服务与工具键", async () => {
  const view = projectConnectors(connectorDirectory(config()), "", [], connectorState(withSchedules()))
  const original = view.connections.find(c => c.key === schedules)
  assert.equal(original.deviceSchedule, true)
  const i18n = i18next.createInstance()
  await i18n.init({ fallbackLng: false, load: "currentOnly", resources: {} })
  for (const language of SUPPORTED_LANGUAGES) {
    const locale = await import("../src/i18n/locales/" + language + ".ts")
    i18n.addResourceBundle(language, "translation", locale[language.replace("-", "")])
    i18n.addResourceBundle(language, "schedule", locales[language])
    await i18n.changeLanguage(language)
    const t = i18n.getFixedT(null, "schedule")
    const row = connectorMenuRows(view.connections, t("title")).find(c => c.key === schedules)
    assert.equal(row.name, locales[language].title)
    assert.equal(original.name, schedules)
    assert.ok(matchesConnector(schedules, row.name, row.search))
    assert.ok(matchesConnector(locales[language].title, row.name, row.search))
    const tools = row.tools.filter(t => matchesConnector("  ＣＲＯＮ　create ", t.name, t.description))
    assert.deepEqual(tools.map(t => ({ ...t.change, enabled: false })), [cronSwitch])
    assert.deepEqual({ ...row.change, enabled: false }, scheduleSwitch)
    assert.match(t("translation:pages.tools.toolCount", { count: row.tools.length }), /3/)
    for (const name of ["resources.credentials", "resources.selectCredential", "resources.authorizationEmpty",
      "resources.credentialConnectionFailed", "pages.tools.statuses.connected", "resources.revokeCredential",
      "pages.tools.reauthorize", "pages.tools.testConnection", "pages.tools.notAuthorized", "pages.tools.authorized",
      "pages.tools.statuses.error", "pages.tools.statuses.unknown", "resources.credentialName",
      "resources.credentialNameRequired", "pages.tools.connectAndAuthorize"]) {
      assert.ok(i18n.exists("translation:" + name), language + ":" + name)
    }
    for (const key of Object.keys(locales["en-US"].connectorPicker)) {
      assert.ok(locales[language].connectorPicker[key], language + ":" + key)
    }
    for (const key of ["toggleChat", "togglePlan"]) {
      assert.ok(t("connectorPicker." + key, { name: row.name }).includes(row.name))
    }
  }
})
test("定时服务身份取自设备快照，显式来源优先，排除同名本地、宿主与账号服务", () => {
  const raw = config(), session = withSchedules()
  const rows = () => connectorMenuRows(
    projectConnectors(connectorDirectory(raw), "", [], connectorState(session)).connections, "定时任务"
  ).filter(c => c.runtime === schedules)
  const parent = session.snapshot.items.find(i => i.name === schedules)
  parent.source = "external"
  assert.equal(rows()[0].name, schedules)
  delete parent.source
  assert.equal(rows()[0].name, "定时任务")
  session.snapshot.items = session.snapshot.items.filter(i => i !== parent)
  assert.equal(rows()[0].deviceSchedule, true)
  for (const i of session.snapshot.items) delete i.source
  assert.equal(rows()[0].deviceSchedule, false)
  session.snapshot.items.push({ ...parent, source: "mcp" })
  raw.capabilities.custom = { servers: [schedules], auto: false }
  assert.equal(rows()[0].deviceSchedule, false)
  delete raw.capabilities.custom
  raw.mcp.push({ name: schedules })
  assert.equal(rows()[0].name, schedules)
  raw.mcp.pop()
  const other = { id: "custom", name: "工作提醒", runtimeName: schedules, authorization_mode: "none" }
  for (const services of [raw.server.connectors, session.connectors]) {
    services.push(other)
    assert.deepEqual(rows().map(c => [c.name, c.change.id, c.deviceSchedule]), [["工作提醒", "mcp/server/custom", false]])
    services.pop()
  }
})
test("新聊天和冻结任务不凭偏好预列定时服务；已有会话仅在设备接管后隐藏旧引擎开关", () => {
  const raw = config()
  raw.resourcePreferences.enabled[scheduleSwitch.id] = true
  const dir = connectorDirectory(raw)
  for (const frozen of [false, true]) {
    const draft = projectConnectors(dir, "", [scheduleSwitch, cronSwitch], undefined, undefined, frozen)
    assert.ok(!draft.connections.some(c => c.key === schedules))
    assert.throws(() => connectorTarget(draft, scheduleSwitch))
  }
  const legacy = ["CronCreate", "CronList", "CronDelete", "ScheduleWakeup"]
  for (const session of [state(), withSchedules()]) {
    session.snapshot.items.push(...legacy.map(name => ({ kind: "tool", name, id: "builtin-tool/" + name })))
    const view = projectConnectors(dir, "", [], connectorState(session))
    const hasDevice = view.connections.some(c => c.deviceSchedule)
    assert.deepEqual(view.builtin.map(t => t.name), hasDevice ? ["Read"] : ["Read", ...legacy])
  }
})
test("定时工具策略优先于偏好，受限项禁止提交，未锁定的同组工具仍可选择", () => {
  const session = withSchedules()
  const view = () => projectConnectors(connectorDirectory(config()), "", [], connectorState(session))
  const row = () => view().connections.find(c => c.deviceSchedule)
  session.preferences.tool_states[schedules] = { CronCreate: true }
  Object.assign(session.snapshot.items.find(i => i.name === "CronCreate"), { reason: "filtered", enabled: false })
  assert.equal(row().tools[0].selected, false)
  assert.equal(row().tools[0].issue, "restricted")
  assert.throws(() => connectorTarget(view(), cronSwitch))
  assert.ok(connectorTarget(view(), { ...cronSwitch, name: "CronList" }))
  session.preferences.tool_states[schedules].CronCreate = false
  assert.equal(row().tools[0].issue, "")
  assert.ok(connectorTarget(view(), { ...cronSwitch, enabled: true }))
  session.snapshot.items.find(i => i.name === "CronCreate").reason = "session_policy"
  assert.throws(() => connectorTarget(view(), { ...cronSwitch, enabled: true }))
  session.preferences.enabled[scheduleSwitch.id] = true
  Object.assign(session.snapshot.items.find(i => i.name === schedules), { reason: "session_policy", enabled: false })
  assert.equal(row().selected, false)
  assert.ok(row().tools.every(t => t.locked))
  assert.throws(() => connectorTarget(view(), scheduleSwitch))
})
test("连接状态只影响反馈，不混淆服务关闭、工具待发现和权限限制", () => {
  const session = withSchedules()
  const parent = session.snapshot.items.find(i => i.name === schedules)
  const dir = connectorDirectory(config())
  for (const [status, reason, expected] of [
    ["preparing", "", "connecting"], ["connecting", "", "connecting"], ["draining", "", "finishing"],
    ["disconnected", "", "notDiscovered"], ["", "not_discovered", "notDiscovered"],
    ["disconnected", "resource_disabled", ""], ["failed", "", "unavailable"],
  ]) {
    Object.assign(parent, { status, reason, available: false })
    const row = projectConnectors(dir, "", [], connectorState(session)).connections.find(c => c.deviceSchedule)
    assert.equal(row.issue, expected)
    assert.equal(row.restricted, false)
    if (expected) for (const language of SUPPORTED_LANGUAGES) assert.ok(locales[language].connectorPicker[expected])
  }
})
test("只向当前会话按版本写入定时工具与服务原键，不访问账号凭证或重放过期选择", async () => {
  let current = withSchedules()
  const writes = []
  const { lib } = harness({
    request: async (method, params) => {
      if (method === "_monkeyai/session/resources") return current
      assert.equal(method, "_monkeyai/session/resources/set")
      writes.push(params)
      current = withSchedules(2 + writes.length)
      current.preferences.tool_states[schedules] = { CronCreate: false }
      if (writes.length === 2) current.preferences.enabled[scheduleSwitch.id] = false
      return current
    },
  })
  lib.watch("s")
  await tick()
  const save = (revision, change) => lib.changeConnector("s", "", [], revision, change, {}, fresh)
  await save(2, cronSwitch)
  assert.equal(lib.connectors("s", "").connections.find(c => c.deviceSchedule).tools[0].selected, false)
  // 聊天配置版本是读取下限；资源已更新时写入必须使用资源的最新版本。
  await assert.rejects(save(4, scheduleSwitch))
  await save(2, scheduleSwitch)
  assert.equal(lib.connectors("s", "").connections.find(c => c.deviceSchedule).selected, false)
  assert.deepEqual(writes, [cronSwitch, scheduleSwitch].map((change, i) => ({
    sessionId: "s", change, _meta: { expectedRevision: 2 + i },
  })))
})
test("完整定时快照在更新或读取失败时同样锁定，恢复后重新启用；不影响同名本地连接", async () => {
  const { lib, ch, calls, directory } = harness({ request: async method => {
    calls.push(method)
    assert.equal(method, "_monkeyai/session/resources")
    return withSchedules()
  } })
  lib.watch("s")
  await tick()
  const view = () => lib.connectors("s", "")
  const push = patch => receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", { ...withSchedules(), ...patch })
  for (const patch of [{ updating: true }, { error: "not ready" }]) {
    push(patch)
    assert.equal(view().schedulePending, !!patch.updating)
    assert.equal(view().scheduleFailed, !!patch.error)
    for (const change of [scheduleSwitch, cronSwitch]) await assert.rejects(lib.changeConnector("s", "", [], 2, change, {}, fresh))
    assert.deepEqual(calls, ["_monkeyai/session/resources"])
  }
  push({})
  assert.equal(view().schedulePending, false)
  assert.equal(view().scheduleFailed, false)
  assert.ok(connectorTarget(view(), cronSwitch))
  directory.mcp.push({ name: schedules })
  await lib.refreshConnectors("", false)
  push({ updating: true })
  assert.equal(view().schedulePending, false)
  assert.equal(view().scheduleFailed, false)
})

test("完整定时目录在点击后收到同版新策略时，旧服务或工具选择都不能写回", async () => {
  for (const change of [scheduleSwitch, cronSwitch]) {
    const writes = []
    const { lib, ch } = harness({ request: async (method, params) => {
      if (method === "_monkeyai/session/resources") return withSchedules()
      writes.push(params)
      return withSchedules(3)
    } })
    lib.watch("s")
    await tick()
    const pending = lib.changeConnector("s", "", [], 2, change, {}, fresh)
    const newer = withSchedules()
    const name = change === scheduleSwitch ? schedules : "CronCreate"
    Object.assign(newer.snapshot.items.find(i => i.name === name), { enabled: false, reason: "session_policy" })
    receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", newer)
    await assert.rejects(pending)
    assert.deepEqual(writes, [])
    const service = lib.connectors("s", "").connections.find(c => c.deviceSchedule)
    assert.ok(change === scheduleSwitch ? service.restricted : service.tools.find(t => t.name === name).locked)
  }
})

test("完整定时目录的回执或先到推送换了实例，即便选择相同也只重读一次，不确认旧操作", async () => {
  for (const push of [true, false]) {
    let reads = 0, writes = 0
    const changed = withSchedules(3)
    changed.instance = 2
    changed.preferences.tool_states[schedules] = { CronCreate: false }
    const { lib, ch } = harness({ request: async method => {
      if (method === "_monkeyai/session/resources") return ++reads === 1 ? withSchedules() : changed
      writes++
      if (push) receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", changed)
      return push ? { ...changed, instance: 1 } : changed
    } })
    lib.watch("s")
    await tick()
    await assert.rejects(lib.changeConnector("s", "", [], 2, cronSwitch, {}, fresh), /未确认/)
    await tick()
    assert.equal(writes, 1)
    assert.equal(reads, 2)
    assert.equal(lib.connectors("s", "").connections.find(c => c.deviceSchedule).tools[0].selected, false)
  }
})

function trimmed(revision = 2) {
  const session = withSchedules(revision)
  session.snapshot.items = session.snapshot.items.filter(i => !i.parent_id)
  return session
}
const scheduleMenu = (revision = 9) => ({
  name: schedules, selected: true, locked: false, issue: "", revision,
  tools: [
    { name: "CronCreate", selected: true, locked: false, issue: "" },
    { name: "CronDelete", selected: false, locked: true, issue: "restricted" },
  ],
})
test("大目录只在菜单内补齐缺失的定时工具，提交前复核并继续使用会话原键与最新配置版本", async () => {
  const reads = [], writes = []
  let current = trimmed()
  const { lib } = harness({
    request: async (method, params) => {
      if (method === "_monkeyai/session/resources") return current
      assert.equal(method, "_monkeyai/session/resources/set")
      writes.push(params)
      current = trimmed(3)
      current.preferences.tool_states[schedules] = { CronCreate: false }
      return current
    },
    scheduleConnector: async target => {
      reads.push(target)
      const menu = scheduleMenu(target.revision === 2 ? 9 : 10)
      if (target.revision === 3) menu.tools[0].selected = false
      return menu
    },
  })
  const view = () => lib.connectors("s", ""), row = () => view().connections.find(c => c.deviceSchedule)
  lib.watch("s")
  await tick()
  assert.equal(reads.length, 0)
  assert.equal(lib.connectors("", "").scheduleTarget, undefined)
  assert.equal(view().schedulePending, true)
  await assert.rejects(lib.changeConnector("s", "", [], 2, scheduleSwitch, {}, fresh))
  const before = view().scheduleTarget
  const close = lib.loadScheduleConnector(before)
  await tick()
  assert.equal(view().schedulePending, false)
  assert.deepEqual(row().tools.map(t => [t.name, t.selected, t.locked]), [["CronCreate", true, false], ["CronDelete", false, true]])
  assert.equal(view().connections.find(c => c.key === key).name, "日历")
  await assert.rejects(lib.changeConnector("s", "", [], 2, { ...cronSwitch, name: "CronDelete", enabled: true }, {}, fresh))
  await lib.changeConnector("s", "", [], 2, cronSwitch, {}, fresh)
  assert.deepEqual(writes, [{ sessionId: "s", change: cronSwitch, _meta: { expectedRevision: 2 } }])
  assert.deepEqual(reads, [before, before])
  assert.equal(view().schedulePending, true)
  close()
  assert.equal(lib.loadScheduleConnector(before), undefined)
  const after = view().scheduleTarget
  assert.deepEqual(after, { sessionId: "s", instance: 1, revision: 3 })
  const finish = lib.loadScheduleConnector(after)
  await tick()
  assert.equal(row().tools[0].selected, false)
  finish()
})
test("完整快照、同名本地或宿主连接、无实例和更新中的会话不触发补查", async () => {
  const { lib, ch, directory } = harness({ scheduleConnector: async () => assert.fail("不应读取") })
  const view = () => lib.connectors("s", "")
  lib.watch("s")
  await tick()
  for (const session of [state(), withSchedules(), { ...trimmed(), updating: true }]) {
    receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", session)
    assert.equal(view().scheduleTarget, undefined)
  }
  const unknown = trimmed()
  unknown.snapshot.items.find(i => i.name === schedules).source = "custom"
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", unknown)
  assert.equal(view().scheduleTarget, undefined)
  directory.mcp.push({ name: schedules })
  await lib.refreshConnectors("", false)
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", trimmed())
  assert.equal(view().scheduleTarget, undefined)
  directory.mcp.pop()
  directory.capabilities.other = { servers: [schedules], auto: false }
  await lib.refreshConnectors("", false)
  assert.equal(view().scheduleTarget, undefined)
  delete directory.capabilities.other
  const old = harness({ request: async () => ({ ...trimmed(), instance: 0 }), scheduleConnector: ch.scheduleConnector })
  old.lib.watch("s")
  await tick()
  assert.equal(old.lib.connectors("s", "").scheduleTarget, undefined)
})
test("整份快照缺失时只信内置组确认结果；没有该组或读取失败不展示虚构定时服务", async () => {
  const current = { ...state(), snapshot: null }
  let result = null
  const { lib } = harness({ request: async () => current, scheduleConnector: async () => {
    if (result instanceof Error) throw result
    return result
  } })
  lib.watch("s")
  await tick()
  const view = () => lib.connectors("s", "")
  for (const value of [null, new Error("offline"), scheduleMenu()]) {
    result = value
    const close = lib.loadScheduleConnector(view().scheduleTarget)
    await tick()
    assert.equal(view().scheduleFailed, value instanceof Error)
    assert.equal(view().connections.some(c => c.deviceSchedule), !!value?.tools)
    assert.equal(view().error, "")
    close()
  }
})
test("定时目录或策略变化、复查失败、关闭菜单和切换实例都不能继续提交旧选择", async () => {
  for (const kind of ["version", "locked", "deleted", "error", "close", "instance", "notification"]) {
    const gate = Promise.withResolvers(), writes = []
    let signal, reads = 0
    const { lib, ch } = harness({
      request: async (method, params) => {
        if (method !== "_monkeyai/session/resources") writes.push(params)
        return trimmed()
      },
      scheduleConnector: async (_, caller) => {
        signal = caller
        return ++reads === 1 ? scheduleMenu() : gate.promise
      },
    })
    lib.watch("s")
    await tick()
    const close = lib.loadScheduleConnector(lib.connectors("s", "").scheduleTarget)
    await tick()
    const submit = lib.changeConnector("s", "", [], 2, cronSwitch, {}, fresh)
    await tick()
    assert.equal(reads, 2)
    const next = scheduleMenu()
    if (kind === "version") next.revision++
    if (kind === "locked") next.tools[0].locked = true
    if (kind === "close") close()
    if (kind === "instance" || kind === "notification") {
      receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", { ...trimmed(), instance: kind === "instance" ? 2 : 1 })
    }
    if (["close", "instance", "notification"].includes(kind)) assert.equal(signal.aborted, true, kind)
    if (kind === "error") gate.reject(new Error("offline"))
    else gate.resolve(kind === "deleted" ? null : next)
    await assert.rejects(submit)
    assert.deepEqual(writes, [], kind)
    close()
  }
})
test("大目录开关回执来自另一实例或丢失时只读回当前会话，不再次写入", async () => {
  for (const outcome of ["lost", "instance", "push"]) {
    const current = trimmed(3)
    current.instance = 2
    current.preferences.enabled[scheduleSwitch.id] = false
    let reads = 0, writes = 0
    const { lib, ch } = harness({
      scheduleConnector: async () => scheduleMenu(),
      request: async method => {
        if (method === "_monkeyai/session/resources") return ++reads === 1 ? trimmed() : current
        assert.equal(method, "_monkeyai/session/resources/set")
        writes++
        if (outcome === "lost") throw new Error("offline")
        if (outcome === "push") {
          receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", current)
          return { ...current, instance: 1 }
        }
        return current
      },
    })
    lib.watch("s")
    await tick()
    const close = lib.loadScheduleConnector(lib.connectors("s", "").scheduleTarget)
    await tick()
    await assert.rejects(lib.changeConnector("s", "", [], 2, scheduleSwitch, {}, fresh), /未确认/)
    await tick()
    assert.equal(reads, 2)
    assert.equal(writes, 1)
    assert.equal(lib.connectors("s", "").scheduleTarget.instance, 2)
    close()
  }
})
test("已选服务不计工具：专家限制、显式失效绑定、唯一账号与切换凭证的工具偏好", () => {
  const raw = config(),
    dir = connectorDirectory(raw)
  const view = projectConnectors(dir, "writer"),
    item = view.connections.find((c) => c.key === key)
  assert.equal(view.connections.length, 2)
  assert.equal(item.authIssue, "请选择凭证")
  assert.equal(item.required, true)
  assert.equal(item.selected, true)
  assert.throws(() => connectorTarget(view, { ...toggle, enabled: false }))
  assert.throws(() => connectorTarget(view, toggle))
  const next = replaceConnectorChange([tool, { ...toggle, enabled: false }], choose)
  assert.deepEqual(next, [choose])
  const withAccount = projectConnectors(dir, "writer", next)
  assert.deepEqual(
    withAccount.connections.find((c) => c.key === key).tools.map((t) => [t.name, t.selected]),
    [["read", true]]
  )
  assert.throws(() => connectorTarget(withAccount, { ...tool, name: "write" }))
  raw.server.connectors[0].credentials.pop()
  raw.resourcePreferences.connector_bindings.calendar = "revoked"
  assert.equal(
    projectConnectors(connectorDirectory(raw), "").connections.find((c) => c.key === key).account,
    undefined
  )
  delete raw.resourcePreferences.connector_bindings.calendar
  assert.equal(
    projectConnectors(connectorDirectory(raw), "").connections.find((c) => c.key === key).account.id,
    "one"
  )
  assert.ok(!JSON.stringify(dir).includes("private-address"))
})
test("真实工具快照按运行时名和凭证归并，不重新引入已撤工具、知识库或基础设施", () => {
  const raw = state(),
    s = connectorState(raw),
    dir = connectorDirectory(config()),
    view = projectConnectors(dir, "", [], s)
  assert.deepEqual(
    view.builtin.map((t) => [t.name, t.selected]),
    [["Read", false]]
  )
  assert.deepEqual(
    view.connections.map((c) => c.key),
    ["local", key, "monkey_browser"]
  )
  assert.equal(view.connections[0].tools[0].name, "list")
  assert.equal(view.connections[0].selected, false)
  const c = view.connections[1]
  assert.deepEqual(
    c.tools.map((t) => t.name),
    ["read", "unsupported"]
  )
  assert.ok(loadedConnector(s, c, "read"))
  assert.ok(!loadedConnector(s, c, "write"))
  assert.throws(() => connectorTarget(view, { ...tool, name: "unsupported" }))
  raw.connectors[0].credential_id = "one"
  const other = connectorState(raw),
    next = projectConnectors(dir, "", [], other).connections[1]
  assert.deepEqual(
    next.tools.map((t) => t.name),
    ["read", "write"]
  )
  assert.equal(loadedConnector(other, next, "read"), false)
})
test("真实账号客户端先试连再核对指定凭证工具，零工具、缺工具和跨凭证都不通过", async (t) => {
  const c = projectConnectors(connectorDirectory(config()), "", [choose]).connections[1],
    urls = []
  const client = connectorClient(() => "session-token"),
    signal = new AbortController().signal
  let response = { connection_status: "connected", credential_id: "two" },
    items = [{ id: "a", name: "read", credits_per_call: 0 }]
  t.mock.method(globalThis, "fetch", async (url, options) => {
    urls.push([url, options.method])
    return Response.json(url.endsWith("/test") ? response : { items })
  })
  await connectorTools(client, c, signal, true, "two", "read")
  assert.deepEqual(urls, [
    ["/api/v1/connectors/calendar/credentials/two/test", "POST"],
    ["/api/v1/connectors/calendar/credentials/two/tools", "GET"],
  ])
  await assert.rejects(connectorTools(client, c, signal, true, "two", "write"), /所需工具/)
  items = []
  await assert.rejects(connectorTools(client, c, signal, true), /没有可用/)
  response.credential_id = "one"
  await assert.rejects(connectorTools(client, c, signal, true), /确认/)
  assert.equal(urls.length, 7)
})
const bindingMethod = "_monkeyai/preferences/connector-credential/set"
const bindingReply = { connectorId: "calendar", credentialId: "two", viewRevision: 3 }
async function scheduleChoice(t, request, setup = () => {}) {
  const source = { scope: ["site", "alice", "server", "machine"] }
  const writes = [], applied = [], checks = []
  const env = harness({ schedules: source, request: async (method, params) => {
    writes.push([method, params])
    return request ? request(env, params) : bindingReply
  } })
  const { directory, lib } = env
  directory.resourcePreferences.connector_bindings.calendar = "one"
  setup(directory)
  t.after(lib.watch(""))
  await tick()
  const edit = { source, user: "alice", apply(next) { applied.push(next); return true } }
  const client = {
    check: async (service, signal, account) => { checks.push(["check", service.id, account.id]) },
    inspect: async (service, signal, account) => { checks.push(["inspect", service.id, account.id]); return api.inspect() },
  }
  function change(item = choose, choices = [], overrides = {}) {
    return lib.changeConnector("", "", choices, 0, item, overrides.client ?? client, overrides.live ?? fresh,
      overrides.required, overrides.frozen ?? false, overrides.edit ?? edit)
  }
  return { ...env, edit, client, applied, checks, writes, change }
}

test("计划主动换号先试连再单写凭据，只在确认后应用到原草稿，保留其他资源和设备开关", async t => {
  const reply = Promise.withResolvers()
  const { lib, change, applied, checks, writes } = await scheduleChoice(t, () => reply.promise, directory => {
    directory.resourcePreferences.enabled[enabled] = false
    directory.resourcePreferences.enabled["mcp/server/other"] = true
    directory.resourcePreferences.connector_bindings.other = "three"
  })
  const first = { ...choose, credentialId: "one" }, skill = { kind: "skill_selection", ids: [] }
  const draft = scheduleResources(JSON.stringify([first, skill, tool]), true)
  const before = lib.settingsSnapshot()
  const pending = change(choose, draft.connectors, { frozen: true })
  await tick()
  assert.deepEqual(checks, [["check", "calendar", "two"], ["inspect", "calendar", "two"]])
  assert.deepEqual(writes, [[bindingMethod, { connectorId: "calendar", credentialId: "two" }]])
  assert.equal(lib.connectorUpdating, true)
  assert.equal(lib.connectors("", "").writing, "account/calendar")
  assert.deepEqual(applied, [])
  await assert.rejects(change())
  reply.resolve(bindingReply)
  await pending
  assert.equal(writes.length, 1)
  assert.equal(lib.connectorUpdating, false)
  assert.deepEqual(applied, [[choose]])
  assert.deepEqual(JSON.parse(draft.setConnectors(applied[0])), [skill, choose])
  assert.equal(before.connectors.bindings.get("calendar"), "one")
  const settings = lib.settingsSnapshot()
  assert.equal(settings.viewRevision, 3)
  assert.deepEqual([...settings.connectors.enabled], ["other"])
  assert.deepEqual([...settings.connectors.bindings], [["calendar", "two"], ["other", "three"]])
  const row = lib.connectors("", "").connections.find(c => c.key === key)
  assert.equal(row.selected, false)
  assert.equal(row.account.id, "two")
  assert.equal(lib.connectors("", "", [toggle]).connections.find(c => c.key === key).tools[0].selected, true)
  assert.equal(lib.connectors("", "", [], 0, true).connections.find(c => c.key === key).account, undefined)
  await lib.refreshConnectors("", false) // 较旧的设备读取不能撤回已确认的选择。
  assert.equal(lib.settingsSnapshot().connectors.bindings.get("calendar"), "two")
  assert.equal(lib.connectors("", "").connections.find(c => c.key === key).account.id, "two")
})

test("计划开关和工具操作即使固定了账号也不写设备，同一账号显式确认保留原有工具例外", async t => {
  const first = { ...choose, credentialId: "one" }, off = { ...toggle, enabled: false }
  const { lib, change, applied, writes } = await scheduleChoice(t, () => ({ ...bindingReply, credentialId: "one" }))
  await change(toggle)
  await change(tool, applied[0])
  await change(off, applied[1])
  assert.deepEqual(applied, [[first], [first, tool], [first, tool, off]])
  assert.deepEqual(writes, [])
  await change(first, applied[2])
  assert.deepEqual(applied.at(-1), [first, tool])
  assert.deepEqual(writes, [[bindingMethod, { connectorId: "calendar", credentialId: "one" }]])
  assert.equal(lib.connectors("", "", [toggle]).connections.find(c => c.key === key).tools[0].selected, false)
})

test("计划试连前后都要核验设备、账号、授权、目录与所需工具，不向已关闭的配置窗写入", async t => {
  const { lib, ch, change, applied, edit, checks, writes, client, directory } = await scheduleChoice(t)
  for (const patch of [{ user: "bob" }, { source: { ...edit.source } }]) {
    await assert.rejects(change(choose, [], { edit: { ...edit, ...patch } }))
  }
  assert.deepEqual(checks, [])
  await assert.rejects(change(choose, [], { required: "missing" }))
  await assert.rejects(change(choose, [], { client: { ...client, check: async () => { throw new Error() } } }))
  let live = true
  for (const invalidate of [() => { ch.canWrite = false }, () => { ch.schedules = undefined },
    () => { edit.source.scope[2] = "other" }, () => { live = false }]) {
    live = true
    const pending = change(choose, [], { live: () => live, client: { ...client, inspect: async () => { invalidate(); return api.inspect() } } })
    await assert.rejects(pending)
    ch.canWrite = true
    ch.schedules = edit.source
    edit.source.scope[2] = "server"
  }
  directory.server.connectors[0].credentials[1].authorization_status = "revoked"
  await lib.refreshConnectors("", false)
  await assert.rejects(change())
  directory.resourceSyncStatus = { connectors: { state: "syncing" } }
  await lib.refreshConnectors("", false)
  await assert.rejects(change({ ...choose, credentialId: "one" }))
  assert.deepEqual(applied, [])
  assert.deepEqual(writes, [])
})

test("凭据回执丢失只回读变化后的精确绑定，拒绝错账号、回退版本、撤销授权和同号旧偏好", async t => {
  for (const condition of ["ok", "old", "other", "replaced", "revoked", "previous", "rejected", "wrongId", "staleReply"]) {
    const { change, applied, writes, lib } = await scheduleChoice(t, ({ directory }) => {
      directory.viewRevision = condition === "old" ? 2 : 4
      directory.resourcePreferences.connector_bindings.calendar = condition === "other" ? "one" : "two"
      const credential = directory.server.connectors[0].credentials[1]
      if (condition === "replaced") credential.revision++
      if (condition === "revoked") credential.authorization_status = "revoked"
      if (condition === "rejected") throw Object.assign(new Error(), { code: -32602 })
      if (condition === "wrongId") return { ...bindingReply, credentialId: "one" }
      if (condition === "staleReply") return { ...bindingReply, viewRevision: 1 }
      throw new TypeError("offline")
    }, directory => {
      if (condition === "previous") directory.resourcePreferences.connector_bindings.calendar = "two"
    })
    if (condition === "ok") await change()
    else await assert.rejects(change(), /schedule_credential_unconfirmed/, condition)
    await tick()
    assert.equal(writes.length, 1, condition)
    assert.equal(lib.connectorUpdating, false, condition)
    assert.deepEqual(applied, condition === "ok" ? [[choose]] : [], condition)
  }
})

test("任务关闭、断线或改选期间到达的成功回执不写旧草稿，也不重放设备记忆", async t => {
  for (const mode of ["close", "disconnect", "source"]) {
    const reply = Promise.withResolvers()
    let active = true
    const { change, applied, abort, writes, ch } = await scheduleChoice(t, () => reply.promise)
    const pending = change(choose, [], { live: () => active })
    await tick()
    if (mode === "close") active = false
    if (mode === "disconnect") abort.abort()
    if (mode === "source") ch.schedules = { ...ch.schedules }
    reply.resolve(bindingReply)
    await assert.rejects(pending)
    assert.equal(writes.length, 1)
    assert.deepEqual(applied, [])
  }
})

test("草稿选择凭证不写设备默认值，清除后仍用原账号，创建时合并规则、技能、凭证与工具", async () => {
  const { lib, calls, ch, directory } = harness()
  directory.resourcePreferences.connector_bindings.calendar = "one"
  lib.watch("")
  await tick()
  const selected = await lib.changeConnector("", "writer", [], 0, choose, api, fresh)
  assert.deepEqual(calls, [])
  assert.equal(lib.connectors("", "writer", selected).connections.find((c) => c.key === key).account.id, "two")
  assert.equal(lib.connectors("", "writer", []).connections.find((c) => c.key === key).account.id, "one")
  const changes = await lib.changeConnector("", "writer", selected, 0, tool, api, fresh)
  const draft = await lib.draftConnectors("writer", changes, api)
  const fixed = [
    { kind: "resource", id: "rule/server/f", enabled: true },
    { kind: "resource", id: "skill/server/s", enabled: true },
  ]
  await createSession(ch, undefined, { mode: "auto", expertId: "writer" }, undefined, "", [...fixed, ...draft])
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["session/new"]
  )
  assert.deepEqual(calls[0][1]._meta.resourceChanges, [...fixed, choose, tool])
  assert.equal(calls[0][1]._meta.profile, "writer")
  await assert.rejects(lib.draftConnectors("writer", [{ ...toggle, enabled: false }], api))
})
test("草稿开关固定实际探测的账号，重开保留工具，默认变更或凭证撤销不换号", async () => {
  const { lib, calls, directory } = harness()
  directory.resourcePreferences.connector_bindings.calendar = "one"
  lib.watch("")
  await tick()
  const checked = []
  const client = { ...api, check: async (_, __, account) => checked.push(account.id) }
  const change = (choices, c) => lib.changeConnector("", "", choices, 0, c, client, fresh)
  const first = { ...choose, credentialId: "one" }
  const selected = await change([], toggle)
  assert.deepEqual(checked, ["one"])
  assert.deepEqual(selected, [first])
  const withTool = await change(selected, tool)
  const disabled = await change(withTool, { ...toggle, enabled: false })
  assert.deepEqual(await change(disabled, toggle), [first, tool])
  assert.deepEqual(await change(withTool, choose), [choose])
  directory.resourcePreferences.connector_bindings.calendar = "two"
  directory.resourcePreferences.enabled[enabled] = true
  await lib.refreshConnectors()
  assert.deepEqual(await change([], tool), [choose, tool])
  assert.deepEqual(await lib.draftConnectors("", withTool, client), [first, tool])
  assert.equal(lib.connectors("", "", selected).connections.find((c) => c.key === key).account.id, "one")
  await assert.rejects(lib.draftConnectors("", [toggle], client), /未绑定凭证/)
  directory.server.connectors[0].credentials.shift()
  await lib.refreshConnectors()
  await assert.rejects(lib.draftConnectors("", selected, client), /凭证已失效/)
  assert.deepEqual(calls, [])
})
test("已有会话按观察到的版本单写，较旧推送和断线不会覆盖选择", async () => {
  const { lib, calls, ch, abort } = harness()
  lib.watch("s", 2)
  await tick()
  await assert.rejects(lib.changeConnector("s", "", [], 5, tool, api, fresh))
  await lib.changeConnector("s", "", [], 2, tool, api, fresh)
  assert.deepEqual(calls[1], [
    "_monkeyai/session/resources/set",
    { sessionId: "s", change: tool, _meta: { expectedRevision: 2 } },
  ])
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", state(2))
  assert.equal(lib.connectors("s", "").connections[1].tools[0].selected, false)
  abort.abort()
  assert.equal(lib.connectors("s", "").connections.length, 0)
  assert.equal(calls.length, 2)
})
test("连接状态按凭据区分，失效探测和旧目录结果不污染任务菜单", async t => {
  const { lib, directory, calls } = harness()
  t.after(lib.watch(""))
  await tick()
  const result = (account = "two") => lib.connectors("", "writer", [{ ...choose, credentialId: account }], 0, true).checks.get(key)
  const probe = Promise.withResolvers()
  let active = true
  const pending = lib.changeConnector("", "writer", [], 0, choose, { ...api, check: () => probe.promise }, () => active, undefined, true)
  await tick()
  active = false
  probe.resolve()
  await assert.rejects(pending)
  assert.equal(result(), undefined)
  await assert.rejects(lib.changeConnector("", "writer", [], 0, choose, { ...api, inspect: async () => [] }, fresh, undefined, true))
  assert.equal(result(), false)
  await lib.changeConnector("", "writer", [], 0, choose, api, fresh, undefined, true)
  assert.equal(result(), 1)
  assert.equal(result("one"), undefined)
  directory.viewRevision++
  await lib.refreshConnectors()
  assert.equal(result(), undefined)
  assert.deepEqual(calls, [])
})

test("凭证探测中切换草稿、收到新版本、并发提交或试连失败，均不产生会话写入", async () => {
  for (const draft of [true, false]) {
    const { lib, calls, ch } = harness(),
      session = draft ? "" : "s",
      probe = Promise.withResolvers()
    lib.watch(session)
    await tick()
    let active = true
    const p = lib.changeConnector(session, "", [], 2, choose, { ...api, check: () => probe.promise }, () => active)
    await tick()
    await assert.rejects(lib.changeConnector(session, "", [], 2, choose, api, fresh))
    if (draft) active = false
    else receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", state(3))
    probe.resolve()
    await assert.rejects(p)
    await assert.rejects(
      lib.changeConnector(session, "", [], 2, choose, { ...api, inspect: async () => [] }, fresh)
    )
    assert.equal(calls.filter(([m]) => m.endsWith("/set")).length, 0)
  }
})
test("未知或串会话回执只补读不重写，补读失败暂停发送直到刷新确认", async () => {
  for (const response of [null, { ...state(4), sessionId: "other" }, state(1), state(3)]) {
    let writes = 0,
      reads = 0
    const { lib } = harness({
      request: async (m) => {
        if (m.endsWith("/set")) {
          writes++
          return response
        }
        if (++reads === 2) throw Error()
        return state(2)
      },
    })
    lib.watch("s")
    await tick()
    await assert.rejects(lib.changeConnector("s", "", [], 2, tool, api, fresh), /未确认/)
    await tick()
    assert.ok(lib.connectors("s", "").unconfirmed)
    await assert.rejects(lib.changeConnector("s", "", [], 2, tool, api, fresh))
    await lib.refreshConnectors("s")
    assert.equal(lib.connectors("s", "").unconfirmed, false)
    assert.equal(writes, 1)
  }
})
test("远程接入失败从本轮真实工具历史恢复，只按目录匹配，不采用工具输入中的授权、证据或地址", async () => {
  const name = "mcp__desktop_skills__RequestConnectorAccess"
  const input = {
    source: "user",
    connector_id: "calendar",
    required_tool: "read",
    evidence: "private",
    credentialId: "two",
    setup: { url: "private" },
  }
  const page = {
    session: { id: "s", status: "idle" },
    messages: [
      { id: "u", role: "user", parts: [{ type: "text", text: "日历" }] },
      { id: "m", role: "assistant", parts: [{ type: "tool_call", toolCallId: "c" }] },
      { id: "end", role: "assistant", parts: [{ type: "text", text: "接入未完成" }] },
    ],
    toolCalls: { c: { name, input, status: "failed", isError: true, output: "private" } },
  }
  const calls = []
  const ch = {
    history: async (session) => {
      calls.push(session)
      return page
    },
    request: assert.fail,
  }
  const { messages } = await readHistory(ch, "s")
  const recovery = failedConnectorAccess(messages)
  assert.deepEqual(recovery, {
    call: JSON.stringify(["m", "c"]),
    connector: "calendar",
    label: undefined,
    requiredTool: "read",
  })
  const directory = config()
  directory.server.connectors[0].slug = "cal-service"
  directory.server.connectors.push({ id: "other", name: "日历 MCP Server", authorization_mode: "none" })
  const { connections } = projectConnectors(connectorDirectory(directory), "", [], connectorState(state()))
  const targets = (hint) => recoveryCandidates(hint, connections).map((c) => c.key)
  assert.deepEqual(targets(recovery), [key])
  assert.deepEqual(calls, ["s"])
  const tool = messages[1].parts[0]
  const recover = (patch) => failedConnectorAccess([{ ...messages[1], parts: [tool, { ...tool, ...patch }] }])
  assert.deepEqual(targets(recover({ input: { source: "expert", name: "日历" } })), [key, "server/other"])
  assert.deepEqual(targets(recover({ input: { source: "expert", name: "CAL-SERVICE" } })), [key])
  assert.deepEqual(targets(recover({ input: { source: "user", name: "calendar_123" } })), [key])
  assert.deepEqual(targets(recover({ input: { source: "skill", connector_id: "local:local" } })), ["local"])
  assert.deepEqual(targets(recover({ input: { source: "skill", connector_id: "local:monkey_browser" } })), [])
  assert.deepEqual(targets(recover({ input: { source: "skill", name: "LOCAL" } })), ["local"])
  assert.deepEqual(targets(recover({ input: { source: "user", name: "日" } })), [])
  assert.deepEqual(targets(recover({ input: { source: "user", name: "内置浏览器" } })), [])
  assert.equal(recover({ status: "completed" }), undefined)
  assert.equal(recover({ status: "in_progress" }), undefined)
  for (const invalid of [
    { ...input, name: "日历" },
    { ...input, connector_id: kb },
    { ...input, connector_id: "local:server/calendar" },
    { ...input, required_tool: "read\nwrite" },
    { ...input, required_tool: {} },
    { source: "user" },
  ])
    assert.equal(recover({ input: invalid }), undefined)
  assert.equal(failedConnectorAccess([...messages, messages[0]]), undefined)
  assert.equal(failedConnectorAccess([...messages, { ...messages[2], turnId: "other" }]), undefined)
  for (const part of [
    { type: "text", text: name },
    { ...tool, name: "mcp__other__RequestConnectorAccess" },
  ])
    assert.equal(failedConnectorAccess([{ ...messages[1], parts: [part] }]), undefined)
})
test("聊天创建后只绑定回执指定的凭证，试连、写入当前会话、核实所需工具依次完成", async (t) => {
  const calls = []
  let current = state(2)
  current.preferences.connector_bindings = {}
  current.preferences.enabled = {}
  current.connectors = []
  current.snapshot.items = []
  const { lib, directory } = harness({
    request: async (method, params) => {
      if (method === "_monkeyai/session/resources") return current
      calls.push([method, params])
      current = state(3)
      return current
    },
  })
  const service = directory.server.connectors[0]
  const writes = []
  const url = "https://mcp.example.com/mcp"
  t.mock.method(globalThis, "fetch", async (path, init) => {
    writes.push([path, init.method])
    return Response.json(
      path.endsWith("/credentials")
        ? { connector_id: service.id, id: "two" }
        : {
            id: service.id,
            ownership_type: "user",
            user: { id: "u1" },
            url,
            authorization_mode: "independent",
            authorization_method: "http_header",
          }
    )
  })
  const form = new FormData()
  form.set("name", service.name)
  form.set("url", url)
  const receipt = await connectorClient(() => "unit").create(form, "http_header", new AbortController().signal, {
    user: "u1",
    headers: { Authorization: "test-only" },
  })
  assert.deepEqual(writes, [["/api/v1/connectors", "POST"], ["/api/v1/connectors/calendar/credentials", "POST"]])
  assert.doesNotMatch(JSON.stringify(receipt), /test-only/)
  const step = connectorCreationStep(receipt, "http_header")
  assert.deepEqual(step, { kind: "enable", account: "two" })
  lib.watch("s")
  await tick()
  await lib.refreshConnectors("s")
  const change = { kind: "connector_credential", connectorId: receipt.id, credentialId: step.account }
  const client = {
    check: async (service, _, credential) => calls.push(["check", service.id, credential.id]),
    inspect: async (service, _, credential) => {
      calls.push(["inspect", service.id, credential.id])
      return [{ name: "read" }]
    },
  }
  await lib.changeConnector("s", "", [], 2, change, client, fresh, "read")
  await lib.verifyConnector("s", key, fresh, "read", step.account)
  assert.deepEqual(calls, [
    ["check", "calendar", "two"],
    ["inspect", "calendar", "two"],
    ["_monkeyai/session/resources/set", { sessionId: "s", change: choose, _meta: { expectedRevision: 2 } }],
  ])
})

test("聊天创建按回执分流：待审不启用，OAuth 等授权，凭证编号缺失或不符时不猜测", () => {
  const saved = { id: "calendar", pending: false }
  for (const auth of ["none", "http_header", "oauth"]) {
    assert.equal(connectorCreationStep({ ...saved, pending: true }, auth).kind, "pending")
    assert.equal(connectorCreationStep({ ...saved, unverified: true }, auth).kind, "review")
  }
  assert.equal(connectorCreationStep(saved, "none").kind, "enable")
  assert.equal(connectorCreationStep(saved, "oauth").kind, "configure")
  assert.equal(connectorCreationStep({ ...saved, credential: "skipped" }, "http_header").kind, "review")
  for (const credential of [undefined, "unconfirmed", "saved"])
    assert.equal(connectorCreationStep({ ...saved, credential }, "http_header").kind, "select")
})

test("聊天创建只接受说明中的公开字段，请求头提示不携带凭证值、TLS 选项或服务编号", () => {
  const request = { action: "create", name: "日历", requiredTool: "read", candidates: [] }
  const setup = {
    url: "https://example.invalid/mcp",
    keyPage: "https://agentpet.app.baizhi.cloud/keys",
    description: "查看日程",
    auth: "http_header",
    header: "X-API-Key",
    scheme: "Token",
  }
  const read = (fields) => readConnectorAccess({ ...request, setup: { ...setup, ...fields } }).setup
  assert.deepEqual(
    read({ id: "another", value: "private", http_headers: { Authorization: "private" }, skip_tls_verify: true }),
    { name: request.name, ...setup }
  )
  assert.deepEqual(read({ conflict: true }), { name: request.name, conflict: true })
  assert.equal(readConnectorAccess(request).setup.auth, undefined)
  assert.equal(read({ auth: "unknown" }).auth, undefined)
  assert.equal(read({ auth: "none" }).auth, "none")
  assert.equal(read({ auth: "none" }).header, undefined)
  assert.equal(read({ header: "Authorization: private" }).header, undefined)
  assert.equal(read({ description: "Authorization: private" }).description, "")
  assert.equal(read({ header: "" }).scheme, undefined)
  assert.equal(read({ scheme: "Bearer private" }).scheme, undefined)
  const oauth = read({ auth: "oauth", authorizationUrl: "https://mcp.example.com/authorize", clientSecret: "private" })
  assert.equal(oauth.authorizationUrl, "https://mcp.example.com/authorize")
  assert.equal(oauth.scheme, undefined)
  assert.doesNotMatch(JSON.stringify(oauth), /private/)
})

test("聊天创建的密钥页面只接受公开 HTTPS 链接，不从普通提问或其他接入动作引入草稿", () => {
  const request = { id: "", action: "create", name: "日历", requiredTool: "read", candidates: [] }
  const read = (keyPage) => readConnectorAccess({ ...request, setup: { keyPage } }).setup.keyPage
  const page = "https://agentpet.app.baizhi.cloud/keys"
  for (const value of [
    page.replace("https:", "http:"),
    page + "?token=hidden",
    page + "#hidden",
    page.replace("://", "://user@"),
    page + "%20",
    "javascript:void(0)",
    null,
  ])
    assert.equal(read(value), undefined)
  const setup = { keyPage: page }
  const target = { id: "calendar", name: "日历" }
  assert.equal(readConnectorAccess({ ...target, candidates: [target], setup }).setup, undefined)
  const inbox = createDeviceInteractions({ request: assert.fail, read: assert.fail, reply: assert.fail })
  const p = { sessionId: "s", requestId: "r", connectorAccess: { ...request, setup } }
  assert.equal(inbox.receive(1, "_monkeyai/session/question", p), false)
  assert.equal(inbox.receive(2, "_monkeyai/session/connector_access", p), true)
  assert.equal(inbox.current("s").connectorAccess.setup.keyPage, page)
})

test("独立请求与普通提问隔离，取消后旧按钮失效，接入结果只回复原请求一次", async () => {
  const replies = [],
    inbox = createDeviceInteractions({
      request: assert.fail,
      read: assert.fail,
      reply: (...args) => replies.push(args),
    })
  const p = {
    sessionId: "s",
    requestId: "r",
    connectorAccess: {
      id: "calendar",
      action: "enable",
      name: "日历",
      candidates: [{ id: "calendar", name: "日历" }],
    },
  }
  const method = "_monkeyai/session/connector_access"
  assert.equal(inbox.receive(1, "_monkeyai/session/question", p), false)
  assert.equal(inbox.receive(2, method, p), true)
  const original = inbox.current("s")
  assert.equal(original.connectorAccess.id, "calendar")
  inbox.cancel(p)
  await assert.rejects(original.answer({ cancelled: true }))
  inbox.receive(3, method, p)
  const current = inbox.current("s")
  const response = { answers: [{ header: "连接器接入", question: "请求连接器接入", selected: ["calendar"] }] }
  await current.answer(response)
  await assert.rejects(current.answer(response))
  assert.deepEqual(replies.at(-1), [3, response])
  assert.equal(replies.length, 2)
  assert.equal(readConnectorAccess({ ...p.connectorAccess, id: "other" }), undefined)
  assert.equal(readConnectorAccess({ id: "", action: "create", name: "日历", candidates: [] }), undefined)
  assert.equal(
    readConnectorAccess({
      id: "",
      action: "create",
      name: "日历",
      requiredTool: "read",
      candidates: [],
      setup: { url: "https://example.invalid/?token=hidden" },
    }).setup.url,
    undefined
  )
})
test("草稿跨账号、设备、项目、历史会话隔离，只保存服务和凭证编号、工具开关", () => {
  const storage = new Map(),
    old = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => storage.get(k),
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
  })
  try {
    const k = draftKey("a", "d", "", "p"),
      session = draftKey("a", "d", "s", "")
    composerDrafts().update(k, {
      connectorChoices: [
        { ...choose, http_headers: { secret: "do-not-store" } },
        tool,
        { ...toggle, id: "mcp/server/" + kb },
      ],
    })
    assert.deepEqual(composerDrafts().read(k).connectorChoices, [choose, tool])
    assert.ok(!storage.get(k).includes("do-not-store"))
    storage.set(session, storage.get(k))
    for (const other of [
      session,
      draftKey("b", "d", "", "p"),
      draftKey("a", "x", "", "p"),
      draftKey("a", "d", "", "q"),
    ])
      assert.equal(composerDrafts().read(other).connectorChoices, undefined)
  } finally {
    if (old) Object.defineProperty(globalThis, "localStorage", old)
    else delete globalThis.localStorage
  }
})
