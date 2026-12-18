import test from "node:test"
import assert from "node:assert/strict"
import { setImmediate as tick } from "node:timers/promises"
import { knowledgeConnectorId } from "../src/lib/device-connectors.ts"
import { deviceSkillLibrary } from "../src/lib/device-skill-library.ts"
import { confirmsSave, scheduleInput } from "../src/lib/schedule-draft.ts"
import { exceedsCaptureLimit, exceedsResourceLimit, independentResources, readScheduleOrigin, scheduleOriginChoices, watchScheduleOrigin } from "../src/lib/schedule-origin-resources.ts"
import { scheduleResources, scheduleRuleActions } from "../src/lib/schedule-resources.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }

const target = { id: "chat", project: "docs", expert: "writer", revision: 3 }
const rule = "rule/server/tone"
const directory = { rules: [{ id: rule, required: false }, { id: "rule/server/forced", required: true },
  { id: "rule/server/expert", required: false }], local: ["local"] }
const page = (prefs = {}, fields = {}) => ({ readingPage: true, session: {
  id: "chat", projectId: "docs", expertId: "writer", configurationRevision: 4, resourcePreferencesRevision: 2,
  resourcePreferences: { enabled: {}, tool_states: {}, connector_bindings: {}, builtin_tools: {}, ...prefs }, ...fields,
} })
const read = (prefs, fields) => readScheduleOrigin(page(prefs, fields), target)
const resource = (id, enabled) => ({ kind: "resource", id, enabled })
const skills = (...ids) => ({ kind: "skill_selection", ids })
const tool = (server, name, enabled) => ({ kind: "mcp_tool", server, name, enabled })
const empty = JSON.stringify([skills()])

test("只认匹配来源、项目、专家和版本的完整分页，不把预览、精简或损坏的资源当空选择", () => {
  for (const fields of [{ id: "other" }, { projectId: "else" }, { expertId: "other" }, { archivedAt: "today" },
    { parent: {} }, { pendingExpertSwitch: {} }, { configurationRevision: 2 }, { configurationRevision: null },
    { resourcePreferencesRevision: -1 }, { resourcePreferencesRevision: null }, { resourcePreferences: undefined }])
    assert.throws(() => read({}, fields))
  for (const prefs of [{ enabled: null }, { enabled: { [rule]: "false" } }, { tool_states: [] }, { tool_states: { a: null } },
    { connector_bindings: undefined }, { connector_bindings: { a: 1 } }, { builtin_tools: null }, { builtin_tools: { whitelist: "all" } }])
    assert.throws(() => read(prefs))
  for (const extra of [{ readingPage: undefined }, { expertSwitchPending: true }])
    assert.throws(() => readScheduleOrigin({ ...page(), ...extra }, target))
  const legacy = readScheduleOrigin(page({}, { configurationRevision: undefined, resourcePreferencesRevision: undefined }), { ...target, revision: 0 })
  assert.deepEqual([legacy.revision, legacy.preferencesRevision], [0, 1])
  assert.equal(scheduleOriginChoices(legacy, {}), empty)
})

test("对齐设备捕获顺序：凭证先于开关，技能整组按码点排序，工具最后；不引入默认、必选、失效或只由专家提供的规则", () => {
  const kb = "server/" + knowledgeConnectorId
  const source = read({
    enabled: { [rule]: false, "rule/server/gone": true, "rule/server/forced": true, "skill/local/😀": true,
      "skill/local/Ａ": true, "skill/server/skip": false, "mcp/server/work": true, "mcp/server/off": false,
      "mcp/local": false, "mcp/host": false, ["mcp/" + kb]: true },
    connector_bindings: { off: "a", work: "b", [knowledgeConnectorId]: "c" },
    tool_states: { local: { skipped: true }, "server/off": { skipped: true }, "server/absent": { skipped: true },
      "server/work": { z: false, a: true }, [kb]: { lookup: false }, auto: { read: false }, host: { skipped: true } },
    knowledge_base_ids: ["personal"], builtin_tools: { whitelist: [], blacklist: ["Bash"] },
  })
  const raw = scheduleOriginChoices(source, directory)
  assert.deepEqual(JSON.parse(raw), [
    { kind: "connector_credential", connectorId: "work", credentialId: "b" },
    resource("mcp/host", false), resource("mcp/server/work", true), resource(rule, false),
    skills("skill/local/Ａ", "skill/local/😀"), tool("auto", "read", false), tool(kb, "lookup", false),
    tool("server/work", "a", true), tool("server/work", "z", false),
  ])
  assert.deepEqual(source.filter, { whitelist: [], blacklist: ["Bash"] })
  const draft = scheduleResources(raw, true)
  assert.equal(draft.knowledge, undefined)
  assert.deepEqual(JSON.parse(draft.setConnectors([])), [resource(rule, false), skills("skill/local/Ａ", "skill/local/😀"), tool(kb, "lookup", false)])
  assert.equal(scheduleOriginChoices(source, { rules: [] }), undefined)
  assert.equal(scheduleOriginChoices(source, { local: [] }), undefined)
})

