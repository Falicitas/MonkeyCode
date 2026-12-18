import assert from "node:assert/strict"
import test from "node:test"
import {
  accountLabels,
  authorizationRecord,
  changeConnectorDefault,
  connectorClient,
  connectorPublicFieldIssue,
  connectorTestSummary,
  defaultConnectorAccount,
  readConnectorDefaults,
  ConnectorFieldError,
  ConnectorRefreshRequired,
  credentialFieldIssue,
  filterConnectorTools,
  groupConnectors,
  mergeShareOutcomes,
  untaggedConnector,
  unlistedShareOutcomes,
  matchesConnector,
  presentation,
  rootGroupId,
  recipientKey,
  selectedAccount,
  WorkspaceAuthError,
} from "../src/lib/workspace-connectors.ts"

const signal = new AbortController().signal
const client = connectorClient(() => "unit")
const account = {
  id: "a1",
  name: "工作账号",
  authorization_status: "authorized",
  revision: 8,
  connection_status: "connected",
}
const service = {
  id: "s1",
  name: "Calendar",
  name_i18n: { "zh-CN": "日历" },
  ownership_type: "system",
  authorization_mode: "independent",
  credentials: [account],
}

test("备注同名或打码后相同的账号可区分，顺序变化不影响操作标记", () => {
  const accounts = [account, { ...account, id: "a2" }, { ...account, id: "a3", name: "工作邮箱" }]
  const labels = accountLabels(accounts, (name) => name)
  assert.notEqual(labels.get("a1"), labels.get("a2"))
  assert.equal(labels.get("a3"), "工作邮箱")
  const hidden = accountLabels(accounts, () => "工***")
  assert.equal(new Set(hidden.values()).size, 3)
  assert.deepEqual(
    hidden,
    accountLabels([...accounts].reverse(), () => "工***")
  )
  assert.ok([...hidden.values()].every((label) => !label.includes("邮箱")))
})

test("仅单账号自动选中，多账号按编号保留选择并使用最新版本，移除后不猜测同名账号", () => {
  const second = { ...account, id: "a2" }
  const updated = { ...second, revision: 9 }
  assert.equal(selectedAccount([]), undefined)
  assert.equal(selectedAccount([account]), account)
  assert.equal(selectedAccount([account, second]), undefined)
  assert.equal(selectedAccount([account, second], second.id), second)
  assert.equal(selectedAccount([updated, account], second.id), updated)
  assert.equal(selectedAccount([account], second.id), undefined)
  assert.equal(selectedAccount([account, { ...account, id: "a3" }], second.id), undefined)
})

test("团队提供的个人授权与资源归属独立，按用途、标签、账号搜索", () => {
  const row = presentation(service, "u1")
  assert.equal(row.title, "日历")
  assert.equal(row.source, "团队提供")
  assert.equal(row.authorized, true)
  assert.equal(row.attention, false)
  assert.equal(presentation({ ...service, ownership_type: "user", user: { id: "u1" } }, "u1").source, "我创建的")
  assert.equal(presentation({ ...service, ownership_type: "user", user: { id: "u2" } }, "u1").source, "分享给我")
  for (const term of ["ＣＡＬ", " 日历 ", "工作", "会议", "查看"]) {
    assert.equal(matchesConnector({ ...service, tags: [{ name: "会议" }], description: "查看安排" }, term), true)
  }
  assert.equal(matchesConnector(service, "邮件"), false)
})

test("多词可以跨名称、用途、标签、创建者和账号匹配，打码时不通过搜索暴露身份", () => {
  const item = {
    ...service,
    user: { id: "u2", name: "陈明" },
    description: "查看安排",
    tags: [{ id: "t", name: "会议" }],
  }
  assert.equal(matchesConnector(item, " ＣＡＬ　安排  会议 陈明 工作 "), true)
  assert.equal(matchesConnector(item, "日历 邮箱"), false)
  assert.equal(matchesConnector(item, "日历 会议", true), true)
  assert.equal(matchesConnector(item, "陈明", true), false)
  assert.equal(matchesConnector(item, "工作", true), false)
})

test("目录按名称命中程度排序，同档默认启用优先，再按自然数字排序；不改变原目录", () => {
  const names = ["MCP 10", "同步日历", "日历 10", "日历", "日历 2", "MCP 2", "日历 20"]
  const rows = names.map((name, i) => {
    const item = { ...service, id: "s" + i, name, name_i18n: {}, description: "日历" }
    return { service: item, ...presentation(item, "u1") }
  })
  const initialDefaults = new Set(["s6", "s1"])
  const result = groupConnectors(rows, "日历", [], "全部", undefined, { initialDefaults })
  assert.deepEqual(
    result.groups.团队提供.map((row) => row.title),
    ["日历", "日历 20", "日历 2", "日历 10", "同步日历", "MCP 2", "MCP 10"]
  )
  assert.deepEqual(
    rows.map((row) => row.title),
    names
  )
})

test("目录按来源统计匹配数，搜索、标签和账号状态可组合，切换分类不改变结果顺序", () => {
  const tags = [{ id: "work", name: "办公" }]
  const rows = [
    { ...service, tags },
    { ...service, id: "s2", ownership_type: "user", user: { id: "u1" }, credentials: [] },
    { ...service, id: "s3", ownership_type: "user", user: { id: "u2" }, tags, connection_status: "error" },
    { ...service, id: "s4", tags },
  ].map((item) => ({ service: item, ...presentation(item, "u1") }))
  const { groups: all } = groupConnectors(rows, "日历", [], "全部")
  assert.deepEqual(all.团队提供, [rows[0], rows[3]])
  assert.deepEqual(all.我创建的, [rows[1]])
  assert.deepEqual(all.分享给我, [rows[2]])
  assert.deepEqual(groupConnectors(rows, "工作", ["work"], "已授权").groups, {
    团队提供: [rows[0], rows[3]],
    我创建的: [],
    分享给我: [rows[2]],
  })
  assert.deepEqual(groupConnectors(rows, "", ["work"], "需处理").groups, {
    团队提供: [],
    我创建的: [],
    分享给我: [rows[2]],
  })
  assert.deepEqual(groupConnectors(rows, "邮件", [], "全部").groups, { 团队提供: [], 我创建的: [], 分享给我: [] })
})

test("来源栏浏览时保持总量，搜索时按组合筛选显示命中数，清空搜索不清掉筛选", () => {
  const rows = [
    { ...service, tags: [{ id: "work", name: "办公" }] },
    { ...service, id: "s2" },
    { ...service, id: "s3", ownership_type: "user", user: { id: "u1" }, credentials: [] },
    { ...service, id: "s4", ownership_type: "user", user: { id: "u2" } },
  ].map((item) => ({ service: item, ...presentation(item, "u1") }))
  const find = (text) => groupConnectors(rows, text, ["work"], "已授权", new Set(["s1", "s2", "s3"]))
  assert.deepEqual(find("日历").counts, { 团队提供: 1, 我创建的: 0, 分享给我: 0 })
  assert.deepEqual(find("邮件").counts, { 团队提供: 0, 我创建的: 0, 分享给我: 0 })
  for (const text of ["", "  "]) {
    const { counts, groups } = find(text)
    assert.deepEqual(counts, { 团队提供: 2, 我创建的: 1, 分享给我: 1 })
    assert.deepEqual(groups, { 团队提供: [rows[0]], 我创建的: [], 分享给我: [] })
  }
})

test("团队标签多选取并集，包含未标记，分布在应用标签前按当前搜索和偏好计算", () => {
  const work = { id: "work", name: "办公" },
    tech = { id: "tech", name: "研发" },
    extra = { id: "extra", name: "财务" }
  const rows = [
    { ...service, tags: [work, tech] },
    { ...service, id: "s2", tags: [tech] },
    { ...service, id: "s3" },
    { ...service, id: "s4", tags: [extra] },
    { ...service, id: "s5", ownership_type: "user", user: { id: "u1" }, tags: [{ id: "personal", name: "个人" }] },
  ].map((item) => ({ service: item, ...presentation(item, "u1") }))
  const { groups, tagCounts } = groupConnectors(
    rows,
    "日历",
    ["work", untaggedConnector],
    "全部",
    new Set(["s1", "s2", "s3", "s5"])
  )
  assert.deepEqual(groups.团队提供, [rows[0], rows[2]])
  assert.deepEqual(groups.我创建的, [rows[4]])
  assert.deepEqual(Object.fromEntries(tagCounts), { [untaggedConnector]: 1, work: 1, tech: 2, extra: 0 })
  assert.deepEqual(groupConnectors(rows, "", ["work", "tech"], "全部").groups.团队提供, [rows[0], rows[1]])
  assert.equal(groupConnectors(rows, "办公", [], "全部").tagCounts.get("tech"), 1)
})

