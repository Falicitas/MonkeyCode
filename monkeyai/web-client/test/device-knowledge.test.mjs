import test from "node:test"
import assert from "node:assert/strict"
import { composerDrafts, draftKey } from "../src/pages/client/composer-drafts.ts"
import { deviceSkillLibrary, receiveDeviceSkills } from "../src/lib/device-skill-library.ts"
import { bindComposerSkill } from "../src/lib/device-skills.ts"
import { createSession, sendMessage } from "../src/lib/device-workspace.ts"
import { bindDraftKnowledge, knowledgeAfterCleanup, knowledgeSelectionSummary, knowledgeSendIssue, pickerBookHints, selectedBooks, unavailablePersonalBindings } from "../src/lib/composer-knowledge.ts"
import { draftKnowledge, knowledgeDirectory, knowledgeIds, selectKnowledge } from "../src/lib/device-knowledge.ts"
import { knowledgeFirstPages } from "../src/lib/knowledge-first-pages.ts"
import { saveDeviceGrant } from "../src/lib/workspace-oauth.ts"

const uuid = n => "abcd0000-0000-4000-8000-" + String(n).padStart(12, "0")
const [a, b, c] = [1, 2, 3].map(uuid)
const skill = "skill/server/weekly"
const flush = () => new Promise(resolve => setImmediate(resolve))
const active = () => true
const config = () => ({ viewRevision: 1, resourceSkills: [{ id: skill, version: "1", commandName: "weekly" }],
  server: { skills: [{ id: "weekly", version: "1", resourceId: skill, name: "周报", command_name: "weekly" }] },
  resourcePreferences: { enabled: {}, knowledge_base_ids: [a, b] },
  expertSummaries: [{ id: "role", knowledgeBaseIds: [b, c], missingKnowledgeAccess: true }, { id: "plain", knowledgeBaseIds: null }] })
const snapshot = (revision, ids, required = [], extra = {}) => ({ sessionId: "s", instance: 1, preferencesRevision: revision, configurationRevision: revision,
  preferences: { enabled: { [skill]: true }, knowledge_base_ids: ids, required_knowledge_base_ids: required }, ...extra })
function withPersonal(state, ids) {
  state.preferences.user_knowledge_base_ids = ids
  return state
}
const book = (id, fields) => ({ id, name: "资料", enabled: true, permissions: { can_read: true }, ...fields })
const page = (books, total = books.length, number = 1) => Response.json({ knowledge_bases: books, total_count: total, page: number, page_size: 20 })
function account(t, respond = () => page([book(a), book(b)])) {
  for (const key of ["sessionStorage", "localStorage"]) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key), data = new Map()
    Object.defineProperty(globalThis, key, { configurable: true, value: {
      setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k), getItem: k => data.get(k) ?? null,
    } })
    t.after(() => prior ? Object.defineProperty(globalThis, key, prior) : delete globalThis[key])
  }
  saveDeviceGrant("me", { token: "local-test", expiresAt: Date.now() + 60_000 })
  t.after(() => knowledgeFirstPages("", null))
  return t.mock.method(globalThis, "fetch", respond)
}
function device(current, write) {
  const requests = [], controller = new AbortController()
  let directory = config()
  const ch = { canWrite: true, connectionSignal: controller.signal, skillConfig: async () => directory,
    async request(method, params) {
      requests.push([method, params])
      if (method === "_monkeyai/session/resources") return current
      if (method === "_monkeyai/session/resources/set") return write(params)
      if (method === "session/new" || method === "_monkeyai/session/queue") return { sessionId: "s" }
      assert.fail(method)
    } }
  const library = deviceSkillLibrary(ch)
  return { ch, library, controller, requests,
    push: value => receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", value),
    changeConfig(value) { directory = value; receiveDeviceSkills(ch, "_monkeyai/config/changed", {}) },
    setSnapshot(value) { current = value } }
}

test("项目新草稿只存独立库 ID，无正文时显式清空仍保留，已有会话不恢复选库", t => {
  account(t)
  const key = draftKey("me", "device", "", "p"), drafts = composerDrafts()
  assert.equal(drafts.read(key).knowledgeIds, undefined)
  drafts.update(key, { knowledgeIds: [a.toUpperCase(), a, b] })
  assert.deepEqual(composerDrafts().read(key).knowledgeIds, [a, b])
  for (const other of [draftKey("other", "device", "", "p"), draftKey("me", "other", "", "p"), draftKey("me", "device", "", "other")])
    assert.equal(composerDrafts().read(other).knowledgeIds, undefined)
  drafts.update(key, { knowledgeIds: [] })
  drafts.openProject(key)
  assert.deepEqual(composerDrafts().read(key).knowledgeIds, [])
  const session = draftKey("me", "device", "s", "")
  localStorage.setItem(session, JSON.stringify({ text: "旧会话", knowledgeIds: [a] }))
  assert.equal(composerDrafts().read(session).knowledgeIds, undefined)
  drafts.update(session, { knowledgeIds: [b] })
  assert.equal(drafts.read(session).knowledgeIds, undefined)
  drafts.update(key, { knowledgeIds: undefined })
  assert.equal(localStorage.getItem(key), null)
  localStorage.setItem(key, JSON.stringify({ text: "已有内容", knowledgeIds: [a, { token: "无效" }] }))
  assert.deepEqual(composerDrafts().read(key).knowledgeIds, [])
})

test("恢复跟随设备默认只撤销当前草稿的选库覆盖，保留正文和专家必选，创建时不提交固定范围", async t => {
  const fetch = account(t), d = device(), drafts = composerDrafts()
  const key = draftKey("me", "device", "", "p"), other = draftKey("me", "device", "", "other")
  t.after(d.library.watch("")); await flush()
  drafts.update(key, { text: "整理资料", knowledgeIds: [], skillChoices: { [skill]: true }, destination: "project" })
  drafts.update(other, { knowledgeIds: [c] })
  const scope = () => d.library.knowledge("", "role", drafts.read(key).knowledgeIds).scope
  assert.deepEqual(scope().ids, [b, c])
  drafts.update(key, { knowledgeIds: "inherit" })
  assert.equal(drafts.read(key).knowledgeIds, undefined)
  assert.equal(Object.hasOwn(JSON.parse(localStorage.getItem(key)), "knowledgeIds"), false)
  const restored = composerDrafts().read(key)
  assert.equal(restored.knowledgeIds, undefined); assert.equal(restored.text, "整理资料")
  assert.deepEqual(restored.skillChoices, { [skill]: true }); assert.equal(restored.destination, "project")
  assert.deepEqual(composerDrafts().read(other).knowledgeIds, [c])
  assert.deepEqual(scope().ids, [a, b, c]); assert.deepEqual(scope().required, [b, c])
  d.changeConfig({ ...config(), viewRevision: 2, resourcePreferences: { knowledge_base_ids: [uuid(4)] } })
  await flush(); assert.deepEqual(scope().ids, [uuid(4), b, c])
  const change = await bindDraftKnowledge(d.ch, "me", "role", restored.knowledgeIds, active)
  assert.equal(change, undefined)
  await createSession(d.ch, undefined, { mode: "auto", expertId: "role" }, undefined, "", change ? [change] : undefined)
  assert.deepEqual(d.requests.map(r => r[0]), ["session/new"])
  assert.equal(Object.hasOwn(d.requests[0][1]._meta, "resourceChanges"), false)
  assert.equal(fetch.mock.callCount(), 0)
})

test("恢复默认遇到写入或移除失败时保留原范围，系统清理草稿不会误报用户恢复失败", t => {
  account(t)
  const drafts = composerDrafts(), key = draftKey("me", "device", "", "p")
  for (const [method, text, ids] of [["removeItem", "", []], ["setItem", "草稿", [a]]]) {
    drafts.update(key, { text, knowledgeIds: ids })
    const denied = t.mock.method(localStorage, method, () => { throw new DOMException("写入受限", "SecurityError") })
    assert.throws(() => drafts.update(key, { knowledgeIds: "inherit" }), /知识库.*原范围/)
    assert.deepEqual(drafts.read(key).knowledgeIds, ids)
    assert.deepEqual(composerDrafts().read(key).knowledgeIds, ids)
    assert.equal(drafts.read(key).text, text)
    assert.doesNotThrow(() => drafts.update(key, { knowledgeIds: undefined }))
    denied.mock.restore()
    drafts.update(key, { knowledgeIds: ids }); drafts.update(key, { knowledgeIds: "inherit" })
    assert.equal(composerDrafts().read(key).knowledgeIds, undefined)
    if (!text) assert.equal(localStorage.getItem(key), null)
  }
})

