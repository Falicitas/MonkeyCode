import test from "node:test"
import assert from "node:assert/strict"
import { setImmediate as tick } from "node:timers/promises"
import { menuEntries, replyNeedsReview, replyProgress, requestInbox, resultEntries } from "../src/pages/client/schedule-reply-progress.ts"
import { scheduleNoticeFeed } from "../src/lib/schedule-notices.ts"

const input = { role: "user", id: "u-turn-1", queueMessageId: "op", parts: [{ type: "text", text: "私有追问" }] }
const answer = { role: "assistant", id: "a-turn-1", endedAt: 123, parts: [{ type: "text", text: "私有回答" }] }
const ref = { plan: crypto.randomUUID(), run: crypto.randomUUID() }
const source = { notice: { name: "日报", session: "s", plan: ref.plan, id: ref.run }, received: 123, order: 1 }
function setup(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] })
  const controller = new AbortController(), calls = []
  let listen, interact, pending
  const chat = { id: "s", status: "idle" }
  const page = { session: chat, eventSeq: 5, messages: [] }
  const queue = { paused: false, messages: [{ id: "op", text: "私有排队内容" }] }
  const channel = {
    connectionSignal: controller.signal,
    interactions: {
      pendingKind: () => pending,
      subscribe(fn) { interact = fn; return () => { interact = undefined } },
    },
    listen(fn) { listen = fn; return () => { listen = undefined } },
    async history(session, cursor, options) {
      calls.push(["history", session, cursor, options.reading, options.signal.aborted])
      return page
    },
    async queue(session, signal, scheduled) {
      calls.push(["queue", session, signal.aborted, scheduled])
      return { sessionId: session, queue, eventSeq: page.eventSeq }
    },
  }
  const store = replyProgress(channel)
  const stop = store.connect()
  t.after(stop)
  const notify = (params = { queueChanged: true }, method = "state", session = "s") =>
    listen?.("_monkeyai/session/" + method, session, { sessionId: session, eventSeq: page.eventSeq, ...params })
  const stream = (seq, index, type, id = answer.id, session = "s") => listen?.("session/update", session, {
    sessionId: session, _meta: { messageId: id, eventSeq: seq, updateIndex: index, messageAt: seq * 1000 },
    update: { sessionUpdate: type, content: { type: "text", text: "私有正文" }, status: "pending", toolCallId: "a" },
  })
  const flush = async () => { await tick(); t.mock.timers.tick(300); await tick() }
  const row = () => store.snapshot()[0]
  const request = kind => { pending = kind; interact?.() }
  const start = async (seq = 5) => { store.track("s", "op", source, seq, ref); await tick() }
  return { store, row, request, notify, stream, flush, page, queue, chat, controller, start, channel, calls, stop }
}

test("确认后原位显示，旧轮已结束、队列空或同聊天另一条在运行均不能代替本条的执行证据", async t => {
  const s = setup(t)
  s.page.messages = [{ ...input, queueMessageId: "old" }, answer]
  s.store.track("s", "op", source, 5, ref)
  assert.equal(s.row().phase, "queued")
  await tick()
  assert.deepEqual(s.calls, [["history", "s", undefined, "result", false], ["queue", "s", false, true]])
  assert.deepEqual(s.row().ref, ref)
  assert.equal(s.row().name, "日报")
  assert.doesNotMatch(JSON.stringify(s.row()), /私有/)
  s.chat.status = "running"
  s.queue.submittingId = "old"
  s.notify({ state: { status: "running" } })
  await s.flush()
  assert.equal(s.row().phase, "queued")
  s.queue.messages = []
  s.notify({ finish: true })
  await s.flush()
  assert.equal(s.row().phase, "unknown")
  s.store.dismiss(s.row())
  s.notify()
  await s.flush()
  assert.equal(s.calls.length, 6)
  assert.equal(s.row(), undefined)
})

