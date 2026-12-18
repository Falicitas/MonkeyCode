import test from "node:test"
import assert from "node:assert/strict"
import { setImmediate as tick } from "node:timers/promises"
import { connectorDirectory, projectConnectors, replaceConnectorChange } from "../src/lib/device-connectors.ts"
import { selectKnowledge } from "../src/lib/device-knowledge.ts"
import { deviceSkillLibrary } from "../src/lib/device-skill-library.ts"
import { orderRules, projectRules, ruleDirectory } from "../src/lib/device-rules.ts"
import { scheduleInput, scheduleResourceMode, scheduleTiming } from "../src/lib/schedule-draft.ts"
import { scheduleConnectorActions, scheduleResources, scheduleRuleActions } from "../src/lib/schedule-resources.ts"

const skill = "skill/local/weekly"
const rule = "rule/server/tone"
const book = "abcd0000-0000-4000-8000-000000000001"
const required = "abcd0000-0000-4000-8000-000000000002"
const credential = { kind: "connector_credential", connectorId: "calendar", credentialId: "work" }
const tool = { kind: "mcp_tool", server: "server/calendar", name: "events", enabled: false }
const resource = (id, enabled) => ({ kind: "resource", id, enabled })
const read = (...rows) => scheduleResources(JSON.stringify(rows))
const ruleView = { items: [{ id: rule, required: false }, { id: "rule/server/team", required: true }], loading: false, error: "" }

test("技能整组选取覆盖早期配置，保留后续开关；切换规则不改其它资源或未知字段", () => {
  const full = { kind: "skill_selection", ids: [skill] }
  const unknown = { kind: "future", data: [1, 2] }
  const before = read(resource(skill, false), full, resource(rule, true), unknown, resource(skill, false))
  assert.equal(before.replaceSkills, true)
  assert.equal(before.skills[skill], false)
  const raw = before.toggle(rule, false)
  const disabled = scheduleResources(raw)
  assert.deepEqual(disabled.rules, { [rule]: false })
  assert.deepEqual(JSON.parse(scheduleRuleActions(raw, undefined, ruleView, false).reset), [resource(skill, false), full, unknown, resource(skill, false)])
  const enabled = scheduleResources(disabled.toggle(skill, true))
  assert.deepEqual(enabled.skills, { [skill]: true })
  assert.deepEqual(JSON.parse(enabled.toggle(skill, true)), [full, unknown, resource(rule, false), resource(skill, true)])
  assert.equal(scheduleResources("{"), undefined)
  assert.equal(scheduleResources("[null]"), undefined)
})

test("任务规则菜单按当前语言显示，保留原名、其他翻译及正文搜索，不改设备或聊天投影", () => {
  const source = { id: rule, referenceId: "tone", name: "Style", content: "先给结论", required: false,
    name_i18n: { "zh-CN": "行文规范", fr: "Rédaction", "fr-FR": "Style du texte" }, description_i18n: { en: "concise" } }
  const directory = ruleDirectory({ resourcePreferences: { enabled: {} }, resourceRules: [source,
    { id: "rule/server/team", referenceId: "team", name: "团队统一", content: "", required: true }],
    expertSummaries: [{ id: "writer", ruleIds: ["tone"] }] })
  const rows = projectRules(directory, "writer")
  const list = (locale, query = "") => orderRules(rows, query, new Map(), locale)
  assert.deepEqual(list("fr-FR").map(item => item.name), ["团队统一", "Style du texte"])
  assert.equal(list("fr-CA", "行文 ＳＴＹＬＥ 结论 concise")[0].name, "Rédaction")
  assert.equal(list("ja-JP", "rédaction")[0].name, "Style")
  assert.equal(list("fr-FR")[1].selected, true)
  assert.equal(list("fr-FR")[1].content, source.content)
  assert.equal(list(undefined)[1].name, "行文规范")
  assert.equal(source.name, "Style")
})

