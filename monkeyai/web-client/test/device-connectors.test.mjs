import test from "node:test"
import assert from "node:assert/strict"
import { setImmediate as tick } from "node:timers/promises"
import {
  connectorDirectory,
  connectorState,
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
