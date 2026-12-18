import test from "node:test"
import assert from "node:assert/strict"
import { ruleDirectory, projectRules, draftRuleChanges, orderRules } from "../src/lib/device-rules.ts"
import { deviceSkillLibrary, receiveDeviceSkills } from "../src/lib/device-skill-library.ts"
import { createSession } from "../src/lib/device-workspace.ts"
import { composerDrafts, draftKey } from "../src/pages/client/composer-drafts.ts"
const tick = () => new Promise((resolve) => setImmediate(resolve))
const team = "rule/server/team",
  tone = "rule/server/tone",
  other = "rule/server/brief",
  local = "rule/local/my-rules"
const config = () => ({
  viewRevision: 1,
  rulesReady: true,
  resourceSkills: [],
  server: { skills: [], experts: [{ id: "writer", version: "1", available: true }] },
  resourcePreferences: { enabled: { [other]: false } },
  expertSummaries: [{ id: "writer", name: "作家", ruleIds: ["tone", "brief"] }],
  resourceSyncStatus: { rules: { state: "ok" } },
  resourceRules: [
    {
      id: other,
      referenceId: "brief",
      name: "简短",
      content: "给出要点",
      required: false,
      scope: "shared",
      user: { name: "作者" },
    },
    {
      id: tone,
      referenceId: "tone",
      name: "Style",
      name_i18n: { "zh-CN": "行文规范" },
      content: "先给结论",
      required: false,
    },
    { id: team, referenceId: "team", name: "格式", content: "必选项", required: true },
    {
      id: local,
      referenceId: "local/my-rules",
      name: "我的规则",
      content: "本地",
      origin: "local",
      required: false,
    },
  ],
})
const state = (sessionId, revision, enabled = {}, ruleIds = []) => ({
  sessionId,
  configurationRevision: revision,
  instance: 1,
  preferencesRevision: revision,
  preferences: { enabled },
  expert: { id: "writer", ruleIds },
})
const selected = (items) => items.filter((item) => item.selected).map((item) => item.id)
const channel = (options = {}) => ({
  canWrite: true,
  skillConfig: async () => config(),
  request: async (_, p) => state(p.sessionId, 5),
  ...options,
})
test("技能目录同步失败不影响已确认的规则，打开规则面板只回读当前会话", async () => {
  const data = config()
  data.resourceSyncStatus.skills = { state: "error" }
  const calls = []
  const ch = channel({
    skillConfig: async () => data,
    request: async (method, p) => {
      calls.push([method, p.sessionId])
      return state(p.sessionId, 4 + calls.length, { [tone]: calls.length > 1 })
    },
  })
  const lib = deviceSkillLibrary(ch),
    stop = lib.watch("s", 5)
  await tick()
  assert.ok(lib.view("s", "").error)
  assert.equal(lib.view("s", "").catalog, undefined)
  assert.deepEqual(selected(lib.rules("s", "").items), [team])
  lib.openRules("s")
  lib.openRules("s")
  await tick()
  assert.deepEqual(selected(lib.rules("s", "").items), [tone, team])
  assert.deepEqual(calls, Array(2).fill(["_monkeyai/session/resources", "s"]))
  stop()
})
test("默认开关缺少回读确认时停止写入，显式刷新仅同步规则", async () => {
  const reads = []
  let writes = 0
  const ch = channel({
    skillConfig: async (sync, _, kind) => {
      reads.push([sync, kind])
      return config()
    },
    request: async () => {
      writes++
    },
  })
  const lib = deviceSkillLibrary(ch),
    stop = lib.watch("")
  await tick()
  await assert.rejects(lib.changeRuleDefault(tone, true), /未确认/)
  await assert.rejects(lib.changeRuleDefault(tone, true))
  assert.equal(writes, 1)
  await lib.refreshRules()
  assert.equal(lib.rules("", "").error, "")
  assert.deepEqual(reads.at(-1), [true, "rule"])
  assert.equal(writes, 1)
  stop()
})
test("必选优先，显式开关优先于专家，未设置项按当前角色继承", () => {
  const dir = ruleDirectory(config()),
    view = (role, choices) => selected(projectRules(dir, role, choices))
  assert.deepEqual(view(""), [team])
  assert.deepEqual(view("writer"), [tone, team])
  assert.deepEqual(view("writer", { [tone]: false, [other]: true, [team]: false }), [other, team])
  assert.deepEqual(view("", { [other]: true }), [other, team])
  const rows = projectRules(dir, "writer"),
    index = new Map(rows.map((i) => [i.id, i.selected]))
  assert.equal(orderRules(rows, "Ｓｔｙｌｅ 结论", index)[0].name, "行文规范")
  assert.equal(rows[0].owner, "作者")
  assert.equal(rows[3].local, true)
  const before = orderRules(rows, "", index).map((i) => i.id)
  assert.deepEqual(before.slice(0, 2), [team, tone])
  assert.deepEqual(
    orderRules(projectRules(dir, "", { [other]: true }), "", index).map((i) => i.id),
    before
  )
})
test("目录不完整、同步异常和已撤回的选择不得随创建发出，必选项不发写入", () => {
  for (const bad of [
    { rulesReady: false },
    { resourceRules: undefined },
    { resourceSyncStatus: { rules: { state: "error" } } },
    { resourceRules: [{ ...config().resourceRules[0], referenceId: "other" }] },
  ])
    assert.throws(() => draftRuleChanges(ruleDirectory({ ...config(), ...bad }), { [other]: true }))
  for (const key of ["rule/server/removed", "skill/server/tone", team])
    assert.throws(() => draftRuleChanges(ruleDirectory(config()), { [key]: false }))
  assert.deepEqual(draftRuleChanges(ruleDirectory(config()), { [team]: true }), [])
})
test("新对话草稿隔离账号、设备和项目，恢复显式关闭，已有会话不读草稿规则", () => {
  const data = new Map(),
    old = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k) => data.get(k), setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) },
  })
  try {
    const key = draftKey("u", "d", "", "p"),
      d = composerDrafts()
    d.update(key, {
      ruleChoices: { [tone]: false, [local]: true, "skill/server/no": true, "rule/server/../x": true },
    })
    const saved = composerDrafts()
    assert.deepEqual(saved.read(key).ruleChoices, { [tone]: false, [local]: true })
    for (const other of [
      draftKey("u", "d", "s", ""),
      draftKey("v", "d", "", "p"),
      draftKey("u", "e", "", "p"),
      draftKey("u", "d", "", "q"),
    ])
      assert.equal(saved.read(other).ruleChoices, undefined)
    const chat = draftKey("u", "d", "s", "")
    data.set(chat, data.get(key))
    assert.equal(saved.read(chat).ruleChoices, undefined)
    saved.update(key, { ruleChoices: undefined })
    assert.equal(data.has(key), false)
  } finally {
    if (old) Object.defineProperty(globalThis, "localStorage", old)
    else delete globalThis.localStorage
  }
})
test("创建只附加独立规则和技能选择，不发单独配置或消息，不把正文写入会话", async () => {
  const calls = [],
    ch = channel({
      request: async (...args) => {
        calls.push(args)
        return { sessionId: "a" }
      },
    }),
    lib = deviceSkillLibrary(ch)
  const changes = await lib.draftRules({ [tone]: false, [local]: true })
  assert.equal(calls.length, 0)
  const skill = { kind: "resource", id: "skill/server/a", enabled: true }
  await createSession(ch, undefined, { mode: "auto", expertId: "writer" }, undefined, "", [skill, ...changes])
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], "session/new")
  assert.equal(calls[0][1]._meta.profile, "writer")
  assert.deepEqual(calls[0][1]._meta.resourceChanges, [
    skill,
    { kind: "resource", id: tone, enabled: false },
    { kind: "resource", id: local, enabled: true },
  ])
})
test("专家清单只影响同版本草稿；已有会话不套用全局默认、其他会话或较旧推送", async () => {
  const configData = config()
  const ch = channel({
      skillConfig: async () => configData,
      request: async (_, p) => state(p.sessionId, 5, {}, ["brief"]),
    }),
    lib = deviceSkillLibrary(ch),
    watch = lib.watch("a", 5)
  await tick()
  const active = () => selected(lib.rules("a", "writer").items),
    draft = () => selected(lib.rules("", "writer").items)
  assert.deepEqual(active(), [other, team])
  assert.deepEqual(draft(), [tone, team])
  lib.previewExpert("writer", "old", [], [])
  assert.deepEqual(draft(), [tone, team])
  lib.previewExpert("writer", "1", [], [])
  assert.deepEqual(draft(), [team])
  assert.deepEqual(active(), [other, team])
  assert.equal(lib.rules("b", "writer").items.length, 0)
  const push = (s) => receiveDeviceSkills(ch, "_monkeyai/session/resources/changed", s)
  push({
    ...state("a", 8, { [tone]: true }, []),
    snapshot: { revision: 3, items: [{ id: tone, kind: "rule", reason: "filtered" }] },
  })
  push(state("a", 6, { [tone]: false }))
  assert.deepEqual(active(), [tone, team])
  assert.equal(lib.rules("a", "").items.find((r) => r.id === tone).issue, "受会话策略限制")
  assert.equal(lib.rules("a", "", undefined, 9).items.length, 0)
  configData.server.experts[0].version = "2"
  configData.viewRevision++
  await lib.refreshRules()
  assert.deepEqual(draft(), [tone, team])
  watch()
})
test("默认偏好只提交一次并回读，必选、本机和未授权项目禁止改写，现有会话保持独立", async () => {
  const calls = [],
    directory = config(),
    abort = new AbortController(),
    reads = []
  const ch = channel({
    connectionSignal: abort.signal,
    skillConfig: async (sync, _, kind) => {
      reads.push([sync, kind])
      return directory
    },
    request: async (m, p) => {
      if (m === "_monkeyai/session/resources") return state("a", 5)
      calls.push([m, p])
      directory.resourcePreferences.enabled[p.change.id] = p.change.enabled
      directory.viewRevision++
    },
  })
  const lib = deviceSkillLibrary(ch),
    stop = lib.watch("a")
  await tick()
  for (const k of [team, local, "rule/server/none"]) await assert.rejects(lib.changeRuleDefault(k, true))
  await lib.changeRuleDefault(tone, true)
  assert.deepEqual(calls, [
    ["_monkeyai/resources/preferences/change", { change: { kind: "resource", id: tone, enabled: true } }],
  ])
  assert.deepEqual(reads.at(-1), [false, "rule"])
  assert.deepEqual(selected(lib.rules("", "").items), [tone, team])
  assert.deepEqual(selected(lib.rules("a", "").items), [team])
  ch.canWrite = false
  await assert.rejects(lib.changeRuleDefault(tone, false))
  abort.abort()
  assert.equal(lib.rules("", "").items.length, 0)
  stop()
})
test("会话开关带确认版本，忙碌、必选和跨会话不能写入；只提交单项变更", async () => {
  const pending = Promise.withResolvers(),
    calls = []
  const ch = channel({
      request: async (m, p) => {
        if (m === "_monkeyai/session/resources") return state(p.sessionId, 5)
        calls.push([m, p])
        return pending.promise
      },
    }),
    lib = deviceSkillLibrary(ch),
    stop = lib.watch("a", 5)
  await tick()
  await assert.rejects(lib.changeRule("a", team, false, 5))
  await assert.rejects(lib.changeRule("b", tone, true, 5))
  await assert.rejects(lib.changeRule("a", tone, true, 6))
  const write = lib.changeRule("a", tone, true, 5)
  assert.equal(lib.rules("a", "").writing, tone)
  await assert.rejects(lib.changeRule("a", other, true, 5))
  pending.resolve(state("a", 6, { [tone]: true }))
  await write
  assert.deepEqual(selected(lib.rules("a", "").items), [tone, team])
  assert.deepEqual(calls, [
    [
      "_monkeyai/session/resources/set",
      { sessionId: "a", change: { kind: "resource", id: tone, enabled: true }, _meta: { expectedRevision: 5 } },
    ],
  ])
  stop()
})
test("回执串会话、失败或版本落后时只回读，未确认期间阻止再次写入", async () => {
  for (const bad of [state("b", 6, { [tone]: true }), state("a", 4, { [tone]: true }), undefined]) {
    let writes = 0,
      reads = 0
    const ch = channel({
        request: async (m) => {
          if (m === "_monkeyai/session/resources") {
            reads++
            if (reads === 2) throw new Error("无回执")
            return state("a", reads === 1 ? 5 : 6, { [tone]: reads > 1 })
          }
          writes++
          if (!bad) throw new Error("未知结果")
          return bad
        },
      }),
      lib = deviceSkillLibrary(ch),
      stop = lib.watch("a")
    await tick()
    await assert.rejects(lib.changeRule("a", tone, true, 5))
    await tick()
    assert.equal(lib.rules("a", "").unconfirmed, true)
    await assert.rejects(lib.changeRule("a", tone, true, 5))
    await lib.refreshRules("a")
    assert.equal(lib.rules("a", "").unconfirmed, false)
    assert.deepEqual(selected(lib.rules("a", "").items), [tone, team])
    assert.equal(writes, 1)
    assert.equal(reads, 3)
    stop()
  }
})