test("标签目录按服务端顺序读取，拒绝缺失编号的标签", async (t) => {
  const tags = [
    { id: "tech", name: "研发" },
    { id: "work", name: "办公" },
  ]
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ tags }))
  assert.deepEqual(await client.tags(signal), tags)
  const [url, init] = fetch.mock.calls[0].arguments
  assert.equal(url, "/api/v1/connectors/tags")
  assert.equal(init.method, "GET")
  assert.equal(init.signal, signal)
  fetch.mock.mockImplementation(async () => Response.json({ tags: [{ name: "缺少编号" }] }))
  await assert.rejects(client.tags(signal), /标签目录格式无效/)
})

test("设备偏好只取服务端连接器，未核实或不完整的配置不当作全部关闭", async () => {
  const config = {
    resourcePreferences: {
      enabled: { "skill/server/s2": true, "mcp/server/s1": true, "mcp/server/s2": false, "mcp/local": true },
      connector_bindings: { s1: "a1" },
    },
  }
  const prefs = await readConnectorDefaults({ skillConfig: async () => config }, signal)
  assert.deepEqual([...prefs.enabled], ["s1"])
  assert.equal(prefs.bindings.get("s1"), "a1")
  const rows = [service, { ...service, id: "s2" }].map((item) => ({ service: item, ...presentation(item, "u1") }))
  assert.deepEqual(groupConnectors(rows, "日历", [], "已授权", prefs.enabled).groups.团队提供, [rows[0]])
  for (const invalid of [
    {},
    { resourcePreferences: { enabled: {} } },
    { resourcePreferences: { enabled: { "mcp/server/s1": "true" }, connector_bindings: {} } },
  ]) {
    await assert.rejects(readConnectorDefaults({ skillConfig: async () => invalid }, signal))
  }
})

const readyAccount = { ...account, mcp_gateway: { url: "https://mcp.example.com/mcp" } }
const readyService = { ...service, credentials: [readyAccount] }
const readyRow = { service: readyService, ...presentation(readyService, "u1") }

test("卡片只计已授权且具备网关的凭证，连接检查与授权状态独立", () => {
  const credentials = [
    readyAccount,
    { ...account, id: "a2" },
    { ...readyAccount, id: "a3", authorization_status: "expired" },
    { ...readyAccount, id: "a4", connection_status: "error" },
  ]
  const row = presentation({ ...service, credentials }, "u1")
  assert.equal(row.availableCount, 2)
  assert.equal(row.label, "1 个需授权 · 1 个检查失败")
  assert.equal(presentation(service, "u1").authorized, true)
  assert.equal(presentation(service, "u1").availableCount, 0)
  assert.equal(presentation({ ...readyService, has_effective_content: false }, "u1").availableCount, 0)
})

test("默认账号须有授权和网关，多账号、已失效的指定账号均不猜测替代项", () => {
  assert.equal(defaultConnectorAccount(service), undefined)
  assert.equal(defaultConnectorAccount(readyService), "a1")
  assert.equal(defaultConnectorAccount(readyService, "removed"), undefined)
  const many = { ...service, credentials: [readyAccount, { ...readyAccount, id: "a2" }] }
  assert.equal(defaultConnectorAccount(many), undefined)
  assert.equal(defaultConnectorAccount(many, "a2"), "a2")
  assert.equal(
    defaultConnectorAccount({ ...service, credentials: [{ ...readyAccount, authorization_status: "expired" }] }),
    undefined
  )
})

test("只修改设备新会话的单项偏好，先确认账号再启用，关闭不解除绑定", async () => {
  const calls = []
  const prefs = { enabled: {}, connector_bindings: {} }
  const device = {
    canWrite: true,
    skillConfig: async () => ({ resourcePreferences: prefs }),
    request: async (method, params) => {
      calls.push([method, params])
      if (params.connectorId) {
        prefs.connector_bindings[params.connectorId] = params.credentialId
        return params
      }
      prefs.enabled[params.change.id] = params.change.enabled
    },
  }
  const on = await changeConnectorDefault(device, readyRow, true, signal, "a1")
  assert.equal(on.enabled.has("s1"), true)
  const off = await changeConnectorDefault(device, readyRow, false, signal)
  assert.equal(off.enabled.has("s1"), false)
  assert.equal(off.bindings.get("s1"), "a1")
  assert.deepEqual(calls, [
    ["_monkeyai/preferences/connector-credential/set", { connectorId: "s1", credentialId: "a1" }],
    [
      "_monkeyai/resources/preferences/change",
      { change: { kind: "resource", id: "mcp/server/s1", enabled: true } },
    ],
    [
      "_monkeyai/resources/preferences/change",
      { change: { kind: "resource", id: "mcp/server/s1", enabled: false } },
    ],
  ])
})

test("完整回执不再拉配置，引用回执必须读到对应版本，失败后不重放开关", async () => {
  const service = { id: "s", name: "日历", authorization_mode: "none" }
  const row = { service, ...presentation(service, "u1") }
  const config = { viewRevision: 7, resourcePreferences: { enabled: { "mcp/server/s": true }, connector_bindings: {} } }
  let receipt = config, reads = 0, writes = 0
  const device = {
    canWrite: true,
    request: async () => { writes++; return receipt },
    skillConfig: async () => { reads++; return config },
  }
  assert.equal((await changeConnectorDefault(device, row, true, signal)).enabled.has("s"), true)
  assert.equal(reads, 0)
  receipt = { _meta: { configRead: { viewRevision: 8 } } }
  await assert.rejects(changeConnectorDefault(device, row, true, signal), /最新/)
  assert.equal(reads, 1)
  assert.equal(writes, 2)
})

test("确认默认启用前核对授权进度和网关，不能自动替换已失效的绑定", async () => {
  const oauth = { ...readyService, authorization_method: "oauth" }
  const device = {
    canWrite: true,
    skillConfig: async () => assert.fail("不应提前读取设备偏好"),
    request: async () => assert.fail("凭证未核实不能写入设备"),
  }
  const pending = { service: oauth, ...presentation(oauth, "u1", "waiting") }
  await assert.rejects(changeConnectorDefault(device, pending, true, signal, "a1"), /暂不可用/)
  await assert.rejects(
    changeConnectorDefault(device, { service, ...presentation(service, "u1") }, true, signal, "a1"),
    /已授权/
  )
  await assert.rejects(changeConnectorDefault(device, readyRow, true, signal, "removed"), /已授权/)
})

test("只读、账号不符、设备切换或回读不符时不继续写入或自动重放", async () => {
  const calls = []
  const controller = new AbortController()
  const device = {
    canWrite: true,
    connectionSignal: controller.signal,
    skillConfig: async () => ({ resourcePreferences: { enabled: {}, connector_bindings: {} } }),
    request: async (method, params) => {
      calls.push(method)
      return { ...params, credentialId: "other" }
    },
  }
  await assert.rejects(changeConnectorDefault({ ...device, canWrite: false }, readyRow, true, signal, "a1"))
  await assert.rejects(changeConnectorDefault(device, readyRow, true, signal, "missing"))
  assert.equal(calls.length, 0)
  await assert.rejects(changeConnectorDefault(device, readyRow, true, signal, "a1"), /默认账号/)
  assert.equal(calls.length, 1)
  const team = { ...service, authorization_mode: "none", credentials: [] }
  await assert.rejects(
    changeConnectorDefault(device, { service: team, ...presentation(team, "u1") }, true, signal),
    /默认设置/
  )
  assert.equal(calls.length, 2)
  device.request = async (method, params) => {
    calls.push(method)
    controller.abort()
    return params
  }
  await assert.rejects(changeConnectorDefault(device, readyRow, true, signal, "a1"), { name: "AbortError" })
  assert.equal(calls.length, 3)
})

test("仅已生效且支持个人认证的服务提供添加入口，待确认时优先恢复原授权", () => {
  const oauth = { ...service, credentials: [], authorization_method: "oauth" }
  assert.equal(presentation(oauth, "u1").canAddAccount, true)
  assert.equal(presentation({ ...service, authorization_method: "http_header" }, "u1").canAddAccount, true)
  assert.equal(presentation(oauth, "u1", "p1").canAddAccount, false)
  for (const change of [
    { has_effective_content: false },
    { authorization_mode: "centralized" },
    { authorization_mode: "none" },
    { authorization_method: "unknown" },
  ])
    assert.equal(presentation({ ...oauth, ...change }, "u1").canAddAccount, false)
})

test("单个账号异常不隐藏其他有效授权，服务错误不推断为授权过期", () => {
  for (const [change, label] of [
    [{ connection_status: "error" }, "1 个检查失败"],
    [{ authorization_status: "authorization_required" }, "1 个需授权"],
  ]) {
    const row = presentation({ ...service, credentials: [account, { ...account, id: "a2", ...change }] }, "u1")
    assert.equal(row.authorized, true)
    assert.equal(row.attention, true)
    assert.equal(row.label, label)
  }
  assert.equal(presentation({ ...service, credentials: [] }, "u1").label, "未连接")
  assert.equal(
    presentation({ authorization_mode: "centralized", authorization_status: "authorization_required" }, "u1")
      .teamAuth,
    true
  )
  assert.equal(presentation({ authorization_mode: "none" }, "u1").label, "无需授权")
  assert.equal(presentation({ has_effective_content: false, review_status: "pending" }, "u1").label, "等待审核")
  assert.equal(
    presentation({ ...service, has_effective_content: true, review_status: "pending" }, "u1").draft,
    false
  )
})

