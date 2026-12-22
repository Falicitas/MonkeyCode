import assert from "node:assert/strict"
import test from "node:test"
import {
  expertDirectory,
  expertRole,
  expertView,
  orderedExperts,
  designId,
  expertFailure,
} from "../src/lib/device-experts.ts"
import { deviceSkillLibrary, receiveDeviceSkills } from "../src/lib/device-skill-library.ts"
import { configureComposer } from "../src/lib/device-composer-options.ts"
import { deviceDesign } from "../src/lib/device-design.ts"
import { createSession, readHistory, sessionFieldFeed } from "../src/lib/device-workspace.ts"
import { composerDrafts, draftKey, toggleDesignCategory } from "../src/pages/client/composer-drafts.ts"
const tick = () => new Promise((resolve) => setImmediate(resolve))
test("凭证错误提供管理连接器入口，知识库与版本异常不引导重新授权", () => {
  assert.equal(
    expertFailure('required connector provider "calendar" has no connected instance').section,
    "connectors"
  )
  assert.equal(
    expertFailure('required connector provider "c7b5d0e2-4a1f-4f3e-9b2a-0d6e8c5f1a73" has no supplied server')
      .section,
    "experts"
  )
  assert.equal(expertFailure("expert_switch_state_conflict").section, undefined)
  assert.equal(expertFailure("其他消息"), undefined)
})
test("未准备的专家只采用同版本草稿技能，更新目录撤回预览，不影响会话选择", async () => {
  const list = config()
  list.expertSummaries[0] = { ...expert, skills: [] }
  const ch = { canWrite: true, skillConfig: async () => list, request: async () => state("a") }
  const lib = deviceSkillLibrary(ch),
    stop = lib.watch(""),
    close = lib.watch("a")
  await tick()
  const items = () => lib.view("", expert.id).catalog.items
  const pick = [{ id: "book", name: "writer" }]
  lib.previewExpert(expert.id, "old", pick)
  assert.equal(items().length, 0)
  lib.previewExpert(expert.id, "v1", pick)
  assert.equal(items()[0].command, "writer")
  assert.equal(items()[0].fixed, true)
  assert.equal(lib.view("a", expert.id).catalog.items[0].command, "write")
  list.server.experts[0].version = "v2"
  list.viewRevision++
  await lib.refreshExperts()
  assert.equal(items().length, 0)
  stop()
  close()
})
test("管理页刷新专家时，任务草稿和聊天同步进入待确认状态；失败后手动重试才采用更新", async t => {
  const changes = [], request = Promise.withResolvers()
  let current = config()
  const channel = {
    canWrite: true,
    skillConfig: async (sync, signal, kind) => {
      changes.push([sync, kind])
      return current
    },
    request: () => assert.fail("草稿不能读写真实会话"),
  }
  const library = deviceSkillLibrary(channel)
  t.after(library.watch(""))
  await tick()
  const draft = () => library.experts("", expert.id)
  const before = library.snapshot()
  current = request.promise
  const refreshing = library.refreshExperts()
  assert.ok(library.snapshot() > before)
  assert.equal(draft().loading, true)
  assert.equal(library.experts("chat", expert.id).refreshing, true)
  assert.equal(draft().listed.id, expert.id)
  request.reject(new Error("同步失败"))
  await assert.rejects(refreshing, /同步失败/)
  assert.ok(draft().error)
  assert.equal(draft().loading, false)
  assert.equal(draft().deleted, false)
  assert.equal(draft().name, "文档编辑")
  current = { ...config(), viewRevision: 2, expertSummaries: [second], server: { skills: [], experts: [] } }
  await library.refreshExperts()
  assert.equal(draft().deleted, true)
  assert.equal(draft().refreshing, false)
  assert.equal(draft().error, "")
  assert.deepEqual(changes, [[false, undefined], [true, "expert"], [true, "expert"]])
})

test("迟到的专家同步失败不覆盖后一次成功；仅在目录明确移除时标已删除", async t => {
  const old = Promise.withResolvers()
  let current = config()
  const library = deviceSkillLibrary({ canWrite: true, skillConfig: async () => current })
  t.after(library.watch(""))
  await tick()
  current = old.promise
  const first = library.refreshExperts()
  current = { ...config(), viewRevision: 3, expertSummaries: [{ ...expert, available: false }], server: { skills: [], experts: [] } }
  await library.refreshExperts()
  old.reject(new Error("旧请求失败"))
  await assert.rejects(first, /旧请求失败/)
  const view = library.experts("", expert.id)
  assert.equal(view.loading, false)
  assert.equal(view.error, "")
  assert.equal(view.listed, undefined)
  assert.equal(view.deleted, false)
})

