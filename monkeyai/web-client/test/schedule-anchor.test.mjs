import assert from "node:assert/strict"
import test from "node:test"
import { readChatRuns, scheduleJump } from "../src/lib/schedule-chat.ts"
import { anchorRequest, extendRange, scheduleViewport } from "../src/lib/schedule-anchor.ts"
import { readHistoryRange } from "../src/lib/device-workspace.ts"
import { revealRunMessage } from "../src/pages/client/device-chat-scroll.ts"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import labels from "../src/i18n/schedule.json" with { type: "json" }

const message = id => ({ id, role: "user", parts: [{ type: "text", text: "相同指令" }] })
const run = { id: "one", session: "chat", plan: "task", anchor: "m1" }
const next = { ...run, id: "two", anchor: "m2" }
const rows = [next, run]
const query = new URLSearchParams("session=chat&schedule=task&run=one")
const ids = page => page.messages.map(m => m.id)

test("只有显式运行和计划、会话、记录三者匹配时定位；目录默认最近记录与错位回执不跳", () => {
  const locate = (q, result = rows) => scheduleJump("nav", new URLSearchParams(q), "chat", "task", result)
  assert.equal(locate("session=chat"), undefined)
  assert.equal(locate("session=chat&schedule=task"), undefined)
  assert.equal(locate("session=other&schedule=task&run=one"), undefined)
  assert.equal(locate("session=chat&schedule=other&run=one"), undefined)
  assert.equal(locate("session=chat&run=one&run=two"), undefined)
  assert.equal(locate("session=chat&session=other&run=one"), undefined)
  assert.equal(locate("session=chat&schedule=task&schedule=other&run=one"), undefined)
  assert.equal(locate("session=chat&schedule=&run=one"), undefined)
  assert.equal(locate(query, [{ ...run, session: "wrong" }, { ...run, plan: "wrong" }, next]).run, undefined)
  assert.deepEqual(locate(query), { key: "nav", run })
  assert.equal(locate("session=chat&run=two").run, next)
})

test("手动运行先就绪再绑定消息：缺锚点的启动回执不抢占定位，精确补查命中后只定位一次", async () => {
  const request = anchorRequest(), messages = [message("m2")]
  const starting = { ...run, anchor: "", status: "running", manual: true, notStarted: true, sessionStatus: "created" }
  const reads = []
  const load = async target => {
    const data = await readChatRuns({ list: async () => [], runs: async p => {
      reads.push(p); return p.historyOnly ? [next] : [next, target]
    } }, "task", "one", new AbortController().signal, "chat")
    assert.deepEqual(data.runs, [next])
    return scheduleJump("nav", query, "chat", "task", data.runs, data.target).run
  }
  const early = await load(starting)
  assert.equal(early, starting)
  assert.equal(request(early, messages), undefined)
  assert.equal(request({ ...starting, status: "waiting" }, messages), undefined)
  assert.deepEqual(request(await load(run), messages), { kind: "jump", id: "m1" })
  assert.equal(request(run, messages), undefined)
  assert.equal(reads.length, 4)
  const failed = { ...starting, status: "failed", sessionStatus: undefined, detail: "schedule_attachment_unavailable" }
  const failure = anchorRequest()
  assert.deepEqual(failure(await load(failed), messages), { kind: "missing", detail: "schedule_attachment_unavailable" })
  assert.equal(failure(failed, messages), undefined)
  for (const other of [next, { ...run, plan: "wrong" }, { ...run, session: "other" }])
    assert.equal(scheduleJump("nav", query, "chat", "task", [], other).run, undefined)
  assert.equal(scheduleJump("nav", query, "chat", "task", [{ ...run, session: "other" }], run).run, undefined)
})

test("共享聊天已加载时直接定位；后台轮询不重跳，再选同一轮次或切换轮次可重新定位", () => {
  const initial = anchorRequest()
  const messages = [message("m1"), message("m2")]
  assert.equal(initial(undefined, messages), undefined)
  assert.deepEqual(initial(run, messages), { kind: "loaded", id: "m1" })
  assert.equal(initial({ ...run }, messages), undefined)
  assert.equal(initial({ ...run, anchor: "replacement" }, messages), undefined)
  assert.deepEqual(anchorRequest()(next, messages), { kind: "loaded", id: "m2" })
  assert.deepEqual(anchorRequest()(run, messages), { kind: "loaded", id: "m1" })
  assert.deepEqual(anchorRequest()(run, [message("m2")]), { kind: "jump", id: "m1" })
  assert.deepEqual(anchorRequest()(run, [{ ...message("m1"), deferredSteps: 1 }]), { kind: "jump", id: "m1" })
})

test("本轮没有锚点只反馈一次，不拿上一轮消息顶替，十种语言覆盖异常与继续阅读", () => {
  const request = anchorRequest()
  const missing = { ...run, status: "failed", notStarted: true, anchor: "", detail: "input_not_sent" }
  assert.deepEqual(request(missing, [message("m2")]), { kind: "missing", detail: "input_not_sent" })
  for (const [detail, key] of [["engine_timeout", "engine_timeout"], ["status_success", "engine_reported_failure"],
    ["translation:common.close", "engine_reported_failure"], ["私有响应", "engine_reported_failure"]]) {
    const result = anchorRequest()({ ...missing, notStarted: false, detail }, [])
    assert.deepEqual(result, { kind: "missing", detail: key })
  }
  assert.equal(request(missing, []), undefined)
  assert.equal(request(run, [message("m1")]), undefined)
  for (const lang of SUPPORTED_LANGUAGES) {
    assert.ok(labels[lang].noRunMessage.trim())
    assert.ok(labels[lang].loadNewer.trim())
  }
})