test("重置仅限已确认的可编辑规则，冻结计划保留旧必选、已关闭的下架规则和未知行", () => {
  const hidden = [resource("rule/server/team", false), resource("rule/server/gone", false),
    resource("rule/future/custom", true), { kind: "resource", id: "rule/server/later", mode: "future" },
    { kind: "future", id: rule, enabled: true }, credential, tool, { kind: "skill_selection" }, { kind: "knowledge_selection", ids: [book] }]
  const saved = JSON.stringify([resource(rule, true), ...hidden, resource(rule, false)], null, 2)
  const menu = scheduleRuleActions(saved, saved, ruleView, true)
  assert.equal(menu.undo, undefined)
  assert.deepEqual(menu.unavailable, [])
  assert.deepEqual(JSON.parse(menu.reset), hidden)
  const cleared = scheduleRuleActions(menu.reset, saved, ruleView, true)
  assert.equal(cleared.reset, undefined)
  assert.equal(cleared.undo, saved)
  assert.equal(cleared.remove("rule/server/gone"), undefined)
  assert.equal(cleared.remove("rule/server/team"), undefined)
  assert.equal(cleared.remove(rule), undefined)
})

test("撤销规则变更还原旧资源原串，其他分类后来改动时只还原规则开关", () => {
  const saved = JSON.stringify([credential, { ...resource(rule, false), note: "旧元数据" }, tool], null, 2)
  const draft = scheduleResources(saved).toggle(rule, true)
  const actions = scheduleRuleActions(draft, saved, ruleView, true)
  assert.equal(actions.undo, saved)
  assert.deepEqual(JSON.parse(actions.reset), [credential, tool])
  const changed = scheduleResources(draft).toggle(skill, true)
  assert.deepEqual(JSON.parse(scheduleRuleActions(changed, saved, ruleView, true).undo), [
    credential, tool, resource(skill, true), { ...resource(rule, false), note: "旧元数据" },
  ])
  for (const baseline of [undefined, "", "[]", "[  ]"]) {
    const edited = scheduleResources(baseline).toggle(rule, false)
    const result = scheduleRuleActions(edited, baseline, ruleView, false)
    assert.equal(result.reset, baseline ?? "")
    assert.equal(result.undo, undefined)
  }
})

test("过期规则逐行核对，可单独移除冲突设置；冻结规则保留无害的历史关闭记录", () => {
  const gone = "rule/server/gone", required = "rule/server/team"
  const raw = JSON.stringify([resource(gone, true), credential, resource(gone, false), resource(required, true), resource(rule, false)])
  const frozen = scheduleRuleActions(raw, raw, ruleView, true)
  assert.deepEqual(frozen.unavailable, [gone])
  const repaired = frozen.remove(gone)
  assert.deepEqual(JSON.parse(repaired), [credential, resource(gone, false), resource(required, true), resource(rule, false)])
  assert.deepEqual(scheduleRuleActions(repaired, raw, ruleView, true).unavailable, [])
  const normal = scheduleRuleActions(raw, raw, ruleView, false)
  assert.deepEqual(normal.unavailable, [gone, required])
  assert.deepEqual(JSON.parse(normal.remove(gone)), [credential, resource(required, true), resource(rule, false)])
  assert.deepEqual(JSON.parse(normal.remove(required)), [resource(gone, true), credential, resource(gone, false), resource(rule, false)])
})

test("目录未确认或资源原串无法解析时不提供重置或清理操作", () => {
  const raw = JSON.stringify([resource(rule, false)])
  for (const patch of [{ loading: true }, { error: "未同步" }])
    assert.equal(scheduleRuleActions(raw, raw, { ...ruleView, ...patch }, false), undefined)
  for (const bad of ["[null]", "{}", "["]) {
    assert.equal(scheduleRuleActions(raw, bad, ruleView, false), undefined)
    assert.equal(scheduleRuleActions(bad, raw, ruleView, false), undefined)
  }
})

