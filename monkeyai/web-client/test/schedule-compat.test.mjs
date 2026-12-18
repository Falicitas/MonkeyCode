import assert from "node:assert/strict"
import test, { after, before } from "node:test"
import { deviceAuthorizationRoute, deviceAuthorizationTarget } from "../src/lib/device-authorization-route.ts"
import { followUpInputs, selectedRunFromQuery } from "../src/lib/schedule-chat.ts"
import { scheduleTabSearch } from "../src/lib/schedule-history.ts"
import { readResultPreview } from "../src/lib/schedule-result-preview.ts"
import { weekGroups } from "../src/lib/schedule-week.ts"
import { duplicateSchedule } from "../src/lib/schedule-draft.ts"
import { connectorTools } from "../src/lib/device-connectors.ts"

function without(prototype, key) {
  const descriptor = Object.getOwnPropertyDescriptor(prototype, key)
  assert.ok(Reflect.deleteProperty(prototype, key))
  after(() => descriptor ? Object.defineProperty(prototype, key, descriptor) : Reflect.deleteProperty(prototype, key))
}

without(URLSearchParams.prototype, "size")
without(Array.prototype, "findLast")
without(Array.prototype, "findLastIndex")
without(globalThis, "structuredClone")
without(AbortSignal, "any")
before(async () => { await import("../src/lib/platform-compat.ts") })

test("没有 URLSearchParams.size 时，历史切换和重新授权仍保留原筛选、轮次与回执", () => {
  const machineId = crypto.randomUUID(), schedule = crypto.randomUUID(), run = crypto.randomUUID()
  const search = "view=schedules&layout=week&day=2026-12-18&filter=paused&q=test"
  const history = scheduleTabSearch(search, true)
  assert.equal(scheduleTabSearch(history.toString(), false).toString(), search)
  const from = "/client/devices/" + machineId + "?" + history
  const query = new URLSearchParams({ session: "chat", schedule, run })
  const target = deviceAuthorizationTarget({ machineId, name: "设备", sessionId: "chat", scheduleReceipt: schedule }, query, from)
  const route = deviceAuthorizationRoute(target, "alice")
  const [pathname, previous] = route.state.from.split("?")
  assert.equal(pathname, "/client/devices/" + machineId)
  assert.deepEqual(Object.fromEntries(new URLSearchParams(previous)), Object.fromEntries(history))
  assert.equal(route.state.scheduleReceipt.id, schedule)
  assert.deepEqual(selectedRunFromQuery(new URLSearchParams(route.search), "chat", true), { plan: schedule, run })
})

test("旧内核加载平台兼容层后，周历、追问和结果预览均可定位最后一项", async () => {
  const day = new Date(2026, 11, 18), due = +day + 3600000
  const plan = { id: "plan", name: "日报", prompt: "检查", rule: "interval:5m", enabled: true }
  const slots = [{ plan: plan.id, due, runId: "one", runStatus: "completed" },
    { plan: plan.id, due: due + 300000, runId: "two", runStatus: "failed" }, { plan: plan.id, due: due + 600000 }]
  const [[group]] = weekGroups([day], [plan], slots, "", due + 360000)
  assert.equal(group.items[0].status, "error")
  const signal = new AbortController().signal, inputs = followUpInputs(signal)
  const executionId = crypto.randomUUID(), operation = crypto.randomUUID()
  const input = { id: "u-turn", role: "user", queueMessageId: operation, executionId, parts: [{ type: "text", text: "检查" }] }
  const answer = { id: "a-turn", role: "assistant", endedAt: 123, parts: [
    { type: "text", text: "执行前" }, { type: "tool_call", toolCallId: "task" }, { type: "text", text: "已完成" }] }
  inputs.remember("chat", operation)
  assert.equal(inputs.active("chat", "running", executionId, [input, answer]), true)
  const channel = { history: async () => ({ session: { id: "chat" }, messages: [input, answer],
    toolCalls: { task: { name: "Read", status: "completed" } } }) }
  assert.equal(await readResultPreview(channel, { session: "chat", operation, phase: "status_success",
    anchor: input.id, answer: answer.id }, signal), "已完成")
})

test("旧内核复制计划不共享设备快照、冻结工具或媒体选择，原任务不随副本变化", () => {
  const original = { id: "plan", revision: 3, name: "日报", enabled: true, next: 100,
    attachments: [{ uri: "schedule-attachment:x", name: "报告", preview: { text: "原文" } }],
    frozenBuiltinTools: { whitelist: ["Read"] }, mediaModels: { image: "device" } }
  const copy = duplicateSchedule(original, "副本")
  assert.notEqual(copy.id, original.id)
  assert.equal(copy.enabled, false)
  copy.attachments[0].preview.text = "编辑"
  copy.frozenBuiltinTools.whitelist.push("Edit")
  copy.mediaModels.image = "other"
  assert.equal(original.attachments[0].preview.text, "原文")
  assert.deepEqual(original.frozenBuiltinTools.whitelist, ["Read"])
  assert.equal(original.mediaModels.image, "device")
})

test("旧内核定时连接器校验响应菜单关闭与超时，使用首个取消原因并移除其他监听", async t => {
  const service = { name: "服务", server: "server", mode: "none", choices: [], allowed: () => true }
  const menu = new AbortController(), timeout = new AbortController()
  const removed = t.mock.method(timeout.signal, "removeEventListener")
  const reason = new Error("菜单已关闭")
  t.mock.method(AbortSignal, "timeout", () => timeout.signal)
  let signal
  const client = { toolSnapshot: async (_, caller) => {
    signal = caller
    menu.abort(reason)
    return [{ name: "read" }]
  } }
  await assert.rejects(connectorTools(client, service, menu.signal), e => e === reason)
  assert.equal(signal.aborted, true)
  assert.equal(removed.mock.callCount(), 1)
  timeout.abort(new Error("超时"))
  assert.equal(signal.reason, reason)
  assert.equal(AbortSignal.any([timeout.signal, menu.signal]).reason, timeout.signal.reason)
  const idle = new AbortController(), late = new AbortController()
  const combined = AbortSignal.any([idle.signal, late.signal])
  late.abort(reason)
  assert.equal(combined.reason, reason)
  assert.equal(idle.signal.aborted, false)
  assert.equal(AbortSignal.any([]).aborted, false)
})