test("草稿无法保存时不误报选库或清空成功，保留原选择和正在编辑的正文，恢复后可重新选择", t => {
  account(t)
  const key = draftKey("me", "device", "", "project")
  const drafts = composerDrafts()
  drafts.update(key, { knowledgeIds: [a] })
  const denied = t.mock.method(localStorage, "setItem", () => { throw new DOMException("容量不足", "QuotaExceededError") })
  drafts.update(key, { text: "尚未写入本地的正文" })
  for (const knowledgeIds of [[], [b]]) {
    assert.throws(() => drafts.update(key, { knowledgeIds }), /知识库.*原.*范围/)
    assert.deepEqual(drafts.read(key).knowledgeIds, [a])
    assert.deepEqual(composerDrafts().read(key).knowledgeIds, [a])
    assert.equal(drafts.read(key).text, "尚未写入本地的正文")
  }
  denied.mock.restore()
  drafts.update(key, { knowledgeIds: [] })
  const restored = composerDrafts().read(key)
  assert.deepEqual(restored.knowledgeIds, [])
  assert.equal(restored.text, "尚未写入本地的正文")
})

test("只选库的项目草稿在存储受限时不混淆继承默认和明确清空", t => {
  account(t)
  const drafts = composerDrafts(), dir = knowledgeDirectory(config())
  const first = draftKey("me", "device", "", "first"), other = draftKey("me", "device", "", "other")
  drafts.update(other, { knowledgeIds: [] })
  const denied = t.mock.method(localStorage, "setItem", () => { throw new DOMException("无法保存", "SecurityError") })
  assert.throws(() => drafts.update(first, { knowledgeIds: [] }), /知识库/)
  assert.throws(() => drafts.update(other, { knowledgeIds: [c] }), /知识库/)
  assert.equal(drafts.read(first).knowledgeIds, undefined)
  assert.deepEqual(draftKnowledge(dir, "", drafts.read(first).knowledgeIds).ids, [a,b])
  assert.deepEqual(draftKnowledge(dir, "", drafts.read(other).knowledgeIds).ids, [])
  denied.mock.restore()
  drafts.update(first, { knowledgeIds: [a] })
  drafts.openProject(other); drafts.openProject(first)
  const restored = composerDrafts()
  assert.deepEqual(restored.read(first).knowledgeIds, [a])
  assert.deepEqual(restored.read(other).knowledgeIds, [])
})

test("默认、清空与专家锁定分别投影，切换专家只移除自动关联项，独立交集始终保留", () => {
  const dir = knowledgeDirectory(config()), view = draftKnowledge(dir, "role")
  assert.deepEqual(view.ids, [a, b, c]); assert.deepEqual(view.required, [b, c]); assert.equal(view.missing, true)
  assert.throws(() => selectKnowledge(view, [a, b]), /必选/)
  const retained = selectKnowledge(view, [b, c]).ids
  assert.deepEqual(retained, [b])
  assert.deepEqual(draftKnowledge(dir, "plain", retained).ids, [b])
  assert.deepEqual(draftKnowledge(dir, "role", []).ids, [b, c])
  assert.deepEqual(draftKnowledge(dir, "", []).ids, [])
  assert.equal(draftKnowledge(dir, "unknown", [a]), undefined)
  assert.equal(knowledgeIds([a, "invalid"]), undefined)
  assert.equal(knowledgeIds(Array.from({ length: 51 }, (_, i) => uuid(i))), undefined)
})

test("设备推送更新默认偏好和专家后，未覆盖草稿跟随默认，明确选择不被覆盖", async t => {
  const d = device(); t.after(d.library.watch("")); await flush()
  assert.deepEqual(d.library.knowledge("", "").scope.ids, [a, b])
  d.changeConfig({ ...config(), viewRevision: 2, resourcePreferences: { knowledge_base_ids: [c] }, expertSummaries: [{ id: "role", knowledgeBaseIds: [a] }] })
  assert.equal(d.library.knowledge("", "role").loading, true)
  await flush()
  assert.deepEqual(d.library.knowledge("", "role").scope.ids, [c, a])
  assert.deepEqual(d.library.knowledge("", "role", [b]).scope.ids, [b, a])
  assert.deepEqual(d.library.knowledge("", "role", []).scope.ids, [a])
  assert.equal(d.requests.length, 0)
})

test("仅技能同步异常时仍可核对默认库和专家必选库，技能命令保持拦截，不重复读取配置", async t => {
  account(t)
  const d = device(), reads = []
  d.ch.skillConfig = async sync => {
    reads.push(sync)
    return { ...config(), resourceSyncStatus: { skills: { state: "error" } } }
  }
  t.after(d.library.watch("")); await flush()
  assert.match(d.library.view("", "").error, /同步账号技能/)
  assert.deepEqual(d.library.knowledge("", "").scope?.ids, [a,b])
  const view = d.library.knowledge("", "role", [a])
  assert.deepEqual(view.scope?.required, [b,c]); assert.equal(view.error, "")
  assert.equal(view.scope.missing, true)
  const change = await bindDraftKnowledge(d.ch,"me","role",[a],active)
  assert.deepEqual(change,{kind:"knowledge_selection",ids:[a]})
  await assert.rejects(bindComposerSkill(d.ch,"","role",undefined,"/weekly 资料",undefined,active,d.library),/同步账号技能/)
  assert.deepEqual(reads,[false]); assert.equal(d.requests.length,0)
})

test("知识库复用最新设备配置，技能异常期间不倒退；配置读取失败、断线不能沿用旧范围", async t => {
  const fetch = account(t), d = device()
  let value = { ...config(), viewRevision:3, resourcePreferences:{knowledge_base_ids:[c]} }
  d.ch.skillConfig = async () => { if (!value) throw new Error("设备配置读取失败"); return value }
  t.after(d.library.watch("")); await flush()
  const refresh = async () => { d.library.refreshKnowledge(""); await flush() }
  value = { ...config(), viewRevision:2, resourceSyncStatus:{skills:{state:"error"}} }; await refresh()
  assert.deepEqual(d.library.knowledge("", "").scope?.ids,[c])
  value = { ...value, viewRevision:4, resourcePreferences:{knowledge_base_ids:[b]} }; await refresh()
  assert.deepEqual(d.library.knowledge("", "").scope?.ids,[b])
  value = undefined; await refresh()
  assert.equal(d.library.knowledge("", "").scope,undefined)
  await assert.rejects(bindDraftKnowledge(d.ch,"me","role",[a],active),/知识库/)
  assert.equal(fetch.mock.callCount(),0)
  value = { ...config(),viewRevision:5 }; await refresh()
  assert.deepEqual(d.library.knowledge("", "").scope.ids,[a,b]); assert.equal(d.library.view("", "").error,"")
  d.controller.abort(); assert.equal(d.library.knowledge("", "role",[a]).scope,undefined)
})

test("草稿入口和面板共用可用数与总数：核对前不报数，失效项保留到用户明确移除", () => {
  const dir = knowledgeDirectory(config()), scope = draftKnowledge(dir,"",[a,b,c])
  const books = new Map([[a,book(a)],[b,book(b,{enabled:false})],[c,book(c)]])
  assert.equal(knowledgeSelectionSummary(scope).badge,"")
  assert.equal(knowledgeSelectionSummary(scope).label,"")
  assert.deepEqual(knowledgeSelectionSummary(scope,books),{
    badge:"2/3",label:"已选 3 个 · 账号可用 2 个",unavailable:1,hiddenRequired:0,disabledRequired:0,
  })
  assert.equal(knowledgeSelectionSummary(scope,new Map()).badge,"0/3")
  assert.deepEqual(scope.ids,[a,b,c])
  const next = draftKnowledge(dir,"",selectKnowledge(scope,[a,c]).ids)
  assert.equal(knowledgeSelectionSummary(next,books).badge,"2")
  assert.equal(knowledgeSelectionSummary(next,books).label,"已选 2 个")
  assert.equal(knowledgeSelectionSummary(draftKnowledge(dir,"",[]),books).badge,"")
})