test("已确认删除的提示保留至完整目录恢复，断开连接后清除", async () => {
  const abort = new AbortController(),
    list = config()
  list.expertSummaries = []
  list.server.experts = []
  const ch = {
      connectionSignal: abort.signal,
      canWrite: true,
      skillConfig: async () => list,
      request: async () => state("a"),
    },
    lib = deviceSkillLibrary(ch),
    close = lib.watch("a")
  await tick()
  assert.equal(lib.experts("a", expert.id).deleted, true)
  list.resourceSyncStatus.experts.state = "syncing"
  list.viewRevision++
  await lib.refreshExperts()
  assert.equal(lib.experts("a", expert.id).deleted, true)
  list.expertSummaries = [expert]
  list.resourceSyncStatus.experts.state = "ok"
  list.viewRevision++
  await lib.refreshExperts()
  assert.equal(lib.experts("a", expert.id).deleted, false)
  close()
  abort.abort()
  assert.equal(lib.experts("a", expert.id).roles.length, 0)
})
const expert = {
  id: "expert-a",
  name: "Writer",
  description: "Reports",
  name_i18n: { "zh-CN": "文档编辑" },
  description_i18n: { "zh-CN": "整理报告" },
  avatar_path: "/a",
  skills: [{ id: "skill/server/key", name: "write", description: "写作" }],
}
const second = { id: "expert-b", name: "翻译", missingKnowledgeAccess: true }
const config = () => ({
  viewRevision: 1,
  resourceSkills: [],
  server: { skills: [], experts: [{ id: expert.id, available: true, prepared: false, version: "v1" }] },
  experts: [],
  expertIssues: {},
  expertSummaries: [expert, second, { id: designId, name: "设计专家" }],
  resourceSyncStatus: { experts: { state: "ok" } },
})
const state = (sessionId, revision = 5, name = "当前编辑") => ({
  sessionId,
  instance: 1,
  configurationRevision: revision,
  preferences: { enabled: {}, missing_expert_knowledge: true },
  expert: { id: expert.id, name, skills: expert.skills },
})
test("普通专家仅在服务端可用且尚未准备时，将编译占位交给清单核对", () => {
  const list = config(), info = list.server.experts[0]
  const role = () => expertDirectory(list).roles.get(expert.id)
  list.expertIssues[expert.id] = "expert_unavailable"
  assert.equal(role().issue, undefined)
  assert.equal(role().inspect, true)
  assert.equal(role().version, "v1")
  info.available = false
  assert.ok(role().issue)
  info.available = true
  info.prepared = true
  assert.ok(role().issue)
  info.prepared = false
  for (const [error, label] of [["expert_skill_unavailable", /技能/], ["expert_rule_unavailable", /规则/]]) {
    list.expertIssues[expert.id] = error
    assert.match(role().issue, label)
  }
  list.expertIssues[expert.id] = "expert_unavailable"
  list.server.experts = []
  assert.ok(role().issue)
})
test("资源快照先于历史确认新角色时，头像、菜单选中项和名称一起切换；缺详情不清空身份", async () => {
  const ch = { canWrite: true, skillConfig: async () => config(), request: async () => state("s", 7) }
  const lib = deviceSkillLibrary(ch), stop = lib.watch("s", 5)
  await tick()
  const view = lib.experts("s", second.id, 5)
  assert.equal(view.id, expert.id)
  assert.equal(view.name, "当前编辑")
  assert.equal(view.listed.id, expert.id)
  assert.equal(view.image, "/a")
  assert.equal(lib.experts("s", second.id, 8).id, second.id)
  assert.equal(lib.experts("other", second.id, 5).id, second.id)
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", { ...state("s", 8), expert: undefined })
  assert.equal(lib.experts("s", second.id, 8).name, second.name)
  stop()
})
test("创建携带专家角色，重开和推送均识别精简切换状态；迟到的旧配置不回退身份", async () => {
  const calls = [], session = { id: "s", expertId: expert.id, configurationRevision: 6 }
  const ch = { canWrite: true, request: async (...args) => { calls.push(args); return { sessionId: "s" } },
    history: async () => ({ session, messages: [], eventSeq: 9, expertSwitchPending: true }) }
  await createSession(ch, undefined, { mode: "auto", expertId: expert.id })
  assert.equal(calls[0][0], "session/new")
  assert.equal(calls[0][1]._meta.profile, expert.id)
  const page = await readHistory(ch, "s"), feed = sessionFieldFeed()
  assert.equal(page.config.pendingExpertSwitch, true)
  assert.equal(feed.snapshot(page.sessionFields, page.eventSeq).config.pendingExpertSwitch, true)
  const switched = feed.update({ eventSeq: 11, state: { expertId: second.id, configurationRevision: 7 }, expertSwitchPending: false })
  assert.equal(switched.config.expertId, second.id)
  assert.ok(!switched.config.pendingExpertSwitch)
  const stale = feed.update({ eventSeq: 12, state: { ...session, status: "running" }, expertSwitchPending: true })
  assert.equal(stale.config.expertId, second.id)
  assert.ok(!stale.config.pendingExpertSwitch)
  assert.equal(feed.update({ eventSeq: 13, state: {}, expertSwitchPending: true }).config.pendingExpertSwitch, true)
  assert.equal(calls.length, 1)
})

