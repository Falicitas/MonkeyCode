import assert from "node:assert/strict"
import test from "node:test"
import { getSkillCatalogRevision, importPersonalSkill, listWorkspaceSkills, SkillImportUnconfirmedError, skillPackageIssue, subscribeSkillCatalog } from "../src/lib/workspace-skills.ts"
import { bindComposerSkill, changeSessionSkills, insertSkill, projectSkills, readComposerSkills, resolveComposerSkill, slashQuery } from "../src/lib/device-skills.ts"
import { createSession, sendMessage, skillCallSummary } from "../src/lib/device-workspace.ts"
import { composerDrafts, draftKey } from "../src/pages/client/composer-drafts.ts"

// 实际的单文件 ZIP，SKILL.md 中的 name 为 weekly；测试不向业务服务上传。
const bytes = Buffer.from("UEsDBBQAAAAAAAAAIQC5KnytTgAAAE4AAAAIAAAAU0tJTEwubWQtLS0KbmFtZTogd2Vla2x5CmRlc2NyaXB0aW9uOiBXZWVrbHkgcmVwb3J0Ci0tLQpTdW1tYXJpemUgdGhlIHN1cHBsaWVkIG5vdGVzLgpQSwECFAMUAAAAAAAAACEAuSp8rU4AAABOAAAACAAAAAAAAAAAAAAAgAEAAAAAU0tJTEwubWRQSwUGAAAAAAEAAQA2AAAAdAAAAAAA", "base64")
const file = new File([bytes], "my-skill.zip", { type: "application/zip" })
const id = "9d126efa-78af-460e-9f61-86b7b1300076", resource = "skill/server/" + id
const server = { id, resourceId: resource, version: "pkg-v1", name: "weekly", description: "生成周报" }
const compiled = { id: resource, version: server.version, name: "周报", commandName: "weekly", invokable: true }
const config = () => ({ server: { skills: [] }, resourceSkills: [], resourcePreferences: { enabled: {} } })
const state = (extra = {}) => ({ sessionId: "s", configurationRevision: 7, preferences: { enabled: {} }, ...extra })
const current = () => true

test("上传生效后无需重连：设备同步新技能、按 ID 准备，首条消息带正确会话选择", async t => {
  let published = false
  const view = config(), calls = [], syncs = []
  const ch = { canWrite: true, skillConfig: async sync => {
    syncs.push(sync)
    if (sync && published) view.server.skills = [server]
    return view
  }, async request(method, params) {
    calls.push([method, params])
    if (method === "_monkeyai/resources/skills/prepare") {
      assert.equal(params.id, id); view.resourceSkills = [compiled]; return {}
    }
    if (method === "session/new" || method === "_monkeyai/session/queue") return { sessionId: "s" }
    assert.fail("不应调用 " + method)
  } }
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.credentials, "omit"); assert.equal(init.headers.Authorization, "Bearer unit")
    if (init.method === "POST") {
      assert.equal(url, "/api/v1/skills"); assert.deepEqual([...init.body.keys()], ["package"])
      assert.deepEqual(Buffer.from(await init.body.get("package").arrayBuffer()), bytes)
      published = true; return Response.json({ id, name: "weekly" }, { status: 201 })
    }
    assert.match(url, /owner=mine/); return Response.json({ skills: published ? [server] : [], total_count: Number(published) })
  })
  assert.equal((await readComposerSkills(ch, "", "")).items.length, 0)
  let updatedList
  t.after(subscribeSkillCatalog(() => { updatedList = readComposerSkills(ch, "", "") }))
  assert.match(await importPersonalSkill("unit", file), /已导入/)
  assert.equal((await listWorkspaceSkills("unit", 1, new AbortController().signal, "mine", "")).skills[0].id, id)
  const { items } = await updatedList
  assert.deepEqual(syncs, [false, true]); assert.equal(items[0].prepareId, id); assert.deepEqual(calls, [])
  const selected = await resolveComposerSkill(ch, "", "", items[0])
  const text = insertSkill("整理本周记录", selected.command)
  const changes = await bindComposerSkill(ch, "", "", selected, text, undefined, current)
  const session = await createSession(ch, undefined, undefined, undefined, "", changes)
  await sendMessage(ch, session, text)
  assert.deepEqual(calls.map(([method]) => method), ["_monkeyai/resources/skills/prepare", "session/new", "_monkeyai/session/queue"])
  assert.deepEqual(calls[1][1]._meta.resourceChanges, [{ kind: "resource", id: resource, enabled: true }])
  assert.equal(calls[2][1].text, "/weekly 整理本周记录"); assert.equal(calls[2][1].sendIfIdle, true)
})

test("已有会话手输命令按实际修订启用，不覆盖其他选择；未确认或切换目标时不发送", async () => {
  const view = config(); view.server.skills.push(server); view.resourceSkills.push(compiled)
  const requests = []; let fail = false
  const ch = { canWrite: true, skillConfig: async () => view, async request(method, p) {
    if (method === "_monkeyai/session/resources") return state()
    requests.push([method, p]); if (fail) throw Error("connection_lost")
    if (method === "_monkeyai/session/resources/set") return state({ preferences: { enabled: { other: true, [resource]: true } } })
    return { sessionId: "s" }
  } }
  async function send(live) { await bindComposerSkill(ch, "s", "", undefined, "/weekly 写周报", undefined, live); await sendMessage(ch, "s", "/weekly 写周报") }
  await send(current)
  assert.deepEqual(requests[0][1], { sessionId: "s", change: { kind: "resource", id: resource, enabled: true }, _meta: { expectedRevision: 7 } })
  assert.equal(requests[1][0], "_monkeyai/session/queue")
  fail = true; await assert.rejects(send(current), /connection_lost/); assert.equal(requests.length, 3)
  await assert.rejects(send(() => false), /已变化/); assert.equal(requests.length, 3)
})