test("同毫秒补领的多轮任务保持原位，切到普通聊天新加一行，不挤掉旧提醒", t => {
  const s = setup(t)
  const feed = scheduleNoticeFeed(s.controller.signal)
  const { results } = feed
  s.channel.schedules = { results }
  t.mock.method(Date, "now", () => 123)
  const receive = id => feed.receive({ id, name: "日报", session: "s", plan: "plan", status: "completed" })
  for (const id of ["one", "two", "three"]) receive(id)
  const order = () => resultEntries(results.snapshot(), s.store.snapshot()).map(r => r.operation ?? r.notice.id)
  const middle = results.snapshot()[1]
  s.store.track("s", "reply", middle)
  results.dismiss(middle)
  assert.deepEqual(order(), ["three", "reply", "one"])
  s.store.track("s", "plain")
  receive("four")
  assert.deepEqual(order(), ["four", "plain", "three", "reply", "one"])
  assert.equal(s.store.snapshot()[1].ref, undefined)
})

test("运行行编辑时保持位置，审批只接替同一轮；确认入队后用原行展示进度，不覆盖旧结果", () => {
  const other = { running: { session: "other", serial: 1 }, name: "同名" }
  const row = { running: { session: "s", serial: 2 }, name: "同名" }
  const request = { alert: { id: 7, kind: "permission", session: "s" }, turn: row.running }
  const items = [source]
  const original = menuEntries([], [other, row], items, [])[1]
  const changed = { ...row, name: "改名" }
  const moved = menuEntries([], [changed, other], items, [], row, undefined, 1)
  assert.equal(moved[1].row, changed)
  assert.equal(moved[1].key, original.key)
  const waiting = menuEntries([request], [other], items, [], row, undefined, 1)
  assert.deepEqual(waiting.map(item => item.row), [other, row, source])
  assert.equal(waiting[1].key, original.key)
  const next = { ...request, turn: { ...row.running } }
  assert.equal(menuEntries([next], [other], items, [], row, undefined, 1)[0].row, next)
  const slot = { key: original.key, index: 1, operation: "added" }
  const queued = { operation: "added", phase: "queued", session: "s", order: 3 }
  for (const phase of ["queued", "starting", "status_running", "status_success", "status_interrupted", "status_error"]) {
    const entry = { ...queued, phase }
    const list = menuEntries([], [other], items, [entry], undefined, slot)
    assert.deepEqual(list.map(item => item.row), [other, entry, source])
    assert.equal(list[1].key, original.key)
  }
  const paused = menuEntries([], [other, row], items, [{ ...queued, phase: "paused" }], undefined, slot)
  assert.equal(new Set(paused.map(item => item.key)).size, 4)
  assert.equal(paused[1].row, row)
  assert.equal(paused[2].key, queued.operation)
})

test("继续回复原位接替本条，改普通聊天或其他轮次不带走原来的进度", async t => {
  const s = setup(t)
  const feed = scheduleNoticeFeed(s.controller.signal)
  s.channel.schedules = { results: feed.results }
  feed.receive({ ...source.notice, status: "completed" })
  const [original] = feed.results.snapshot()
  s.store.track("s", "op", original, 5, ref)
  const first = s.row()
  s.store.track("s", "other", first, 5, { ...ref, run: crypto.randomUUID() })
  s.store.track("s", "plain", first, 5)
  assert.equal(s.store.snapshot().length, 3)
  s.store.track("s", "continued", first, 5, ref)
  assert.deepEqual(s.store.snapshot().map(r => r.operation), ["other", "plain", "continued"])
  const continued = s.store.snapshot().at(-1)
  assert.equal(continued.order, original.order)
  assert.equal(continued.name, "日报")
  assert.deepEqual(continued.ref, ref)
  s.store.dismiss(first)
  assert.equal(s.store.snapshot().at(-1), continued)
  s.queue.messages = [{ id: "continued", text: "再次回复" }]
  await s.flush()
  assert.equal(s.store.snapshot().at(-1).phase, "queued")
})

