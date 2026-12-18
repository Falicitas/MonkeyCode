import test from "node:test"
import assert from "node:assert/strict"
import { scheduleOptions } from "../src/lib/device-schedules.ts"
import { chatSchedule, followUpInputs, followUpTarget, matchesFollowUp, readChatRuns, readScheduleRunRef, selectedRunFromQuery } from "../src/lib/schedule-chat.ts"
import { scheduleSessionSearch } from "../src/lib/schedule-manual.ts"
import { appendTranscriptChunk, readHistory, sendMessage, sessionFieldFeed, transcriptFeed, queueReceipt } from "../src/lib/device-workspace.ts"
import { composerDrafts, draftKey } from "../src/pages/client/composer-drafts.ts"
import { nextQueueMessage, projectDirectSend, queueEditFields, queueReviewRow, queueRowState, readDeviceQueue, rememberQueuedFollowUps } from "../src/pages/client/device-queue-row.ts"
import labels from "../src/i18n/schedule.json" with { type: "json" }
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"

const plan = crypto.randomUUID(), run = crypto.randomUUID(), ref = { plan, run }
const link = () => new URLSearchParams(scheduleSessionSearch({ session: "chat", plan, id: run }))
const schedules = { options: scheduleOptions({ runFollowUp: true }) }

const selectedRow = { id: run, plan, session: "chat", name: "订阅报告", due: 123, started: 124, status: "completed", manual: true, detail: "" }
const newer = { ...selectedRow, id: crypto.randomUUID(), due: 222, name: "新一轮" }
const loaded = data => followUpTarget("chat", ref, { data, failed: false })

test("输入区只用显式选中的轮次，复用本次历史读取，不用同会话的最新一轮", async () => {
  const signal = new AbortController().signal
  const reads = []
  const history = await readChatRuns({ list: async () => [{ id: plan, zone: "America/New_York" }],
    async runs(params, caller) { reads.push(params); assert.equal(caller, signal); return [selectedRow, newer] },
  }, plan, run, signal, "chat")
  assert.deepEqual(reads, [{ id: plan, run, historyOnly: true }])
  assert.equal(history.runs[0], newer)
  assert.deepEqual(loaded(history), { run: selectedRow, zone: "America/New_York" })
  assert.equal(followUpTarget("chat", undefined, { data: history, failed: false }), undefined)
  assert.deepEqual(followUpTarget("chat", null, { data: history, failed: false }), { issue: "invalidRunLink" })
  assert.deepEqual(followUpTarget("chat", ref, { failed: false }), { issue: "loading" })
  assert.deepEqual(followUpTarget("chat", ref, { data: history, failed: true }), { issue: "runReadFailed" })
})

test("跨会话链接不冒用另一聊天的轮次，上传准备期间失效或换目标不得继续发送", async () => {
  let queries = 0
  const history = await readChatRuns({ list: async () => [], async runs() {
    queries++; return [newer, { ...selectedRow, session: "someone-else" }]
  } }, plan, run, new AbortController().signal, "chat")
  assert.equal(queries, 1)
  assert.equal(history.target, undefined)
  assert.deepEqual(loaded(history), { issue: "missingRun" })
  for (const target of [undefined, newer, { ...selectedRow, session: "another" }, { ...selectedRow, plan: crypto.randomUUID() }]) {
    assert.equal(matchesFollowUp(target, "chat", ref), false)
    assert.deepEqual(loaded({ ...history, target }), { issue: "missingRun" })
  }
  assert.equal(matchesFollowUp({ ...selectedRow, status: "running" }, "chat", ref), true)
})

test("会话刚就绪时仅为显式追问补查历史之外的轮次，不改变菜单、状态和普通聊天的读取", async () => {
  const signal = new AbortController().signal
  const reads = []
  const starting = { ...selectedRow, status: "running", notStarted: true, sessionStatus: "created", due: 333 }
  const source = { list: async () => [], async runs(params, caller) {
    reads.push(params); assert.equal(caller, signal)
    return params.historyOnly ? [newer] : [newer, starting]
  } }
  const regular = await readChatRuns(source, plan, run, signal)
  assert.equal(regular.target, undefined)
  assert.deepEqual(reads, [{ id: plan, run, historyOnly: true }])
  const history = await readChatRuns(source, plan, run, signal, "chat")
  assert.deepEqual(reads.slice(1), [{ id: plan, run, historyOnly: true }, { id: plan, run }])
  assert.equal(loaded(history).run, starting)
  assert.deepEqual(history.runs, [newer])
  assert.equal(history.badge, undefined)
})

