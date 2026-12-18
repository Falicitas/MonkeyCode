import test from "node:test"
import assert from "node:assert/strict"
import { hasScheduleReceipt, manualSchedules, scheduleSessionSearch } from "../src/lib/schedule-manual.ts"

const plan = { id: "a", rule: "daily", enabled: false, next: 0 }
const tick = () => new Promise(resolve => setImmediate(resolve))
function fixture(t) {
  const scope = ["origin", "user", "server", crypto.randomUUID()]
  const listeners = new Set(), writes = [], reads = [], events = [], results = []
  const callbacks = {
    progress: value => events.push(value), open: run => events.push(run.session),
    finish(outcome, detail, excluded) {
      events.push(detail || outcome)
      results.push({ outcome, detail, excluded })
    },
  }
  const source = {
    scope,
    canOpenSession: () => true,
    onSessionReady(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    async run(input) { writes.push(input); return row() },
    async runs(input, signal) { reads.push({ input, signal }); return [row({ session: "chat" })] },
  }
  function row(overrides) {
    const { id: plan, requestId: id } = writes.at(-1)
    return { plan, id, manual: true, status: "queued", session: "", ...overrides }
  }
  const runner = manualSchedules(source)
  t.after(runner.stop)
  return { source, writes, reads, events, results, listeners, row, start: (p = plan) => runner.start(p, callbacks), stop: runner.stop }
}

test("暂停和过期仍可执行，自动跟进不能执行；早到的精确就绪通知只导航一次", async t => {
  const { start, source, writes, listeners, row, events } = fixture(t)
  start({ ...plan, rule: "adaptive" })
  assert.equal(writes.length, 0)
  source.run = async input => {
    writes.push(input)
    const [emit] = listeners
    for (const change of [{ id: "old" }, { plan: "b" }, { session: " " }]) emit(row({ session: "wrong", ...change }))
    emit(row({ session: "chat" })); emit(row({ session: "other" }))
    return row({ session: "late" })
  }
  start(); await tick()
  assert.deepEqual(events, ["submitting", "chat"])
  assert.equal(listeners.size, 0)
  assert.equal(hasScheduleReceipt(source, plan.id), false)
  assert.deepEqual(Object.fromEntries(new URLSearchParams(scheduleSessionSearch(row({ session: "chat&?" })))),
    { session: "chat&?", schedule: "a", run: writes[0].requestId })
})

test("执行回执返回时聊天已被删除，结束跟踪并保留历史入口，不跳转也不补发", async t => {
  const { start, source, writes, listeners, events, results, row } = fixture(t)
  const gate = Promise.withResolvers()
  source.run = input => { writes.push(input); return gate.promise }
  start()
  source.canOpenSession = session => session !== "gone"
  gate.resolve(row({ session: "gone", status: "completed" }))
  await tick()
  assert.deepEqual(events, ["submitting", "session_unavailable"])
  assert.equal(results[0].excluded, false)
  assert.equal(listeners.size, 0)
  assert.equal(writes.length, 1)
  assert.equal(hasScheduleReceipt(source, plan.id), false)
})

test("丢失回执后先读，读取失败不写，查无匹配也只用同一编号，复核拒绝清除旧编号", async t => {
  const { start, source, writes, events } = fixture(t)
  source.run = async input => { writes.push(input); throw new Error(writes.length === 1 ? "offline" : "schedule_review_required") }
  start(); start(); await tick()
  assert.ok(hasScheduleReceipt(source, "a"))
  for (let i = 0; i < 4; i++) assert.equal(hasScheduleReceipt({ scope: source.scope.with(i, "other") }, "a"), false)
  assert.equal(hasScheduleReceipt(source, "b"), false)
  source.runs = async () => { throw new Error("offline") }
  start(); await tick()
  assert.equal(writes.length, 1)
  source.runs = async input => { assert.deepEqual(input, { id: "a", run: writes[0].requestId }); return [] }
  start(); await tick()
  assert.deepEqual(writes, [writes[0], writes[0]])
  assert.deepEqual(events, ["submitting", "runUnconfirmed", "checkingReceipt", "runUnconfirmed", "checkingReceipt", "submitting", "reviewRequired"])
  assert.ok(!hasScheduleReceipt(source, "a"))
})

test("切换计划与离开页面停止监听，不取消已提交任务；旧事件和迟到回执不越界", async t => {
  const { start, stop, source, writes, events, listeners, reads } = fixture(t)
  start(); const [old] = listeners
  start({ ...plan, id: "b" }); stop()
  old({ id: writes[0].requestId, plan: "a", session: "old" })
  await tick()
  assert.deepEqual(events, ["submitting", "submitting"])
  assert.equal(listeners.size, 0)
  start({ ...plan, id: "b" }); await tick()
  assert.equal(events.at(-1), "chat")
  assert.equal(writes.length, 2)
  assert.deepEqual(reads[0].input, { id: "b", run: writes[1].requestId })
  assert.ok(hasScheduleReceipt(source, "a"))
  assert.ok(!hasScheduleReceipt(source, "b"))
})

test("重新进入页面从标签页恢复旧请求，晚到的成功回执不能清除后写入的编号", async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage")
  const storage = new Map()
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  } })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original)
    else delete globalThis.sessionStorage
  })
  const { start, source, events, writes } = fixture(t)
  const key = "schedule.receipt." + JSON.stringify([...source.scope, plan.id])
  const previous = crypto.randomUUID(), newer = crypto.randomUUID()
  storage.set(key, previous)
  source.runs = async ({ id, run }) => {
    assert.deepEqual([id, run], [plan.id, previous])
    storage.set(key, newer)
    return [{ id: run, plan: id, manual: true, status: "completed", session: "saved" }]
  }
  start(); await tick()
  assert.deepEqual(events, ["checkingReceipt", "saved"])
  assert.equal(storage.get(key), newer)
  assert.equal(writes.length, 0)
})