for (const [flag, expected] of [["unsent", "queue.unsent"], ["unconfirmed", "pendingReceipt"]])
  test("单条 " + flag + " 优先于整队暂停；唤回隐藏的进度，手动重发后按原消息号衔接", async t => {
    const s = setup(t)
    const [message] = s.queue.messages
    message.scheduleRun = ref
    await s.start()
    s.store.dismiss(s.row())
    assert.equal(s.row(), undefined)
    s.queue.paused = true
    message.manualRetry = flag
    s.notify()
    await s.flush()
    assert.equal(s.row().phase, expected)
    assert.equal(replyNeedsReview(s.row().phase), true)
    assert.equal(s.store.watch("s", "op"), undefined)
    assert.doesNotMatch(JSON.stringify(s.row()), /私有/)
    s.queue.paused = false
    s.notify()
    await s.flush()
    assert.equal(s.row().phase, expected)
    s.queue.submittingId = "op"
    s.notify()
    await s.flush()
    assert.equal(s.row().phase, "starting")
    assert.equal(replyNeedsReview(s.row().phase), false)
    s.page.messages = [input, answer]
    s.notify({ finish: true })
    await s.flush()
    assert.equal(s.row().phase, "status_success")
    assert.equal(s.row().operation, "op")
  })

test("只对匹配的手动项开启核对，另一条普通消息保持排队；迟到的新追问不替换待处理项", async t => {
  const s = setup(t)
  Object.assign(s.queue.messages[0], { scheduleRun: ref, manualRetry: "unconfirmed" })
  s.queue.messages.push({ id: "plain", text: "其他" })
  await s.start()
  const original = s.row()
  s.store.track("s", "plain")
  await s.flush()
  const phase = id => s.store.snapshot().find(r => r.operation === id)?.phase
  assert.equal(phase("plain"), "queued")
  assert.equal(phase("op"), "pendingReceipt")
  s.store.track("s", "next", original, 5, ref)
  assert.equal(phase("op"), "pendingReceipt")
  for (const scheduleRun of [undefined, { ...ref, run: crypto.randomUUID() }]) {
    s.queue.messages[0].scheduleRun = scheduleRun
    s.notify()
    await s.flush()
    assert.equal(phase("op"), "unknown")
    assert.equal(phase("plain"), "queued")
  }
})

test("队列暂停、投递准备、运行、成功分开呈现，同序号的队列通知仍生效，结束即停止读取", async t => {
  const s = setup(t)
  s.queue.paused = true
  await s.start()
  assert.equal(s.row().phase, "paused")
  s.queue.paused = false
  s.queue.submittingId = "op"
  s.queue.submittingMessageId = input.id
  s.notify({ queue: s.queue })
  await s.flush()
  assert.equal(s.row().phase, "starting")
  s.page.messages = [input]
  s.chat.status = "running"
  s.notify({ message: input }, "message")
  await s.flush()
  assert.equal(s.row().phase, "status_running")
  assert.equal(s.row().anchor, input.id)
  s.chat.status = "idle"
  s.page.messages = [input, answer]
  s.notify({ finish: true, state: { status: "idle" } })
  await s.flush()
  assert.equal(s.row().phase, "status_success")
  assert.equal(s.row().answer, answer.id)
  assert.doesNotMatch(JSON.stringify(s.row()), /私有/)
  const count = s.calls.length
  s.notify({ state: { status: "running" } })
  s.request("question")
  await s.flush()
  assert.equal(s.calls.length, count)
  for (const msgs of [[input], [{ ...input, queueMessageId: "old" }, answer], [input, { ...answer, endedAt: undefined }]])
    s.store.viewed("s", msgs)
  s.store.viewed("other", [input, answer])
  assert.equal(s.store.snapshot().length, 1)
  s.store.viewed("s", [input, answer])
  assert.equal(s.row(), undefined)
})