test("已发布版本的授权与更新审核分别展示，未发布时只展示审核状态", () => {
  const published = { ...service, has_effective_content: true, review_status: "rejected" }
  const rejected = presentation(published, "u1")
  assert.equal(rejected.attention, true)
  assert.equal(rejected.connectionAttention, false)
  assert.equal(rejected.label, "已授权")
  assert.equal(rejected.updateLabel, "更新未通过")
  const pending = presentation({ ...published, review_status: "pending" }, "u1")
  assert.equal(pending.attention, false)
  assert.equal(pending.updateLabel, "更新审核中")
  const failed = presentation({ ...published, connection_status: "error" }, "u1")
  assert.equal(failed.connectionAttention, true)
  assert.equal(failed.label, "检查失败")
  assert.equal(failed.updateLabel, "更新未通过")
  const draft = presentation({ ...published, has_effective_content: false }, "u1")
  assert.equal(draft.label, "审核未通过")
  assert.equal(draft.updateLabel, "")
})

test("目录只给本人显示发布或修改的审核意见与单号，不改变已发布版本的连接状态", () => {
  const approvalId = "10000000-0000-4000-8000-00000000000a"
  const submitted = {
    ...service,
    ownership_type: "user",
    user: { id: "u1" },
    review_status: "rejected",
    approval_id: approvalId.toUpperCase(),
    has_effective_content: false,
    reason: "  核对服务地址  ",
  }
  const own = (fields) => presentation({ ...submitted, ...fields }, "u1")
  assert.deepEqual(own({}).authorReview, {
    label: "发布被驳回",
    rejected: true,
    reason: "核对服务地址",
    approvalId,
  })
  const waiting = own({ review_status: "pending" })
  assert.equal(waiting.authorReview.label, "发布待审核")
  assert.equal(waiting.authorReview.reason, "")
  assert.equal(waiting.canAddAccount, false)
  const live = own({ has_effective_content: true, connection_status: "error" })
  assert.equal(live.authorReview.label, "修改被驳回")
  assert.equal(live.label, "检查失败")
  assert.equal(live.authorized, true)
  assert.equal(own({ has_effective_content: true, review_status: "pending" }).authorReview.label, "修改待审核")
  assert.equal(presentation(submitted, "u2").authorReview, undefined)
  assert.equal(own({ ownership_type: "system" }).authorReview, undefined)
  assert.equal(own({ has_effective_content: undefined }).authorReview, undefined)
  assert.equal(own({ review_status: "approved" }).authorReview, undefined)
  assert.equal(own({ approval_id: "无效编号" }).authorReview.approvalId, undefined)
  assert.equal(own({ reason: { text: "无效" } }).authorReview.reason, "")
})

test("团队服务无需个人授权时不提示管理员处理，连接检查失败仍单独呈现", () => {
  const team = { authorization_mode: "centralized", authorization_status: "not_required" }
  const row = presentation(team, "u1")
  assert.equal(row.teamAuth, false)
  assert.equal(row.attention, false)
  assert.equal(row.authorized, false)
  const failed = presentation({ ...team, connection_status: "error" }, "u1")
  assert.equal(failed.attention, true)
  assert.equal(failed.label, "检查失败")
  assert.equal(presentation({ ...team, authorization_status: "revoked" }, "u1").label, "需管理员处理")
})

test("多账号异常按处理方式分别计数，失效账号不重复计算上次检查失败", () => {
  const failed = { ...account, id: "a2", connection_status: "error" }
  const expired = { ...failed, id: "a3", authorization_status: "authorization_required" }
  const mixed = { ...service, credentials: [account, failed, expired, { ...expired, id: "a4" }] }
  assert.equal(presentation(mixed, "u1").label, "2 个需授权 · 1 个检查失败")
  assert.equal(presentation({ ...mixed, credentials: [expired] }, "u1").label, "需重新授权")
  assert.equal(presentation({ ...service, connection_status: "error" }, "u1").label, "检查失败")
  assert.equal(presentation({ ...mixed, authorization_method: "oauth" }, "u1", "p1").label, "授权结果待确认")
})

function definition(fields = {}) {
  const form = new FormData()
  for (const [key, value] of Object.entries({ name: " 日历 ", url: "https://mcp.example.com/mcp", ...fields }))
    form.set(key, value)
  return form
}

test("连接器的编辑和共享独立判断，缺失或未知策略不视作允许", async (t) => {
  let write = "approval"
  let share
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/api/v1/settings/member_resource_policy")
    assert.equal(init.method, "GET")
    return Response.json({ value: { skill: { write: "allow", share: "allow" }, connector: { write, share } } })
  })
  assert.deepEqual(await client.policies(signal), { write: "approval", share: "unknown" })
  write = "deny"
  share = "allow"
  assert.deepEqual(await client.policies(signal), { write: "deny", share: "allow" })
  write = "unknown"
  share = "deny"
  assert.deepEqual(await client.policies(signal), { write: "unknown", share: "deny" })
})

const owner = "10000000-0000-4000-8000-000000000001"
const mine = {
  id: "10000000-0000-4000-8000-000000000002",
  name: "项目看板",
  ownership_type: "user",
  user: { id: owner },
  authorization_mode: "none",
}
const member = { type: "user", id: "10000000-0000-4000-8000-000000000003", name: "成员" }
const team = { type: "group", id: member.id, name: "研发" }
const root = { type: "group", id: rootGroupId, name: "全员" }
const ticket = "10000000-0000-4000-8000-000000000004"
const snapshot = { id: mine.id, owner, shares: [], history: [] }

test("目录仅展示本人共享统计；待审核和等待首次发布不计为生效，历史不串到其他资源", async (t) => {
  const listed = { ...mine, shared_users: [member], shared_groups: [team] }
  assert.equal(presentation(listed, owner).sharingSummary, "已共享给 1 人、1 个分组")
  assert.equal(presentation(listed, member.id).sharingSummary, "")
  const target = { type: "connector", id: mine.id, subject_type: "user", subject_id: member.id }
  const fetch = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/api/v1/resources/shares?resource_type=connector&resource_id=" + mine.id)
    assert.equal(init.method, "GET")
    assert.equal(init.credentials, "omit")
    return Response.json({
      grants: [{ group_id: team.id, group: team }],
      pending_shares: [
        { subject_type: "user", subject_id: member.id, name: member.name, status: "pending", approval_id: ticket },
        {
          subject_type: "group",
          subject_id: rootGroupId,
          name: "全员",
          status: "waiting_for_content",
          approval_id: ticket,
        },
      ],
      requests: [
        {
          id: ticket,
          action: "share",
          status: "pending",
          summary: { items: [target, { ...target, type: "skill" }, { ...target, id: ticket }] },
        },
      ],
    })
  })
  const data = await client.shares(listed, owner, signal)
  assert.deepEqual(
    data.shares.map((r) => [recipientKey(r), r.name, r.state]),
    [
      [recipientKey(team), team.name, "effective"],
      [recipientKey(member), member.name, "pending"],
      [recipientKey(root), root.name, "waiting_for_content"],
    ]
  )
  assert.deepEqual(data.history[0].targets, [{ type: "user", id: member.id, withdrawn: false }])
  assert.equal(data.shares[1].approvalId, ticket)
  await assert.rejects(client.shares(mine, member.id, signal), ConnectorRefreshRequired)
  await assert.rejects(
    client.shares({ ...mine, ownership_type: "system" }, owner, signal),
    ConnectorRefreshRequired
  )
  assert.equal(fetch.mock.calls.length, 1)
})

test("共享搜索过滤本人，分组无词时根组置顶，搜索不再按层级重排", async (t) => {
  const urls = []
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.method, "GET")
    urls.push(url)
    return Response.json({
      users: [{ id: owner, name: "本人" }, member, member],
      groups: [{ ...team, parent_id: rootGroupId }, root],
    })
  })
  assert.deepEqual(await client.recipients("user", " ", owner, signal), [])
  await assert.rejects(client.recipients("user", "长".repeat(67), owner, signal), /缩短/)
  assert.deepEqual((await client.recipients("user", " a+b ", owner, signal)).map(recipientKey), [
    recipientKey(member),
  ])
  const groups = await client.recipients("group", "", owner, signal)
  assert.deepEqual(groups.map(recipientKey), [recipientKey(root), recipientKey(team)])
  assert.equal(groups[1].parentId, rootGroupId)
  assert.equal((await client.recipients("group", "a", owner, signal))[0].id, team.id)
  assert.deepEqual(urls, ["/api/v1/users?q=a%2Bb&limit=20", "/api/v1/groups", "/api/v1/groups?q=a&limit=20"])
})