test("拒绝跨会话、缺失锚点、同文不同编号、重复编号和损坏的游标，取消后不接受迟到读数", async () => {
  const valid = { session: { id: "chat" }, messages: [message("m1")] }
  const read = (value, signal = new AbortController().signal) => readHistoryRange({ history: async () => value }, "chat", { messageId: "m1" }, signal)
  for (const value of [null, {}, { ...valid, session: { id: "other" } }, { ...valid, messages: [message("m2")] },
    { ...valid, messages: [message("m1"), message("m1")] }, { ...valid, newerCursor: true },
    { ...valid, messages: [{ ...message("m1"), parts: [] }] }]) await assert.rejects(read(value))
  const controller = new AbortController()
  let resolve
  const late = read(new Promise(done => { resolve = done }), controller.signal)
  controller.abort()
  resolve(valid)
  await assert.rejects(late, { name: "AbortError" })
})

test("双向扩展只移动对应边界；缺口不拼接、拒绝原地循环、交界重复消息优先显示实时版本", () => {
  const live = { messages: [message("now"), message("end")], older: "join" }
  const original = { messages: [message("m1"), message("m2")], older: "above", newer: "below" }
  const previous = extendRange(original, { messages: [message("old"), message("m1")], older: null, newer: "back" }, "older")
  assert.deepEqual(ids(previous), ["old", "m1", "m2"])
  assert.equal(previous.older, null)
  assert.equal(previous.newer, "below")
  const separate = scheduleViewport(previous, live)
  assert.equal(separate.detached, true)
  assert.deepEqual(ids(separate), ["old", "m1", "m2"])
  assert.throws(() => extendRange(previous, original, "newer"))
  assert.throws(() => extendRange(previous, { ...original, newer: "other" }, "newer"))
  const added = extendRange(previous, { messages: [message("m3")], older: "back", newer: "join" }, "newer")
  assert.equal(added.older, null)
  const adjacent = scheduleViewport(added, live)
  assert.equal(adjacent.detached, false)
  assert.deepEqual(ids(adjacent), ["old", "m1", "m2", "m3", "now", "end"])
  const overlap = scheduleViewport({ ...added, messages: [...added.messages, message("now")] }, live)
  assert.equal(overlap.messages.at(-2), live.messages[0])
  assert.deepEqual(ids(overlap), ids(adjacent))
  assert.deepEqual(ids(live), ["now", "end"])
  assert.deepEqual(ids(original), ["m1", "m2"])
})

test("定位页与实时页只重合起点、次序冲突或末页尚未追上时，保留目标页而不拼接缺口", () => {
  const range = { messages: [message("a"), message("b"), message("anchor")], older: "older", newer: "edge" }
  for (const live of [["b", "newer"], ["b"], ["first", "a", "b"], ["first", "a", "anchor"], ["b", "anchor", "a"]]) {
    const view = scheduleViewport(range, { messages: live.map(message), older: "edge" })
    assert.equal(view.detached, true, live.join(","))
    assert.deepEqual(ids(view), ["a", "b", "anchor"])
  }
  for (const live of [["b", "anchor", "after"], ["prev", "a", "b", "anchor", "after"]]) {
    const view = scheduleViewport(range, { messages: live.map(message), older: "edge" })
    assert.equal(view.detached, false)
    assert.deepEqual(ids(view), live[0] === "prev" ? live : ["a", ...live])
  }
})

test("消息列稳定后按编号对齐顶部，支持减少动效，切换导航取消第二帧，不跳到其他消息", t => {
  const frames = new Map(), moved = [], results = []
  let counter = 0, reduced = false
  for (const [name, value] of Object.entries({
    requestAnimationFrame(fn) { frames.set(++counter, fn); return counter },
    cancelAnimationFrame(id) { frames.delete(id) },
    CSS: { escape: v => v }, matchMedia: () => ({ matches: reduced }),
  })) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => { if (prior) Object.defineProperty(globalThis, name, prior); else delete globalThis[name] })
  }
  const tick = () => { for (const [id, fn] of [...frames]) { frames.delete(id); fn() } }
  const el = { scrollTop: 90, getBoundingClientRect: () => ({ top: 50 }), scrollTo: args => moved.push(args),
    querySelector: selector => selector === '[data-message-id="m1"]' ? { getBoundingClientRect: () => ({ top: 130 }) } : null }
  const open = (id = "m1") => revealRunMessage(el, id, result => results.push(result))
  const cancel = open()
  tick(); cancel(); tick()
  assert.deepEqual(moved, [])
  open(); tick(); tick()
  reduced = true
  open(); tick(); tick()
  open("missing"); tick(); tick()
  assert.deepEqual(moved, [{ top: 158, behavior: "smooth" }, { top: 158, behavior: "instant" }])
  assert.deepEqual(results, [true, true, false])
})