test("收起工作中只隐藏，审批或提问时再次出现，收起请求不会处理它", async t => {
  const s = setup(t)
  await s.start()
  s.store.dismiss(s.row())
  s.page.messages = [input]
  s.chat.status = "running"
  s.notify({ messageId: input.id, queueMessageId: "op" }, "history_changed")
  await s.flush()
  assert.equal(s.row(), undefined)
  s.request("permission")
  assert.equal(s.row().phase, "handleRequest")
  s.request(undefined)
  await s.flush()
  assert.equal(s.row().phase, "status_running")
  s.request("question")
  assert.equal(s.row().phase, "handleRequest")
  s.store.dismiss(s.row())
  await s.flush()
  assert.equal(s.channel.interactions.pendingKind("s"), "question")
  assert.equal(s.row(), undefined)
})

test("执行中摘要按最近更新排序，等待优先，原聊天不挂定时标记，同一聊天的历史终态不占用当前入口", () => {
  const ids = ["previous", "visible", "origin", "permission", "question", "tracked", "queued", "starting", "history"]
  const rows = ids.map((session, serial) => ({ running: { session, serial }, name: session, scheduled: session === "previous",
    updatedAt: new Date(serial * 1000).toISOString() }))
  const requests = ["permission", "question"].map((kind, id) => ({ name: kind, alert: { session: kind, kind, id } }))
  const activities = ["status_running", "queued", "starting", "handleRequest", "status_success"].map((phase, i) =>
    ({ phase, session: [...ids.slice(5), "previous"][i], operation: "op" + i }))
  const inbox = requestInbox(requests, activities, "visible", alert => alert.kind !== "permission", rows)
  assert.deepEqual(inbox.menu.map(row => row.name), ["question"])
  assert.deepEqual(inbox.running.map(row => [row.name, row.scheduled]), [["origin", false], ["previous", true]])
  assert.deepEqual(inbox.activities, activities)
  assert.equal(rows[0].name, "previous")
})

test("收起执行中只针对本轮；删除、断开或收起已在跟踪的消息，不回退到聊天摘要", async t => {
  const s = setup(t)
  const one = { session: "s", serial: 1 }, next = { session: "s", serial: 2 }
  assert.ok(s.store.runningVisible(one))
  s.store.dismissRunning(one)
  assert.equal(s.store.runningVisible(one), false)
  assert.ok(s.store.runningVisible(next))
  assert.deepEqual(s.calls, [])
  await s.start()
  s.store.dismiss(s.row())
  assert.equal(s.store.runningVisible(next), false)
  s.chat.status = "idle"
  s.page.messages = [input, answer]
  s.notify({ finish: true }); await s.flush()
  assert.ok(s.store.runningVisible(next))
  assert.equal(s.row().phase, "status_success")
  s.store.forgetSessions(["s"])
  assert.equal(s.store.runningVisible(next), false)
  assert.ok(s.store.runningVisible({ session: "other" }))
  s.controller.abort()
  assert.equal(s.store.runningVisible({ session: "other" }), false)
})

test("末页先报告等待时只列一个入口，收起不丢两条投递，处理后分别恢复真实进度", async t => {
  const s = setup(t)
  s.chat.pendingInteraction = "question"
  await s.start()
  s.store.track("s", "second", undefined, 5)
  await s.flush()
  const entries = (viewing = "") => requestInbox([], s.store.snapshot(), viewing, () => true).activities
  assert.equal(s.store.snapshot().length, 2)
  assert.equal(entries().length, 1)
  assert.equal(entries("s").length, 0)
  s.store.dismiss(entries()[0])
  s.notify(); await s.flush()
  assert.equal(entries().length, 0)
  delete s.chat.pendingInteraction
  s.chat.status = "running"
  s.page.messages = [input]
  s.queue.messages = [{ id: "second", text: "后续" }]
  s.notify(); await s.flush()
  assert.deepEqual(entries().map(row => [row.operation, row.phase]), [["op", "status_running"], ["second", "queued"]])
})