test("仅提交当前连接器和目标编号，逐对象核对共享回执，不发凭证或其他资源", async (t) => {
  const result = {
    resource_type: "connector",
    resource_id: mine.id,
    subject_id: member.id,
    subject_type: "user",
    status: "effective",
  }
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      {
        results: [
          { ...result, resource_type: "skill" },
          result,
          { ...result, subject_type: "group", status: "pending" },
          { ...result, subject_type: "group", subject_id: rootGroupId, resource_id: ticket },
        ],
      },
      { status: 202 }
    )
  )
  const data = await client.changeShares(
    snapshot,
    owner,
    [{ ...member, secret: "不提交" }, team, root],
    false,
    "approval",
    signal
  )
  assert.deepEqual(
    data.map((r) => r.state),
    ["effective", "pending", "unconfirmed"]
  )
  const [url, init] = fetch.mock.calls[0].arguments
  assert.equal(url, "/api/v1/resources/shares")
  assert.equal(init.method, "POST")
  assert.equal(init.headers.get("Prefer"), "return=representation")
  assert.equal(init.credentials, "omit")
  assert.equal(init.headers.get("Authorization"), "Bearer unit")
  assert.deepEqual(JSON.parse(init.body), {
    resources: [{ type: "connector", id: mine.id }],
    user_ids: [member.id],
    group_ids: [team.id, rootGroupId],
  })
  fetch.mock.mockImplementation(async () =>
    Response.json({
      results: [
        result,
        result,
        { ...result, subject_type: "group", status: "denied" },
        { ...result, subject_type: "group", subject_id: rootGroupId, status: "waiting_for_content" },
      ],
    })
  )
  assert.deepEqual(
    (await client.changeShares(snapshot, owner, [member, team, root], false, "allow", signal)).map((r) => r.state),
    ["unconfirmed", "denied", "waiting_for_content"]
  )
})

test("共享回执只使用各对象自己的审核单号，不套用批次单号或重复回执", async (t) => {
  const row = { resource_type: "connector", resource_id: mine.id, subject_id: member.id, status: "pending" }
  const userRow = { ...row, subject_type: "user", approval_id: ticket }
  const groupRow = { ...row, subject_type: "group", status: "waiting_for_content", approval_id: owner }
  const rootRow = { ...row, subject_type: "group", subject_id: root.id }
  let results = [groupRow, userRow, rootRow]
  t.mock.method(globalThis, "fetch", async () => Response.json({ approval_id: mine.id, results }, { status: 202 }))
  const submit = () => client.changeShares(snapshot, owner, [member, team, root], false, "approval", signal)
  assert.deepEqual(
    (await submit()).map((item) => [item.state, item.approvalId]),
    [
      ["pending", ticket],
      ["waiting_for_content", owner],
      ["pending", undefined],
    ]
  )
  results = [
    userRow,
    userRow,
    { ...groupRow, approval_id: "非审核单号" },
    { ...rootRow, status: "denied", approval_id: ticket },
  ]
  assert.deepEqual(
    (await submit()).map((item) => [item.state, item.approvalId]),
    [
      ["unconfirmed", undefined],
      ["waiting_for_content", undefined],
      ["denied", undefined],
    ]
  )
})

test("跨批共享保留其他对象的未确认结果，按对象和审核单核对，不从审核历史推断已生效", () => {
  const unknown = { ...member, state: "unconfirmed" }
  const denied = { ...team, state: "denied" }
  const waiting = { ...root, state: "waiting_for_content", approvalId: ticket }
  const first = mergeShareOutcomes([], [unknown, denied])
  const next = mergeShareOutcomes(first, [{ ...team, state: "effective" }, waiting])
  assert.deepEqual(next, [waiting, unknown])
  assert.deepEqual(first, [unknown, denied])
  const reviewed = { id: ticket, status: "rejected", targets: [team] }
  assert.deepEqual(
    unlistedShareOutcomes(next, { ...snapshot, history: [reviewed, { ...reviewed, id: owner, targets: [root] }] }),
    next
  )
  assert.deepEqual(unlistedShareOutcomes(next, { ...snapshot, history: [{ ...reviewed, targets: [root] }] }), [
    unknown,
  ])
  assert.deepEqual(unlistedShareOutcomes(next, { ...snapshot, shares: [{ ...member, state: "effective" }] }), [
    waiting,
  ])
  assert.deepEqual(
    unlistedShareOutcomes(next, { ...snapshot, shares: [waiting, { ...member, state: "pending" }] }),
    []
  )
  assert.deepEqual(snapshot.shares, [])
})

test("禁止新增共享时仍可只撤销当前一项；不向本人、重复或已受理目标写入", async (t) => {
  const current = {
    ...snapshot,
    shares: [
      { ...member, state: "pending" },
      { ...root, state: "effective" },
    ],
  }
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }))
  for (const targets of [
    [],
    [root],
    [team, team],
    [member],
    [{ ...member, id: owner }],
    [{ ...team, id: "invalid" }],
    Array.from({ length: 101 }, (_, i) => ({ ...team, id: team.id.slice(0, -3) + String(i).padStart(3, "0") })),
  ])
    await assert.rejects(client.changeShares(current, owner, targets, false, "allow", signal))
  for (const rule of ["unknown", "deny", undefined])
    await assert.rejects(client.changeShares(current, owner, [team], false, rule, signal))
  await assert.rejects(client.changeShares(current, member.id, [root], true, "allow", signal))
  await assert.rejects(client.changeShares(current, owner, [team], true, "allow", signal))
  await assert.rejects(client.changeShares(current, owner, [root, member], true, "allow", signal))
  assert.equal(fetch.mock.calls.length, 0)
  await client.changeShares(current, owner, [root], true, "deny", signal)
  const [url, init] = fetch.mock.calls[0].arguments
  assert.equal(url, "/api/v1/resources/shares")
  assert.equal(init.method, "DELETE")
  assert.deepEqual(JSON.parse(init.body), {
    resources: [{ type: "connector", id: mine.id }],
    group_ids: [rootGroupId],
  })
})

test("异常名单不当成空名单，写入中断或撤销回执不符均不重放", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ grants: [{ user_id: member.id, user: { id: owner, name: "错配" } }], pending_shares: [] })
  )
  await assert.rejects(client.shares(mine, owner, signal), /不匹配/)
  fetch.mock.mockImplementation(async () => Response.json({ grants: [] }))
  await assert.rejects(client.shares(mine, owner, signal), /核对/)
  await assert.rejects(
    client.changeShares({ ...snapshot, shares: [member] }, owner, [member], true, "allow", signal),
    ConnectorRefreshRequired
  )
  fetch.mock.mockImplementation(async () => {
    throw new Error("网络中断")
  })
  await assert.rejects(
    client.changeShares(snapshot, owner, [member], false, "allow", signal),
    ConnectorRefreshRequired
  )
  assert.equal(fetch.mock.calls.length, 4)
})

test("新建只发一次个人定义，不带其他认证方式的字段；审核回执不会触发个人凭证写入", async (t) => {
  const calls = []
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/api/v1/connectors")
    assert.equal(init.method, "POST")
    assert.equal(init.headers.get("Content-Type"), "application/json")
    assert.equal(init.credentials, "omit")
    calls.push(JSON.parse(init.body))
    return Response.json(
      calls.length === 1 ? { id: "c1" } : { id: "c2", approval_id: "a1", review_status: "pending" },
      { status: 201 }
    )
  })
  const data = definition({
    client_secret: "test-only",
    authorization_url: "https://mcp.example.com/authorize",
    token_url: "https://mcp.example.com/token",
    client_id: "test-client",
    scopes: " read ",
    extra: "ignored",
  })
  assert.deepEqual(await client.create(data, "none", signal), { id: "c1", pending: false })
  assert.deepEqual(calls[0], {
    name: "日历",
    description: "",
    url: "https://mcp.example.com/mcp",
    authorization_mode: "none",
    authorization_method: null,
  })
  assert.deepEqual(await client.create(data, "http_header", signal), { id: "c2", pending: true })
  assert.deepEqual(calls[1], {
    ...calls[0],
    authorization_mode: "independent",
    authorization_method: "http_header",
  })
  await client.create(data, "oauth", signal)
  assert.deepEqual(calls[2], {
    ...calls[1],
    authorization_method: "oauth",
    oauth_config: {
      authorization_url: "https://mcp.example.com/authorize",
      token_url: "https://mcp.example.com/token",
      client_id: "test-client",
      scopes: "read",
    },
    oauth_client_secret: "test-only",
  })
  assert.equal(calls.length, 3)
})