test("专家菜单置顶项之后优先当前角色，其余按名称自然排序，同名按编号排序", () => {
  const roles = [["z", "测试10"], ["b", "测试2"], ["a", "测试2"], ["c", "测试20"]]
    .map(([id, name]) => ({ id, name, search: name }))
  const result = orderedExperts(roles, "c", "测试")
  assert.deepEqual(result.items.map(item => item.id), ["c", "a", "b", "z"])
  assert.equal(result.label, false)
})

test("通用助理和设计专家置顶，设计专家可搜索，设备不支持时置灰", () => {
  const v = expertView(expertDirectory(config()), second.id)
  assert.equal(v.missingKnowledge, true)
  const { items, label } = orderedExperts(v.roles, second.id, "")
  assert.equal(label, true)
  assert.deepEqual(
    items.map((i) => i.id),
    ["", designId, second.id, expert.id]
  )
  assert.deepEqual(orderedExperts(v.roles, designId, "设计专家").items.map(i => i.id), [designId])
  assert.equal(items[1].disabled, true)
  assert.equal(items[1].issue, undefined)
  assert.equal(orderedExperts(v.roles, "", "ｗｒｉｔｅｒ 报告").items[0].name, "文档编辑")
  assert.equal(orderedExperts(v.roles, "", "无此专家").items.length, 0)
  const picked = expertView(expertDirectory(config()), expert.id)
  assert.equal(picked.image, "/a")
  assert.equal(picked.listed.inspect, true)
})
const designStatus = {
  id: "design", servers: [designId, "monkeyai-design-write"], state: "ready",
  remoteTools: { [designId]: ["design_catalog"] },
}
const designMeta = {
  capabilityWrites: { version: 2, maxBytes: 20 * 1024 * 1024 },
  operations: { version: 1, methods: ["_monkeyai/capabilities/invoke"] },
  capabilities: { design: designStatus },
}
test("直达已有设计会话不等待未请求的专家目录，首页和打开的菜单仍等完整目录", async t => {
  const pending = Promise.withResolvers()
  let reads = 0
  const ch = { canWrite: true, resourceViews: true, design: { available: () => true },
    skillConfig: async () => { reads++; return pending.promise },
    request: async method => method === "_monkeyai/session/subscribe"
      ? { sessionId: "s", instance: 1, configurationRevision: 5, summarySeq: 1, status: "ready", expert: { id: designId, name: "设计专家" } }
      : { ...state("s"), expert: { id: designId, name: "设计专家" } } }
  const lib = deviceSkillLibrary(ch)
  t.after(lib.watch("s", 5, true))
  await tick()
  const view = () => lib.experts("s", designId, 5)
  assert.equal(view().id, designId)
  assert.equal(view().loading, false)
  assert.equal(lib.experts("", designId).loading, true)
  assert.equal(reads, 0)
  t.after(lib.watch("s", 5))
  await tick()
  assert.equal(view().loading, true)
  pending.resolve(config()); await tick()
  assert.equal(view().loading, false)
  assert.equal(reads, 1)
})

