import assert from "node:assert/strict"
import test from "node:test"
import { groupRules, ruleClient } from "../src/lib/workspace-rules.ts"
import { expertClient, RefreshRequired, WorkspaceAuthError } from "../src/lib/workspace-experts.ts"

const owner = "97b46ae8-543a-43fd-b91b-8f7e83d9734e",
  id = "a10fbe67-e5a1-4eaa-98aa-f3f83e7afe33",
  other = "e56b344e-bce4-4b64-9270-9658a3ac6a7e"
const signal = new AbortController().signal,
  client = ruleClient(() => "test", owner)
const form = { name: "报告", content: "先给结论。\n\n说明依据。\n" }
const mine = { ...form, id, user: { id: owner, name: "创建者甲" }, ownership_type: "user", required: false }
const detail = (extra = {}) => Response.json({ ...mine, revision: 3, ...extra }, { headers: { ETag: '"3"' } })
const first = {
  id,
  ownership_type: "user",
  approval_id: other,
  review_status: "pending",
  has_effective_content: false,
  draft: form,
}
function api(t, ...responses) {
  const calls = []
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({
      url,
      method: options.method,
      headers: options.headers,
      body: options.body && JSON.parse(options.body),
      credentials: options.credentials,
    })
    const res = responses.shift()
    if (!res) throw new Error("请求意外中断")
    return res instanceof Response ? res : Response.json(res)
  })
  return calls
}
test("规则来源、跨字段搜索、隐藏创建者和默认筛选独立，切换开关不改变本次排序", () => {
  const team = {
      ...mine,
      id: "team",
      name: "Style",
      ownership_type: "system",
      required: true,
      name_i18n: { "zh-CN": "行文规范" },
    },
    shared = { ...mine, id: "shared", user: { id: other } }
  const b = { ...mine, id: "second", name: "Z" },
    data = [team, mine, b, shared]
  const get = (query, hide, only = false) =>
    groupRules(data, owner, query, hide, only, new Set([id]), new Set([b.id]))
  assert.deepEqual(get("", false).rows, { team: [team], mine: [b, mine], shared: [shared] })
  assert.deepEqual(get("ＳＴＹＬＥ 规范 依据", false).counts, { team: 1, mine: 0, shared: 0 })
  assert.equal(get("创建者甲", true).rows.mine.length, 0)
  assert.equal(get("创建者甲", false).rows.mine.length, 2)
  assert.deepEqual(get("", false, true).rows, { team: [team], mine: [mine], shared: [] })
  assert.equal(get("", false, true).counts.mine, 2)
  assert.equal(get("报告", false, true).counts.mine, 1)
})
test("分页读取管理目录，首版稿只用于管理，不会进入可关联规则", async (t) => {
  const items = Array.from({ length: 100 }, (_, i) => ({ ...mine, id: "item-" + i })),
    draft = { ...mine, ...first, content: undefined, draft: undefined }
  const a = { rules: items, total_count: 101 },
    b = { rules: [draft], total_count: 101 }
  const calls = api(t, a, b, a, b, { rules: [mine, mine], total_count: 2 })
  const rows = await client.catalog(signal)
  assert.equal(rows.length, 101)
  assert.equal(rows[100].content, "")
  assert.equal(rows[100].has_effective_content, false)
  assert.equal(calls[1].url, "/api/v1/rules?page_size=100&page=2")
  assert.equal(calls[0].credentials, "omit")
  assert.equal(calls[0].headers.get("Authorization"), "Bearer test")
  assert.equal((await expertClient(() => "test", owner).catalog("rules", signal)).length, 100)
  await assert.rejects(client.catalog(signal), /目录已变化/)
})
test("个人创建只写名称与原始正文，校验必填值，区分同名冲突与审批回执", async (t) => {
  const calls = api(
    t,
    Response.json(mine, { status: 201 }),
    Response.json({ error: { code: "name_conflict" } }, { status: 409 }),
    Response.json({ id, resource_id: id, approval_id: other, review_status: "pending" }, { status: 202 })
  )
  for (const invalid of [{ name: " " }, { name: "x".repeat(201) }, { content: " \n" }, { content: " \u0085\t" }])
    await assert.rejects(client.save({ ...form, ...invalid }, signal))
  assert.deepEqual(await client.save({ ...form, name: " 报告 ", required: true, enabled: true }, signal), {
    id,
    pending: false,
  })
  assert.equal(calls[0].method, "POST")
  assert.deepEqual(calls[0].body, form)
  await assert.rejects(client.save(form, signal), (err) => err.field === "name")
  assert.deepEqual(await client.save(form, signal), { id, pending: true })
  assert.equal(calls.length, 3)
})
test("读取本人审核稿，更新正式版带 If-Match，首版稿只能更新不能删除", async (t) => {
  const newName = "新报告",
    draft = { review_status: "rejected", reason: "补充示例", approval_id: other, draft: { ...form, name: newName } }
  const calls = api(
    t,
    detail(draft),
    detail(draft),
    { ...mine, name: newName },
    first,
    first,
    Response.json(first, { status: 202 })
  )
  const before = await client.edit(id, signal)
  assert.equal(before.form.name, newName)
  assert.equal(before.publishedName, mine.name)
  assert.equal(before.reason, "补充示例")
  await client.save(before.form, signal, before)
  assert.equal(calls[2].method, "PUT")
  assert.equal(calls[2].headers.get("If-Match"), '"3"')
  const pending = await client.edit(id, signal)
  await assert.rejects(client.remove(pending, signal), RefreshRequired)
  assert.equal((await client.save(form, signal, pending)).pending, true)
  assert.equal(calls[5].headers.get("If-Match"), null)
})
test("拒绝跨账号、错误版本、错误资源和同版本变化的审核稿", async (t) => {
  const calls = api(
    t,
    detail({ user: { id: other } }),
    detail({ revision: 5 }),
    detail({ id: other }),
    detail(),
    detail({ ...first, has_effective_content: true, draft: { ...form, name: "其他人刚更新" } })
  )
  for (let i = 0; i < 3; i++) await assert.rejects(client.edit(id, signal), RefreshRequired)
  const before = await client.edit(id, signal)
  await assert.rejects(client.save(form, signal, before), RefreshRequired)
  await assert.rejects(client.remove({ ...before, owner: other }, signal), RefreshRequired)
  assert.ok(calls.every((c) => c.method === "GET"))
})
test("删除核验发布版本、提示专家引用冲突；未知保存和无授权不重发", async (t) => {
  const calls = api(
    t,
    detail(),
    detail(),
    Response.json({ error: { code: "reference_conflict" } }, { status: 409 }),
    detail(),
    new Response(null, { status: 204 }),
    Response.json({ ...mine, user: { id: other } }, { status: 201 })
  )
  const before = await client.edit(id, signal)
  await assert.rejects(client.remove(before, signal), /专家引用/)
  await client.remove(before, signal)
  assert.equal(calls[4].method, "DELETE")
  assert.equal(calls[4].headers.get("If-Match"), '"3"')
  await assert.rejects(client.save(form, signal), RefreshRequired)
  await assert.rejects(client.save(form, signal), RefreshRequired)
  await assert.rejects(ruleClient(() => undefined, owner).catalog(signal), WorkspaceAuthError)
  assert.equal(calls.length, 7)
})
test("规则读写与共享策略分离，逐项结果不混入同 ID 的专家，禁止新增时仍可撤销", async (t) => {
  const target = { type: "user", id: other, name: "同事" },
    row = { subject_type: "user", subject_id: other, resource_id: id }
  const calls = api(
    t,
    { value: { rule: { write: "deny", share: "approval" }, expert: { write: "allow" } } },
    { grants: [], pending_shares: [], requests: [] },
    {
      results: [
        { ...row, resource_type: "expert", status: "effective" },
        { ...row, resource_type: "rule", status: "pending", approval_id: owner },
      ],
    },
    new Response(null, { status: 204 })
  )
  assert.deepEqual(await client.policies(signal), { write: "deny", share: "approval" })
  const snap = await client.shares(mine, owner, signal)
  assert.match(calls[1].url, /resource_type=rule/)
  const result = await client.changeShares(snap, owner, [target], false, "approval", signal)
  assert.equal(result[0].state, "pending")
  assert.deepEqual(calls[2].body.resources, [{ type: "rule", id }])
  await assert.rejects(client.changeShares({ ...snap, kind: "expert" }, owner, [target], false, "allow", signal))
  await assert.rejects(client.changeShares(snap, owner, [target], false, "deny", signal))
  await client.changeShares({ ...snap, shares: [target] }, owner, [target], true, "deny", signal)
  assert.equal(calls[3].method, "DELETE")
})