test("追问补查区分读取失败、确实缺失和恢复；切走后迟到的轮次不能启用发送", async () => {
  const controller = new AbortController()
  const read = exact => readChatRuns({ list: async () => [], runs: async params => params.historyOnly ? [newer] : exact() },
    plan, run, controller.signal, "chat")
  const failed = await read(() => { throw new Error("offline") })
  assert.deepEqual(loaded(failed), { issue: "runReadFailed" })
  assert.deepEqual(failed.runs, [newer])
  for (const rows of [[], [newer], [{ ...selectedRow, session: "wrong" }], [{ ...selectedRow, plan: "wrong" }]]) {
    assert.deepEqual(loaded(await read(() => rows)), { issue: "missingRun" })
  }
  assert.equal(loaded(await read(() => [selectedRow])).run, selectedRow)
  await assert.rejects(read(() => { controller.abort(); return [selectedRow] }), { name: "AbortError" })
})

test("目录最近运行和单边链接只用于展示，不从目录补追问；设备须明确支持", () => {
  const summary = { id: "chat", schedulePlanId: plan, scheduleRunId: run }
  for (const fields of [{}, { schedule: plan }, { run }, { schedule: "", run }, { schedule: plan, run: "" }]) {
    const query = new URLSearchParams({ session: "chat", ...fields })
    assert.equal(chatSchedule(query, "chat", summary).plan, plan)
    assert.equal(selectedRunFromQuery(query, "chat", true), undefined)
  }
  for (const capability of [false, undefined, 1, "true", {}]) {
    const supported = scheduleOptions({ runFollowUp: capability }).runFollowUp
    assert.equal(supported, false)
    assert.equal(selectedRunFromQuery(link(), "chat", supported), undefined)
  }
  assert.equal(selectedRunFromQuery(link(), "other", true), undefined)
  assert.equal(selectedRunFromQuery(link(), "", true), undefined)
  assert.deepEqual(selectedRunFromQuery(link(), "chat", true), ref)
})

test("不接受重复参数或损坏的完整运行链接；协议层拒绝越权和无效编号，不发包", async () => {
  for (const key of ["session", "schedule", "run"]) {
    const query = link()
    query.append(key, query.get(key))
    assert.equal(selectedRunFromQuery(query, "chat", true), null)
  }
  const sent = []
  const channel = { canWrite: true, schedules, async request(...args) { sent.push(args) } }
  for (const value of [" ", "latest", plan + "&run=" + run, plan + " "]) {
    const query = link()
    query.set("schedule", value)
    assert.equal(selectedRunFromQuery(query, "chat", true), null)
    await assert.rejects(sendMessage(channel, "chat", "问题", [], [], undefined, [], { plan, run: value }), /invalid_schedule_run/)
  }
  for (const ch of [{ ...channel, canWrite: false }, { ...channel, schedules: undefined },
    { ...channel, schedules: { options: { runFollowUp: false } } }]) {
    await assert.rejects(sendMessage(ch, "chat", "问题", [], [], undefined, [], ref))
  }
  assert.deepEqual(sent, [])
})

test("追问保留引用、附件和选区，运行引用仅投影两个编号；下一次普通发送不继承", async () => {
  const sent = []
  const channel = { canWrite: true, schedules, quoteLimit: 1, fileGrant: true, uploads: {}, historyFiles: { selections: true },
    async request(_, params) { sent.push(params); return { sessionId: "chat" } } }
  const quote = { sessionId: "chat", messageId: "m", text: "原文", role: "user", at: 123 }
  const file = { name: "a.txt", uploadId: "attachment" }, selection = { path: "a.txt", startLine: 2, endLine: 3 }
  const id = crypto.randomUUID(), input = { ...ref, session: "other", revision: 3 }
  await sendMessage(channel, "chat", "解释这段", [quote], [file], id, [selection], input)
  input.run = crypto.randomUUID()
  assert.deepEqual(sent[0], { sessionId: "chat", id, action: "add", sendIfIdle: true, text: "解释这段",
    scheduleRun: ref, quote, attachments: [file], fileSelections: [selection], _meta: { operationId: id } })
  await sendMessage(channel, "chat", "普通消息")
  assert.equal(Object.hasOwn(sent[1], "scheduleRun"), false)
})