test("由原聊天切出时即使没有旧冻结值也不使用账号开关，撤销只在原串一致时重新继承来源", () => {
  for (const resources of [undefined, "[]", JSON.stringify([credential, resource(rule, false), tool], null, 2)]) {
    const initial = { id: "p", revision: 4, originSession: "s", newChat: false, resources }
    const draft = { ...initial, newChat: true, resources: scheduleResources(resources).toggle(rule, true) }
    const mode = scheduleResourceMode(draft, initial)
    assert.deepEqual(mode, { frozen: true, snapshot: false, origin: resources ?? "" })
    const menu = scheduleRuleActions(draft.resources, resources, ruleView, mode.snapshot)
    assert.equal(menu.undo ?? menu.reset, mode.origin)
    const other = scheduleResources(draft.resources).toggle(skill, true)
    const edited = scheduleRuleActions(other, resources, ruleView, mode.snapshot)
    assert.notEqual(edited.undo ?? edited.reset, mode.origin)
    assert.equal(scheduleResources(edited.undo ?? edited.reset).skills[skill], true)
    assert.equal(scheduleResourceMode({ ...draft, revision: 5 }, initial).origin, undefined)
    assert.equal(scheduleResourceMode({ ...draft, originSession: "other" }, initial).origin, undefined)
    assert.deepEqual(scheduleResourceMode(initial, initial), { frozen: false, snapshot: false, origin: undefined })
    const captured = { ...draft, frozenBuiltinTools: {} }
    assert.deepEqual(scheduleResourceMode(captured, captured), { frozen: true, snapshot: true, origin: undefined })
  }
})

test("开关和重置不吞掉同编号的未识别格式", () => {
  const nextFormat = { kind: "resource", id: rule, policy: "external" }
  const saved = JSON.stringify([nextFormat, resource(rule, true)])
  const edited = scheduleResources(saved).toggle(rule, false)
  assert.deepEqual(JSON.parse(edited), [nextFormat, resource(rule, false)])
  assert.deepEqual(JSON.parse(scheduleRuleActions(edited, saved, ruleView, false).reset), [nextFormat])
})

test("知识库明确清空和恢复继承不同，专家必选项不写成个人绑定", () => {
  assert.equal(scheduleResources().knowledge, undefined)
  const empty = read({ kind: "knowledge_selection" })
  assert.deepEqual(empty.knowledge, [])
  const scope = { ids: [required], independent: [], required: [required], missing: false }
  const selected = scheduleResources(empty.setKnowledge(selectKnowledge(scope, [book, required])))
  assert.deepEqual(selected.knowledge, [book])
  assert.equal(selected.setKnowledge("inherit"), "")
  assert.deepEqual(JSON.parse(selected.setKnowledge(selectKnowledge(scope, [required]))), [{ kind: "knowledge_selection", ids: [] }])
})

test("换凭证清掉旧账号工具选择；恢复连接器默认值仍保留内置工具限制和其它资源", () => {
  const builtin = { kind: "builtin_tool", name: "Read", enabled: false }
  const binding = { ...credential, extra: "保留" }
  const from = read(binding, tool, resource(rule, false), builtin)
  const enabled = replaceConnectorChange(from.connectors, { ...tool, enabled: true })
  assert.deepEqual(JSON.parse(from.setConnectors(enabled)).at(-2), binding)
  const changed = { ...credential, credentialId: "other" }
  const updated = scheduleResources(from.setConnectors(replaceConnectorChange(from.connectors, changed)))
  assert.deepEqual(updated.connectors, [changed])
  assert.deepEqual(JSON.parse(updated.setConnectors([])), [resource(rule, false), builtin])
})

const calendar = "server/calendar"
const calendarView = {
  catalogReady: true, error: "", loading: false,
  connections: [
    { key: calendar, personal: true, choices: [{ id: "work" }], required: false },
    { key: "local", required: false }, { key: "locked", restricted: true },
  ],
}