test("独立与必选交集不重复，专家目录外的库和停用的必选库不提示用户移除", () => {
  const dir = knowledgeDirectory(config()), books = new Map([[a,book(a)],[b,book(b,{enabled:false})]])
  const scope = draftKnowledge(dir,"role",[a,b])
  assert.deepEqual(knowledgeSelectionSummary(scope,books),{
    badge:"1/3",label:"已选 3 个 · 账号可用 1 个",unavailable:0,hiddenRequired:1,disabledRequired:1,
  })
  const switched = draftKnowledge(dir,"plain",scope.independent)
  assert.deepEqual(knowledgeSelectionSummary(switched,books),{
    badge:"1/2",label:"已选 2 个 · 账号可用 1 个",unavailable:1,hiddenRequired:0,disabledRequired:0,
  })
})

test("个人范围与专家必选重叠后失权：用户可仅保留专家绑定，有效交集和其他个人选择不变", async t => {
  account(t)
  const d = device(), key = draftKey("me","device","","p"), drafts = composerDrafts()
  t.after(d.library.watch("")); await flush()
  drafts.update(key,{text:"准备材料",knowledgeIds:[a,b,c]})
  const before = d.library.knowledge("","role",drafts.read(key).knowledgeIds).scope
  const books = await selectedBooks("me",before.ids,new AbortController().signal)
  assert.deepEqual(unavailablePersonalBindings(before,books),[c])
  await assert.rejects(bindDraftKnowledge(d.ch,"me","role",before.independent,active),/仅保留专家绑定/)
  assert.deepEqual(drafts.read(key).knowledgeIds,[a,b,c]); assert.equal(d.requests.length,0)
  const edit = {releasePersonal:unavailablePersonalBindings(before,books)}
  drafts.update(key,{knowledgeIds:selectKnowledge(before,edit).ids})
  const saved = composerDrafts().read(key)
  assert.equal(saved.text,"准备材料"); assert.deepEqual(saved.knowledgeIds,[a,b])
  const after = d.library.knowledge("","role",saved.knowledgeIds).scope
  assert.deepEqual(after.ids,[a,b,c]); assert.deepEqual(after.required,[b,c])
  assert.deepEqual(unavailablePersonalBindings(after,books),[])
  assert.deepEqual(d.library.knowledge("","plain",saved.knowledgeIds).scope.ids,[a,b])
  const change = await bindDraftKnowledge(d.ch,"me","role",saved.knowledgeIds,active)
  await createSession(d.ch,undefined,{mode:"auto",expertId:"role"},undefined,"",[change])
  assert.deepEqual(d.requests.map(([method])=>method),["session/new"])
  assert.deepEqual(d.requests[0][1]._meta.resourceChanges,[{kind:"knowledge_selection",ids:[a,b]}])
  assert.equal(d.requests[0][1]._meta.profile,"role")
})

test("仅有停用的双重选择时显式清空个人范围，不恢复设备默认，不绕过其他失效项", async t => {
  const fetch = account(t,()=>page([book(b,{enabled:false})]))
  const d = device(); t.after(d.library.watch("")); await flush()
  const scope = d.library.knowledge("","role",[b]).scope
  const books = await selectedBooks("me",scope.ids,new AbortController().signal)
  assert.deepEqual(unavailablePersonalBindings(scope,books),[b])
  assert.deepEqual(unavailablePersonalBindings(scope,undefined),[])
  const {ids} = selectKnowledge(scope,{releasePersonal:[b]})
  assert.deepEqual(ids,[]); assert.deepEqual(d.library.knowledge("","role",ids).scope.ids,[b,c])
  assert.deepEqual(await bindDraftKnowledge(d.ch,"me","role",ids,active),{kind:"knowledge_selection",ids:[]})
  assert.equal(fetch.mock.callCount(),1)
  await assert.rejects(bindDraftKnowledge(d.ch,"me","role",[a],active),/移除/)
  assert.equal(d.requests.length,0)
})

test("解除个人选择只适用于草稿中当前重叠的必选项，不能取消必选、修改旧会话或套用到其他专家", async t => {
  const d = device(snapshot(5,[a,b],[b])); t.after(d.library.watch("s",5)); await flush()
  const edit = {releasePersonal:[b]}
  const existing = d.library.knowledge("s","").scope
  assert.deepEqual(unavailablePersonalBindings(existing,new Map()),[])
  assert.throws(()=>selectKnowledge(existing,edit),/变化/)
  const draft = d.library.knowledge("","role",[a,b]).scope
  assert.throws(()=>selectKnowledge(draft,{releasePersonal:[a,b]}),/变化/)
  assert.throws(()=>selectKnowledge(draft,{releasePersonal:[c]}),/变化/)
  assert.throws(()=>selectKnowledge(d.library.knowledge("","plain",[a,b]).scope,edit),/变化/)
  assert.throws(()=>selectKnowledge(draft,[a,c]),/必选/)
  assert.deepEqual(selectKnowledge(draft,[b,c]).ids,[b]); assert.equal(d.requests.length,1)
})

test("已有会话按设备确认的范围计数，打开菜单补齐名称和权限提示不改变数字", async t => {
  const d = device(snapshot(4,[a,b,c],[c])); t.after(d.library.watch("s",4)); await flush()
  const scope = d.library.knowledge("s","").scope
  assert.equal(knowledgeSelectionSummary(scope).badge,"3")
  assert.deepEqual(knowledgeSelectionSummary(scope,new Map([[a,book(a)]])),{
    badge:"3",label:"已选 3 个",unavailable:1,hiddenRequired:1,disabledRequired:0,
  })
  assert.equal(d.requests.length,1)
})

test("切换专家导致临时超限时可逐项移除，降至 50 个后才允许创建", async t => {
  const fetch = account(t)
  const d = device(), ids = Array.from({length:50},(_,i)=>uuid(i+10))
  t.after(d.library.watch("")); await flush()
  const scope = d.library.knowledge("", "role", ids).scope
  assert.equal(scope.ids.length,52)
  await assert.rejects(bindDraftKnowledge(d.ch, "me", "role", ids, active), /50.*至少移除 2 个非必选项/)
  const next = selectKnowledge(scope,scope.ids.slice(1)).ids
  assert.deepEqual(next,ids.slice(1))
  const smaller = d.library.knowledge("", "role", next).scope
  assert.throws(() => selectKnowledge(smaller,[...smaller.ids,a]),/50/)
  assert.deepEqual(selectKnowledge(smaller,smaller.ids.slice(1)).ids,ids.slice(2))
  assert.equal(fetch.mock.callCount(),0)
})

test("默认库与专家必选合计超限先核实可用数，失效默认项不误拦，也不将默认写成个人选择", async t => {
  const ids = Array.from({ length: 52 }, (_, i) => uuid(i + 1)), defaults = ids.slice(0, 50)
  const required = ids.slice(49), d = device()
  const records = ids.map(id => book(id))
  const fetch = account(t, path => {
    const n = Number(new URLSearchParams(path.split("?")[1]).get("page"))
    return page(records.slice((n - 1) * 20, n * 20), records.length, n)
  })
  const directory = { ...config(), resourcePreferences: { knowledge_base_ids: defaults },
    expertSummaries: [{ id: "role", knowledgeBaseIds: required }, { id: "overlap", knowledgeBaseIds: [a, b] }] }
  let configReads = 0
  d.ch.skillConfig = async () => { configReads++; return directory }
  t.after(d.library.watch("")); await flush()
  const prepare = expert => bindDraftKnowledge(d.ch, "me", expert, undefined, active)
  assert.equal(await prepare(""), undefined)
  assert.equal(await prepare("overlap"), undefined)
  assert.equal(fetch.mock.callCount(), 0)
  await assert.rejects(prepare("role"), /50.*至少移除 2 个非必选项/)
  records[0].enabled = false
  await assert.rejects(prepare("role"), /50.*至少移除 1 个非必选项/)
  assert.equal(d.requests.length, 0)
  records[1].permissions.can_read = false
  const inherited = await prepare("role")
  assert.equal(inherited, undefined)
  assert.deepEqual(d.library.knowledge("", "role").scope.independent, defaults)
  assert.equal(configReads, 1)
  assert.equal(fetch.mock.callCount(), 9)
  await createSession(d.ch, undefined, { mode: "auto", expertId: "role" }, undefined, "", inherited ? [inherited] : undefined)
  assert.equal(d.requests[0][1]._meta.profile, "role")
  assert.equal(Object.hasOwn(d.requests[0][1]._meta, "resourceChanges"), false)
})