const personalReceipt = {
  id: "new1",
  ownership_type: "user",
  user: { id: "u1" },
  url: "https://mcp.example.com/mcp",
  authorization_mode: "independent",
  authorization_method: "http_header",
}
const firstCredential = { user: "u1", headers: { Authorization: "test-only" } }

test("新建默认校验证书，显式跳过时须先核对 TLS 回执再写首份凭证", async (t) => {
  const writes = []
  let receipt = personalReceipt
  t.mock.method(globalThis, "fetch", async (url, init) => {
    writes.push([url, JSON.parse(init.body)])
    return Response.json(url.endsWith("/credentials") ? { id: "account1" } : receipt)
  })
  await client.create(definition({ skip_tls_verify: "false" }), "http_header", signal)
  assert.equal("skip_tls_verify" in writes[0][1], false)
  const create = () => client.create(definition({ skip_tls_verify: "true" }), "http_header", signal, firstCredential)
  for (const value of [undefined, false, "true"]) {
    receipt = { ...personalReceipt, skip_tls_verify: value }
    await assert.rejects(create(), (e) => e instanceof ConnectorRefreshRequired && /TLS/.test(e.message))
  }
  receipt = { ...personalReceipt, approval_id: "review" }
  assert.deepEqual(await create(), { id: "new1", pending: true })
  assert.equal(writes.length, 5)
  assert.ok(writes.slice(1).every(([url, body]) => url === "/api/v1/connectors" && body.skip_tls_verify === true))
  receipt = { ...personalReceipt, skip_tls_verify: true }
  assert.equal((await create()).credential, "saved")
  assert.equal(writes.length, 7)
  assert.equal(writes[6][0], "/api/v1/connectors/new1/credentials")
})

test("编辑回填 TLS 开关，未改时省略字段，恢复证书校验须确认 false 回执", async (t) => {
  const writes = []
  let tls = true
  t.mock.method(globalThis, "fetch", async (_, init) => {
    if (init.method === "PUT") writes.push(JSON.parse(init.body))
    return Response.json({ ...personalReceipt, name: "日历", skip_tls_verify: tls }, { headers: { ETag: '"1"' } })
  })
  const before = await client.readForEdit("new1", "u1", signal)
  assert.equal(before.skipTlsVerify, true)
  const update = (value) => client.update(before, definition({ skip_tls_verify: value }), "http_header", signal)
  await update("true")
  assert.equal("skip_tls_verify" in writes[0], false)
  await assert.rejects(update("false"), ConnectorRefreshRequired)
  assert.equal(writes.length, 2)
  assert.equal(writes[1].skip_tls_verify, false)
  tls = false
  assert.deepEqual(await update("false"), { pending: false })
})

test("同屏创建时公开定义不含请求头，个人凭证只写入回执指定的新服务", async (t) => {
  const calls = []
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([url, init.method, JSON.parse(init.body)])
    return calls.length === 1
      ? Response.json(personalReceipt, { status: 201 })
      : new Response(null, { status: 204 })
  })
  const data = definition({ key0: "Authorization", value0: "test-only" })
  const result = await client.create(data, "http_header", signal, firstCredential)
  assert.deepEqual(result, { id: "new1", pending: false, credential: "saved" })
  assert.deepEqual(calls, [
    [
      "/api/v1/connectors",
      "POST",
      {
        name: "日历",
        description: "",
        url: personalReceipt.url,
        authorization_mode: "independent",
        authorization_method: "http_header",
      },
    ],
    ["/api/v1/connectors/new1/credentials", "POST", { name: "默认凭证", http_headers: firstCredential.headers }],
  ])
})

test("临时转审核、归属或地址不符、认证方式变化和不可用回执都不提交个人凭证", async (t) => {
  let receipt
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json(receipt, { status: 201 }))
  const overrides = [
    { approval_id: "approval" },
    { review_status: "pending" },
    { user: { id: "u2" } },
    { ownership_type: "system" },
    { url: "https://mcp.example.com/other" },
    { authorization_method: "oauth" },
    { authorization_mode: "centralized" },
    { has_effective_content: false },
    { review_status: "rejected" },
    { user: undefined },
  ]
  for (const override of overrides) {
    receipt = { ...personalReceipt, ...override }
    const result = await client.create(definition({}), "http_header", signal, firstCredential)
    assert.equal(result.pending || result.credential === "skipped", true)
  }
  assert.equal(fetch.mock.calls.length, overrides.length)
  assert.ok(
    fetch.mock.calls.every(
      ({ arguments: [url, init] }) => url === "/api/v1/connectors" && !init.body.includes("test-only")
    )
  )
})

test("定义已创建但凭证结果未知时保留已创建状态，不自动重发两次写入", async (t) => {
  const calls = []
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(url)
    if (url === "/api/v1/connectors") return Response.json(personalReceipt, { status: 201 })
    throw new TypeError("offline")
  })
  assert.deepEqual(await client.create(definition({}), "http_header", signal, firstCredential), {
    id: "new1",
    pending: false,
    credential: "unconfirmed",
  })
  assert.deepEqual(calls, ["/api/v1/connectors", "/api/v1/connectors/new1/credentials"])
})

test("编辑本人连接器只更新定义，使用原版本，不写入请求头或未修改的认证配置", async (t) => {
  const calls = []
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([url, init.method, init.headers.get("If-Match"), init.body && JSON.parse(init.body)])
    return Response.json({ ...personalReceipt, name: "旧名", revision: 12 }, { headers: { ETag: '"12"' } })
  })
  const before = await client.readForEdit("new1", "u1", signal)
  assert.equal(before.name, "旧名")
  const result = await client.update(
    before,
    definition({ key0: "Authorization", value0: "ignored", client_secret: "ignored" }),
    "http_header",
    signal
  )
  assert.equal(result.pending, false)
  assert.deepEqual(calls, [
    ["/api/v1/connectors/new1", "GET", null, undefined],
    ["/api/v1/connectors/new1", "PUT", '"12"', { name: "日历", description: "" }],
  ])
})

test("代理压缩弱化连接器 ETag 时，按正文核对版本并用原始强版本保存，冲突不重试", async (t) => {
  const writes = []
  t.mock.method(globalThis, "fetch", async (_, init) => {
    if (init.method === "GET") return Response.json({ ...personalReceipt, name: "旧名", revision: 12 }, {
      headers: { ETag: 'W/"12"', "Content-Encoding": "gzip" },
    })
    writes.push([init.method, init.headers.get("If-Match")])
    return new Response(null, { status: 412 })
  })
  const before = await client.readForEdit("new1", "u1", signal)
  assert.equal(before.name, "旧名")
  assert.equal(before.etag, '"12"')
  await assert.rejects(client.update(before, definition(), "http_header", signal), ConnectorRefreshRequired)
  assert.deepEqual(writes, [["PUT", '"12"']])
})

test("个人编辑拒绝服务编号、归属、版本不符和没有审核单的草稿", async (t) => {
  let item, etag
  t.mock.method(globalThis, "fetch", async () => Response.json(item, { headers: etag ? { ETag: etag } : {} }))
  for (const [change, version] of [
    [{ id: "other" }, '"1"'],
    [{ ownership_type: "system" }, '"1"'],
    [{ user: { id: "other" } }, '"1"'],
    [{}, null],
    [{}, 'W/"1"'],
    [{ revision: "1" }, 'W/"1"'],
    [{ revision: 2 }, 'W/"1"'],
    [{ revision: 1, user: { id: "other" } }, 'W/"1"'],
    [{ revision: 1 }, 'W/"01"'],
    [{ revision: 9007199254740992 }, 'W/"9007199254740992"'],
    [{ revision: 2 }, '"1"'],
    [{ has_effective_content: false, review_status: "pending", draft: { name: "未生效" } }, null],
  ]) {
    item = { ...personalReceipt, name: "日历", ...change }
    etag = version
    await assert.rejects(client.readForEdit("new1", "u1", signal), ConnectorRefreshRequired)
  }
})

test("已发布版本上优先编辑审核稿，保留空描述、脱敏地址与 OAuth 配置，不回填密钥", async (t) => {
  const item = {
    ...personalReceipt,
    name: "正式",
    description: "正式描述",
    authorization_method: "oauth",
    oauth_config: { client_id: "旧配置" },
    oauth_client_secret: "不应回填",
    approval_id: "a1",
    review_status: "rejected",
    reason: "请改名",
    has_effective_content: true,
    draft: {
      name: "审核稿",
      description: "",
      url_redacted: true,
      oauth_config_redacted: true,
      oauth_client_secret_configured: true,
    },
  }
  const calls = []
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([init.method, init.headers.get("If-Match"), init.body && JSON.parse(init.body)])
    return init.method === "GET"
      ? Response.json(item, { headers: { ETag: '"4"' } })
      : Response.json({ id: "new1", approval_id: "a2", review_status: "pending" })
  })
  const before = await client.readForEdit("new1", "u1", signal)
  assert.equal(before.name, "审核稿")
  assert.equal(before.description, "")
  assert.equal(before.url, "")
  assert.equal(before.reason, "请改名")
  assert.equal(before.secretConfigured, true)
  assert.doesNotMatch(JSON.stringify(before), /旧配置|不应回填|mcp.example/)
  assert.deepEqual(await client.update(before, definition({ url: "" }), "oauth", signal), { pending: true })
  assert.deepEqual(calls, [
    ["GET", null, undefined],
    ["GET", null, undefined],
    ["PUT", '"4"', { name: "日历", description: "" }],
  ])
})

