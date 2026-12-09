import assert from "node:assert/strict"
import test from "node:test"
import { defaultSkillIds, listFilteredSkills, listWorkspaceSkills, readPersonalSkillContent, saveSkillContent } from "../src/lib/workspace-skills.ts"

test("标签和搜索随分页提交，个人目录不携带团队标签", async t => {
  const requests = []
  t.mock.method(globalThis, "fetch", async url => {
    requests.push(new URL(url, "https://example.test").searchParams)
    return Response.json({ skills: [], total_count: 0 })
  })
  for (const owner of ["team", "mine"]) await listWorkspaceSkills("unit", 2, new AbortController().signal, owner, " 例会 ", ["a", "b"])
  assert.deepEqual(requests[0].getAll("tag_ids"), ["a", "b"])
  assert.equal(requests[0].get("q"), "例会")
  assert.equal(requests[0].get("page"), "2")
  assert.deepEqual(requests[1].getAll("tag_ids"), [])
})

test("个人技能详情区分已发布正文、审核草稿及无效响应", async t => {
  const id = "ad0db38a-6c1e-4aea-99ad-07042a4ef428"
  const signal = new AbortController().signal
  let manifest
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/api/v1/skills/" + id + "/manifest")
    assert.equal(init.signal, signal)
    return Response.json(manifest)
  })
  manifest = { content: "正式版" }
  assert.deepEqual(await readPersonalSkillContent("unit", id, signal), { content: "正式版", draft: false })
  manifest.draft = { content: "待审修改" }
  assert.deepEqual(await readPersonalSkillContent("unit", id, signal), { content: "待审修改", draft: true })
  manifest = {}
  await assert.rejects(readPersonalSkillContent("unit", id, signal), /未能读取技能正文/)
})
test("正文修改携带读取时的版本，待审及冲突不冒充生效", async t => {
  const id = "ad0db38a-6c1e-4aea-99ad-07042a4ef428"
  let status = 202, writes = 0
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!init.method) return Response.json({ content: "旧版" }, { headers: { ETag: '"7"' } })
    writes++; assert.equal(init.headers["If-Match"], '"7"'); assert.equal(url, "/api/v1/skills/" + id)
    assert.deepEqual(JSON.parse(init.body), { content: "新版" })
    return Response.json(status === 202 ? { approval_id: "receipt" } : { id }, { status })
  })
  const before = await readPersonalSkillContent("unit", id, new AbortController().signal)
  assert.match(await saveSkillContent("unit", id, before, "新版"), /尚未生效/)
  status = 412; await assert.rejects(saveSkillContent("unit", id, before, "新版"), /版本已变化/)
  status = 200; assert.match(await saveSkillContent("unit", id, before, "新版"), /已更新/)
  await assert.rejects(saveSkillContent("unit", id, { content: "旧版", draft: false }, "新版"), /无法确认技能版本/)
  assert.equal(writes, 3)
})
test("默认启用跨目录分页筛选，不混入首版草稿或其他资源偏好", async t => {
  const enabled = defaultSkillIds({ resourcePreferences: { enabled: { "skill/server/21": true, "skill/server/22": true, "skill/server/23": false, "rule/server/1": true } } })
  const pages = []
  t.mock.method(globalThis, "fetch", async path => {
    const page = Number(new URL(path, "https://example.test").searchParams.get("page")); pages.push(page)
    return Response.json({ skills: Array.from({ length: page === 1 ? 20 : 3 }, (_,i) => ({ id: String((page-1)*20+i+1), name: "技能", has_effective_content: page !== 2 || i !== 1 })), total_count: 23 })
  })
  const result = await listFilteredSkills("unit", 1, new AbortController().signal, "mine", "", [], enabled)
  assert.deepEqual(pages, [1,2]); assert.equal(result.total_count,1); assert.deepEqual(result.skills.map(s=>s.id), ["21"])
  assert.throws(() => defaultSkillIds({}), /未能读取/)
})
test("无标签与具名标签取并集后再分页，默认启用与该并集取交集", async t => {
  const pages = []
  t.mock.method(globalThis, "fetch", async url => {
    const params = new URL(url, "https://example.test").searchParams
    assert.equal(params.has("tag_ids"), false)
    const page = Number(params.get("page")); pages.push(page)
    const skills = page === 1 ? Array.from({length:20}, (_, i) => ({id:String(i), name:"日常", tags:i % 2 ? [] : [{id:"office", name:"办公"}]}))
      : [{id:"20",name:"无标签"},{id:"21",name:"设计",tags:[{id:"design",name:"设计"}]}]
    return Response.json({skills,total_count:22})
  })
  const read = (page, defaults) => listFilteredSkills("unit", page, new AbortController().signal,"team","",["untagged","office"],defaults)
  const more = await read(2); assert.equal(more.total_count,21); assert.deepEqual(more.skills.map(s=>s.id),["20"])
  const defaults = await read(1,new Set(["0","20","21"])); assert.deepEqual(defaults.skills.map(s=>s.id),["0","20"])
  assert.deepEqual(pages,[1,2,1,2])
})
