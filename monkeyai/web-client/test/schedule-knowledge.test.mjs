import test from "node:test"
import assert from "node:assert/strict"
import { setImmediate as tick } from "node:timers/promises"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }
import { knowledgeAfterCleanup, unavailablePersonalBindings } from "../src/lib/composer-knowledge.ts"
import { draftKnowledge, knowledgeDirectory, knowledgeSelectionLimit } from "../src/lib/device-knowledge.ts"
import { deviceSkillLibrary } from "../src/lib/device-skill-library.ts"
import { scheduleKnowledgeOptions } from "../src/lib/schedule-knowledge.ts"
import { restoreScheduleKnowledge, scheduleResources } from "../src/lib/schedule-resources.ts"
import { scheduleInput } from "../src/lib/schedule-draft.ts"

const id = n => "abcd0000-0000-4000-8000-" + String(n).padStart(12, "0")
const [a, b, c, d, e] = [1, 2, 3, 4, 5].map(id)
const book = (id, extra) => [id, { id, enabled: true, permissions: { can_read: true }, ...extra }]
const config = (defaults, required) => ({ resourcePreferences: { enabled: {}, knowledge_base_ids: defaults },
  expertSummaries: [{ id: "writer", knowledgeBaseIds: required }], resourceSkills: [], server: { skills: [] } })
const scope = (defaults, required, choices) => draftKnowledge(knowledgeDirectory(config(defaults, required)), "writer", choices)
const selection = (...ids) => ({ kind: "knowledge_selection", ids })

test("即使默认库为空，任务的跟随默认与明确不选仍是两种状态；切换专家不复制必选库", () => {
  const original = scope([], [a])
  const inherited = scheduleKnowledgeOptions(original, true)
  assert.equal(inherited.mode, "inherit")
  const empty = inherited.change("empty")
  assert.deepEqual(empty, selection())
  const next = scope([b], [a], empty.ids)
  assert.deepEqual(next.ids, [a])
  assert.deepEqual(scope([b], [c], empty.ids).ids, [c])
  assert.deepEqual(scope([b], [a]).ids, [b, a])
  const explicit = scheduleKnowledgeOptions(next, false)
  assert.equal(explicit.mode, "empty")
  assert.equal(explicit.change("inherit"), "inherit")
  assert.throws(() => inherited.change([a, b]))
  assert.throws(() => scheduleKnowledgeOptions({ ...original, session: "chat" }, true).change("empty"))
})

test("首次固定仅复制核实可用的默认库，停用、未发布、失权与仅由专家授权的项均不转个人绑定", () => {
  const original = scope([a, b, c, d], [a, c, e])
  const books = new Map([book(a), book(b, { enabled: false }), book(c, { permissions: { can_read: false } }),
    book(d, { has_effective_content: false })])
  const picker = scheduleKnowledgeOptions(original, true, books)
  assert.equal(picker.canPin, true)
  assert.deepEqual(picker.ids, [a, c, e])
  assert.deepEqual(picker.independent, [a])
  assert.deepEqual(picker.change(picker.ids), selection(a))
  assert.deepEqual(picker.change([...original.ids, id(6)]), selection(a, id(6)))
  assert.deepEqual(picker.change("empty"), selection())
  assert.deepEqual(original.independent, [a, b, c, d])
  assert.throws(() => picker.change([a, c]))
})

test("已保存的个人绑定不随目录读取丢失；清理失效、释放个人交集、清空非必选项和清空个人库分开生效", () => {
  const current = scope([e], [a, b], [a, b, c, d])
  const books = new Map([book(a), book(c), book(d, { enabled: false })])
  const picker = scheduleKnowledgeOptions(current, false, books)
  assert.equal(picker.mode, "custom")
  assert.deepEqual(picker.independent, [a, b, c, d])
  assert.deepEqual(picker.change(knowledgeAfterCleanup(current, books)), selection(a, b, c))
  assert.deepEqual(picker.change({ releasePersonal: unavailablePersonalBindings(current, books) }), selection(a, c, d))
  assert.deepEqual(picker.change(current.required), selection(a, b))
  assert.deepEqual(picker.change("empty"), selection())
  assert.deepEqual(scope([e], [a, b], []).ids, [a, b])
  const offline = scheduleKnowledgeOptions(current, false)
  assert.equal(offline.canClearOptional, true)
  assert.deepEqual(offline.change("clearOptional"), selection(a, b))
  assert.deepEqual(offline.change("empty"), selection())
  assert.equal(offline.change("inherit"), "inherit")
  assert.throws(() => offline.change(current.required))
})

test("未核实的设备默认项不能固定或借清空非必选项转成个人选择；核实后只留合法交集", () => {
  const defaults = scope([b, a, c], [a, b, d])
  const pending = scheduleKnowledgeOptions(defaults, true)
  assert.equal(pending.canPin, false)
  assert.equal(pending.canClearOptional, false)
  assert.throws(() => pending.change("clearOptional"))
  assert.deepEqual(pending.change("empty"), selection())
  const current = scheduleKnowledgeOptions(defaults, true, new Map([book(b), book(c)]))
  assert.equal(current.canClearOptional, true)
  assert.deepEqual(current.change("clearOptional"), selection(b))
  const requiredOnly = scheduleKnowledgeOptions(scope([], [a, b], [b]), false)
  assert.equal(requiredOnly.canClearOptional, false)
  assert.throws(() => requiredOnly.change("clearOptional"))
})