test("专家技能角标与完整菜单都不计固定技能，规则和连接器的统计不变", async t => {
  const fixed = { id: "key", origin: "account", locked: true }
  const optional = { id: "other", origin: "account" }
  const summary = (seq, items) => ({ sessionId: "s", instance: 1, configurationRevision: 5, summarySeq: seq,
    status: "ready", expert: { id: expert.id, name: expert.name }, selection: {
      skill: { complete: true, count: items.length, items },
      rule: { complete: true, count: 1, items: [fixed] }, connector: { complete: true, count: 1, items: [fixed] },
    } })
  const list = config()
  list.server.skills.push({ id: "other", resourceId: "skill/server/other", name: "other", version: "1" })
  const detail = state("s")
  detail.preferences.enabled["skill/server/other"] = true
  const ch = { canWrite: true, resourceViews: true, skillConfig: async () => list,
    request: async method => method === "_monkeyai/session/subscribe" ? summary(1, [fixed]) : detail }
  const lib = deviceSkillLibrary(ch)
  t.after(lib.watch("s", 5, true)); await tick()
  const count = () => lib.resourceCounts("s", 5)?.selectableSkills
  assert.equal(count(), 0)
  assert.equal(lib.resourceCounts("s", 5).rules, 1)
  assert.equal(lib.resourceCounts("s", 5).connectors, 1)
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", summary(2, [optional, fixed]))
  assert.equal(count(), 1)
  const close = lib.watch("s", 5); await tick()
  const menu = lib.view("s", expert.id).catalog.catalog
  assert.equal(menu.filter(item => item.fixed).length, 1)
  assert.equal(menu.filter(item => item.enabled && !item.fixed).length, count())
  close()
  assert.equal(count(), 1)
  const partial = summary(3, [])
  partial.selection.skill = { count: 99, complete: false, items: [] }
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", partial)
  assert.equal(lib.resourceCounts("s", 5).skills, 99)
  assert.equal(count(), undefined, "未返回锁定明细时不能把总数当成自选数")
})

test("设计专家检查文件读写、会话控制、命令协议和设备实际开放的工具", () => {
  const ch = { canWrite: true, fileGrant: true, request: async () => undefined }
  for (const grant of [{ canWrite: false }, { fileGrant: false }])
    assert.equal(deviceDesign({ ...ch, ...grant }, designMeta, true), undefined)
  assert.equal(deviceDesign(ch, designMeta, false), undefined)
  for (const patch of [{ operations: { version: 1, methods: [] } }, { capabilityWrites: { version: 1, maxBytes: 1024 } },
    { capabilityWrites: { version: 2, maxBytes: 20 * 1024 * 1024 + 1 } }])
    assert.equal(deviceDesign(ch, { ...designMeta, ...patch }, true), undefined)
  const available = patch => deviceDesign(ch, {
    ...designMeta, capabilities: { design: { ...designStatus, ...patch } },
  }, true).available()
  for (const patch of [{ servers: [designId] }, { remoteTools: {} }, { state: "degraded" }, { available: false }])
    assert.equal(available(patch), false)
  assert.equal(available({ available: false, reason: "engine_not_started" }), true)
  assert.equal(available({ remoteTools: undefined }), true)
})

test("分类按原始作品类型创建任务，设备只支持图片时不能误发视频或演示文稿", async () => {
  const requests = []
  const ch = { canWrite: true, fileGrant: true, request: async (method, params) => {
    if (method === "session/new") requests.push(params._meta)
    return { sessionId: "s" }
  } }
  ch.design = deviceDesign(ch, designMeta, true)
  const submit = designCategory => createSession(ch, undefined, { mode: "auto", expertId: designId, designCategory })
  for (const [category, type] of Object.entries({ poster: "image", logo: "image", image: "image", prototype: "prototype", pptx: "slide_deck", video: "video" })) {
    await submit(category)
    const meta = requests.at(-1)
    assert.equal(meta.profile, designId)
    assert.deepEqual(meta.capabilities.design, {
      designType: type, designTypeSource: "user", initialArtifactType: category,
      templateRef: null, designSystemRef: null, styleRef: null, mediaModelId: null,
    })
  }
  const changes = []
  const off = ch.design.subscribe(() => changes.push(ch.design.mode()))
  ch.design.update({ revision: 1, capabilities: [{ ...designStatus,
    remoteTools: { [designId]: ["design_catalog", "canvas_create_image"] },
  }] })
  for (const category of ["prototype", "pptx", "video"]) await assert.rejects(submit(category), /设计专家/)
  for (const category of ["poster", "logo", "image"]) await submit(category)
  assert.equal(requests.length, 9)
  ch.design.update({ revision: 2, capabilities: [designStatus] })
  assert.deepEqual(changes, ["images", "full"])
  off()
})