test("执行中不将队首追问插入本轮或越过它发送下一条；编辑只交变更字段，不重绑运行", () => {
  const read = (target, editingIds = []) => readDeviceQueue({ sessionId: "chat", queue: { paused: false, editingIds,
    messages: [{ id: "a", text: "问题", scheduleRun: target }, { id: "b", text: "普通消息" }] } }, "chat")
  const queue = read(ref), handled = new Set()
  assert.deepEqual(queue.messages[0].scheduleRun, ref)
  assert.equal(nextQueueMessage(queue, handled, true), undefined)
  assert.equal(nextQueueMessage(queue, handled, false).id, "a")
  assert.equal(nextQueueMessage(read(undefined), handled, true).id, "a")
  const edit = { id: "a", editId: "e", original: queue.messages[0], text: "改后", files: [], removed: [] }
  assert.deepEqual(queueEditFields(read(ref, ["a"]).messages[0], edit), { id: "a", editId: "e", text: "改后" })
  for (const target of [undefined, { plan, run: crypto.randomUUID() }, { plan: crypto.randomUUID(), run }])
    assert.equal(queueEditFields(read(target, ["a"]).messages[0], edit), undefined)
  assert.throws(() => read({ plan }), /运行记录/)
})

test("入队回执中断后原记录按用户、设备、聊天隔离；刷新只查回执，确认后不再沿用运行", async t => {
  const values = new Map(), original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    get length() { return values.size }, key: i => [...values.keys()][i], setItem: (k, v) => values.set(k, v),
    getItem: k => values.get(k) ?? null, removeItem: k => values.delete(k),
  } })
  t.after(() => original ? Object.defineProperty(globalThis, "localStorage", original) : delete globalThis.localStorage)
  const key = draftKey("u", "device", "chat", ""), id = crypto.randomUUID(), calls = []
  const channel = { schedules, canWrite: true, async request(method, params) {
    calls.push(method)
    if (method === "_monkeyai/session/queue") {
      assert.deepEqual(params.scheduleRun, ref)
      throw new Error("断线")
    }
    assert.equal(params.operationId, id)
    return { version: 1, operationId: id, sessionId: "chat", clientMessageId: id, target: { userId: "u", machineId: "device" },
      method: "_monkeyai/session/queue", state: "completed", result: { sessionId: "chat", clientMessageId: id, action: "add" } }
  } }
  const drafts = composerDrafts(), query = link(), snapshot = selectedRunFromQuery(query, "chat", true)
  drafts.begin(key, "追问", [], [], id, snapshot)
  query.set("run", crypto.randomUUID())
  await assert.rejects(sendMessage(channel, "chat", "追问", [], [], id, [], snapshot), /断线/)
  drafts.settle(key, false)
  const page = composerDrafts()
  assert.equal(page.records("other", "device").length, 0)
  assert.equal(page.records("u", "other").length, 0)
  assert.equal(page.read(draftKey("u", "device", "other", "")).pendingScheduleRun, undefined)
  const [row] = page.records("u", "device")
  assert.deepEqual(row.entry.pendingScheduleRun, ref)
  assert.equal(row.entry.receiptState, "outcome_unknown")
  assert.equal(await queueReceipt(channel, row.session, row.entry.pendingOperation, "u", "device"), "completed")
  assert.deepEqual(calls, ["_monkeyai/session/queue", "_monkeyai/operations/get"])
  page.update(key, { text: "下一条草稿" })
  page.settle(key, true)
  assert.equal(composerDrafts().read(key).pendingScheduleRun, undefined)
  assert.equal(composerDrafts().read(key).text, "下一条草稿")
  assert.equal(readScheduleRunRef({ plan, run: 1 }), undefined)
})

function retryQueue(manualRetry, extra = {}, scheduleRun = ref) {
  const messages = [{ id: "a", text: "原追问", manualRetry, ...(scheduleRun && { scheduleRun }) }]
  return readDeviceQueue({ sessionId: "chat", queue: { paused: false, messages, ...extra } }, "chat")
}