test("已满的默认组跳过失效库后可补选；显式选择与专家并集超限时只可减少，不能截断", () => {
  const ids = Array.from({ length: knowledgeSelectionLimit }, (_, i) => id(i + 1))
  const books = new Map(ids.slice(1).map(key => book(key)))
  const extra = id(100)
  const defaults = scheduleKnowledgeOptions(scope(ids, []), true, books)
  assert.equal(defaults.ids.length, knowledgeSelectionLimit - 1)
  assert.deepEqual(defaults.change([...ids, extra]), selection(...ids.slice(1), extra))
  const all = new Map(ids.map(key => book(key)))
  assert.equal(scheduleKnowledgeOptions(scope(ids, []), true, all).canPin, true)
  const tooMany = scheduleKnowledgeOptions(scope(ids, [extra]), true, all)
  assert.equal(tooMany.canPin, false)
  assert.deepEqual(tooMany.change(tooMany.ids.slice(1)), selection(...ids.slice(1)))
  const selected = scheduleKnowledgeOptions(scope([], [extra], ids), false, books)
  assert.equal(selected.ids.length, knowledgeSelectionLimit + 1)
  assert.throws(() => selected.change([...selected.ids, id(101)]))
  assert.deepEqual(selected.change(selected.ids.slice(1)), selection(...ids.slice(1)))
})

test("冻结任务只改选库行；保留其他资源、执行限制和聊天原串，不写入设备默认或来源会话", async t => {
  const view = config([a], [b])
  const library = deviceSkillLibrary({ canWrite: true, skillConfig: async () => view,
    request: () => assert.fail("不应调用会话或偏好写入") })
  t.after(library.watch(""))
  await tick()
  const rest = [{ kind: "skill_selection", ids: [] }, { kind: "future", meta: [1] }]
  const initial = { id: "p", revision: 3, name: "周报", prompt: "撰写", expert: "writer", newChat: true, originSession: "chat",
    frozenBuiltinTools: { blacklist: ["Bash"] }, resources: JSON.stringify([rest[0], { kind: "knowledge_selection" }, rest[1]]) }
  const draft = scheduleResources(initial.resources)
  const selected = library.knowledge("", initial.expert, draft.knowledge).scope
  assert.deepEqual(selected.ids, [b])
  const edit = scheduleKnowledgeOptions(selected, false, new Map([book(b)]))
  const resources = draft.setKnowledge(edit.change([b, c]))
  const spec = scheduleInput({ ...initial, resources }, initial).spec
  assert.deepEqual(JSON.parse(spec.resources), [...rest, selection(c)])
  assert.deepEqual(spec.frozenBuiltinTools, initial.frozenBuiltinTools)
  assert.equal(scheduleInput({ ...initial, newChat: false, resources }, initial).spec.resources, initial.resources)
  assert.deepEqual(JSON.parse(scheduleResources(resources).setKnowledge(edit.change("inherit"))), rest)
  assert.deepEqual(library.knowledge("", initial.expert).scope.ids, [a, b])
  assert.deepEqual(view.resourcePreferences.knowledge_base_ids, [a])
})

test("撤销选库恢复原始行序，保留后来修改的规则和技能，不把空选或继承误当成已保存的个人选择", () => {
  const rule = { kind: "resource", id: "rule/server/tone", enabled: false }
  const books = { ...selection(a, b), extra: "保留" }
  const skill = { kind: "skill_selection", ids: [] }
  const saved = JSON.stringify([books, rule], null, 2)
  for (const choice of [selection(), "inherit", selection(c)]) {
    const current = scheduleResources(saved).setKnowledge(choice)
    assert.equal(restoreScheduleKnowledge(current, saved), saved)
    const changed = JSON.stringify([...JSON.parse(current), skill])
    assert.deepEqual(JSON.parse(restoreScheduleKnowledge(changed, saved)), [rule, skill, books])
  }
  for (const base of [undefined, "", "[", JSON.stringify([selection()]), saved])
    assert.equal(restoreScheduleKnowledge(saved, base), undefined)
})

test("十语都有独立的默认、固定与空选标签，账号可用数量不冒充全部选择", () => {
  for (const language of SUPPORTED_LANGUAGES) {
    const labels = locales[language].knowledgePicker
    assert.equal(new Set([labels.inherit, labels.custom, labels.none]).size, 3)
    assert.ok(Object.values(labels).every(text => text.trim()), language)
    assert.ok(labels.partial.includes("{{available}}") && labels.partial.includes("{{total}}"), language)
    assert.ok(labels.counts.includes("{{learned}}") && labels.counts.includes("{{total}}"), language)
  }
})