test("设计分类切换保留手选角色，再点取消；普通助理与手选设计专家都可恢复", () => {
  for (const expertId of [undefined, expert.id, designId]) {
    const draft = { text: "保留草稿", expertId }
    const poster = { ...draft, ...toggleDesignCategory(draft, "poster") }
    const video = { ...poster, ...toggleDesignCategory(poster, "video") }
    assert.equal(video.expertId, designId)
    assert.equal(video.designShortcut.category, "video")
    const cleared = { ...video, ...toggleDesignCategory(video, "video") }
    assert.equal(cleared.expertId, expertId)
    assert.equal(cleared.designShortcut, undefined)
    assert.equal(cleared.text, draft.text)
  }
})

test("设计专家随设备能力更新；旧快照不能覆盖推送，失效后禁止新建和切入、允许切出", async () => {
  const reads = Promise.withResolvers(), calls = [], controller = new AbortController()
  const ch = { canWrite: true, fileGrant: true, connectionSignal: controller.signal, skillConfig: async () => config(),
    request: async (method, params) => {
      if (method === "_monkeyai/capabilities/list") return reads.promise
      calls.push({ method, params })
      return { sessionId: "s" }
    } }
  ch.design = deviceDesign(ch, designMeta, true)
  const lib = deviceSkillLibrary(ch), stop = lib.watch("")
  await tick()
  const view = () => lib.experts("", designId)
  assert.ok(view().listed && !view().listed.disabled && !view().listed.issue)
  const choice = { expertId: designId, mode: "auto" }
  await createSession(ch, undefined, choice, { mediaModels: { image: "image-model" } })
  assert.equal(calls[0].method, "session/new")
  const meta = calls[0].params._meta
  assert.equal(meta.profile, designId)
  assert.deepEqual(meta.capabilities.design, { templateRef: null, designSystemRef: null, styleRef: null, mediaModelId: null })
  assert.equal(meta.mediaModels.image, "image-model")
  await configureComposer(ch, "s", 1, { expertId: designId })
  assert.equal(calls[1].params.expertId, designId)
  const changes = [], off = ch.design.subscribe(() => changes.push(ch.design.available()))
  ch.design.update({ revision: 4, capabilities: [] })
  reads.resolve({ revision: 4, capabilities: [designStatus] })
  await tick()
  ch.design.update({ revision: 3, capabilities: [designStatus] })
  assert.equal(view().roles.find(role => role.id === designId).disabled, true)
  await assert.rejects(createSession(ch, undefined, choice), /设计专家/)
  await assert.rejects(configureComposer(ch, "s", 2, { expertId: designId }), /设计专家/)
  assert.equal(calls.length, 2)
  await configureComposer(ch, "s", 2, { expertId: "" })
  await createSession(ch, undefined, { mode: "auto", expertId: expert.id })
  assert.equal(calls[3].params._meta.capabilities, undefined)
  ch.design.update({ revision: 5, capabilities: [designStatus] })
  assert.ok(!view().listed.disabled)
  assert.deepEqual(changes, [false, true])
  off(); stop(); controller.abort()
  assert.equal(ch.design.available(), false)
})