test("默认范围超限核对时专家或默认偏好变更，不用旧结果继续创建", async t => {
  const ids = Array.from({ length: 50 }, (_, i) => uuid(i + 10)), d = device()
  d.changeConfig({ ...config(), resourcePreferences: { knowledge_base_ids: ids } })
  t.after(d.library.watch("")); await flush()
  account(t, () => {
    d.changeConfig({ ...config(), viewRevision: 2 })
    return page([])
  })
  await assert.rejects(bindDraftKnowledge(d.ch, "me", "role", undefined, active), /知识库已变化/)
  assert.deepEqual(d.library.knowledge("", "role").scope.ids, [a, b, c])
  assert.equal(d.requests.length, 0)
})

test("断线会立即结束发送前核对，但不取消设置复用的同一首页请求", async t => {
  const delayed = Promise.withResolvers(), fetch = account(t, () => delayed.promise)
  const d = device(), first = knowledgeFirstPages("me").read("all")
  const preparing = bindDraftKnowledge(d.ch,"me","",[a],active)
  d.controller.abort()
  await assert.rejects(preparing,/连接已变化/)
  assert.equal(fetch.mock.callCount(),1)
  assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted,false)
  delayed.resolve(page([book(a)]))
  assert.equal((await first).knowledge_bases[0].id,a)
})

test("新会话只合并一项独立选库，保留技能、模型、专家与首问，不把选库拼进消息", async t => {
  const fetch = account(t)
  const d = device(), key = draftKey("me", "device", "", "p"), drafts = composerDrafts()
  t.after(d.library.watch("")); await flush()
  const view = d.library.knowledge("", "role").scope
  drafts.update(key, { text: "/weekly 整理资料", skillChoices: { [skill]: true }, knowledgeIds: selectKnowledge(view, [a,b,c]).ids })
  const draft = composerDrafts().read(key)
  const skills = await bindComposerSkill(d.ch, "", "role", undefined, draft.text, draft.skillChoices, active, d.library)
  const change = await bindDraftKnowledge(d.ch, "me", "role", draft.knowledgeIds, active)
  const id = await createSession(d.ch, undefined, { mode: "auto", expertId: "role" }, { model: "local" }, "", [...skills, change])
  await sendMessage(d.ch, id, draft.text)
  const meta = d.requests[0][1]._meta
  assert.equal(meta.profile, "role"); assert.equal(meta.model, "local")
  assert.deepEqual(meta.resourceChanges, [{ kind: "resource", id: skill, enabled: true }, { kind: "knowledge_selection", ids: [a,b] }])
  assert.deepEqual(d.requests.map(r => r[0]), ["session/new", "_monkeyai/session/queue"])
  assert.equal(d.requests[1][1].text, draft.text)
  assert.equal(fetch.mock.callCount(), 1)
})

test("省略选库不改变普通聊天；显式空数组随创建提交，不访问账号目录或修改全局偏好", async t => {
  const fetch = account(t), d = device()
  assert.equal(await bindDraftKnowledge({canWrite:true}, "me", "", undefined, active), undefined)
  const clear = await bindDraftKnowledge(d.ch, "me", "role", [], active)
  await createSession(d.ch, undefined, { mode: "auto", expertId: "role" }, undefined, "", [clear])
  assert.deepEqual(d.requests[0][1]._meta.resourceChanges, [{ kind: "knowledge_selection", ids: [] }])
  await assert.rejects(bindDraftKnowledge({ canWrite:true }, "me", "", [a], active), /授权/)
  await assert.rejects(bindDraftKnowledge(d.ch, "me", "", [a], () => false), /变化/)
  assert.equal(fetch.mock.callCount(), 0)
})

test("全范围按页核对，命中后提前结束；停用可见但不可使用，未发布或失权不返回名称", async t => {
  const records = Array.from({length: 41}, (_, i) => book(uuid(i+1)))
  records[0].enabled = false; records[1].has_effective_content = false; records[2].permissions.can_read = false
  const paths = []
  account(t, path => {
    paths.push(path)
    const number = Number(new URLSearchParams(path.split("?")[1]).get("page"))
    return page(records.slice((number-1)*20,number*20), records.length, number)
  })
  const found = await selectedBooks("me", [a,b,c,uuid(21)], new AbortController().signal)
  assert.deepEqual([...found.keys()], [a,uuid(21)])
  assert.deepEqual(paths, [1,2].map(n => "/api/v1/kb?owner=all&q=&page="+n+"&page_size=20"))
  const d = device()
  for (const id of [a,b,c,uuid(42)]) await assert.rejects(bindDraftKnowledge(d.ch, "me", "", [id], active), /移除/)
  assert.equal(d.requests.length, 0)
})

test("目录重排后跨页重复不能误报失权或沿用已停用的选择；核对失败保留草稿，不创建会话", async t => {
  const records = Array.from({ length: 22 }, (_, i) => book(uuid(i + 1)))
  const ids = [uuid(20), uuid(22)], signal = new AbortController().signal
  const d = device(), drafts = composerDrafts(), key = draftKey("me", "device", "", "p")
  let changed = true
  const fetch = account(t, path => {
    if (!path.includes("page=2&")) return page(records.slice(0, 20), 22)
    return page(changed ? [book(uuid(20), { enabled: false }), records[21]] : records.slice(20), 22, 2)
  })
  drafts.update(key, { text: "核对资料", knowledgeIds: ids })
  const send = async () => {
    const draft = drafts.read(key)
    const change = await bindDraftKnowledge(d.ch, "me", "", draft.knowledgeIds, active)
    const session = await createSession(d.ch, undefined, { mode: "auto", expertId: "" }, undefined, "", [change])
    await sendMessage(d.ch, session, draft.text)
  }
  await assert.rejects(selectedBooks("me", [uuid(21)], signal), /目录已变化，请刷新后核对/)
  await assert.rejects(send(), /目录已变化，请刷新后核对/)
  assert.equal(fetch.mock.callCount(), 4)
  assert.deepEqual(d.requests, [])
  assert.deepEqual(composerDrafts().read(key).knowledgeIds, ids)
  assert.equal(composerDrafts().read(key).text, "核对资料")
  changed = false
  assert.equal((await selectedBooks("me", [uuid(21)], signal, true)).get(uuid(21)).id, uuid(21))
  assert.deepEqual(d.requests, [])
  await send()
  assert.deepEqual(d.requests.map(r => r[0]), ["session/new", "_monkeyai/session/queue"])
  assert.deepEqual(d.requests[0][1]._meta.resourceChanges, [{ kind: "knowledge_selection", ids }])
  assert.equal(d.requests[1][1].text, "核对资料")
})

test("跨页重复检查不只看已选项，编号大小写不能绕过去重；一次核对发现异常立即停止翻页", async t => {
  const records = Array.from({ length: 62 }, (_, i) => book(uuid(i + 1)))
  const fetch = account(t, path => {
    const n = Number(new URLSearchParams(path.split("?")[1]).get("page"))
    const rows = records.slice((n - 1) * 20, n * 20)
    if (n === 3) rows[19] = book(uuid(2).toUpperCase())
    return page(rows, records.length, n)
  })
  await assert.rejects(selectedBooks("me", [uuid(41), uuid(62)], new AbortController().signal), /目录已变化/)
  assert.equal(fetch.mock.callCount(), 3)
})

test("第 2 页持续拒绝时停止自动核对，只撤下当前分类；发送重新核实仍被拒时不创建会话", async t => {
  const records = Array.from({ length: 21 }, (_, i) => book(uuid(i + 1)))
  const target = records[20].id, signal = new AbortController().signal, d = device()
  let status = 403
  const fetch = account(t, path => !path.includes("page=2&") ? page(records.slice(0, 20), 21)
    : status ? new Response(null, { status }) : page(records.slice(20), 21, 2))
  const first = knowledgeFirstPages("me"), team = await first.read("team")
  const check = (force = false) => selectedBooks("me", [target], signal, force)
  await assert.rejects(check(), /访问权限/)
  assert.equal(first.peek("all"), undefined)
  assert.equal(first.peek("team"), team)
  for (let i = 0; i < 3; i++) await assert.rejects(check(), /访问权限/)
  assert.equal(fetch.mock.callCount(), 3)
  await assert.rejects(bindDraftKnowledge(d.ch, "me", "", [target], active), /访问权限/)
  assert.equal(d.requests.length, 0)
  assert.equal(fetch.mock.callCount(), 5)
  status = 0
  assert.equal((await check(true)).get(target).id, target)
  assert.equal(first.peek("team"), team)
  assert.equal(fetch.mock.callCount(), 7)
})