test("仅重置当前连接器整组，保留其他服务、内置限制、隐藏宿主、知识库与未来字段，撤销能恢复原串", () => {
  const protectedRows = [resource("mcp/locked", true), resource("mcp/desktop_schedules", false),
    { ...tool, server: "desktop_schedules", name: "CronCreate" }, { kind: "builtin_tool", name: "Read", enabled: false },
    { kind: "knowledge_selection", ids: [book] }, resource("mcp/server/c7b5d0e2-4a1f-4f3e-9b2a-0d6e8c5f1a73", false),
    { kind: "resource", id: "mcp/" + calendar, enabled: "unsupported" }, { kind: "future", server: calendar }]
  const local = resource("mcp/local", true)
  const saved = JSON.stringify([{ ...credential, extra: 7 }, local, tool, resource("mcp/" + calendar, false), ...protectedRows], null, 2)
  const menu = scheduleConnectorActions(saved, saved, calendarView)
  assert.equal(menu.actions(calendar).undo, undefined)
  assert.equal(menu.actions("locked").reset, undefined)
  assert.equal(menu.actions("desktop_schedules"), undefined)
  const reset = menu.actions(calendar).reset
  assert.deepEqual(JSON.parse(reset), [local, ...protectedRows])
  assert.equal(scheduleConnectorActions(reset, saved, calendarView).actions(calendar).undo, saved)
  assert.deepEqual(JSON.parse(menu.actions().reset), protectedRows)
  assert.equal(scheduleConnectorActions(menu.actions().reset, saved, calendarView).actions().undo, saved)
})

test("真实开关和换凭据只重排目标组，撤销保留与规则交错的服务和原始快照格式", () => {
  const untouched = [resource("mcp/local", true), resource(rule, false), { ...tool, server: "local", legacy: 2 },
    resource("mcp/desktop_schedules", false), resource(skill, true)]
  const saved = JSON.stringify([untouched[0], credential, ...untouched.slice(1), tool], null, 2)
  const from = scheduleResources(saved)
  assert.equal(from.setConnectors(from.connectors), saved)
  for (const edit of [{ ...credential, credentialId: "other" }, { ...tool, enabled: true }, resource("mcp/" + calendar, false)]) {
    const next = from.setConnectors(replaceConnectorChange(from.connectors, edit))
    assert.deepEqual(JSON.parse(next).slice(0, untouched.length), untouched)
    assert.equal(scheduleConnectorActions(next, saved, calendarView).actions(calendar).undo, saved)
  }
})

test("逐项撤销连接器不覆盖刚改的本地开关和规则，空串与旧空数组精确往返", () => {
  const saved = JSON.stringify([credential, tool, resource("mcp/local", true), resource(rule, true)])
  const other = [resource("mcp/local", false), resource(rule, false)]
  const edited = JSON.stringify([...other, { ...credential, credentialId: "other" }])
  const choice = scheduleConnectorActions(edited, saved, calendarView).actions(calendar)
  assert.deepEqual(JSON.parse(choice.undo), [...other, credential, tool])
  assert.deepEqual(JSON.parse(choice.reset), other)
  assert.equal(scheduleConnectorActions(choice.undo, saved, calendarView).actions(calendar).undo, undefined)
  for (const base of [undefined, "", "[]", "[ ]"]) {
    const added = scheduleConnectorActions(JSON.stringify([credential, tool]), base, calendarView).actions(calendar)
    assert.equal(added.reset, base ?? "")
    assert.equal(added.undo, undefined)
  }
})