test("不把目录同步中、读取失败、依赖缺失或当前不可选误判为删除", () => {
  const absent = { ...config(), expertSummaries: [], server: { experts: [], skills: [] } }
  const deleted = (c) => expertView(expertDirectory(c), expert.id).deleted
  assert.equal(deleted(absent), true)
  for (const phase of ["syncing", "error", "idle"])
    assert.equal(deleted({ ...absent, resourceSyncStatus: { experts: { state: phase } } }), false)
  assert.equal(deleted({ ...absent, expertIssues: { [expert.id]: "expert_skill_unavailable" } }), false)
  assert.equal(deleted({ ...absent, experts: [expert] }), false)
  assert.equal(deleted({ ...config(), expertSummaries: [] }), false)
  assert.equal(expertView(undefined, expert.id, expertRole(second)).name, expert.id)
})
test("设备目录同时用于技能和专家；会话快照不倒退，跨会话、跨设备不复用角色", async () => {
  const calls = [],
    abort = new AbortController()
  const ch = {
    canWrite: true,
    connectionSignal: abort.signal,
    skillConfig: async (sync, _signal, kind) => {
      calls.push([sync, kind])
      return config()
    },
    request: async (method, { sessionId }) => {
      assert.equal(method, "_monkeyai/session/resources")
      return state(sessionId)
    },
  }
  const lib = deviceSkillLibrary(ch),
    home = lib.watch(""),
    chat = lib.watch("a", 5)
  await tick()
  assert.equal(lib.experts("", expert.id).name, "文档编辑")
  assert.equal(lib.experts("a", expert.id, 5).name, "当前编辑")
  assert.equal(lib.experts("b", expert.id, 5).name, "文档编辑")
  assert.equal(lib.experts("a", expert.id, 6).name, "文档编辑")
  assert.equal(lib.experts("a", expert.id, 5).missingKnowledge, true)
  assert.equal(lib.view("", expert.id).catalog.items[0].fixed, true)
  assert.equal(lib.view("", second.id).catalog.items.length, 0)
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", state("a", 7, "较新身份"))
  receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", state("a", 6, "迟到身份"))
  assert.equal(lib.experts("a", expert.id, 5).name, "较新身份")
  assert.equal(calls.length, 1)
  await lib.refreshExperts()
  assert.deepEqual(calls[1], [true, "expert"])
  abort.abort()
  assert.equal(lib.experts("", expert.id).roles.length, 0)
  home()
  chat()
})
test("专家切换只提交当前会话、明确选择和版本；不发送任务、不改独立规则", async () => {
  const calls = [],
    ch = { canWrite: true, request: async (...args) => calls.push(args) }
  await configureComposer(ch, "session", 4, { expertId: expert.id })
  await configureComposer(ch, "session", 5, { expertId: "" })
  assert.deepEqual(calls, [
    ["_monkeyai/session/expert/set", { sessionId: "session", expertId: expert.id, _meta: { expectedRevision: 4 } }],
    ["_monkeyai/session/expert/set", { sessionId: "session", expertId: "", _meta: { expectedRevision: 5 } }],
  ])
  await assert.rejects(configureComposer({ ...ch, canWrite: false }, "a", 6, { expertId: expert.id }))
  assert.equal(calls.length, 2)
})
test("草稿按账号、设备和项目保留选择，既有会话只用设备确认身份", () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
    data = new Map()
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k) => data.get(k), setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) },
  })
  try {
    const key = draftKey("u", "d", "", "p"),
      drafts = composerDrafts()
    drafts.update(key, { text: "第一段", expertId: expert.id, skillChoices: { "skill/key": true } })
    drafts.update(key, { expertId: second.id })
    const restored = composerDrafts()
    assert.equal(restored.read(key).expertId, second.id)
    assert.equal(restored.read(key).text, "第一段")
    assert.deepEqual(restored.read(key).skillChoices, { "skill/key": true })
    restored.update(key, toggleDesignCategory(restored.read(key), "pptx"))
    const reload = composerDrafts()
    assert.deepEqual(reload.read(key).designShortcut, { category: "pptx", previousExpert: second.id })
    reload.update(key, { expertId: expert.id })
    assert.equal(reload.read(key).designShortcut, undefined)
    assert.equal(composerDrafts().read(key).designShortcut, undefined)
    for (const k of [draftKey("v", "d", "", "p"), draftKey("u", "e", "", "p"), draftKey("u", "d", "", "q")])
      assert.equal(restored.read(k).expertId, undefined)
    const session = draftKey("u", "d", "s", "")
    data.set(session, data.get(key))
    assert.equal(restored.read(session).expertId, undefined)
    restored.update(key, { expertId: undefined })
    assert.equal(composerDrafts().read(key).expertId, undefined)
  } finally {
    if (old) Object.defineProperty(globalThis, "localStorage", old)
    else delete globalThis.localStorage
  }
})