test("搜索发现已选库停用后，查看已选不再用旧摘要，保留原勾选供移除且不创建会话", async t => {
  let restricted = false
  const fetch = account(t, () => page([book(a, { enabled: !restricted }), book(b)]))
  const d = device(), signal = new AbortController().signal
  const hints = pickerBookHints("me"), first = knowledgeFirstPages("me")
  const scope = draftKnowledge(knowledgeDirectory(config()), "", [a, b])
  const summary = async () => knowledgeSelectionSummary(scope, await selectedBooks("me", scope.ids, signal, false, hints))
  assert.equal((await summary()).badge, "2")
  restricted = true
  await first.list("all", "资料", 1, signal)
  const updated = await summary()
  assert.equal(updated.badge, "1/2"); assert.equal(updated.unavailable, 1)
  assert.deepEqual(scope.ids, [a, b]); assert.equal(fetch.mock.callCount(), 3)
  await assert.rejects(bindDraftKnowledge(d.ch, "me", "", scope.ids, active), /移除/)
  assert.deepEqual(d.requests, [])
})

test("菜单连续勾选搜索结果、跨页增减只复用本次已选摘要，手动刷新和发送必须重新核实", async t => {
  const records = Array.from({ length: 60 }, (_, i) => book(uuid(i + 1), { name: "手册" + (i + 1) }))
  const fetch = account(t, path => {
    const n = Number(new URLSearchParams(path.split("?")[1]).get("page"))
    return page(records.slice((n - 1) * 20, n * 20), records.length, n)
  })
  const hints = pickerBookHints("me"), signal = new AbortController().signal
  const read = (ids, force = false) => selectedBooks("me", ids, signal, force, hints)
  await knowledgeFirstPages("me").read("all")
  const remember = hints.forList()
  const ids = []
  for (const i of [56, 57, 58]) {
    const book = records[i]
    const avatar_path = "/api/v1/kb/" + book.id + "/avatar?v=sha256:" + "b".repeat(64)
    remember({ ...book, avatar_path, content: "私密正文", shared_users: [{ id: "私密成员" }], draft: { name: "私密草稿" } })
    ids.push(book.id)
    const result = await read(ids)
    assert.deepEqual([...result.keys()], ids)
    assert.equal(result.get(book.id).avatar_path, avatar_path)
    assert.doesNotMatch(JSON.stringify([...result.values()]), /私密/)
  }
  ids.splice(1, 1)
  assert.deepEqual([...hints.preview(ids).keys()], ids)
  assert.equal(hints.preview([...ids, uuid(40)]), undefined)
  assert.deepEqual([...(await read(ids)).keys()], ids)
  assert.equal(fetch.mock.callCount(), 1)
  records[56].enabled = false
  assert.equal((await read(ids, true)).get(ids[0]).enabled, false)
  assert.equal(fetch.mock.callCount(), 4)
  records[58].permissions.can_read = false
  const d = device()
  await assert.rejects(bindDraftKnowledge(d.ch, "me", "", [ids[1]], active), /移除/)
  assert.equal(fetch.mock.callCount(), 7); assert.equal(d.requests.length, 0)
})

test("菜单摘要不跨首页更新、授权轮换或新菜单复用，未发布和不可读的条目不能作为提示", async t => {
  const records = Array.from({ length: 21 }, (_, i) => book(uuid(i + 1)))
  const fetch = account(t, path => path.includes("page=2&") ? page(records.slice(20), 21, 2) : page(records.slice(0, 20), 21))
  const first = knowledgeFirstPages("me"), id = uuid(21), signal = new AbortController().signal
  const read = hints => selectedBooks("me", [id], signal, false, hints)
  await first.read("all")
  for (const invalid of [{ has_effective_content: false }, { permissions: { can_read: false } }]) {
    const hints = pickerBookHints("me")
    hints.forList()(book(id, { name: "不可展示", ...invalid }))
    assert.equal((await read(hints)).get(id).name, "资料")
  }
  assert.equal(fetch.mock.callCount(), 3)
  const hints = pickerBookHints("me")
  const remember = hints.forList()
  remember(records[20]); await read(hints)
  assert.equal(fetch.mock.callCount(), 3)
  await read(pickerBookHints("me")); assert.equal(fetch.mock.callCount(), 4)
  records[20] = book(id, { name: "新名称" }); await first.read("all", true)
  assert.equal(hints.preview([id]), undefined)
  remember(book(id, { name: "更新前的搜索结果" }))
  assert.equal((await read(hints)).get(id).name, "新名称")
  assert.equal(fetch.mock.callCount(), 6)
  saveDeviceGrant("me", { token: "local-rotated", expiresAt: Date.now() + 60_000 })
  assert.equal(hints.preview([id]), undefined)
  records[20].permissions.can_read = false
  assert.equal((await read(hints)).size, 0)
  assert.equal(fetch.mock.callCount(), 8)
})

test("发送前忽略热缓存，账号目录变更、草稿切换和专家推送不得沿用旧核验结果", async t => {
  let reply = () => page([book(a)])
  account(t, () => reply())
  const d = device(); t.after(d.library.watch("")); await flush()
  await knowledgeFirstPages("me").read("all")
  reply = () => page([])
  await assert.rejects(bindDraftKnowledge(d.ch,"me","",[a],active), /移除/)
  let valid = true
  reply = () => { valid = false; return page([book(a)]) }
  await assert.rejects(bindDraftKnowledge(d.ch,"me","",[a],()=>valid), /变化/)
  reply = () => { d.changeConfig({...config(),viewRevision:2,expertSummaries:[{ id:"role",knowledgeBaseIds:[a] }]}); return page([book(a)]) }
  await assert.rejects(bindDraftKnowledge(d.ch,"me","role",[a],active), /变化/)
  assert.equal(d.requests.length, 0)
})

test("已有会话使用设备快照而非目录，写入带最新版本和必选项；等待确认，不提前改勾选", async t => {
  const saved = Promise.withResolvers()
  const initial = snapshot(6, [a,b], [b]); initial.preferences.missing_expert_knowledge = true
  const d = device(initial, () => saved.promise)
  t.after(d.library.watch("s",6)); await flush()
  const base = d.library.knowledge("s","role",[c]).scope
  assert.deepEqual(base.ids,[a,b]); assert.deepEqual(base.required,[b]); assert.equal(base.missing,true)
  await assert.rejects(d.library.changeKnowledge("s",{ ...base, session:"other" },[b]),/变化/)
  await assert.rejects(d.library.changeKnowledge("s",base,[c]),/必选/)
  const writing = d.library.changeKnowledge("s",base,[b,c])
  await assert.rejects(d.library.changeKnowledge("s",base,[b]), /变化/)
  assert.equal(d.library.knowledge("s","").saving,true)
  assert.deepEqual(d.library.knowledge("s","").scope.ids,[a,b])
  assert.deepEqual(d.requests, [["_monkeyai/session/resources",{sessionId:"s"}],
    ["_monkeyai/session/resources/set",{ sessionId:"s", change:{ kind:"knowledge_selection", ids:[b,c] }, _meta:{expectedRevision:6} }]])
  saved.resolve(snapshot(7,[c,b],[b]))
  assert.equal(await writing,7)
  assert.deepEqual(d.library.knowledge("s","").scope.ids,[c,b])
  assert.equal(d.library.view("s","").catalog.state.revision,7)
  assert.equal(d.library.view("s","").catalog.state.enabled[skill],true)
  await assert.rejects(d.library.changeKnowledge("s",base,[b]), /变化/)
  assert.equal(d.requests.length,2)
})

test("一次移除多项失效选择，保留跨页有效库、专家必选及个人交集，设备确认前不改变勾选", async t => {
  const hidden = uuid(4), fixed = uuid(5), unpublished = uuid(6), last = uuid(21)
  const ids = [a,b,c,hidden,fixed,unpublished,last], required = [hidden,fixed]
  const records = Array.from({length: 21}, (_,i) => book(uuid(i+1)))
  records[1].enabled = false; records[2].permissions.can_read = false
  records[3].permissions.can_read = false; records[4].enabled = false; records[5].has_effective_content = false
  const fetch = account(t, path => path.includes("page=2&") ? page(records.slice(20),21,2) : page(records.slice(0,20),21))
  const saved = Promise.withResolvers()
  const d = device(withPersonal(snapshot(7,ids,required), ids.filter(id => id !== fixed)), () => saved.promise)
  t.after(d.library.watch("s",7)); await flush()
  const view = () => d.library.knowledge("s", ""), base = view().scope
  assert.equal(knowledgeAfterCleanup(base, undefined), undefined)
  const known = await selectedBooks("me", base.ids, new AbortController().signal)
  assert.equal(fetch.mock.callCount(),2)
  const next = knowledgeAfterCleanup(base, known)
  assert.deepEqual(next,[a,hidden,fixed,last]); assert.equal(knowledgeSelectionSummary(base,known).unavailable,3)
  const writing = d.library.changeKnowledge("s",base,next)
  assert.deepEqual(view().scope.ids,ids); assert.equal(view().saving,true)
  assert.deepEqual(d.requests[1], ["_monkeyai/session/resources/set", {sessionId:"s", change:{kind:"knowledge_selection",ids:next}, _meta:{expectedRevision:7}}])
  saved.resolve(withPersonal(snapshot(8,next,required), [a,hidden,last]))
  assert.equal(await writing,8); assert.deepEqual(view().scope.ids,next)
  assert.deepEqual(view().scope.independent,[a,hidden,last]); assert.equal(knowledgeAfterCleanup(view().scope,known),undefined)
  assert.equal(d.requests.length,2)
})