test("只显示自己的投递准备步骤，审批和提问分开显示，开始执行后清掉输入阶段", async t => {
  const s = setup(t)
  s.queue.submittingId = "other"
  s.queue.inputStage = "files"
  await s.start()
  assert.equal(s.row().stage, undefined)
  s.queue.submittingId = "op"
  for (const stage of ["session", "skill", "resources", "files"]) {
    s.queue.inputStage = stage
    s.notify()
    await s.flush()
    assert.equal(s.row().stage, stage)
    assert.equal(s.row().work, undefined)
  }
  s.request("permission")
  assert.equal(s.row().awaiting, "permission")
  assert.equal(s.row().stage, undefined)
  s.request("question")
  assert.equal(s.row().awaiting, "question")
  s.request(undefined)
  s.chat.status = "running"
  s.page.messages = [input, { ...answer, startedAt: 10, at: 200, endedAt: undefined, parts: [{ type: "thought", text: "私有思考" }] }]
  await s.flush()
  assert.deepEqual(s.row().work, { kind: "thinking", startedAt: 10, at: 200 })
  assert.equal(s.row().stage, undefined)
  assert.equal(s.row().awaiting, undefined)
  assert.doesNotMatch(JSON.stringify(s.store.snapshot()), /私有/)
})

test("仅可见的活动行共用一个校准时钟，收起、离开和断线不在后台轮询", async t => {
  const s = setup(t)
  s.queue.messages.push({ id: "next", text: "其他操作" })
  await s.start()
  s.store.track("s", "next")
  await s.flush()
  const reads = () => s.calls.filter(c => c[0] === "history").length
  const before = reads()
  t.mock.timers.tick(60000); await tick()
  assert.equal(reads(), before)
  const first = s.store.watch("s", "op"), second = s.store.watch("s", "next")
  await tick()
  assert.equal(reads(), before + 1)
  first()
  t.mock.timers.tick(19999); await tick()
  assert.equal(reads(), before + 1)
  t.mock.timers.tick(1); await tick()
  assert.equal(reads(), before + 2)
  second()
  t.mock.timers.tick(60000); await tick()
  assert.equal(reads(), before + 2)
  s.store.dismiss(s.row())
  assert.equal(s.store.watch("s", "op"), undefined)
  s.store.watch("s", "next")
  await tick()
  s.controller.abort()
  t.mock.timers.tick(60000); await tick()
  assert.equal(reads(), before + 3)
})

test("实时活动匹配会话、回答编号与版本，普通片段不追读，工具并行时回读仍忙的动作", async t => {
  const s = setup(t)
  const live = { ...answer, endedAt: undefined, at: 1000, startedAt: 500, parts: [] }
  s.chat.status = "running"
  s.page.messages = [input, live]
  await s.start()
  const send = s.stream
  send(6, 0, "agent_message_chunk")
  assert.equal(s.row().work.kind, "working")
  const off = s.store.watch("s", "op")
  await tick()
  const count = s.calls.length
  send(5, 0, "agent_message_chunk")
  send(6, 0, "agent_message_chunk", "other")
  send(6, 0, "agent_message_chunk", live.id, "other")
  assert.equal(s.row().work.kind, "working")
  send(7, 1, "agent_thought_chunk")
  send(7, 0, "agent_message_chunk")
  send(6, 0, "agent_message_chunk")
  assert.deepEqual(s.row().work, { kind: "thinking", at: 7000, startedAt: 500 })
  send(7, 2, "agent_message_chunk")
  assert.equal(s.row().work.kind, "replying")
  assert.doesNotMatch(JSON.stringify(s.row()), /私有/)
  assert.equal(s.calls.length, count)
  live.at = 9000
  live.parts = [{ type: "tool_call", toolCallId: "a" }, { type: "tool_call", toolCallId: "b" }]
  s.page.eventSeq = 9
  s.page.toolCalls = { a: { name: "CronList", status: "pending" }, b: { name: "Read", status: "completed" } }
  send(8, 0, "tool_call")
  send(9, 0, "tool_call_update")
  await s.flush()
  assert.equal(s.calls.length, count + 1)
  assert.equal(s.row().work.action, "list")
  send(10, 0, "agent_message_chunk")
  assert.equal(s.row().work.kind, "tool")
  s.page.eventSeq = 11
  s.page.messages = [input, answer]
  s.chat.status = "idle"
  s.notify({ finish: true })
  await s.flush()
  assert.equal(s.row().phase, "status_success")
  assert.equal(s.row().work, undefined)
  t.mock.timers.tick(60000); await tick()
  assert.equal(s.calls.length, count + 2)
  off()
})

