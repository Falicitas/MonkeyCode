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
import { composerDrafts, draftKey } from "../src/pages/client/composer-drafts.ts"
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
test("新对话无需历史会话即可选择专家；通用助理和设计专家置顶，已选项排在其他专家前", () => {
  const v = expertView(expertDirectory(config()), second.id)
  assert.equal(v.missingKnowledge, true)
  const { items, label } = orderedExperts(v.roles, second.id, "")
  assert.equal(label, true)
  assert.deepEqual(
    items.map((i) => i.id),
    ["", designId, second.id, expert.id]
  )
  assert.ok(items[1].issue)
  assert.equal(orderedExperts(v.roles, "", "ｗｒｉｔｅｒ 报告").items[0].name, "文档编辑")
  assert.equal(orderedExperts(v.roles, "", "无此专家").items.length, 0)
  const picked = expertView(expertDirectory(config()), expert.id)
  assert.equal(picked.image, "/a")
  assert.equal(picked.listed.inspect, true)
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