test("草稿移除失效项不修改设备默认，全部失效保存明确空范围，不误删专家独有及重叠绑定", async t => {
  const fetch = account(t), d = device(), drafts = composerDrafts(), key = draftKey("me","device","","p")
  t.after(d.library.watch("")); await flush()
  const inherited = d.library.knowledge("", "").scope, known = new Map()
  const empty = knowledgeAfterCleanup(inherited, known)
  assert.deepEqual(empty,[]); assert.deepEqual(inherited.ids,[a,b])
  drafts.update(key, {text:"整理资料", knowledgeIds:selectKnowledge(inherited,empty).ids})
  const restored = composerDrafts().read(key)
  assert.deepEqual(restored.knowledgeIds,[]); assert.equal(restored.text,"整理资料")
  assert.deepEqual(await bindDraftKnowledge(d.ch,"me","",restored.knowledgeIds,active),{kind:"knowledge_selection",ids:[]})
  const expert = d.library.knowledge("","role",[a,b]).scope
  const kept = knowledgeAfterCleanup(expert,known)
  assert.deepEqual(kept,[b,c]); assert.deepEqual(selectKnowledge(expert,kept).ids,[b])
  assert.equal(knowledgeAfterCleanup(undefined,known),undefined)
  assert.equal(fetch.mock.callCount(),0); assert.equal(d.requests.length,0)
})

test("移除失效项时版本已变化则不写入，回执丢失只核对一次，不重放修改", async t => {
  const d = device(snapshot(4,[a,b,c]), () => { throw new Error("中断") })
  t.after(d.library.watch("s",4)); await flush()
  const view = () => d.library.knowledge("s", ""), before = view().scope
  const known = new Map([[a,book(a)]])
  const next = knowledgeAfterCleanup(before,known)
  d.push(snapshot(5,[a,b,c],[c]))
  await assert.rejects(d.library.changeKnowledge("s",before,next), /变化/)
  assert.equal(d.requests.length,1)
  const current = view().scope
  d.setSnapshot(snapshot(5,[a,b,c],[c]))
  await assert.rejects(d.library.changeKnowledge("s",current,knowledgeAfterCleanup(current,known)), /中断/)
  await flush(); assert.equal(view().review,true); assert.deepEqual(view().scope.ids,[a,b,c])
  assert.deepEqual(d.requests.map(r=>r[0]),["_monkeyai/session/resources","_monkeyai/session/resources/set","_monkeyai/session/resources"])
  assert.deepEqual(d.requests[1][1].change.ids,[a,c])
})

test("清空非必选项只提交完整范围，确认时保留个人交集，切换专家后只留下个人选择", async t => {
  const initial = withPersonal(snapshot(5, [a,b,c], [b,c]), [a,b])
  const d = device(initial, () => withPersonal(snapshot(6, [c,b], [c,b]), [b]))
  const view = () => d.library.knowledge("s", "")
  t.after(d.library.watch("s", 5)); await flush()
  const base = view().scope
  assert.equal(await d.library.changeKnowledge("s", base, base.required), 6)
  assert.deepEqual(d.requests[1][1], { sessionId: "s", change: { kind: "knowledge_selection", ids: [b,c] }, _meta: { expectedRevision: 5 } })
  assert.deepEqual(view().scope.independent, [b])
  assert.equal(view().review, false)
  d.push(snapshot(7, [b]))
  assert.deepEqual(view().scope.ids, [b]); assert.deepEqual(view().scope.required, [])
  assert.equal(d.requests.length, 2)
})

test("清空非必选项的回执不能擅自新增或丢弃个人交集，自动读回同一结果仍需核对", async t => {
  for (const overlap of [true, false]) {
    const initial = withPersonal(snapshot(5, [a,b], [b]), overlap ? [a,b] : [a])
    const reply = overlap ? snapshot(6, [b], [b]) : withPersonal(snapshot(6, [b], [b]), [b])
    const d = device(initial, () => reply)
    const view = () => d.library.knowledge("s", "")
    t.after(d.library.watch("s", 5)); await flush()
    d.setSnapshot(reply)
    await assert.rejects(d.library.changeKnowledge("s", view().scope, [b]), /未确认/)
    await flush()
    assert.equal(view().review, true)
    assert.deepEqual(view().scope.independent, overlap ? [] : [b])
    assert.deepEqual(d.requests.map(([method]) => method), ["_monkeyai/session/resources", "_monkeyai/session/resources/set", "_monkeyai/session/resources"])
    d.library.refreshKnowledge("s"); await flush()
    assert.equal(view().review, false)
    assert.equal(d.requests.filter(([method]) => method.endsWith("/set")).length, 1)
  }
})

test("回执丢失后推送须同时确认个人归属，范围相同但归属不同时不能消除提醒", async t => {
  const initial = withPersonal(snapshot(1, [a,b], [b]), [a,b])
  const d = device(initial, () => { throw new Error("中断") })
  const view = () => d.library.knowledge("s", "")
  t.after(d.library.watch("s", 1)); await flush()
  await assert.rejects(d.library.changeKnowledge("s", view().scope, [b,c]), /中断/)
  await flush()
  d.push(withPersonal(snapshot(2, [c,b], [b]), [c]))
  assert.equal(view().review, true)
  d.push(withPersonal(snapshot(3, [c,b], [b]), [c,b]))
  assert.equal(view().review, false)
  assert.deepEqual(view().scope.independent, [c,b])
  assert.equal(d.requests.filter(([method]) => method.endsWith("/set")).length, 1)
})

test("设备明确返回的个人选择漏掉非必选库时，不允许依据矛盾的快照修改范围", async t => {
  const d = device(withPersonal(snapshot(4, [a,b], [b]), [b]))
  t.after(d.library.watch("s", 4)); await flush()
  const view = d.library.knowledge("s", "")
  assert.equal(view.scope, undefined)
  assert.match(view.error, /核对|刷新/)
  assert.equal(d.requests.length, 1)
  d.push(withPersonal(snapshot(5, [a,b], [b]), [a,b]))
  assert.deepEqual(d.library.knowledge("s", "").scope.independent, [a,b])
})

test("历史已知更高版本时不能操作旧快照，切换专家后必选项和失权标识来自新快照", async t => {
  const d = device(snapshot(4,[a],[a])); t.after(d.library.watch("s",4)); await flush()
  const old = d.library.knowledge("s","").scope
  t.after(d.library.watch("s",5)); await flush()
  assert.equal(d.library.knowledge("s","").scope,undefined)
  await assert.rejects(d.library.changeKnowledge("s",old,[a,b]), /变化/)
  const change = snapshot(5,[b,c],[c]); change.preferences.missing_expert_knowledge = true
  d.push(change); d.push(snapshot(4,[a]))
  d.push(snapshot(5,[a],[],{preferencesRevision:3}))
  const view = d.library.knowledge("s","plain")
  assert.deepEqual(view.scope.ids,[b,c]); assert.deepEqual(view.scope.required,[c]); assert.equal(view.scope.missing,true)
  assert.equal(d.requests.some(([method])=>method.endsWith("/set")),false)
})

function invalidateResources(d, revision, extra = {}) {
  receiveDeviceSkills(d.ch, "_monkeyai/session/resources/invalidated", {
    sessionId: "s", instance: 1, configurationRevision: revision, preferencesRevision: revision,
    reason: "resource_view_too_large", ...extra,
  })
}