test("切换设备后取消已安排的轮询，不消费旧设备进度", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { start, stop, reads, events, listeners, source } = fixture(t)
  start(); await tick(); stop()
  t.mock.timers.tick(5000); await tick()
  assert.deepEqual(events, ["submitting", "queued"])
  assert.equal(reads.length, 0)
  assert.equal(listeners.size, 0)
  assert.ok(hasScheduleReceipt(source, "a"))
})

test("轮询串行退避至四秒，已确认记录消失不再下发", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { start, source, row, writes, events } = fixture(t)
  let count = 0
  source.runs = async () => ++count < 5 ? [row({ status: "running" })] : []
  start(); await tick()
  for (const [i, delay] of [500, 1000, 2000, 4000, 4000].entries()) {
    t.mock.timers.tick(delay - 1); await tick(); assert.equal(count, i)
    t.mock.timers.tick(1); await tick(); assert.equal(count, i + 1)
  }
  assert.equal(events.at(-1), "runConfirmed")
  assert.equal(writes.length, 1)
  assert.ok(!hasScheduleReceipt(source, "a"))
})

test("已受理后断线保留回执；重查中的读取可中止，迟到空列表不触发写入", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { start, stop, source, events, writes } = fixture(t)
  source.runs = async () => { throw new Error("offline") }
  start(); await tick(); t.mock.timers.tick(500); await tick()
  assert.equal(events.at(-1), "runStatusUnavailable")
  let signal
  source.runs = async (_, s) => { signal = s; return [] }
  start(); stop(); await tick()
  assert.ok(signal.aborted)
  assert.equal(writes.length, 1)
  assert.ok(hasScheduleReceipt(source, "a"))
})

test("手动执行只传递安全原因码，未确认、离线和跳过不当作引擎失败，不自动重试", async t => {
  const { start, source, row, events, writes, reads } = fixture(t)
  for (const [status, detail, expected] of [["failed", "engine_timeout", "engine_timeout"],
    ["failed", "translation:common.close", "engine_reported_failure"], ["failed", "私有文本", "engine_reported_failure"],
    ["failed", "status_success", "engine_reported_failure"], ["missed", "offline", "offline"], ["skipped", "session_busy", "session_busy"],
    ["unknown", "missing_receipt", "unknown"], ["completed", "私有文本", "noSession"]]) {
    const before = writes.length
    source.run = async input => { writes.push(input); return row({ status, detail }) }
    start(); await tick()
    assert.equal(events.at(-1), expected)
    assert.equal(writes.length, before + 1)
    assert.ok(!hasScheduleReceipt(source, "a"))
  }
  assert.equal(reads.length, 0)
})

test("即时回执即使没有 notStarted 也遵守设备的历史排除规则，待核查与执行失败仍可进入记录", async t => {
  const { start, source, row, results, writes } = fixture(t)
  const launch = ["account_unavailable", "project_unavailable", "model_unavailable", "session_unavailable",
    "session_creation_failed", "schedule_attachment_unavailable", "input_not_sent"]
  for (const [status, detail, excluded, notStarted] of [
    ...launch.map(code => ["failed", code, true]), ["missed", "offline", true], ["skipped", "session_busy", true],
    ["cancelled", "", true], ["failed", "other", true, true], ["unknown", "missing_receipt", false],
    ["unknown", "interrupted", false], ["failed", "engine_timeout", false], ["completed", "", false],
  ]) {
    source.run = async input => { writes.push(input); return row({ status, detail, notStarted }) }
    start(); await tick()
    assert.equal(results.at(-1).outcome, "noSession")
    assert.equal(results.at(-1).excluded, excluded, status + ":" + detail)
  }
  assert.equal(writes.length, results.length)
})

test("非手动记录不可恢复；无会话的终态显示原因并释放编号", async t => {
  const { start, stop, source, row, events, writes } = fixture(t)
  start(); stop()
  source.runs = async () => [row({ manual: false, session: "other" })]
  start(); await tick()
  assert.equal(events.at(-1), "runUnconfirmed")
  source.runs = async () => [row({ status: "failed", detail: "project_unavailable" })]
  start(); await tick()
  assert.equal(events.at(-1), "project_unavailable")
  assert.equal(writes.length, 1)
  assert.ok(!hasScheduleReceipt(source, "a"))
})