test("刷新前后收到的流式进度不被落后末页或迟到失败覆盖，最新终态仍能结算", async t => {
  const s = setup(t)
  s.chat.status = "running"
  s.page.messages = [input, { ...answer, endedAt: undefined, at: 1000, startedAt: 500, parts: [] }]
  await s.start()
  const off = s.store.watch("s", "op")
  await tick()
  s.stream(7, 0, "agent_thought_chunk")
  s.store.refresh(s.row())
  await s.flush()
  assert.equal(s.row().checking, false)
  assert.equal(s.row().work.kind, "thinking")
  const history = s.channel.history
  let reject
  s.channel.history = () => new Promise((_, fail) => { reject = fail })
  s.store.refresh(s.row())
  await s.flush()
  s.stream(8, 0, "agent_message_chunk")
  reject(new Error("之前的读取失败"))
  await tick()
  assert.equal(s.row().checking, false)
  assert.equal(s.row().phase, "status_running")
  assert.equal(s.row().work.kind, "replying")
  s.channel.history = history
  s.page.eventSeq = 9
  s.chat.status = "idle"
  s.page.messages = [input, answer]
  s.notify({ finish: true })
  await s.flush()
  assert.equal(s.row().phase, "status_success")
  off()
})

test("同一操作的可见行独立释放，主动收起即停止校准，不等界面卸载", async t => {
  const s = setup(t)
  await s.start()
  const off = s.store.watch("s", "op")
  const second = s.store.watch("s", "op")
  await tick()
  const prev = s.calls.length
  off(); off()
  t.mock.timers.tick(20000); await tick()
  assert.equal(s.calls.length, prev + 2)
  s.store.dismiss(s.row())
  t.mock.timers.tick(40000); await tick()
  assert.equal(s.calls.length, prev + 2)
  second()
})

test("后台风格选择和聊天返回的待确认请求都提供操作入口，已完成的工具不阻塞进度", async t => {
  const s = setup(t)
  s.chat.status = "running"
  s.page.messages = [input]
  s.page.toolCalls = { tool: { name: "design_await_style_choice", status: "in_progress" } }
  await s.start()
  assert.equal(s.row().phase, "handleRequest")
  assert.equal(s.row().awaiting, "question")
  s.page.toolCalls.tool.status = "completed"
  s.notify({ state: { status: "running" } })
  await s.flush()
  assert.equal(s.row().phase, "status_running")
  s.chat.pendingInteraction = "permission"
  s.notify({ state: { pendingInteraction: "permission" } })
  await s.flush()
  assert.equal(s.row().phase, "handleRequest")
  assert.equal(s.row().awaiting, "permission")
})

test("非末页、混入其他交付轮次或缺少消息对都不能把本次标成完成", async t => {
  const s = setup(t)
  s.page.messages = [input, answer]
  s.page.newerCursor = "more"
  await s.start()
  assert.equal(s.row().phase, "statusUnavailable")
  s.page.newerCursor = null
  s.page.messages = [{ ...input, turnId: "t1" }, { ...answer, turnId: "t2" }]
  s.notify({ finish: true })
  await s.flush()
  assert.equal(s.row().phase, "unknown")
  s.page.messages = [input]
  s.notify({ finish: true })
  await s.flush()
  assert.equal(s.row().phase, "statusUnavailable")
})

test("读取队列失败前已收到新事件时，旧失败不会覆盖新请求或让隐藏行误报", async t => {
  const s = setup(t)
  let reject
  s.channel.queue = () => new Promise((_, fail) => { reject = fail })
  await s.start()
  s.store.dismiss(s.row())
  s.page.messages = [input, answer]
  s.page.eventSeq++
  s.notify({ finish: true })
  reject(new Error("旧读口中断"))
  await tick()
  assert.equal(s.row(), undefined)
  await s.flush()
  assert.equal(s.row().phase, "status_success")
})