test("资源失效立即撤下旧选库，相同通知合并一次补读，恢复后只用新版本和必选项", async t => {
  const d = device(snapshot(5, [a]), () => snapshot(7, [b, c], [c]))
  const view = () => d.library.knowledge("s", "")
  t.after(d.library.watch("s", 5)); await flush()
  const old = view().scope, read = Promise.withResolvers()
  d.setSnapshot(read.promise)
  invalidateResources(d, 6); invalidateResources(d, 6)
  assert.equal(view().scope, undefined)
  assert.equal(view().loading, true)
  await assert.rejects(d.library.changeKnowledge("s", old, []), /变化/)
  await flush()
  assert.deepEqual(d.requests.map(r => r[0]), ["_monkeyai/session/resources", "_monkeyai/session/resources"])
  d.push(snapshot(5, [a])); assert.equal(view().scope, undefined)
  read.resolve(snapshot(6, [c], [c])); await flush()
  assert.deepEqual(view().scope.ids, [c]); assert.deepEqual(view().scope.required, [c])
  assert.equal(view().loading, false)
  invalidateResources(d, 6); invalidateResources(d, 5); await flush()
  assert.equal(d.requests.length, 2)
  await d.library.changeKnowledge("s", view().scope, [b,c])
  assert.deepEqual(d.requests[2][1], { sessionId:"s", change:{kind:"knowledge_selection",ids:[b,c]}, _meta:{expectedRevision:6} })
})

test("失效后读回失败或落后于设备的实例和偏好时不展示旧选择，刷新可恢复合法空范围", async t => {
  const d = device(snapshot(5, [a])), view = () => d.library.knowledge("s", "")
  t.after(d.library.watch("s", 5)); await flush()
  d.setSnapshot(null)
  invalidateResources(d, 6, { instance: 2, preferencesRevision: 8 }); await flush()
  assert.equal(view().loading, false); assert.equal(view().scope, undefined)
  assert.match(view().error, /刷新/)
  d.push(snapshot(7, [b], [], { instance: 1, preferencesRevision: 9 }))
  d.push(snapshot(6, [c], [], { instance: 2, preferencesRevision: 7 }))
  assert.equal(view().scope, undefined)
  invalidateResources(d, 6, { instance: 2, preferencesRevision: 8 }); await flush()
  assert.equal(d.requests.length, 2)
  d.setSnapshot(snapshot(6, [], [], { instance: 2, preferencesRevision: 8, preferences:{enabled:{}} }))
  d.library.refreshKnowledge("s"); await flush()
  assert.deepEqual(view().scope.ids, []); assert.equal(view().error, "")
  assert.equal(d.requests.length, 3)
  assert.equal(d.requests.some(([method]) => method.endsWith("/set")), false)
})

test("未打开的会话收到资源失效只在返回后读取，异常或过期通知不影响当前会话", async t => {
  const d = device(snapshot(4, [a]))
  const close = d.library.watch("s", 4); await flush(); close()
  d.setSnapshot(snapshot(9, [b], [], {sessionId:"other"}))
  t.after(d.library.watch("other", 9)); await flush()
  for (const extra of [{ instance: 0 }, { instance: -1 }, {preferencesRevision: 1.5}, { configurationRevision: NaN }, {reason: "unknown"}])
    invalidateResources(d, 7, extra)
  await flush(); assert.deepEqual(d.library.knowledge("s", "").scope.ids, [a])
  invalidateResources(d, 5); await flush()
  assert.equal(d.library.knowledge("s", "").scope, undefined)
  assert.deepEqual(d.library.knowledge("other", "").scope.ids, [b])
  assert.equal(d.requests.length, 2)
  d.setSnapshot(snapshot(5, [c])); t.after(d.library.watch("s", 4)); await flush()
  assert.deepEqual(d.library.knowledge("s", "").scope.ids, [c])
  assert.deepEqual(d.requests.map(r => r[1].sessionId), ["s", "other", "s"])
})

test("写入时收到更高版本的资源失效，旧回执和旧读回均不能解除待核对状态", async t => {
  const write = Promise.withResolvers(), d = device(snapshot(5,[a]), () => write.promise)
  t.after(d.library.watch("s",5)); await flush()
  const view = () => d.library.knowledge("s", "")
  const saving = d.library.changeKnowledge("s", view().scope, [b])
  invalidateResources(d, 7)
  write.resolve(snapshot(6,[b])); await assert.rejects(saving); await flush()
  assert.equal(view().review, true); assert.equal(view().scope, undefined)
  assert.ok(knowledgeSendIssue(d.library, "s", new Set()))
  d.push(snapshot(7,[b])); assert.equal(view().review, false)
  assert.equal(knowledgeSendIssue(d.library, "s", new Set()), "")
  assert.equal(d.requests.filter(([method]) => method.endsWith("/set")).length, 1)
})

test("错会话、旧版本、不同实例、遗漏必选及错误回执只重新读取，不重放修改", async () => {
  for (const reply of [snapshot(6,[b],[b],{sessionId:"other"}), snapshot(5,[b],[b]), snapshot(6,[b],[b],{instance:2}),
    snapshot(6,[b],[b],{instance:undefined}), snapshot(6,[b],[b],{preferencesRevision:NaN}),
    snapshot(6,[b],[b],{preferencesRevision:4}), snapshot(6,[b]), snapshot(6,[a],[b]), snapshot(6,[a,b],[b]), null]) {
    const d = device(snapshot(5,[a,b],[b]), () => reply)
    const stop = d.library.watch("s",5); await flush()
    const base = d.library.knowledge("s","").scope
    await assert.rejects(d.library.changeKnowledge("s",base,[b]))
    await flush()
    assert.deepEqual(d.requests.map(r=>r[0]),["_monkeyai/session/resources","_monkeyai/session/resources/set","_monkeyai/session/resources"])
    assert.deepEqual(d.library.knowledge("s","").scope.ids,[a,b])
    assert.equal(d.library.knowledge("s","").review, true); stop()
  }
})

test("网络中断后只读回实际结果；比保存回执更新的推送不能被覆盖", async t => {
  let write = () => { throw new Error("中断") }
  const d = device(snapshot(1,[a]), () => write())
  t.after(d.library.watch("s",1)); await flush()
  d.setSnapshot(snapshot(2,[b]))
  await assert.rejects(d.library.changeKnowledge("s",d.library.knowledge("s","").scope,[b]), /中断/)
  await flush(); assert.deepEqual(d.library.knowledge("s","").scope.ids,[b])
  assert.equal(d.library.knowledge("s","").review, false)
  write = () => { d.push(snapshot(4,[c])); return snapshot(3,[a]) }
  await assert.rejects(d.library.changeKnowledge("s",d.library.knowledge("s","").scope,[a]), /变化/)
  await flush(); assert.deepEqual(d.library.knowledge("s","").scope.ids,[c])
  assert.equal(d.library.knowledge("s","").review, true)
  assert.equal(d.requests.filter(([method])=>method.endsWith("/set")).length,2)
})

test("收起菜单后未确认提示跟随原会话，只有同实例、升版、范围及必选项都匹配才自动解除", async t => {
  const d = device(snapshot(5,[a,b],[a]), () => { throw new Error("超时") })
  const view = () => d.library.knowledge("s", "")
  const stop = d.library.watch("s",5); await flush()
  await assert.rejects(d.library.changeKnowledge("s",view().scope,[a,c]), /超时/)
  await flush(); stop()
  assert.equal(view().review,true)
  assert.deepEqual(view().scope.ids,[a,b])
  d.setSnapshot(snapshot(6,[a,c],[a],{sessionId:"other"}))
  t.after(d.library.watch("other",6)); await flush()
  assert.equal(d.library.knowledge("other","").review,false)
  assert.equal(d.library.knowledge("","").review,false)
  t.after(d.library.watch("s",5)); await flush()
  for (const update of [snapshot(4,[a,c],[a]), snapshot(5,[a,c],[a]), snapshot(6,[a,c],[a],{instance:0}),
    snapshot(6,[a,c],[a],{preferencesRevision:4}), snapshot(7,[a,c]), snapshot(8,[c],[a])]) {
    d.push(update); assert.equal(view().review,true)
  }
  d.push(snapshot(9,[c,a],[a]))
  assert.equal(view().review,false)
  assert.deepEqual(view().scope.ids,[c,a])
  assert.equal(d.requests.filter(([method])=>method.endsWith("/set")).length,1)
})