test("下架服务逐个移除与撤销，不随批量重置删除，已关闭服务和未知本机开关不误报", () => {
  const binding = { ...credential, connectorId: "gone" }
  const keep = [resource("mcp/server/old", false), resource("mcp/hidden", true)]
  const missing = [binding, { ...tool, server: "server/gone" }, resource("mcp/server/gone", false)]
  const saved = JSON.stringify([credential, ...missing, ...keep])
  const menu = scheduleConnectorActions(saved, saved, calendarView)
  assert.deepEqual(menu.missing, ["server/gone"])
  assert.deepEqual(JSON.parse(menu.actions().reset), [...missing, ...keep])
  const clean = menu.actions("server/gone").reset
  assert.deepEqual(JSON.parse(clean), [credential, ...keep])
  const after = scheduleConnectorActions(clean, saved, calendarView)
  assert.deepEqual(after.missing, [])
  assert.deepEqual(after.removed, ["server/gone"])
  assert.equal(after.actions("server/gone").undo, saved)
  assert.equal(after.actions().undo, undefined)
})

test("检查每一条旧凭据与专家必需服务，后来重新启用也不会掩盖无效行", () => {
  const view = { ...calendarView, connections: [{ ...calendarView.connections[0], required: true }] }
  for (const invalid of [{ ...credential, credentialId: "revoked" }, resource("mcp/" + calendar, false)]) {
    const raw = JSON.stringify([invalid, credential, tool])
    const menu = scheduleConnectorActions(raw, raw, view)
    assert.deepEqual([...menu.conflicts], [calendar])
    assert.equal(menu.actions(calendar).reset, "")
    assert.equal(scheduleConnectorActions("", raw, view).actions(calendar).undo, raw)
  }
  const valid = JSON.stringify([credential, tool])
  assert.equal(scheduleConnectorActions(valid, valid, view).conflicts.size, 0)
  assert.equal(scheduleConnectorActions(valid, valid, { ...view, connections: [{ key: calendar, personal: false }] }).conflicts.has(calendar), true)
})

test("目录未确认、刷新中、正在写入及损坏的快照不允许重置与清理", () => {
  const raw = JSON.stringify([credential, tool])
  for (const state of ["idle", "syncing", "error", "unknown", "ok"]) {
    const dir = connectorDirectory({ resourcePreferences: { enabled: {} }, server: { connectors: [] },
      resourceSyncStatus: { connectors: { state } } })
    assert.equal(dir.catalogReady, state === "ok")
  }
  for (const patch of [{ catalogReady: false }, { loading: true }, { writing: "credential" }, { error: "failed" }])
    assert.equal(scheduleConnectorActions(raw, raw, { ...calendarView, ...patch }), undefined)
  for (const malformed of ["{", "{}", "[null]"]) {
    assert.equal(scheduleConnectorActions(raw, malformed, calendarView), undefined)
    assert.equal(scheduleConnectorActions(malformed, raw, calendarView), undefined)
  }
})

test("同一重置在新任务回到设备默认，冻结计划仅保留专家必需服务，不套用默认账号和工具例外", () => {
  const config = connectorDirectory({ resourcePreferences: { enabled: { "mcp/server/calendar": true }, connector_bindings: { calendar: "work" },
    tool_states: { [calendar]: { events: false } } }, server: { connectors: [{ id: "calendar", authorization_mode: "independent",
      credentials: ["work", "other"].map(id => ({ id, authorization_status: "authorized", mcp_gateway: {}, tools: [{ name: "events" }] })) }] },
    expertSummaries: [{ id: "writer", connectors: [{ connector_id: "calendar", required: true }] }] })
  const saved = JSON.stringify([{ ...credential, credentialId: "other" }, { ...tool, enabled: true }])
  const project = (raw, frozen, expert = "") => projectConnectors(config, expert, scheduleResources(raw).connectors, undefined, undefined, frozen).connections[0]
  const reset = scheduleConnectorActions(saved, saved, calendarView).actions(calendar).reset
  assert.equal(project(reset, false).account.id, "work")
  assert.equal(project(reset, false).tools[0].selected, false)
  assert.equal(project(reset, true).selected, false)
  assert.equal(project(reset, true, "writer").selected, true)
  assert.equal(project(reset, true, "writer").account, undefined)
  const restored = scheduleConnectorActions(reset, saved, calendarView).actions(calendar).undo
  assert.equal(project(restored, true).account.id, "other")
  assert.equal(project(restored, true).tools[0].selected, true)
})