for (const status of ["error", "interrupted"]) test("隐藏期间收到本条的 " + status + " 会重新显示", async t => {
  const s = setup(t)
  await s.start()
  s.store.dismiss(s.row())
  s.chat.status = status
  s.page.messages = [input]
  s.notify({ finish: true })
  await s.flush()
  assert.equal(s.row().phase, "status_" + status)
  s.store.dismiss(s.row())
  assert.equal(s.row(), undefined)
})

test("直接回读同轮插话后的答案；不借用下一轮、未结束、非配对的回复或其他聊天", async t => {
  const s = setup(t)
  s.page.messages = [input, { ...answer, endedAt: undefined }]
  await s.start()
  assert.equal(s.row().phase, "statusUnavailable")
  for (const messages of [[input, { ...answer, id: "a-other" }], [input, answer, { role: "user", id: "u-x" }],
    [{ ...input, origin: { type: "steer" } }, answer]]) {
    s.page.messages = messages
    s.notify({ finish: true })
    await s.flush()
    assert.equal(s.row().phase, "unknown")
  }
  s.chat.id = "wrong"
  s.page.messages = [input, answer]
  s.notify({ finish: true })
  await s.flush()
  assert.equal(s.row().phase, "statusUnavailable")
  s.chat.id = "s"
  s.page.messages.push({ role: "user", origin: { type: "steer" }, id: "u-steer-2" }, { ...answer, id: "a-steer-2" })
  s.store.refresh(s.row())
  assert.equal(s.row().checking, true)
  await s.flush()
  assert.equal(s.row().phase, "status_success")
  assert.equal(s.row().answer, "a-steer-2")
  assert.equal(s.row().checking, false)
})

function steer(n) {
  return [{ role: "user", id: "u-steer-" + n, origin: { type: "steer" } }, { ...answer, id: "a-steer-" + n }]
}

test("末页全是插话时只回溯到本轮输入，按同一个版本核对最终回答，不继续读更早的会话", async t => {
  const s = setup(t)
  const reads = []
  s.channel.history = async (session, cursor, opts) => {
    reads.push([session, cursor, opts.reading, opts.direction])
    const messages = !cursor ? [...steer(4), ...steer(5)] : cursor === "c1" ? [...steer(2), ...steer(3)] : [input, answer]
    return { ...s.page, messages, olderCursor: cursor === "c1" ? "c2" : cursor ? "c3" : "c1" }
  }
  await s.start()
  assert.deepEqual(reads, [["s", undefined, "result", undefined], ["s", "c1", "result", "older"], ["s", "c2", "result", "older"]])
  assert.equal(s.row().phase, "status_success")
  assert.equal(s.row().anchor, input.id)
  assert.equal(s.row().answer, "a-steer-5")
  assert.doesNotMatch(JSON.stringify(s.row()), /私有/)
  assert.equal(s.calls.length, 0)
})

test("插话前页会话、版本、状态变化或页面重复时不拼接；超过八页停止", async t => {
  const s = setup(t)
  const last = { ...s.page, messages: steer(2), olderCursor: "first" }
  let older
  s.channel.history = async (_, cursor) => cursor ? older : last
  for (const patch of [{ session: { id: "wrong", status: "idle" } }, { eventSeq: 6 },
    { session: { id: "s", status: "running" } }, { messages: [input, ...steer(2)] },
    { messages: [] }, { messages: steer(1), olderCursor: "first" }]) {
    older = { ...s.page, messages: [input, answer], ...patch }
    if (!s.row()) await s.start()
    else { s.store.refresh(s.row()); await s.flush() }
    assert.equal(s.row().phase, "statusUnavailable")
    assert.equal(s.row().answer, undefined)
  }
  let calls = 0
  s.channel.history = async (_, cursor) => cursor ? { ...s.page, messages: steer(20 + ++calls), olderCursor: "more" + calls } : last
  s.store.refresh(s.row())
  await s.flush()
  assert.equal(calls, 8)
  assert.equal(s.row().phase, "statusUnavailable")
})