test("清空选库的回执丢失时只暂停原会话的新提问，核对成功后不补发消息", async t => {
  const write = Promise.withResolvers(), d = device(snapshot(4, [a]), () => write.promise)
  const interrupted = new Set()
  const issue = (session = "s") => knowledgeSendIssue(d.library, session, interrupted)
  t.after(d.library.watch("s", 4)); await flush()
  assert.equal(issue(), "")
  const saving = d.library.changeKnowledge("s", d.library.knowledge("s", "").scope, [])
  assert.match(issue(), /正在/)
  write.reject(new Error("回执丢失"))
  await assert.rejects(saving, /回执丢失/); await flush()
  assert.match(issue(), /知识库.*核对/)
  assert.equal(issue("other"), ""); assert.equal(issue(""), "")
  assert.deepEqual(d.library.knowledge("s", "").scope.ids, [a])
  d.setSnapshot(null); d.library.refreshKnowledge("s"); await flush()
  assert.match(issue(), /核对/)
  d.setSnapshot(snapshot(5, [a])); d.library.refreshKnowledge("s")
  assert.match(issue(), /核对/); await flush()
  assert.equal(issue(), "")
  assert.equal(d.requests.filter(([method]) => method.endsWith("/set")).length, 1)
  assert.ok(d.requests.every(([method]) => method.startsWith("_monkeyai/session/resources")))
})

test("未确认选库在重连和权限恢复后继续保护原会话，普通聊天不依赖知识库读取成功", async t => {
  const interrupted = new Set(["s"])
  assert.match(knowledgeSendIssue(undefined, "s", interrupted), /授权/)
  assert.equal(knowledgeSendIssue(undefined, "other", interrupted), "")
  const d = device(null)
  d.library.resumeKnowledgeReviews(interrupted)
  t.after(d.library.watch("s")); t.after(d.library.watch("other")); await flush()
  assert.equal(interrupted.size, 0)
  assert.match(knowledgeSendIssue(d.library, "s", interrupted), /核对/)
  assert.equal(knowledgeSendIssue(d.library, "other", interrupted), "")
  d.setSnapshot(snapshot(3, [])); d.library.refreshKnowledge("s"); await flush()
  assert.equal(knowledgeSendIssue(d.library, "s", interrupted), "")
  assert.ok(d.requests.every(([method]) => method === "_monkeyai/session/resources"))
})

test("主动核对需要有效的新读回：失败、低版本、旧偏好和不完整的范围均不能取消提醒", async t => {
  const d = device(snapshot(5,[a]), () => null)
  const view = () => d.library.knowledge("s", "")
  t.after(d.library.watch("s")); await flush()
  await assert.rejects(d.library.changeKnowledge("s",view().scope,[b])); await flush()
  d.push(snapshot(7,[c]))
  for (const result of [null, snapshot(6,[a]), snapshot(7,[c],[],{preferencesRevision:3}), snapshot(7,[c],[b])]) {
    d.setSnapshot(result); d.library.refreshKnowledge("s"); await flush()
    assert.equal(view().review,true)
  }
  d.push(snapshot(7,[c])); assert.equal(view().review,true)
  d.setSnapshot(snapshot(7,[c])); d.library.refreshKnowledge("s"); await flush()
  assert.equal(view().review,false); assert.deepEqual(view().scope.ids,[c])
  assert.equal(d.requests.filter(([method])=>method.endsWith("/set")).length,1)
})

test("核对前后收到同版本推送仍执行只读请求；只接受与最新推送一致的读回", async t => {
  const d = device(snapshot(2,[a]), () => null)
  const view = () => d.library.knowledge("s", "")
  t.after(d.library.watch("s",2)); await flush()
  await assert.rejects(d.library.changeKnowledge("s",view().scope,[b])); await flush()
  for (const id of [b, c]) {
    const read = Promise.withResolvers(), n = d.requests.length
    d.setSnapshot(read.promise); d.library.refreshKnowledge("s")
    d.push(snapshot(3,[c])); await flush()
    assert.deepEqual(d.requests.slice(n), [["_monkeyai/session/resources",{sessionId:"s"}]])
    d.push(snapshot(3,[c])); read.resolve(snapshot(3,[id])); await flush()
    assert.deepEqual(view().scope.ids,[c]); assert.equal(view().review,id !== c)
  }
  assert.equal(d.requests.filter(([method])=>method.endsWith("/set")).length,1)
})

test("推送先于写入回执：匹配时不误报，同版本冲突时不覆盖已收到的选择", async () => {
  for (const id of [b,c]) {
    const write = Promise.withResolvers(), d = device(snapshot(1,[a]), () => write.promise)
    const stop = d.library.watch("s",1); await flush()
    const view = () => d.library.knowledge("s", "")
    const request = d.library.changeKnowledge("s",view().scope,[b])
    d.push(snapshot(2,[id]))
    if (id === b) write.reject(new Error("中断"))
    else write.resolve(snapshot(2,[b]))
    await assert.rejects(request); await flush()
    assert.equal(view().review,id !== b); assert.deepEqual(view().scope.ids,[id])
    assert.equal(d.requests.filter(([method])=>method.endsWith("/set")).length,1)
    stop()
  }
})

test("写入时断线只带回待核对的会话号，重连后按新快照核对，旧回执和其他设备不影响结果", async t => {
  const interrupted = new Set(), write = Promise.withResolvers()
  const old = device(snapshot(8,[a]), () => write.promise)
  old.library.resumeKnowledgeReviews(interrupted)
  t.after(old.library.watch("s",8)); await flush()
  const request = old.library.changeKnowledge("s",old.library.knowledge("s","").scope,[b])
  old.controller.abort()
  assert.deepEqual([...interrupted],["s"])
  assert.equal(old.library.knowledge("s","").scope,undefined)
  const other = device(snapshot(9,[b]))
  other.library.resumeKnowledgeReviews(new Set()); t.after(other.library.watch("s")); await flush()
  assert.equal(other.library.knowledge("s","").review,false)
  const next = device(snapshot(3,[c],[],{instance:2}))
  next.library.resumeKnowledgeReviews(interrupted)
  const view = () => next.library.knowledge("s", "")
  assert.equal(interrupted.size,0); assert.equal(view().scope,undefined); assert.equal(view().review,true)
  t.after(next.library.watch("s",3)); await flush()
  write.resolve(snapshot(9,[b])); await assert.rejects(request); await flush()
  assert.deepEqual(view().scope.ids,[c]); assert.equal(view().review,true)
  next.library.refreshKnowledge("s"); await flush()
  assert.equal(view().review,false); assert.deepEqual(view().scope.ids,[c])
  next.controller.abort(); assert.equal(interrupted.size,0)
  assert.equal(old.requests.filter(([method])=>method.endsWith("/set")).length,1)
  assert.deepEqual(next.requests.map(([method])=>method),Array(2).fill("_monkeyai/session/resources"))
})

test("回执不明后再次断线仍提醒；删除会话或用户重新选库并确认后不再带回提醒", async () => {
  for (const action of ["disconnect","delete","change"]) {
    const interrupted = new Set()
    const d = device(snapshot(1,[a]), ({change}) => change.ids.length ? null : snapshot(2,[]))
    d.library.resumeKnowledgeReviews(interrupted)
    const stop = d.library.watch("s",1); await flush()
    const view = () => d.library.knowledge("s", "")
    await assert.rejects(d.library.changeKnowledge("s",view().scope,[b])); await flush()
    assert.equal(view().review,true)
    if (action === "delete") receiveDeviceSkills(d.ch,"_monkeyai/session/deleted",{sessionId:"s"})
    if (action === "change") assert.equal(await d.library.changeKnowledge("s",view().scope,[]),2)
    assert.equal(view().review,action === "disconnect")
    stop(); d.controller.abort()
    assert.deepEqual([...interrupted],action === "disconnect" ? ["s"] : [])
    assert.equal(d.requests.filter(([method])=>method.endsWith("/set")).length,action === "change" ? 2 : 1)
  }
})

test("只读、断线和被删除的会话绝不按旧范围发起配置写入", async t => {
  const d = device(snapshot(1,[a])); t.after(d.library.watch("s",1)); await flush()
  const base = d.library.knowledge("s","").scope
  d.ch.canWrite = false
  await assert.rejects(d.library.changeKnowledge("s",base,[]))
  d.ch.canWrite = true
  receiveDeviceSkills(d.ch,"_monkeyai/session/deleted",{sessionId:"s"})
  await assert.rejects(d.library.changeKnowledge("s",base,[]))
  d.controller.abort()
  await assert.rejects(d.library.changeKnowledge("s",base,[]))
  assert.equal(d.requests.length,1)
})