test("冻结的聊天快照隔离设备默认规则、技能、账号和工具，普通草稿与同一目录不受影响", async t => {
  const account = id => ({ id, authorization_status: "authorized", mcp_gateway: {}, tools: [{ name: "events" }] })
  const config = {
    viewRevision: 1, resourceSkills: [{ id: skill, name: "周报", commandName: "weekly" }],
    resourceRules: [{ id: rule, name: "语气", content: "精简", referenceId: "tone", required: false }],
    resourcePreferences: { enabled: { [rule]: false, [skill]: true, "mcp/server/calendar": true },
      connector_bindings: { calendar: "work" }, tool_states: { "server/calendar": { events: false } } },
    server: { skills: [], connectors: [{ id: "calendar", name: "日历", authorization_mode: "independent",
      credentials: [account("work"), account("other")] }] },
    expertSummaries: [{ id: "writer", name: "写作", ruleIds: ["tone"] }],
  }
  const requests = []
  const library = deviceSkillLibrary({ canWrite: true, skillConfig: async () => config, request: async method => requests.push(method) })
  t.after(library.watch(""))
  await tick()
  const empty = read({ kind: "skill_selection" })
  assert.equal(library.view("", "writer", empty.skills, empty.replaceSkills).catalog.items[0].enabled, false)
  assert.equal(library.rules("", "writer", {}, 0, true).items[0].selected, true)
  assert.equal(library.rules("", "writer", { [rule]: false }, 0, true).items[0].selected, false)
  const frozen = library.connectors("", "writer", [], 0, true).connections[0]
  assert.equal(frozen.selected, false)
  assert.equal(frozen.bound, undefined)
  assert.equal(library.connectors("", "writer", [credential], 0, true).connections[0].tools[0].selected, true)
  await assert.rejects(library.changeConnector("", "writer", [], 0, tool, {}, () => true, undefined, true))
  const next = await library.changeConnector("", "writer", [credential], 0, tool, {}, () => true, undefined, true)
  assert.deepEqual(next, [credential, tool])
  assert.equal(library.view("", "writer").catalog.items[0].enabled, true)
  assert.equal(library.rules("", "writer").items[0].selected, false)
  const normal = library.connectors("", "writer").connections[0]
  assert.equal(normal.bound, "work")
  assert.equal(normal.tools[0].selected, false)
  assert.deepEqual(requests, [])
})

test("保存新聊天资源不改变排期或冻结限制；切回原聊天隔离草稿，往返切换不丢选择", () => {
  const original = { id: "plan", revision: 3, enabled: true, name: "周报", prompt: "写报告", originSession: "chat",
    newChat: false, resources: "[]", frozenBuiltinTools: { blacklist: ["Bash"] }, zone: "UTC", rule: "daily", clock: "09:00" }
  const draft = { ...original, newChat: true, resources: scheduleResources(original.resources).toggle(rule, false) }
  const saved = scheduleInput(draft, original).spec
  assert.deepEqual(JSON.parse(saved.resources), [resource(rule, false)])
  assert.deepEqual(saved.frozenBuiltinTools, original.frozenBuiltinTools)
  assert.deepEqual(scheduleTiming(draft), scheduleTiming({ ...draft, resources: undefined }))
  const pinned = { ...draft, newChat: false }
  assert.equal(scheduleInput(pinned, original).spec.resources, "[]")
  assert.equal(Object.hasOwn(scheduleInput(pinned, { ...original, resources: undefined }).spec, "resources"), false)
  assert.equal(scheduleInput({ ...pinned, newChat: true }, original).spec.resources, draft.resources)
})