test("目录失效即停止复制，不把缺失或有错误的本地服务清单当作空清单；仅观察空会话", async t => {
  const config = { viewRevision: 1, resourcePreferences: { enabled: {} }, resourceRules: [], resourceSkills: [],
    mcp: [{ name: "local" }], server: { skills: [], connectors: [] } }
  const library = deviceSkillLibrary({ canWrite: true, skillConfig: async () => config, request: () => assert.fail("不应读取或写入聊天") })
  const source = read({ enabled: { "mcp/local": false } })
  const project = () => scheduleOriginChoices(source, library.scheduleDirectory())
  t.after(library.watch(""))
  await tick()
  assert.equal(project(), empty)
  for (const patch of [{ mcpError: "读取失败" }, { mcpError: null, mcp: undefined }, { mcp: [{}] }, { mcp: [] }]) {
    Object.assign(config, patch)
    library.refreshSettings()
    assert.equal(project(), undefined)
    await tick()
    assert.equal(project(), patch.mcp?.length === 0 ? JSON.stringify([resource("mcp/local", false), skills()]) : undefined)
  }
})

test("首次编辑基于来源整组，取消技能不残留旧行；撤销规则、改回原聊天与独立同值提交互不混淆", () => {
  const source = read({ enabled: { [rule]: false, "skill/server/old": true, "mcp/calendar": true } })
  const base = scheduleOriginChoices(source, directory)
  const first = scheduleResources(base, true).toggle(rule, true)
  const undo = scheduleRuleActions(first, base, { items: directory.rules }, false).undo
  assert.equal(undo, base)
  assert.deepEqual(JSON.parse(scheduleResources(first, true).toggle("skill/server/old", false)),
    [resource("mcp/calendar", true), resource(rule, true), skills()])
  for (const original of ["", "[]", base]) {
    const independent = independentResources(original, original)
    assert.notEqual(independent, original)
    assert.deepEqual(JSON.parse(independent || "[]"), JSON.parse(original || "[]"))
    const initial = { id: "p", revision: 3, name: "任务", prompt: "报告", originSession: "chat", newChat: false, resources: original }
    const draft = { ...initial, newChat: true, resources: independent }
    assert.equal(scheduleInput({ ...initial, newChat: true }, initial).spec.resources, original)
    assert.equal(scheduleInput({ ...draft, newChat: false }, initial).spec.resources, original)
    assert.equal(scheduleInput(draft, initial).spec.resources, independent)
  }
})

test("查证切换保存只允许设备重编码，逐一比对原专家、冻结限制、资源行序及其他字段", () => {
  const raw = JSON.stringify([tool("calendar", "a&b", false), skills()])
  const initial = { id: "p", revision: 2, enabled: true, originSession: "chat", newChat: false, name: "报告", prompt: "整理", resources: raw }
  const capture = { expert: "writer", frozenBuiltinTools: { whitelist: [] }, resources: raw }
  const saved = { ...initial, ...capture, newChat: true, revision: 3,
    resources: String.raw`[{"kind":"mcp_tool","enabled":false,"server":"calendar","name":"a\u0026b"},{"kind":"skill_selection","ids":[]}]` }
  for (const resources of [raw, independentResources(raw, raw)]) {
    const input = scheduleInput({ ...initial, newChat: true, resources }, initial)
    assert.equal(confirmsSave(input, saved, false, capture), true)
    assert.equal(confirmsSave(input, saved, false, { ...capture, resources: undefined }), false)
    assert.equal(confirmsSave(input, saved, false, { ...capture, frozenBuiltinTools: undefined }), false)
    for (const patch of [{ expert: "other" }, { frozenBuiltinTools: {} }, { prompt: "其他内容" }, { revision: 4 },
      { resources: JSON.stringify(JSON.parse(raw).reverse()) }, { resources: raw.replace("false", "true") }, { resources: "[" }])
      assert.equal(confirmsSave(input, { ...saved, ...patch }, false, capture), false)
  }
})

test("按设备重新编码后的 16 KiB 和 1000 行边界限制独立组，空串和坏 JSON 不混淆", () => {
  const wire = name => JSON.stringify([{ name }])
  const exact = "a".repeat(16384 - wire("").length - 6)
  for (const char of ["<", ">", "&", "\u2028", "\u2029", "中文"]) {
    assert.equal(exceedsCaptureLimit(wire(exact + char) + " "), false)
    assert.equal(exceedsCaptureLimit(wire(exact + char + "a")), true)
  }
  assert.equal(exceedsCaptureLimit(JSON.stringify(Array(1000).fill({}))), false)
  assert.equal(exceedsCaptureLimit(JSON.stringify(Array(1001).fill({}))), true)
  assert.equal(exceedsCaptureLimit(""), false)
  for (const bad of ["{}", "[", "null", "[null]"]) assert.equal(exceedsCaptureLimit(bad), true)
})

