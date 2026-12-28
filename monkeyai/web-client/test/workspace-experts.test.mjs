import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import {
  expertClient,
  emptyExpert,
  expertInput,
  groupExperts,
  category,
  RefreshRequired,
  WorkspaceAuthError,
} from "../src/lib/workspace-experts.ts"
import { parseExpertPackage, prepareImport, importExpert, bindings } from "../src/lib/expert-package.ts"
import { archive, checksum } from "../src/lib/manual-skill-package.ts"
const id = "a10fbe67-e5a1-4eaa-98aa-f3f83e7afe33",
  owner = "97b46ae8-543a-43fd-b91b-8f7e83d9734e",
  recipient = "e56b344e-bce4-4b64-9270-9658a3ac6a7e"
const mine = { id, name: "规划师", ownership_type: "user", user: { id: owner, name: "余工" } }
const form = { ...emptyExpert(), name: "规划师", prompt: "给出计划" }
const signal = new AbortController().signal
const client = expertClient(() => "test", owner)
function api(t, ...replies) {
  const calls = []
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const call = {
      url,
      method: options.method,
      headers: options.headers,
      body: typeof options.body === "string" ? JSON.parse(options.body) : options.body,
      credentials: options.credentials,
    }
    calls.push(call)
    const res = replies.shift()
    if (!res) throw new Error("意外请求")
    return res instanceof Response ? res : Response.json(res)
  })
  return calls
}
const detail = (extra = {}, etag = '"7"') =>
  Response.json({ ...mine, ...form, revision: 7, ...extra }, { headers: { ETag: etag } })