test("首版审核稿提交前重新核对审核单，稿件变动即停止，不转成新建", async (t) => {
  const item = {
    id: "new1",
    name: "日历",
    ownership_type: "user",
    approval_id: "a1",
    has_effective_content: false,
    review_status: "pending",
    draft: { name: "日历", url: personalReceipt.url, authorization_mode: "none" },
  }
  const writes = []
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (init.method !== "GET") writes.push([url, init.method, init.headers.get("If-Match")])
    return Response.json(item)
  })
  const before = await client.readForEdit("new1", "u1", signal)
  item.approval_id = "a2"
  await assert.rejects(client.update(before, definition(), "none", signal), ConnectorRefreshRequired)
  assert.deepEqual(writes, [])
  const current = await client.readForEdit("new1", "u1", signal)
  await client.update(current, definition(), "none", signal)
  assert.deepEqual(writes, [["/api/v1/connectors/new1", "PUT", null]])
})

test("修改 OAuth 范围保留原认证模式，冲突、写入中断或回执目标错误不重放", async (t) => {
  const oauth_config = {
    authorization_url: "https://auth.example.com/start",
    token_url: "https://auth.example.com/token",
    mode: "manual",
    token_endpoint_auth_method: "client_secret_post",
    client_id: "demo",
    scopes: "read",
  }
  let kind
  const writes = []
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (init.method === "GET")
      return Response.json(
        { ...personalReceipt, name: "日历", authorization_method: "oauth", oauth_config },
        { headers: { ETag: '"7"' } }
      )
    writes.push(JSON.parse(init.body))
    if (kind === "offline") throw new TypeError("offline")
    if (kind === "conflict") return new Response(null, { status: 412 })
    return Response.json({ id: "other" })
  })
  const before = await client.readForEdit("new1", "u1", signal)
  for (kind of ["conflict", "offline", "other"])
    await assert.rejects(
      client.update(before, definition({ ...oauth_config, scopes: "read write" }), "oauth", signal),
      ConnectorRefreshRequired
    )
  assert.equal(writes.length, 3)
  assert.deepEqual(writes[0], {
    name: "日历",
    description: "",
    oauth_config: { ...oauth_config, scopes: "read write" },
  })
})

test("删除确认绑定本人已发布名称和原版本，不以审核稿名称或后续目录版本替代", async (t) => {
  const calls = []
  const listed = {
    ...personalReceipt,
    name: "已发布",
    revision: 7,
    review_status: "pending",
    approval_id: "pending-1",
    has_effective_content: true,
    draft: { name: "候选名称" },
  }
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([url, init.method, init.headers.get("If-Match"), init.body, init.credentials])
    if (init.method === "GET") return Response.json(listed, { headers: { ETag: '"7"' } })
    return new Response(null, { status: 204 })
  })
  const target = await client.readForEdit("new1", "u1", signal)
  assert.equal(target.publishedName, "已发布")
  assert.equal(target.name, "候选名称")
  assert.equal(calls.length, 1)
  listed.revision = 8
  await client.remove(target, "u1", signal)
  assert.deepEqual(calls, [
    ["/api/v1/connectors/new1", "GET", null, undefined, "omit"],
    ["/api/v1/connectors/new1", "DELETE", '"7"', undefined, "omit"],
  ])
})

test("删除拒绝其他用户、未发布稿件和缺少有效版本的目标，不发写请求", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("不应发出请求")
  })
  const target = { id: "new1", owner: "u1", etag: '"9"', publishedName: "日历" }
  for (const patch of [
    { owner: "u2" },
    { etag: undefined, approvalId: "a1" },
    { etag: 'W/"9"' },
    { etag: "*" },
    { publishedName: "" },
  ]) {
    await assert.rejects(client.remove({ ...target, ...patch }, "u1", signal), ConnectorRefreshRequired)
  }
  assert.equal(fetch.mock.calls.length, 0)
})

test("删除区分引用占用、版本冲突和不确定结果，不自动重试", async (t) => {
  const target = { id: "new1", owner: "u1", etag: '"7"', publishedName: "日历" }
  let scenario
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    if (scenario === "offline") throw new TypeError("offline")
    return Response.json(
      { error: { code: scenario === 409 ? "reference_conflict" : "other" } },
      { status: scenario }
    )
  })
  for (scenario of [409, 412, 428, 404, 500, 202, "offline"]) {
    await assert.rejects(
      client.remove(target, "u1", signal),
      scenario === 409 ? /解除引用/ : ConnectorRefreshRequired
    )
  }
  assert.equal(fetch.mock.calls.length, 7)
})

test("公开字段即时提示与新建、编辑的提交检查一致，不回显或发送误填的认证内容", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail("校验失败时不应联网"))
  for (const field of ["name", "description"]) {
    for (const text of ["Authorization: test-only", "Bearer test-only", "API Key = test-only", "token=test-only"]) {
      const message = connectorPublicFieldIssue(field, text)
      assert.match(message, field === "name" ? /^名称/ : /^描述/)
      assert.doesNotMatch(message, /test-only/)
      const data = definition({ [field]: text })
      const sameIssue = (e) => e instanceof ConnectorFieldError && e.field === field && e.message === message
      await assert.rejects(client.create(data, "http_header", signal, firstCredential), sameIssue)
      await assert.rejects(client.update({ id: "new1", etag: '"12"' }, data, "none", signal), sameIssue)
    }
    assert.equal(connectorPublicFieldIssue(field, "使用 API Key 认证，查询团队日程"), undefined)
    assert.equal(connectorPublicFieldIssue(field, ""), undefined)
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test("名称按字节校验，阻止公开字段含凭证及无效地址，错误不回显原值", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error()
  })
  for (const [field, value] of [
    ["name", "　"],
    ["name", "字".repeat(67)],
    ["description", "Authorization: test-only"],
    ["url", "file:///tmp"],
    ["url", "https://mcp.example.com/mcp?api_key=test-only"],
    ["authorization_url", "http://mcp.example.com/authorize"],
  ]) {
    await assert.rejects(
      client.create(definition({ [field]: value }), "oauth", signal),
      (e) => e instanceof ConnectorFieldError && e.field === field && !e.message.includes("test-only")
    )
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test("创建回执缺失或写入中断时禁止重放；重名定位名称字段", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 201 }))
  await assert.rejects(client.create(definition(), "none", signal), ConnectorRefreshRequired)
  fetch.mock.mockImplementation(async () => {
    throw new Error()
  })
  await assert.rejects(client.create(definition(), "none", signal), ConnectorRefreshRequired)
  fetch.mock.mockImplementation(async () => Response.json({ error: { code: "name_conflict" } }, { status: 409 }))
  await assert.rejects(
    client.create(definition(), "none", signal),
    (e) => e instanceof ConnectorFieldError && e.field === "name"
  )
  assert.equal(fetch.mock.callCount(), 3)
})

test("收齐分页后排除内置知识库与重复项，不自动发现或测试工具", async (t) => {
  const calls = []
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push(url)
    assert.equal(init.credentials, "omit")
    assert.equal(init.redirect, "error")
    assert.equal(init.headers.get("Authorization"), "Bearer unit")
    assert.equal(init.cache, "no-store")
    assert.equal(init.signal, signal)
    const connectors =
      calls.length === 1
        ? [
            ...Array.from({ length: 99 }, (_, i) => ({ ...service, id: "s" + i })),
            { id: "c7b5d0e2-4a1f-4f3e-9b2a-0d6e8c5f1a73", name: "知识库" },
          ]
        : [service, { ...service, id: "end" }]
    return Response.json({ connectors, total_count: 102 })
  })
  const result = await client.catalog(signal)
  assert.equal(result.length, 100)
  assert.equal(result.at(-1).id, "end")
  assert.deepEqual(calls, ["/api/v1/connectors?page_size=100&page=1", "/api/v1/connectors?page_size=100&page=2"])
})

test("OAuth 首次授权与重新授权使用不同目标，回执与工具状态独立", async (t) => {
  const calls = []
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([url, init.method, init.headers.get("If-Match"), init.body])
    return Response.json({
      id: "request",
      authorization_url: "https://example.test/authorize",
      expires_at: "2030-01-01T00:00:00Z",
      status: "succeeded",
    })
  })
  await client.authorize(service, signal, account.name)
  await client.authorize(service, signal, account.name, account)
  assert.deepEqual(await client.status("request", signal), { status: "succeeded" })
  assert.deepEqual(calls, [
    ["/api/v1/connectors/s1/oauth/authorizations", "POST", null, JSON.stringify({ name: account.name })],
    ["/api/v1/connectors/s1/credentials/a1/oauth/authorizations", "POST", '"8"', undefined],
    ["/api/v1/connector-authorizations/request", "GET", null, undefined],
  ])
})