test("插话回溯途中删除会话会中止传输，不再读取下一页或队列", async t => {
  const s = setup(t)
  let signal, finish
  s.channel.history = async (_, cursor, opts) => cursor ? new Promise(resolve => { signal = opts.signal; finish = resolve }) :
    { ...s.page, messages: steer(3), olderCursor: "first" }
  await s.start()
  s.notify({}, "deleted")
  assert.equal(signal.aborted, true)
  finish({ ...s.page, messages: steer(2), olderCursor: "second" })
  await s.flush()
  assert.deepEqual(s.store.snapshot(), [])
  assert.deepEqual(s.calls, [])
})

test("同会话多次发送合用一次读口，旧终态不能算作后一次的完成，普通消息不带任务名", async t => {
  const s = setup(t)
  s.page.messages = [input]
  s.chat.status = "running"
  await s.start()
  s.store.track("s", "next")
  s.queue.messages = [{ id: "next", text: "其他内容" }]
  s.chat.status = "idle"
  s.page.messages.push(answer)
  s.notify({ finish: true })
  s.notify({ queueChanged: true })
  await s.flush()
  assert.deepEqual(s.calls.map(c => c[0]), ["history", "history", "queue"])
  assert.deepEqual(s.store.snapshot().map(r => [r.operation, r.name, r.phase]), [["op", "日报", "status_success"], ["next", undefined, "queued"]])
  s.store.dismiss(s.row())
  assert.equal(s.row().operation, "next")
})

test("历史或队列落后于入队回执时禁止采信，旧事件不回退，连续事件只读一次，不轮询", async t => {
  const s = setup(t)
  s.page.messages = [input, answer]
  await s.start(9)
  assert.equal(s.row().phase, "statusUnavailable")
  s.notify({ finish: true })
  s.notify({ eventSeq: 10 }, "state", "other")
  await s.flush()
  assert.equal(s.calls.length, 1)
  s.page.eventSeq = 9
  s.page.messages = []
  s.channel.queue = async () => ({ eventSeq: 8, sessionId: "s", queue: s.queue })
  s.notify()
  await s.flush()
  assert.equal(s.row().phase, "statusUnavailable")
  s.page.messages = [input, answer]
  for (let i = 0; i < 15; i++) s.notify({ finish: true })
  await s.flush()
  assert.equal(s.row().phase, "status_success")
  t.mock.timers.tick(60000)
  await tick()
  assert.equal(s.calls.length, 3)
})

test("读取中的旧快照不能抢先结算新状态，失败只给刷新入口，不尝试重发", async t => {
  const s = setup(t)
  let resolve
  const history = s.channel.history
  s.channel.history = () => new Promise(done => { resolve = done })
  await s.start()
  s.notify({ state: { status: "running" }, eventSeq: 6 })
  resolve({ session: s.chat, eventSeq: 5, messages: [input, answer] })
  await tick()
  assert.equal(s.row().phase, "queued")
  s.channel.history = async () => { throw new Error("中断") }
  await s.flush()
  assert.equal(s.row().phase, "statusUnavailable")
  s.channel.history = history
  s.page.eventSeq = 6
  s.store.refresh(s.row())
  await s.flush()
  assert.equal(s.row().phase, "queued")
  assert.equal(s.calls.length, 2)
})

for (const action of ["broadcast", "local", "disconnect", "unmount"]) test("主动中止并丢弃迟到的进度：" + action, async t => {
  const s = setup(t)
  let signal, resolve
  s.channel.history = (_session, _cursor, options) => new Promise(done => { signal = options.signal; resolve = done })
  await s.start()
  if (action === "local") s.store.forgetSessions(["s"])
  else if (action === "broadcast") s.notify({}, "deleted")
  else if (action === "disconnect") s.controller.abort()
  else s.stop()
  assert.equal(signal.aborted, true)
  resolve({ session: s.chat, eventSeq: 8, messages: [input, answer] })
  s.store.track("s", "late")
  await s.flush()
  assert.deepEqual(s.store.snapshot(), [])
})