const policy = {
  value: {
    expert: { write: "allow", share: "approval" },
    connector: { share: "deny" },
    rule: { write: "allow" },
    skill: { write: "allow" },
  },
}
test("按归属区分来源、搜索中文和标签；隐藏身份时不可通过创建者搜索", () => {
  const team = {
      ...mine,
      ownership_type: "system",
      id: "t",
      name_i18n: { "zh-CN": "设计师" },
      tags: [{ id: "art", name: "美术" }],
    },
    shared = { ...mine, id: "s", user: { id: recipient } }
  const rows = [mine, team, shared]
  assert.deepEqual(groupExperts(rows, owner, "", [], false), { team: [team], mine: [mine], shared: [shared] })
  assert.equal(groupExperts(rows, owner, "设计 美术", [], false).team.length, 1)
  assert.equal(groupExperts(rows, owner, "余工", [], true).mine.length, 0)
  assert.equal(groupExperts(rows, owner, "", ["untagged"], false).team.length, 0)
  assert.equal(category({ ...mine, user: null }, owner), "shared")
})
test("分页读取账号目录，关联清单排除待审新稿和内置知识库连接器", async (t) => {
  const calls = api(
    t,
    { experts: Array.from({ length: 100 }, (_, i) => ({ ...mine, id: String(i) })), total_count: 101 },
    { experts: [mine], total_count: 101 },
    { knowledge_bases: [mine], total_count: 1 },
    {
      connectors: [
        mine,
        { ...mine, id: "draft", has_effective_content: false },
        { ...mine, id: "c7b5d0e2-4a1f-4f3e-9b2a-0d6e8c5f1a73" },
      ],
      total_count: 3,
    }
  )
  assert.equal((await client.catalog("experts", signal)).length, 101)
  assert.equal(calls[1].url, "/api/v1/experts?page_size=100&page=2")
  assert.deepEqual(await client.catalog("kb", signal), [mine])
  assert.deepEqual(await client.catalog("connectors", signal), [mine])
  assert.ok(calls.every((r) => r.credentials === "omit" && r.headers.get("Authorization") === "Bearer test"))
})
test("详情只读 manifest，不请求第三方工具，不接受其他专家回执", async (t) => {
  const dto = {
    expert_id: id,
    name: mine.name,
    prompt: form.prompt,
    skills: [mine],
    rules: [],
    connectors: [],
    issues: [{ code: "knowledge_access_missing" }],
  }
  const calls = api(t, dto, { ...dto, expert_id: "other" })
  const data = await client.manifest(id, signal)
  assert.deepEqual(data.issues, ["部分知识库无访问权限"])
  assert.equal(data.skills.length, 1)
  await assert.rejects(client.manifest(id, signal))
  assert.ok(calls.every((c) => c.url === "/api/v1/experts/" + id + "/manifest" && c.method === "GET"))
})
test("编辑只更新变化字段，显式清空依赖和头像，保留连接器工具限制与版本", async (t) => {
  const item = {
    skill_ids: ["s"],
    connectors: [{ connector_id: "c", required: false, tool_denylist: ["write"], secret: "不应回写" }],
  }
  const calls = api(t, detail(item), detail(item), mine)
  const before = await client.edit(id, signal)
  assert.deepEqual(before.form.connectors, [
    { connector_id: "c", required: false, tool_denylist: ["write"], tool_allowlist: [] },
  ])
  await client.save({ ...before.form, skill_ids: [], avatar: null }, signal, before)
  assert.deepEqual(calls.at(-1).body, { name: mine.name, skill_ids: [], avatar: null })
  assert.equal(calls.at(-1).headers.get("If-Match"), '"7"')
  assert.equal(calls.at(-1).method, "PUT")
  assert.throws(() => expertInput({ ...form, skill_ids: ["a", "a"] }))
  assert.throws(() => expertInput({ ...form, knowledge_base_ids: Array(51).fill("a") }))
})
test("个人专家详情被代理弱化 ETag 时，打开和保存前复核使用同一发布版本", async (t) => {
  const weak = () => detail({}, 'W/"7"')
  const calls = api(t, weak(), detail(), mine, detail(), weak(), new Response(null, { status: 412 }))
  const before = await client.edit(id, signal)
  assert.equal(before.etag, '"7"')
  assert.equal(before.form.prompt, form.prompt)
  await client.save({ ...before.form, prompt: "新设定" }, signal, before)
  assert.deepEqual(calls[2].body, { name: mine.name, prompt: "新设定" })
  const next = await client.edit(id, signal)
  await assert.rejects(client.save({ ...next.form, prompt: "再次修改" }, signal, next), RefreshRequired)
  assert.deepEqual(calls.map((c) => c.method), ["GET", "GET", "PUT", "GET", "GET", "PUT"])
  assert.equal(calls[2].headers.get("If-Match"), '"7"')
  assert.equal(calls[5].headers.get("If-Match"), '"7"')
})
test("专家弱版本须与正文及本人身份相符，保存前发布版本变化时不写入", async (t) => {
  const invalid = [
    detail({ revision: undefined }, 'W/"7"'),
    detail({ revision: "7" }, 'W/"7"'),
    detail({ revision: 8 }, 'W/"7"'),
    detail({ revision: 0 }, 'W/"0"'),
    detail({ revision: 9007199254740992 }, 'W/"9007199254740992"'),
    detail({}, 'W/"07"'),
    detail({ user: { id: recipient } }, 'W/"7"'),
    detail({ id: recipient }, 'W/"7"'),
  ]
  const calls = api(t, ...invalid, detail(), detail({ revision: 8 }, 'W/"8"'))
  for (const _ of invalid) await assert.rejects(client.edit(id, signal), RefreshRequired)
  const before = await client.edit(id, signal)
  await assert.rejects(client.save(form, signal, before), /专家已更新/)
  assert.ok(calls.every((c) => c.method === "GET"))
})
test("第一版审核稿可修改不可删除；更新稿在提交前发生变化时停止", async (t) => {
  const draft = {
    id,
    ownership_type: "user",
    has_effective_content: false,
    review_status: "rejected",
    approval_id: "a",
    draft: form,
  }
  const calls = api(t, draft, { ...draft, draft: { ...form, name: "新名称" } })
  const before = await client.edit(id, signal)
  assert.equal(before.form.name, form.name)
  await assert.rejects(client.remove(before, signal), RefreshRequired)
  await assert.rejects(client.save(form, signal, before), RefreshRequired)
  assert.ok(calls.every((c) => c.method === "GET"))
})
test("删除验证个人所有权和已发布版本；错误身份、版本、跨账号均停止", async (t) => {
  let token = "a"
  const isolated = expertClient(() => token, owner)
  const calls = api(
    t,
    detail({ user: { id: recipient } }),
    detail({ revision: 4 }),
    detail(),
    new Response(null, { status: 204 }),
    detail()
  )
  await assert.rejects(client.edit(id, signal))
  await assert.rejects(client.edit(id, signal))
  const before = await client.edit(id, signal)
  await client.remove(before, signal)
  assert.equal(calls[3].method, "DELETE")
  assert.equal(calls[3].headers.get("If-Match"), '"7"')
  const stale = isolated.edit(id, signal)
  token = "b"
  await assert.rejects(stale, WorkspaceAuthError)
})
test("保存审核回执和未知结果独立判断，失败不重放", async (t) => {
  const calls = api(
    t,
    Response.json({ id, approval_id: "ticket", review_status: "pending" }, { status: 202 }),
    new Response("", { status: 502 })
  )
  assert.deepEqual(await client.save(form, signal), { pending: true, id, approval: "ticket" })
  await assert.rejects(client.save(form, signal), RefreshRequired)
  assert.equal(calls.length, 2)
})
test("共享策略、历史、逐项回执绑定专家，不混入同编号连接器；禁止新增时仍能撤销", async (t) => {
  const target = { type: "user", id: recipient, name: "同事" },
    row = { subject_type: "user", subject_id: recipient, resource_id: id }
  const calls = api(
    t,
    policy,
    {
      grants: [],
      pending_shares: [],
      requests: [
        {
          id: owner,
          status: "approved",
          action: "share",
          summary: {
            items: [
              { ...row, type: "connector", id },
              { ...row, type: "expert", id },
            ],
          },
        },
      ],
    },
    {
      results: [
        { ...row, resource_type: "connector", status: "effective" },
        { ...row, resource_type: "expert", status: "pending", approval_id: owner },
      ],
    },
    new Response(null, { status: 204 })
  )
  assert.equal((await client.policies(signal)).share, "approval")
  const snap = await client.shares(mine, owner, signal)
  assert.equal(snap.history[0].targets.length, 1)
  assert.match(calls[1].url, /resource_type=expert/)
  const receipt = await client.changeShares(snap, owner, [target], false, "approval", signal)
  assert.equal(receipt[0].state, "pending")
  assert.deepEqual(calls[2].body.resources, [{ type: "expert", id }])
  assert.equal(calls[2].headers.get("Prefer"), "return=representation")
  await assert.rejects(client.changeShares({ ...snap, kind: "connector" }, owner, [target], false, "allow", signal))
  await assert.rejects(client.changeShares(snap, owner, [target], false, "deny", signal))
  await client.changeShares({ ...snap, shares: [target] }, owner, [target], true, "deny", signal)
  assert.equal(calls[3].method, "DELETE")
})
const meta = {
  slug: "planner",
  name: "规划师",
  prompt_path: "prompt.md",
  depends_on: { skills: ["checks"], rules: ["tone"], knowledge_bases: ["资料"], connectors: ["日历"] },
}
function zip(overrides = {}) {
  return archive(
    "planner",
    Object.entries({
      "expert.json": JSON.stringify(meta),
      "prompt.md": "给出计划",
      "skills/checks/SKILL.md": "---\nname: checks\ndescription: 验证\n---\n检查",
      "rules/tone.md": "简洁",
      ...overrides,
    }).map(([path, text]) => ({ path, file: new Blob([text]), crc: checksum(new TextEncoder().encode(text)) }))
  )
}
test("普通 HTTP 导入含技能的专家包，技能 ZIP 摘要与原生 SHA-256 一致", async (t) => {
  const file = zip()
  const [native] = (await parseExpertPackage(file, signal)).steps
  t.mock.getter(globalThis, "crypto", () => ({}))
  const [skill] = (await parseExpertPackage(file, signal)).steps
  assert.equal(skill.kind, "skill")
  assert.equal(skill.hash, native.hash)
  assert.equal(skill.hash, createHash("sha256").update(new Uint8Array(await skill.file.arrayBuffer())).digest("hex"))
})
test("预检 ZIP 无网络写入，拒绝重复键、越界路径和未声明依赖，不自动匹配同名服务", async (t) => {
  const calls = api(t)
  const pkg = await parseExpertPackage(zip(), signal)
  assert.equal(pkg.prompt, form.prompt)
  assert.equal(pkg.steps.length, 2)
  assert.equal(pkg.steps[0].count, 1)
  for (const patch of [
    { "../x": "x" },
    { "expert.json": '{"name":"a","name":"b"}' },
    { "rules/extra.md": "x" },
    { "prompt.md": " " },
    { "skills/checks/SKILL.md": "oops" },
  ])
    await assert.rejects(parseExpertPackage(zip(patch), signal))
  assert.throws(() => bindings(pkg, [], [], { kb: [], connectors: [] }))
  assert.equal(calls.length, 0)
})
const dependencies = [
  { skills: [], total_count: 0 },
  { rules: [], total_count: 0 },
  { knowledge_bases: [{ ...mine, id: "k" }], total_count: 1 },
  { connectors: [{ ...mine, id: "c" }], total_count: 1 },
  { version: 1, available: true },
  { experts: [], total_count: 0 },
]
test("同名个人专家（含待审）在任何依赖写入前停止；不覆盖已有配置", async t => {
  const pkg = await parseExpertPackage(zip(), signal)
  const calls = api(t, policy, ...dependencies.slice(0, -1), {
    experts: [{ ...mine, review_status: "pending", has_effective_content: false }], total_count: 1,
  })
  const result = await importExpert(client, pkg, ["k"], ["c"], signal, () => {})
  assert.match(result.failure, /同名专家/)
  assert.ok(calls.every(call => call.method === "GET"))
  assert.match(calls.at(-1).url, /experts.*owner=mine/)
})
test("技能预检按 YAML 解析多行简介，拒绝重复键、非字符串字段和未闭合元信息", async () => {
  const skill = header => parseExpertPackage(zip({ "skills/checks/SKILL.md": "---\r\n" + header }), signal)
  const pkg = await skill('name: "checks"\r\ndescription: >-\r\n  检查\r\n  文档\r\n---\r\n任务')
  assert.equal(pkg.steps[0].description, "检查 文档")
  for (const header of ["name: checks\nname: other\ndescription: 测试\n---\n", "name: checks\ndescription: false\n---\n", "name: checks\ndescription: 示例\n---"])
    await assert.rejects(skill(header), /SKILL.md/)
})
test("确认时发现选库权限被撤下、依赖被禁用或待审时，不绑定、不提交", async t => {
  const pkg = await parseExpertPackage(zip(), signal)
  const calls = api(t, policy, ...dependencies.map(d => d.knowledge_bases ? {
    knowledge_bases: [{ ...mine, id: "k", permissions: { can_read: false } }], total_count: 1,
  } : d))
  const result = await importExpert(client, pkg, ["k"], ["c"], signal, () => {})
  assert.equal(result.created, false)
  assert.ok(calls.every(call => call.method === "GET"))
})
test("确认导入按顺序提交技能包、规则和专家，只绑定明确选择的知识库和连接器", async (t) => {
  const pkg = await parseExpertPackage(zip(), signal)
  const calls = api(
    t,
    policy,
    ...dependencies,
    Response.json({ id: "s", name: "checks" }, { status: 201 }),
    Response.json({ id: "r", name: "tone" }, { status: 201 }),
    Response.json(mine, { status: 201 })
  )
  const result = await importExpert(client, pkg, ["k"], ["c"], signal, () => {})
  assert.equal(result.created, true, result.failure)
  const writes = calls.filter((c) => c.method === "POST")
  assert.deepEqual(
    writes.map((c) => c.url),
    ["/api/v1/skills", "/api/v1/rules", "/api/v1/experts"]
  )
  assert.ok(writes[0].body.get("package") instanceof File)
  assert.deepEqual(writes[2].body.skill_ids, ["s"])
  assert.deepEqual(writes[2].body.rule_ids, ["r"])
  assert.deepEqual(writes[2].body.knowledge_base_ids, ["k"])
  assert.equal(writes[2].body.connectors[0].connector_id, "c")
})
test("已有依赖须个人所有且内容匹配；待审或未知回执不续写", async (t) => {
  const pkg = await parseExpertPackage(zip(), signal)
  const existing = { ...mine, id: "s", name: "checks", package_sha256: pkg.steps[0].hash }
  const calls = api(
    t,
    policy,
    { skills: [existing], total_count: 1 },
    ...dependencies.slice(1),
    Response.json({ approval_id: "ticket" }, { status: 202 }),
    policy,
    ...dependencies,
    new Response("", { status: 502 }),
    policy,
    { skills: [{ ...existing, package_sha256: "other" }], total_count: 1 },
    ...dependencies.slice(1)
  )
  const run = () => importExpert(client, pkg, ["k"], ["c"], signal, () => {})
  const pending = await run()
  assert.equal(pending.approval, "ticket")
  assert.equal(pending.created, false)
  assert.match(pending.ready[0], /已复用/)
  const unknown = await run()
  assert.equal(unknown.created, false)
  assert.equal(unknown.canResume, false)
  await assert.rejects(prepareImport(client, pkg, signal), /同名/)
  assert.deepEqual(
    calls.filter((c) => c.method === "POST").map((c) => c.url),
    ["/api/v1/rules", "/api/v1/skills"]
  )
})