test("拒绝未知协议和不匹配的授权结果，失去工作台授权后不再发请求", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      id: "x",
      status: "succeeded",
      expires_at: "2030-01-01T00:00:00Z",
      authorization_url: "data:text/plain,not-an-auth-page",
    })
  )
  await assert.rejects(client.authorize(service, signal, "主账号"), /安全的授权地址/)
  await assert.rejects(client.status("y", signal), /授权进度/)
  await assert.rejects(connectorClient(() => undefined).catalog(signal), WorkspaceAuthError)
  await assert.rejects(client.inspect({ ...service, id: ".." }, signal), /标识无效/)
  await assert.rejects(client.check(service, AbortSignal.abort()), { name: "AbortError" })
  assert.equal(fetch.mock.callCount(), 2)
})

test("工具搜索跨名称和说明匹配多个词，不改变费用或原始顺序", () => {
  const tools = [
    { id: "1", name: "Calendar_List", description: "查看日程", credits_per_call: 2 },
    { id: "2", name: "calendar_search", credits_per_call: 0 },
  ]
  assert.deepEqual(filterConnectorTools(tools, " 日程   ＣＡＬ "), [tools[0]])
  assert.deepEqual(filterConnectorTools(tools, "calendar"), tools)
  assert.deepEqual(filterConnectorTools(tools, "日程 search"), [])
  assert.deepEqual(filterConnectorTools(tools, "   "), tools)
  assert.deepEqual(filterConnectorTools([], "calendar"), [])
})

test("连接检查区分零项工具和未知数量，不自动读取工具或采用其他账号的结果", async (t) => {
  let result
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json(result))
  for (const count of [0, 3, undefined, -1, 1.5, "3"]) {
    result = { connection_status: "connected", credential_id: account.id, tool_count: count }
    const checked = await client.check(service, signal, account)
    assert.equal(checked.toolCount, count === 0 || count === 3 ? count : undefined)
  }
  result = { connection_status: "connected", credential_id: "a2", tool_count: 7 }
  await assert.rejects(client.check(service, signal, account), /未能确认连接状态/)
  result = { connection_status: "error", tool_count: 7 }
  await assert.rejects(client.check(service, signal, account), /未能确认连接状态/)
  assert.equal(fetch.mock.callCount(), 8)
  assert.ok(fetch.mock.calls.every(({ arguments: [url] }) => url === "/api/v1/connectors/s1/credentials/a1/test"))
})

test("目录测试只检查指定服务一次，统一授权不把上游数量显示成成员可用数量", async (t) => {
  const team = { ...service, authorization_mode: "centralized", credentials: [] }
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ connection_status: "connected", tool_count: 3 })
  )
  const result = await client.check(team, signal)
  assert.equal(fetch.mock.callCount(), 1)
  const [url, init] = fetch.mock.calls[0].arguments
  assert.equal(url, "/api/v1/connectors/s1/test")
  assert.equal(init.method, "POST")
  assert.equal(connectorTestSummary(team, result.toolCount), "连接成功")
  assert.match(connectorTestSummary(team, 0), /没有可用工具/)
  const publicService = { ...team, authorization_mode: "none" }
  assert.equal(connectorTestSummary(publicService, 3), "连接成功，发现 3 个工具")
  assert.equal(connectorTestSummary(publicService, 0), "连接成功，发现 0 个工具")
  assert.equal(connectorTestSummary(publicService), "连接成功")
})

test("详情按所选账号读取已同步工具，不发现上游、不写绑定、不保留其他资源或工具参数", async (t) => {
  const other = { ...account, id: "a2" }
  const many = { ...service, credentials: [account, other] }
  const tool = { id: "t1", name: "calendar_list", description: "查看日程", credits_per_call: 2 }
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      available: true,
      connectors: [
        {
          id: service.id,
          authorization_mode: "independent",
          authorization_status: "authorized",
          credential_id: other.id,
          tools: [{ ...tool, enabled: true, input_schema: { type: "object" } }],
        },
      ],
      rules: [{ id: "unrelated" }],
    })
  )
  assert.deepEqual(await client.toolSnapshot(many, signal, other), [tool])
  assert.equal(fetch.mock.callCount(), 1)
  const [url, init] = fetch.mock.calls[0].arguments
  assert.equal(url, "/api/v1/resources/resolve")
  assert.equal(init.method, "POST")
  assert.deepEqual(JSON.parse(init.body), { connector_ids: ["s1"], connector_bindings: { s1: "a2" } })
  assert.equal(init.signal, signal)
  assert.equal(init.credentials, "omit")
  assert.equal(init.cache, "no-store")
  assert.equal(init.headers.get("Authorization"), "Bearer unit")
})

test("无需认证和统一授权只解析所选连接器，空快照不自动调用实时接口", async (t) => {
  const calls = []
  for (const mode of ["none", "centralized"]) {
    const item = {
      id: mode,
      authorization_mode: mode,
      authorization_status: mode === "none" ? "not_required" : "authorized",
    }
    const fetch = t.mock.method(globalThis, "fetch", async (url, init) => {
      calls.push([url, JSON.parse(init.body)])
      return Response.json({ available: true, connectors: [{ ...item, tools: [] }] })
    })
    assert.deepEqual(await client.toolSnapshot(item, signal), [])
    fetch.mock.restore()
  }
  assert.deepEqual(calls, [
    ["/api/v1/resources/resolve", { connector_ids: ["none"] }],
    ["/api/v1/resources/resolve", { connector_ids: ["centralized"] }],
  ])
})

test("未选、过期或已变更凭证不发起解析；拒绝错账号、无权限、异常单价和不完整的清单", async (t) => {
  const resolved = {
    id: service.id,
    authorization_mode: "independent",
    authorization_status: "authorized",
    credential_id: account.id,
    tools: [],
  }
  let response
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json(response))
  for (const invalid of [undefined, { ...account, id: "a2" }, { ...account, revision: 1 }]) {
    await assert.rejects(client.toolSnapshot(service, signal, invalid), ConnectorRefreshRequired)
  }
  const expired = { ...account, authorization_status: "expired" }
  await assert.rejects(
    client.toolSnapshot({ ...service, credentials: [expired] }, signal, expired),
    ConnectorRefreshRequired
  )
  assert.equal(fetch.mock.callCount(), 0)
  for (const change of [
    { id: "s2" },
    { credential_id: "a2" },
    { authorization_mode: "centralized" },
    { authorization_status: "authorization_required" },
  ]) {
    response = { available: true, connectors: [{ ...resolved, ...change }] }
    await assert.rejects(client.toolSnapshot(service, signal, account), ConnectorRefreshRequired)
  }
  response = {
    available: false,
    connectors: [],
    issues: [{ code: "authorization_required", connector_id: service.id }],
  }
  await assert.rejects(client.toolSnapshot(service, signal, account), ConnectorRefreshRequired)
  for (const tools of [
    null,
    [{ id: "t1", name: "search", credits_per_call: -1 }],
    [{ id: "t1", name: "search", enabled: false, credits_per_call: 0 }],
  ]) {
    response = { available: true, connectors: [{ ...resolved, tools }] }
    await assert.rejects(client.toolSnapshot(service, signal, account), /工具/)
  }
})

test("读取工具快照失败按只读请求恢复，授权失效与主动取消独立处理，不自动重试", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError()
  })
  const read = (s = signal) => client.toolSnapshot(service, s, account)
  await assert.rejects(read(), /无法连接服务器/)
  fetch.mock.mockImplementation(async () => new Response(null, { status: 503 }))
  await assert.rejects(read(), /服务暂不可用/)
  fetch.mock.mockImplementation(async () => new Response(null, { status: 401 }))
  await assert.rejects(read(), WorkspaceAuthError)
  const controller = new AbortController()
  fetch.mock.mockImplementation(async () => {
    controller.abort()
    return Response.json({})
  })
  await assert.rejects(read(controller.signal), { name: "AbortError" })
  assert.equal(fetch.mock.callCount(), 4)
  assert.ok(fetch.mock.calls.every(({ arguments: [url] }) => url === "/api/v1/resources/resolve"))
})

test("个人账号的连接检查与工具读取使用选定凭证，空列表不视作失败", async (t) => {
  const calls = []
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([url, init.method])
    return Response.json({ connection_status: "connected", items: [] })
  })
  await client.check(service, signal, account)
  assert.deepEqual(await client.inspect(service, signal, account), [])
  await client.inspect({ id: "public", authorization_mode: "none" }, signal)
  assert.deepEqual(calls, [
    ["/api/v1/connectors/s1/credentials/a1/test", "POST"],
    ["/api/v1/connectors/s1/credentials/a1/tools", "GET"],
    ["/api/v1/connectors/public/tools", "GET"],
  ])
})

