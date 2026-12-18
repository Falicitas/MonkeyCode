import assert from "node:assert/strict"
import test from "node:test"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }
import { scheduleListSearch, scheduleRemoval } from "../src/lib/schedule-removal.ts"

const plan = { id: "one", name: "周报", revision: 7, originSession: "chat" }
const other = { ...plan, id: "two" }

test("打开和放弃确认不写设备，聊天任务可删除，仅提交确认时锁定的编号和修订", async () => {
  const calls = []
  const source = { async remove(params) { calls.push(params) } }
  const draft = { ...plan }
  const action = scheduleRemoval(source, draft)
  draft.name = "改名"
  draft.revision++
  assert.equal(action.name, plan.name)
  assert.deepEqual(calls, [])
  assert.equal(await action.confirm([other, plan], async () => { calls.push("list"); return [other] }), "removedPlan")
  assert.deepEqual(calls, [{ id: plan.id, revision: 7 }, "list"])
})

test("确认框打开后版本或名称已变、任务消失或读失败，都不能删除", async () => {
  const writes = []
  const action = scheduleRemoval({ async remove(params) { writes.push(params) } }, plan)
  for (const plans of [undefined, [], [other], [{ ...plan, revision: 8 }], [{ ...plan, name: "新名称" }]]) {
    assert.equal(action.matches(plans), false)
    assert.equal(await action.confirm(plans, () => undefined), "removeChanged")
  }
  assert.deepEqual(writes, [])
})

test("设备回执丢失后仅允许重读：读失败和任务仍存在均不推断删除，重复确认也不重发", async () => {
  let writes = 0
  const action = scheduleRemoval({ async remove() { writes++; throw new Error("timeout") } }, plan)
  assert.equal(await action.confirm([plan], async () => undefined), "removeUnknown")
  assert.equal(await action.confirm([plan], async () => [plan]), "removeUnknown")
  assert.equal(await action.check(async () => [other]), "removedPlan")
  assert.equal(writes, 1)
})

test("冲突、明确拒绝和没有回执分别处理；不把刷新后的新版本交给删除请求", async () => {
  const cases = [
    [new Error("schedule_conflict"), [plan], "removeChanged"],
    [Object.assign(new Error("denied"), { code: -32600 }), [plan], "removeFailed"],
    [Object.assign(new Error("internal error"), { code: -32603 }), [plan], "removeUnknown"],
    [Object.assign(new Error("schedule_conflict"), { code: -32000 }), undefined, "removeUnknown"],
    [new Error("offline"), [{ ...plan, revision: 8 }], "removeChanged"],
    [new Error("offline"), [], "removedPlan"],
  ]
  for (const [error, latest, expected] of cases) {
    const calls = []
    const action = scheduleRemoval({ async remove(input) { calls.push(input); throw error } }, plan)
    assert.equal(await action.confirm([plan], async () => { calls.push("refresh"); return latest }), expected)
    assert.deepEqual(calls, [{ id: plan.id, revision: 7 }, "refresh"])
  }
})

test("删除后只去掉详情及其运行定位，保留列表和其他查询参数", () => {
  assert.equal(scheduleListSearch("?view=schedules&task=a&run=x&due=123&lang=zh-CN&task=b"), "view=schedules&lang=zh-CN")
  for (const lang of SUPPORTED_LANGUAGES) {
    const strings = locales[lang]
    for (const key of ["remove", "cancel", "executionDevice", "removedPlan", "removeChanged", "removeUnknown", "removeFailed", "checkRemoval"]) assert.ok(strings[key], lang + ":" + key)
    assert.equal(strings.confirmDelete.split("{{name}}").length, 2)
  }
})