for (const status of ["unconfirmed", "unsent"]) test(status + " 只作用于原条目，不暂停整队列，不把手动项当作已发出的气泡", () => {
  const q = retryQueue(status), [row] = q.messages
  assert.equal(q.needsReview, false)
  assert.equal(row.manualRetry, status)
  assert.equal(row.editable, status === "unsent")
  assert.equal(row.actions, "ready")
  assert.equal(projectDirectSend(q, { id: "a", optimistic: true }), q)
  assert.deepEqual(queueRowState(row, false), { wait: false, retry: true,
    status: status === "unsent" ? "queue.unsent" : "pendingReceipt", send: status === "unsent" ? "queue.retry" : "queue.resend" })
  assert.equal(queueRowState(row, true).wait, true)
  assert.equal(queueRowState(row, true).send, "queue.wait")
  assert.equal(nextQueueMessage(q, new Set(), true), undefined)
  assert.equal(nextQueueMessage(q, new Set()), row)
  const regular = retryQueue(status, {}, null)
  assert.equal(nextQueueMessage(regular, new Set(), true).id, "a")
  for (const extra of [{ paused: true }, { editingIds: ["a"] }, { submittingId: "a" }, { dispatchingId: "a" }]) {
    const held = retryQueue(status, extra)
    assert.equal(nextQueueMessage(held, new Set()), undefined)
    assert.equal(held.needsReview, !!extra.dispatchingId)
  }
  const submission = retryQueue(status, { submittingId: "a", dispatchingId: "a" })
  assert.equal(submission.needsReview, false)
  assert.equal(queueRowState(submission.messages[0], false).status, "submitting")
})

test("结果菜单只聚焦原追问或原普通消息，不误选同名、其他轮次、已出队和已在提交的条目", () => {
  const review = { id: "a", ref }
  const queue = retryQueue("unsent")
  queue.messages.unshift({ ...queue.messages[0], id: "same-text" })
  assert.equal(queueReviewRow(queue, review), queue.messages[1])
  assert.equal(queueReviewRow(queue, { ...review, ref: { plan, run: newer.id } }), undefined)
  assert.equal(queueReviewRow(queue, { ...review, ref: undefined }), undefined)
  const plain = retryQueue("unconfirmed", {}, null)
  assert.equal(queueReviewRow(plain, { id: "a" }), plain.messages[0])
  for (const changed of [retryQueue(), retryQueue("unsent", { submittingId: "a" }), retryQueue("unsent", { messages: [] }), plain])
    assert.equal(queueReviewRow(changed, review), undefined)
})

test("手动项只允许编辑明确未发送的原轮次；确认状态变化或目标变化均不交更新", () => {
  const edited = (status, target) => retryQueue(status, { editingIds: ["a"] }, target).messages[0]
  const edit = { id: "a", editId: "lease", original: retryQueue("unsent").messages[0], text: "修改后", files: [], removed: [] }
  assert.deepEqual(queueEditFields(edited("unsent"), edit), { id: "a", editId: "lease", text: "修改后" })
  for (const row of [edited("unconfirmed"), edited(undefined), edited("unsent", null), edited("unsent", { ...ref, run: crypto.randomUUID() })])
    assert.equal(queueEditFields(row, edit), undefined)
  assert.equal(queueEditFields(edited("unconfirmed"), { ...edit, original: retryQueue("unconfirmed").messages[0] }), undefined)
  assert.throws(() => retryQueue("unknown"), /重发状态/)
})

test("已入队的追问只在同聊天同执行的正式输入出现后阻止插话，不依据 URL、终态、消息正文或最近运行", async () => {
  const inputs = followUpInputs(new AbortController().signal), id = crypto.randomUUID(), executionId = crypto.randomUUID()
  const session = { id: "chat", status: "running", executionId, schedulePlanId: plan, scheduleRunId: run, goal: null }
  const user = { id: "u-turn", role: "user", executionId, queueMessageId: id, parts: [{ type: "text", text: "相同消息" }] }
  const answer = { id: "a-turn", role: "assistant", executionId, parts: [] }
  let messages = [user, answer], writes = 0
  const channel = { canWrite: true, schedules, followUpInputs: inputs, history: async () => ({ session, messages }),
    async request(method) { assert.equal(method, "_monkeyai/session/queue"); writes++; return { sessionId: "chat" } } }
  const active = async () => {
    const page = await readHistory(channel, "chat")
    return inputs.active("chat", page.status, page.activityExecutionId, page.messages)
  }
  assert.equal(await active(), false)
  await sendMessage(channel, "chat", "相同消息", [], [], id, [], ref)
  assert.equal(await active(), true)
  const ordinary = retryQueue(undefined, {}, null), [row] = ordinary.messages
  assert.equal(queueRowState(row, true, await active()).send, "queue.wait")
  assert.equal(queueRowState(row, true, await active()).status, "queue.wait")
  assert.equal(nextQueueMessage(ordinary, new Set(), true, await active()), undefined)
  for (const status of ["idle", "error", "interrupted", ""]) {
    session.status = status
    assert.equal(await active(), false)
  }
  session.status = "running"
  for (const patch of [{ executionId: undefined }, { executionId: crypto.randomUUID() }, { queueMessageId: undefined },
    { queueMessageId: crypto.randomUUID() }, { origin: { type: "steer" } }, { origin: { type: "notification" } }]) {
    messages = [{ ...user, ...patch }, answer]
    assert.equal(await active(), false)
  }
  messages = [user, answer, { ...user, id: "u-next", queueMessageId: "ordinary" }]
  assert.equal(await active(), false)
  messages = [user, answer]
  session.executionId = crypto.randomUUID()
  assert.equal(await active(), false)
  assert.equal(queueRowState(row, true, await active()).send, "queue.steer")
  assert.equal(nextQueueMessage(ordinary, new Set(), true, await active()), row)
  assert.equal(writes, 1)
})