test("独立资源按 UTF-8 原串限制；仅从原聊天切出时才重编码并检查行数", () => {
  const raw = JSON.stringify([tool("local", "<".repeat(3000), true)])
  assert.equal(exceedsResourceLimit(raw, false), false)
  assert.equal(exceedsResourceLimit(raw, true), true)
  const prefix = JSON.stringify([skills("skill/中文", "skill/🦋")])
  const exact = prefix.padEnd(16384 - (Buffer.byteLength(prefix) - prefix.length))
  assert.equal(Buffer.byteLength(exact), 16384)
  assert.equal(exceedsResourceLimit(exact, false), false)
  assert.equal(exceedsResourceLimit(exact + " ", false), true)
  assert.equal(exceedsResourceLimit(exact + " ", true), false)
  for (const empty of [undefined, "", "[]"]) {
    assert.equal(exceedsResourceLimit(empty, true), false)
    assert.equal(exceedsResourceLimit(empty, false), false)
  }
  const many = JSON.stringify(Array(1001).fill({}))
  assert.equal(exceedsResourceLimit(many, true), true)
  assert.equal(exceedsResourceLimit(many, false), false)
})

test("监听来源内层状态和资源版本，切换、重试、删除和断开后迟到页均不能回写或降低版本", async () => {
  let emit
  const calls = [], updates = []
  const controller = new AbortController()
  const device = { connectionSignal: controller.signal, listen(fn) { emit = fn; return () => { emit = undefined } } }
  const request = (input, signal) => new Promise((resolve, reject) => calls.push({ input, signal, resolve, reject }))
  const floor = { revision: 0, preferences: 0 }
  const start = () => watchScheduleOrigin(device, request, target, value => updates.push(value), floor)
  const observer = start()
  const state = "_monkeyai/session/state"
  emit(state, "other", { state: { configurationRevision: 25 } })
  emit(state, "chat", { state: { status: "idle" } })
  assert.equal(calls.length, 1)
  emit(state, "chat", { state: { configurationRevision: 6, resourcePreferencesRevision: 5 } })
  assert.equal(calls[0].signal.aborted, true)
  assert.equal(calls[1].input.revision, 6)
  calls[0].resolve(read())
  calls[1].resolve(read({}, { configurationRevision: 6, resourcePreferencesRevision: 4 }))
  await tick()
  assert.deepEqual(updates, ["loading", "loading", "failed"])
  observer.refresh()
  const fresh = read({}, { configurationRevision: 7, resourcePreferencesRevision: 5 })
  calls[2].resolve(fresh)
  await tick()
  assert.equal(updates.at(-1), fresh)
  emit("_monkeyai/session/resources/changed", "chat", { configurationRevision: 7, preferencesRevision: 5 })
  assert.equal(calls.length, 3)
  emit("_monkeyai/session/resources/invalidated", "chat", { configurationRevision: 8, preferencesRevision: 6 })
  observer.close()
  calls[3].reject(new Error("迟到的失败"))
  assert.equal(emit, undefined)
  const again = start()
  assert.equal(calls[4].input.revision, 8)
  calls[4].resolve(fresh)
  await tick()
  assert.deepEqual(updates.slice(-3), ["loading", "loading", "failed"])
  again.refresh()
  emit("_monkeyai/session/deleted", "chat", {})
  calls[5].resolve(read({}, { configurationRevision: 9, resourcePreferencesRevision: 7 }))
  again.refresh()
  await tick()
  assert.equal(updates.at(-1), "failed")
  assert.equal(emit, undefined)
  start().close()
  assert.equal(calls.length, 6)
  const next = watchScheduleOrigin(device, request, target, value => updates.push(value))
  assert.equal(calls[6].input.revision, 3)
  controller.abort()
  assert.equal(calls[6].signal.aborted, true)
  calls[6].resolve(fresh)
  next.refresh()
  await tick()
  assert.equal(emit, undefined)
  assert.equal(updates.at(-1), "loading")
  assert.equal(calls.length, 7)
})

test("来源操作覆盖全部语言，并明确区分复制、重做与恢复继承", () => {
  assert.equal(Object.keys(locales).length, 10)
  for (const [lang, text] of Object.entries(locales)) {
    const labels = ["inherit", "custom", "failed", "limit", "copy", "empty", "redo", "undo"].map(key => text.resourceSource[key])
    assert.ok(labels.every(value => value?.trim()), lang)
    assert.equal(new Set([...labels, text.rulePicker.origin]).size, 9, lang)
  }
})