test("认证字段校验定位到具体行和输入框，不回显字段值", () => {
  const first = ["Authorization", "example"]
  assert.equal(credentialFieldIssue([first, ["X-API-Key", "example"]]), undefined)
  for (const [key, message] of [
    [" ", "填写字段名"],
    ["x bad", "字段名格式不正确"],
    ["Host", "这是服务保留字段"],
    ["Proxy-Authorization", "这是服务保留字段"],
    ["Proxy-Authenticate", "这是服务保留字段"],
    ["MCP-Version", "这是服务保留字段"],
    [" authorization ", "字段名重复"],
  ]) {
    assert.deepEqual(credentialFieldIssue([first, [key, "example"]]), { index: 1, field: "key", message })
  }
  assert.deepEqual(credentialFieldIssue([["X-API-Key", "  "]]), { index: 0, field: "value", message: "填写字段值" })
})

test("请求头列表可清空再添加，空列表或超过 30 行不得提交", () => {
  assert.deepEqual(credentialFieldIssue([]), { index: -1, field: "add", message: "请至少添加一个请求头" })
  const rows = Array.from({ length: 30 }, (_, i) => ["X-Test-" + i, "example"])
  assert.equal(credentialFieldIssue(rows), undefined)
  const extra = credentialFieldIssue([...rows, ["X-Extra", "example"]])
  assert.equal(extra.index, 30)
  assert.equal(extra.field, "key")
})

test("请求头值按 UTF-8 字节校验，控制字符错误不泄露输入内容", () => {
  const limit = "测".repeat(5461) + "x"
  assert.equal(credentialFieldIssue([["K".repeat(256), limit]]), undefined)
  assert.equal(credentialFieldIssue([["K".repeat(257), "example"]]).field, "key")
  assert.equal(credentialFieldIssue([["X-Test", "a\tb"]]), undefined)
  for (const invalid of ["\r", "\n", "\u0000", "\u007f", limit]) {
    const issue = credentialFieldIssue([["X-Test", "example" + invalid]])
    assert.equal(issue.field, "value")
    assert.doesNotMatch(issue.message, /example/)
  }
})

test("同名账号新增后按保存或授权回执定位，等待中的请求不能切换账号", async (t) => {
  const added = { ...account, id: "a2" }
  const accounts = [account, added]
  const replies = [
    { id: added.id },
    { id: "request", status: "pending", credential_id: account.id },
    { id: "request", status: "succeeded", credential_id: added.id },
  ]
  t.mock.method(globalThis, "fetch", async () => Response.json(replies.shift()))
  const savedId = await client.save(service, signal, added.name, undefined, { "X-Test": "example" })
  assert.equal(selectedAccount(accounts, savedId), added)
  assert.deepEqual(await client.status("request", signal), { status: "pending" })
  const receipt = await client.status("request", signal)
  assert.equal(selectedAccount(accounts, receipt.accountId), added)
  assert.equal(selectedAccount([account], receipt.accountId), undefined)
})

test("添加、编辑和撤销只操作目标凭证，改名不覆盖认证，替换请求头和名称一次保存", async (t) => {
  const calls = []
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([url, init.method, init.headers.get("If-Match"), init.body && JSON.parse(init.body)])
    return new Response(null, { status: 204 })
  })
  const headers = { "X-Test": "test-value" }
  assert.equal(await client.save(service, signal, "备注", undefined, headers), undefined)
  assert.equal(await client.save(service, signal, "新名称", account), account.id)
  const other = { ...account, id: "a2", revision: 12 }
  assert.equal(await client.save(service, signal, "另一份", other, headers), other.id)
  await client.disconnect(service, signal, account)
  assert.deepEqual(calls, [
    ["/api/v1/connectors/s1/credentials", "POST", null, { name: "备注", http_headers: headers }],
    ["/api/v1/connectors/s1/credentials/a1", "PATCH", '"8"', { name: "新名称" }],
    ["/api/v1/connectors/s1/credentials/a2", "PATCH", '"12"', { name: "另一份", http_headers: headers }],
    ["/api/v1/connectors/s1/credentials/a1", "DELETE", '"8"', undefined],
  ])
})

test("版本冲突、服务端故障和网络中断均不自动重放写操作", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("offline")
  })
  for (const status of [409, 412, 428, 502])
    fetch.mock.mockImplementationOnce(async () => new Response(null, { status }))
  for (let i = 0; i < 5; i++)
    await assert.rejects(client.disconnect(service, signal, account), ConnectorRefreshRequired)
  assert.equal(fetch.mock.callCount(), 5)
})

test("上游 502、访问受限和工作台登录失效分别提示", async (t) => {
  let code = "mcp_upstream_unavailable"
  let status = 502
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: { code } }, { status }))
  await assert.rejects(client.check(service, signal, account), /服务暂不可用/)
  code = "mcp_upstream_forbidden"
  await assert.rejects(client.check(service, signal, account), /没有访问/)
  code = "oauth_credentials_expired"
  await assert.rejects(client.inspect(service, signal, account), ConnectorRefreshRequired)
  code = "authorization_required"
  status = 403
  await assert.rejects(client.inspect(service, signal, account), /授权已失效/)
  status = 401
  await assert.rejects(client.inspect(service, signal, account), WorkspaceAuthError)
})

test("切换账号后丢弃上一账号的迟到响应", async (t) => {
  let token = "before"
  t.mock.method(globalThis, "fetch", async () => {
    token = "after"
    return Response.json({ connectors: [service], total_count: 1 })
  })
  await assert.rejects(connectorClient(() => token).catalog(signal), WorkspaceAuthError)
})

test("授权状态查询可处理等待、处理中、拒绝和过期，查询不重新发起授权", async (t) => {
  let status = "pending"
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.method, "GET")
    assert.equal(url, "/api/v1/connector-authorizations/p1")
    return Response.json({ id: "p1", status })
  })
  for (status of ["pending", "processing", "failed", "expired"])
    assert.deepEqual(await client.status("p1", signal), { status })
  status = "other"
  await assert.rejects(client.status("p1", signal), /无法确认/)
})

test("未确认的授权按用户和服务隔离，工作台过期后可凭原编号继续查", async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage")
  const saved = new Map()
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key) => saved.get(key),
      setItem: (key, id) => saved.set(key, id),
      removeItem: (key) => saved.delete(key),
    },
  })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "sessionStorage", previous)
    else delete globalThis.sessionStorage
  })
  const record = authorizationRecord("u1", service.id)
  record.write("p1")
  assert.deepEqual([...saved.values()], ["p1"])
  assert.equal(authorizationRecord("u2", service.id).read(), undefined)
  assert.equal(authorizationRecord("u1", "another").read(), undefined)
  await assert.rejects(connectorClient(() => undefined).status(record.read(), signal), WorkspaceAuthError)
  const calls = []
  t.mock.method(globalThis, "fetch", async (url, { method }) => {
    calls.push([method, url])
    return Response.json({ id: "p1", status: "succeeded" })
  })
  assert.deepEqual(await client.status(authorizationRecord("u1", service.id).read(), signal), {
    status: "succeeded",
  })
  assert.deepEqual(calls, [["GET", "/api/v1/connector-authorizations/p1"]])
  record.write(undefined)
  assert.equal(record.read(), undefined)
})

test("未确认请求进入需处理，不替代有效授权或把新账号标成可用", () => {
  const oauth = { ...service, authorization_method: "oauth" }
  const row = presentation(oauth, "u1", "p1")
  assert.equal(row.attention, true)
  assert.equal(row.authorized, true)
  assert.equal(row.label, "授权结果待确认")
  assert.equal(presentation({ ...oauth, credentials: [] }, "u1", "p1").authorized, false)
  assert.equal(presentation({ ...oauth, has_effective_content: false }, "u1", "p1").pending, false)
  assert.equal(presentation({ ...oauth, authorization_method: "http_header" }, "u1", "p1").pending, false)
  assert.equal(presentation(oauth, "u1").attention, false)
})

test("进度超时只终止当次查询，用户可继续检查原请求；关闭时取消查询", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const calls = []
  t.mock.method(globalThis, "fetch", (url, init) => {
    calls.push([init.method, url])
    if (calls.length === 2) return Response.json({ id: "p1", status: "processing" })
    return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)))
  })
  const controller = new AbortController()
  const check = () => client.status("p1", controller.signal)
  const first = check()
  t.mock.timers.tick(15000)
  await assert.rejects(first, { name: "AbortError" })
  assert.equal(controller.signal.aborted, false)
  assert.deepEqual(await check(), { status: "processing" })
  const last = check()
  controller.abort()
  await assert.rejects(last, { name: "AbortError" })
  assert.deepEqual(calls, Array(3).fill(["GET", "/api/v1/connector-authorizations/p1"]))
})