test("待审或已撤回条目不可选；不可显式调用的技能仍可按 ID 启用；同名不误派", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ id, approval_id: "review-1" }, { status: 202 }))
  assert.match(await importPersonalSkill("unit", file), /尚未生效.*review-1/)
  const view = config(); view.server.skills = [{ ...server, version: "" }]; view.resourceSkills = [compiled]
  assert.equal(projectSkills(view, undefined, "").catalog.length, 0)
  view.server.skills = []
  assert.equal(projectSkills(view, undefined, "").items.length, 0)
  const local = k => ({ id: "skill/local/" + k, name: k, commandName: "weekly", version: "1" })
  view.resourceSkills.push(local("a"), local("b"), { ...local("auto"), invokable: false })
  assert.equal(projectSkills(view, undefined, "").items.length, 0)
  const ch = { canWrite: true, skillConfig: async () => view }
  await assert.rejects(bindComposerSkill(ch, "", "", undefined, "/weekly hello", undefined, current), /冲突/)
  assert.deepEqual(await bindComposerSkill(ch, "", "", undefined, "普通消息", { "skill/local/auto": true }, current), [{ kind: "resource", id: "skill/local/auto", enabled: true }])
  assert.deepEqual(projectSkills(view, undefined, "", { "skill/local/b": true }).items.map(s => s.id), ["skill/local/b"])
})

test("仅显式确认旧会话选择，空授权、非技能路径、超大包不会触发额外写入", async () => {
  const snapshot = state({ skillSelectionNeedsReview: true, preferences: { enabled: { [resource]: true, "rule/r": true, "skill/local/b": false } } })
  const ch = { canWrite: true, skillConfig: async () => config(), request: async (method, p) => {
    if (method.endsWith("/set")) { assert.deepEqual(p.change, { kind: "skill_selection", ids: [resource] }); return state() }
    return snapshot
  } }
  const catalog = await readComposerSkills(ch, "s", ""); assert.equal(catalog.state.review, true)
  assert.equal((await changeSessionSkills(ch, "s", catalog.state, "confirm")).review, false)
  await assert.rejects(readComposerSkills({}, "", ""), /授权/)
  const noGrant = { canWrite: true, request: () => assert.fail("未授权时不能下载、启用或发送技能") }
  await assert.rejects(bindComposerSkill(noGrant, "s", "", undefined, "/weekly 写周报", undefined, current), /授权/)
  assert.equal(await bindComposerSkill(noGrant, "s", "", undefined, "/compact", undefined, current), undefined)
  assert.equal(slashQuery("/compact", 8, 8), null)
  assert.equal(await bindComposerSkill({}, "", "", undefined, "/tmp/a", undefined, current), undefined)
  assert.equal(slashQuery("/we note", 3, 3), "we"); assert.equal(slashQuery("/tmp/a", 6, 6), null)
  assert.equal(slashQuery("/weekly", 1, 7), null); assert.equal(insertSkill("/we note", "weekly"), "/weekly note")
  assert.match(skillPackageIssue({ name: "tiny.zip", size: 0 }), /空文件/)
  assert.match(skillPackageIssue({ name: "large.zip", size: 500 * 1024 ** 2 + 1 }), /500/)
})

test("技能跟随对应草稿；改掉命令后解除绑定，回执未知不清空也不重发", () => {
  const drafts = composerDrafts(), key = draftKey("user", "machine", "s", "")
  const skill = { id: resource, command: "weekly" }
  drafts.update(key, { text: "/weekly abc", skill }); drafts.update(key, { text: "/weekly abcd" }); assert.deepEqual(drafts.read(key).skill, skill)
  drafts.begin(key, "/weekly abcd"); drafts.settle(key, false)
  assert.equal(drafts.read(key).receiptState, "outcome_unknown"); assert.deepEqual(drafts.read(key).pendingSkill, skill)
  drafts.update(key, { text: "/another", skill }); assert.equal(drafts.read(key).skill, undefined)
  assert.equal(drafts.read(draftKey("other", "machine", "s", "")).skill, undefined)
  assert.deepEqual(skillCallSummary("Skill", { skill: "weekly" }), { action: "使用技能", target: "weekly" })
})

test("待审、连接中断或异常回执不发布新技能，不自动补发上传", async t => {
  const revision = getSkillCatalogRevision()
  let notified = 0
  t.after(subscribeSkillCatalog(() => { notified++ }))
  const responses = [
    () => Response.json({ id, approval_id: "approval" }, { status: 202 }),
    () => { throw new TypeError("网络中断") },
    () => new Response(null, { status: 503 }),
    () => Response.json({}, { status: 201 }),
  ]
  const post = t.mock.method(globalThis, "fetch", async () => responses.shift()())
  assert.match(await importPersonalSkill("unit", file), /已提交审核/)
  for (let i = 0; i < 3; i++) await assert.rejects(importPersonalSkill("unit", file), SkillImportUnconfirmedError)
  assert.equal(post.mock.callCount(), 4)
  assert.equal(notified, 0)
  assert.equal(getSkillCatalogRevision(), revision)
})