test("推送先于历史返回时精确绑定执行；切轮立即解锁，旧状态晚到不能再锁", () => {
  const inputs = followUpInputs(new AbortController().signal), fields = sessionFieldFeed(), feed = transcriptFeed()
  const executionId = crypto.randomUUID(), queueMessageId = "from_other_client"
  const message = { id: "u-run", role: "user", queueMessageId, executionId, parts: [{ type: "text", text: "追问" }] }
  feed.reading()
  feed.message({ eventSeq: 12, sessionId: "chat", message }, "chat", () => {})
  const view = feed.snapshot(10).reduce(appendTranscriptChunk, { messages: [], older: null })
  fields.update({ eventSeq: 13, state: { status: "running", executionId } })
  let state = fields.snapshot({ status: "idle" }, 10)
  const active = () => inputs.active("chat", state.status, state.activityExecutionId, view.messages)
  assert.equal(active(), false)
  const queue = readDeviceQueue({ sessionId: "chat", queue: { paused: false, submittingId: queueMessageId,
    submittingMessageId: message.id, messages: [{ id: queueMessageId, text: "追问", scheduleRun: ref }] } }, "chat")
  assert.equal(queue.messages.length, 0)
  rememberQueuedFollowUps({ followUpInputs: inputs }, "chat", queue)
  assert.equal(active(), true)
  state = fields.update({ eventSeq: 15, state: { executionId: crypto.randomUUID() } })
  assert.equal(active(), false)
  assert.equal(fields.update({ eventSeq: 14, state: { executionId } }), undefined)
  assert.equal(active(), false)
})

test("队列观察按连接和聊天隔离；普通消息、删除、断线和拒绝的提交不产生追问保护", async () => {
  const controller = new AbortController(), inputs = followUpInputs(controller.signal)
  const channel = { canWrite: true, schedules, followUpInputs: inputs, request: async () => ({ sessionId: "wrong" }) }
  const exec = crypto.randomUUID(), message = { role: "user", executionId: exec, queueMessageId: "a" }
  const active = (session = "chat", source = inputs) => source.active(session, "running", exec, [message])
  let updates = 0
  const stop = inputs.subscribe(() => updates++)
  await assert.rejects(sendMessage(channel, "chat", "追问", [], [], "a", [], ref))
  rememberQueuedFollowUps(channel, "chat", retryQueue(undefined, {}, null))
  assert.equal(active(), false)
  assert.equal(updates, 0)
  rememberQueuedFollowUps(channel, "chat", retryQueue(undefined))
  rememberQueuedFollowUps(channel, "chat", retryQueue(undefined))
  assert.equal(updates, 1)
  assert.equal(active(), true)
  assert.equal(active("other"), false)
  assert.equal(active("chat", followUpInputs(new AbortController().signal)), false)
  inputs.forgetSessions(["other"])
  assert.equal(active(), true)
  inputs.forgetSessions(["chat"])
  assert.equal(active(), false)
  rememberQueuedFollowUps(channel, "chat", retryQueue(undefined))
  assert.equal(active(), false)
  assert.equal(updates, 2)
  stop()
  inputs.remember("chat", "a")
  controller.abort()
  inputs.remember("chat", "a")
  assert.equal(updates, 2)
  assert.equal(active(), false)
})

test("所有界面语言包含运行追问状态与无效链接错误", () => {
  for (const language of SUPPORTED_LANGUAGES) {
    for (const key of ["title", "resume", "unsent", "wait", "resend", "retry", "send", "steer", "steerHint", "move", "up", "down",
      "editing", "remove", "editMessage", "keepQuotes"]) assert.ok(labels[language].queue[key]?.trim(), language + ":" + key)
    for (const key of ["runFollowUp", "plainChat", "invalidRunLink", "loading", "runReadFailed", "missingRun", "replyAction", "refresh",
      "retryFollowUp", "returnToRun", "asNewMessage"]) {
      assert.ok(labels[language][key]?.trim(), language + ":" + key)
    }
  }
})
