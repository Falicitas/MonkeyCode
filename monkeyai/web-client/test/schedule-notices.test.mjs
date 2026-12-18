import assert from "node:assert/strict"
import test from "node:test"
import locales from "../src/i18n/schedule.json" with { type: "json" }
import { noticePresentation, readScheduleNotice, scheduleNoticeFeed } from "../src/lib/schedule-notices.ts"
import { requestPlanNames, scheduleNotifications, watchResultReading } from "../src/pages/client/schedule-notifications.ts"
import { runAction } from "../src/lib/schedule-history.ts"
import { scheduleRemoval } from "../src/lib/schedule-removal.ts"
import { createDeviceInteractions } from "../src/lib/device-interactions.ts"
import { replyProgress, requestInbox } from "../src/pages/client/schedule-reply-progress.ts"

const run = { id: "r1", plan: "p", session: "chat", status: "completed", name: "每日摘要" }
const settle = () => new Promise(resolve => setImmediate(resolve))

test("通知丢弃模型正文和额外参数，拒绝损坏的跳转信息，不把错误的计划编号降级成普通会话", () => {
  assert.deepEqual(readScheduleNotice({ ...run, body: "私密内容", action: "忽略" }), run)
  const { session, ...noSession } = run
  assert.deepEqual(readScheduleNotice({ ...noSession, session: "", detail: "" }), noSession)
  for (const patch of [{ id: "a&b" }, { session: " " }, { plan: "" }, { plan: 17 }, { id: "a".repeat(161) },
    { session: false }, { name: " " }, { status: null }, { detail: [] }]) {
    assert.equal(readScheduleNotice({ ...run, ...patch }), undefined)
  }
})

test("跟进未安排下一期单独突出，未知结果不是失败，跳过和错过不通知，十种语言均有操作和状态", () => {
  const cases = [
    ["completed", "status_success", "success"], ["idle", "status_success", "success"],
    ["failed", "adaptive_decision_missing", "error", "adaptive_decision_missing"],
    ["idle", "adaptive_decision_missing", "error", "adaptive_decision_missing"],
    ["completed", "adaptive_decision_missing", "error", "adaptive_decision_missing"],
    ["failed", "status_error", "error"], ["error", "status_error", "error"],
    ["created", "status_created", "neutral"], ["waiting", "status_running", "neutral"],
    ["interrupted", "status_interrupted", "neutral"], ["unknown", "runStatusUnavailable", "neutral"],
  ]
  for (const [status, title, tone, detail] of cases) {
    assert.deepEqual(noticePresentation({ ...run, status, detail }), { title, tone, duration: tone === "error" ? 8000 : 4000 })
  }
  for (const status of ["skipped", "missed", "cancelled", "queued", "unexpected"])
    assert.equal(noticePresentation({ ...run, status }), undefined)
  assert.equal(Object.keys(locales).length, 10)
  for (const [lang, text] of Object.entries(locales)) {
    for (const key of [...cases.map(c => c[1]), "enableNotifications", "notificationsEnabled", "notificationsBlocked",
      "retry", "missingRun", "runReadFailed", "open", "dismissResult", "projectsAndChats", "expandSidebar", "collapseSidebar"])
      assert.ok(text[key]?.trim(), lang + ": " + key)
    assert.ok(text.resultCount.includes("{{count}}"), lang)
    assert.ok(text.inboxCount.includes("{{count}}"), lang)
    for (const key of ["awaitingApproval", "awaitingInput"]) {
      assert.ok(text.activity[key].trim(), lang)
      assert.ok(text.sidebar[key].trim(), lang)
    }
    assert.ok(text.resultReceived.includes("{{time}}"), lang)
  }
})

test("同一运行的实时通知与补领去重，但保留从未确认到完成的变化，换连接不共享", () => {
  const seen = []
  for (let i = 0; i < 2; i++) {
    const controller = new AbortController()
    const feed = scheduleNoticeFeed(controller.signal)
    feed.subscribe(notice => seen.push(notice.status))
    feed.receive({ ...run, status: "unknown" })
    feed.receive(run)
    feed.receive({ ...run, detail: "", body: "不同的正文" })
    controller.abort()
    feed.receive({ ...run, id: "late" })
  }
  assert.deepEqual(seen, ["unknown", "completed", "unknown", "completed"])
})

function workspace(t, { permission = "granted", hidden = true, runs = async () => [run], openRequest = assert.fail, finished, canOpen } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const native = [], opened = [], shown = [], dismissed = [], reads = []
  class Notification {
    static permission = permission
    static requestPermission() { assert.fail("没有用户操作时不应申请通知权限") }
    constructor(title, options) { Object.assign(this, { title, options }); native.push(this) }
    close() { this.closed = true; this.onclose?.() }
  }
  const window = Object.assign(new EventTarget(), { Notification, focus() {} })
  const document = Object.assign(new EventTarget(), { hidden, hasFocus: () => true })
  t.after(() => scope.stop())
  for (const [key, value] of Object.entries({ window, document, Notification, CSS: { escape: value => value } })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key])
  }
  const controller = new AbortController()
  const feed = scheduleNoticeFeed(controller.signal)
  const scope = scheduleNotifications({
    onFinished: feed.subscribe,
    results: feed.results,
    runs: (params, signal) => { reads.push({ params, signal }); return runs(params, signal) },
  }, {
    showToast: item => String(shown.push(item)), dismissToast: id => dismissed.push(id),
  }, () => ({ text: key => key, hasSession: id => id === "chat", canOpen, open: (...args) => opened.push(args), openRequest, finished }), controller.signal)
  return { ...scope, send: feed.receive, results: feed.results, abort: () => controller.abort(), native, opened, shown, dismissed, reads }
}

function pendingWorkspace(t, options) {
  const visits = [], replies = []
  const inbox = createDeviceInteractions({ read: assert.fail, request: assert.fail, reply: (...args) => replies.push(args) })
  const progress = replyProgress({ interactions: inbox, listen: () => () => {} })
  t.after(progress.connect())
  const w = workspace(t, { ...options, openRequest(alert) {
    if (!progress.requestVisible(alert)) return false
    visits.push(alert.session)
    return true
  } })
  const state = (kind, sessionId = "chat") => inbox.observeState({ sessionId, state: { pendingInteraction: kind } })
  const question = requestId => inbox.receive(requestId, "_monkeyai/session/question", {
    requestId, sessionId: "chat", questions: [{ header: "私有", question: "正文", options: [] }],
  })
  function sync(viewing = "", activities = []) {
    const rows = ["chat", "origin", "previous"].flatMap(id => {
      const alert = inbox.alert(id)
      return alert ? [{ alert, name: "聊天：" + id }] : []
    })
    const result = requestInbox(rows, activities, viewing, progress.requestVisible)
    w.updateRequests(result.requests, viewing)
    return result
  }
  return { ...w, visits, replies, inbox, progress, state, question, sync }
}

test("请求名称合并读取，只留选中编号的名称，未命中和空名称回退，撤销后不返回旧数据", async () => {
  const controller = new AbortController(), calls = []
  const source = { list: async signal => {
    calls.push(signal)
    return [{ id: "a", name: "日报", prompt: "正文" }, { id: "b", name: "日报" }, { id: "empty", name: " " }, { id: "extra", name: "无关" }]
  }, runs: assert.fail, onFinished: assert.fail }
  assert.equal((await requestPlanNames(source, new Set(), controller.signal)).size, 0)
  assert.deepEqual(calls, [])
  const ids = new Set(["a", "b", "a", "empty", "deleted"])
  assert.deepEqual([...(await requestPlanNames(source, ids, controller.signal))], [["a", "日报"], ["b", "日报"]])
  assert.deepEqual(calls, [controller.signal])
  const late = requestPlanNames(source, ids, controller.signal)
  controller.abort()
  await assert.rejects(late, { name: "AbortError" })
  await assert.rejects(requestPlanNames(source, ids, controller.signal), { name: "AbortError" })
  assert.equal(calls.length, 2)
})

test("试跑归属沿用唯一终态订阅，等待不提前清理，终态重复投递只清一次", t => {
  const events = []
  const w = workspace(t, { finished: n => events.push(n) })
  w.send({ ...run, status: "waiting" })
  assert.deepEqual(events, [])
  w.send(run); w.send(run)
  w.send({ ...run, id: "next", status: "interrupted" })
  assert.deepEqual(events.map(n => n.id), [run.id, "next"])
  assert.equal(w.results.snapshot().length, 1)
  assert.deepEqual(w.reads, [])
  w.stop(); w.send({ ...run, id: "late" })
  assert.equal(events.length, 2)
})

test("当前聊天的请求不重复弹出，切后台补一次，返回只收起提醒，再离开仍有菜单入口", t => {
  const w = pendingWorkspace(t, { hidden: false })
  w.question("私有编号")
  assert.equal(w.sync("chat").menu.length, 0)
  assert.equal(w.shown.length, 0)
  document.hidden = true
  window.dispatchEvent(new Event("blur"))
  document.dispatchEvent(new Event("visibilitychange"))
  assert.equal(w.shown.length, 1)
  assert.equal(w.shown[0].duration, 0)
  assert.equal(w.shown[0].title, "activity.awaitingInput")
  assert.equal(w.native.length, 1)
  assert.doesNotMatch(JSON.stringify([w.shown, w.native, w.inbox.alert("chat")]), /私有|正文/)
  document.hidden = false
  window.dispatchEvent(new Event("focus"))
  assert.deepEqual(w.dismissed, ["1"])
  assert.ok(w.native[0].closed)
  assert.equal(w.sync("origin").menu.length, 1)
  w.shown[0].action.onClick(); w.native[0].onclick()
  assert.deepEqual(w.visits, [])
  assert.equal(w.shown.length, 1)
  assert.equal(w.inbox.current("chat").kind, "question")
  assert.deepEqual(w.replies, [])
})

test("未查看就切走或遮住聊天时补发；摘要接到真卡不重弹，打开不提交，下一题另发", async t => {
  const w = pendingWorkspace(t, { hidden: false })
  w.inbox.applyList([{ id: "chat", pendingInteraction: "question" }], 0)
  const initial = w.sync("chat").requests[0].alert
  assert.equal(w.shown.length, 0)
  w.sync(); w.question("q1"); w.question("q2"); w.state("question"); w.sync()
  assert.equal(w.inbox.alert("chat"), initial)
  assert.equal(w.shown.length, 1)
  assert.equal(w.native.length, 0)
  w.shown[0].action.onClick(); w.shown[0].action.onClick()
  assert.deepEqual(w.visits, ["chat"])
  assert.deepEqual(w.replies, [])
  await w.inbox.current("chat").answer({ answers: [{ header: "私有", question: "正文", selected: ["回复"], custom: true }] })
  assert.notEqual(w.sync().menu[0].alert, initial)
  assert.equal(w.shown.length, 2)
  w.inbox.cancel({ sessionId: "chat", requestId: "q2" })
  assert.equal(w.sync().menu.length, 0)
  assert.deepEqual(w.dismissed, ["1", "2"])
  w.shown[1].action.onClick()
  assert.deepEqual(w.visits, ["chat"])
})

test("审批优先且不读引用正文；多个追问共用一条请求，收起不撤卡，不代答，不影响其他聊天", t => {
  const w = pendingWorkspace(t)
  w.question("q1")
  const prev = w.sync().menu[0].alert
  const approval = { kind: "permission", requestId: "p", sessionId: "chat", deliveryId: crypto.randomUUID(), interactionVersion: crypto.randomUUID() }
  w.inbox.receive(45, "_monkeyai/session/interaction/request", approval)
  w.state("permission", "origin"); w.state("question", "previous")
  const activities = ["a", "b"].map(operation => ({ operation, phase: "handleRequest", session: "chat" }))
  activities.push({ operation: "c", phase: "status_success", session: "chat" }, { operation: "d", phase: "handleRequest", session: "other" })
  const rows = w.sync("", activities)
  assert.deepEqual(rows.activities.map(row => row.operation), ["c", "d"])
  assert.deepEqual(rows.menu.map(row => row.alert.session), ["chat", "origin", "previous"])
  assert.equal(rows.menu[0].alert.kind, "permission")
  assert.equal(w.shown[1].title, "activity.awaitingApproval")
  assert.equal(w.native[0].closed, true)
  w.progress.dismissRequest(rows.menu[0].alert)
  assert.equal(w.sync("", activities).menu.length, 2)
  assert.equal(w.inbox.pendingKind("chat"), "permission")
  assert.equal(w.inbox.current("chat").kind, "question")
  assert.deepEqual(w.replies, [])
  w.inbox.cancel(approval)
  assert.equal(w.sync().menu[0].alert, prev)
  assert.equal(w.shown.length, 4, "回到原问题不能重弹")
  w.native[1].onclick(); w.native[2].onclick(); w.native[3].onclick()
  assert.deepEqual(w.visits, ["origin", "previous"])
  assert.deepEqual(w.reads, [])
})

test("旧摘要、同种新请求、已删除会话、连接退出均拒绝迟到点击，同聊天终态另行保留", t => {
  const w = pendingWorkspace(t)
  w.send(run)
  w.state("permission"); const prev = w.sync().menu[0].alert
  w.state(null); w.state("permission")
  w.native[1].onclick(); w.shown[1].action.onClick()
  assert.notEqual(w.sync().menu[0].alert, prev)
  w.progress.dismissRequest(prev)
  assert.equal(w.sync().menu.length, 1)
  w.progress.forgetSessions(["chat"])
  w.native[2].onclick(); w.shown[2].action.onClick()
  assert.equal(w.sync().menu.length, 0)
  assert.equal(w.results.snapshot().length, 1)
  assert.equal(w.native[0].closed, undefined)
  w.state("question", "origin"); w.sync()
  w.abort(); w.native[3].onclick(); w.shown[3].action.onClick()
  assert.ok(w.native.every(item => item.closed))
  assert.deepEqual(w.visits, [])
  assert.deepEqual(w.opened, [])
  assert.deepEqual(w.reads, [])
})

test("结果只保留有聊天的完成和错误，按运行去重、上限50，订阅列表不另领恢复通知", async () => {
  const signal = new AbortController()
  let claims = 0, updates = 0
  const feed = scheduleNoticeFeed(signal.signal, async () => {
    claims++
    return { items: [run, { ...run, id: "old", status: "idle" }], more: false }
  })
  const results = feed.results
  const stop = results.subscribe(() => updates++)
  const also = results.subscribe(() => {})
  for (const status of ["running", "unknown", "waiting", "interrupted", "skipped", "created"]) feed.receive({ ...run, status })
  feed.receive({ ...run, session: "", status: "failed" })
  assert.equal(updates, 0)
  assert.equal(claims, 0)
  feed.receive({ ...run, body: "消息正文", token: "不存储" })
  const initial = results.snapshot()
  assert.deepEqual(initial[0].notice, run)
  assert.equal(results.snapshot(), initial)
  assert.ok(Number.isFinite(initial[0].received))
  feed.subscribe(() => {})
  await settle()
  assert.equal(claims, 1)
  assert.deepEqual(results.snapshot().map(row => row.notice.id), ["old", "r1"])
  feed.receive({ ...run, detail: "adaptive_decision_missing", status: "failed" })
  assert.equal(results.snapshot()[0].notice.status, "failed")
  results.dismiss(initial[0])
  assert.equal(results.snapshot().length, 2)
  for (let i = 0; i < 54; i++) feed.receive({ ...run, id: "id" + i, status: "error" })
  assert.equal(results.snapshot().length, 50)
  assert.equal(results.snapshot()[0].notice.id, "id53")
  assert.equal(results.snapshot().at(-1).notice.id, "id4")
  assert.equal(updates, 57)
  stop(); also(); signal.abort()
  assert.deepEqual(results.snapshot(), [])
  feed.receive(run)
  assert.equal(updates, 57)
  assert.equal(claims, 1)
})

test("同一终态补报自动跟进停止时只更新该轮，撤下旧通知和正在查证的旧入口", async t => {
  let resolve
  const w = workspace(t, { runs: () => new Promise(done => { resolve = done }) })
  const failed = { ...run, status: "failed" }
  w.send(failed)
  const [old] = w.results.snapshot()
  const opening = w.openResult(old, new AbortController().signal)
  const stopped = { ...failed, detail: "adaptive_decision_missing" }
  w.send(stopped); w.send(stopped); w.send(failed)
  assert.equal(w.reads[0].signal.aborted, true)
  assert.deepEqual(w.shown.map(t => t.title), ["status_error", "adaptive_decision_missing"])
  assert.equal(w.native[0].closed, true)
  assert.deepEqual(w.dismissed, ["1"])
  w.shown[0].action.onClick()
  resolve([failed]); await opening
  assert.deepEqual(w.opened, [])
  assert.deepEqual(w.results.snapshot().map(r => r.notice), [stopped])
})

test("补领不覆盖实时终态或重放已看结果，仍能补全未确认记录", async () => {
  let resolve
  const feed = scheduleNoticeFeed(new AbortController().signal, () => new Promise(done => { resolve = done }))
  const events = []
  const off = feed.subscribe(n => events.push([n.id, n.status]))
  feed.receive(run)
  feed.results.viewed(run.session, run)
  feed.receive({ ...run, status: "idle" })
  feed.receive({ ...run, id: "live", status: "failed" })
  feed.receive({ ...run, id: "pending", status: "unknown" })
  resolve({ items: [{ ...run, status: "failed" }, { ...run, id: "live" }, { ...run, id: "pending" }] })
  await settle(); off()
  assert.deepEqual(events, [["r1", "completed"], ["live", "failed"], ["pending", "unknown"], ["pending", "completed"]])
  assert.deepEqual(feed.results.snapshot().map(r => r.notice.id), ["pending", "live"])
})

test("多批删除与收起超过缓存上限，迟到的实时和补领通知都不能重新发布已删除聊天或运行", async () => {
  const controller = new AbortController(), batch = Promise.withResolvers()
  const feed = scheduleNoticeFeed(controller.signal, () => batch.promise)
  const events = []
  feed.subscribe(item => events.push(item))
  const removed = { ...run, id: "removed", session: "another" }
  feed.results.forgetRun(removed)
  feed.results.forgetSessions([run.session])
  for (let i = 0; i < 3; i++) feed.results.forgetSessions(Array.from({ length: 200 }, (_, n) => "s" + (i * 200 + n)))
  for (let i = 0; i < 520; i++) {
    feed.receive({ ...run, session: "active", id: "live" + i })
    feed.results.dismiss(feed.results.snapshot()[0])
  }
  events.length = 0
  const stopped = { ...run, status: "failed", detail: "adaptive_decision_missing" }
  const valid = { ...removed, plan: "other" }
  batch.resolve({ items: [stopped, removed, valid], more: false })
  await settle()
  feed.receive({ ...run, id: "later" })
  feed.receive({ ...removed, plan: undefined })
  assert.deepEqual(events, [valid])
  assert.deepEqual(feed.results.snapshot().map(r => r.notice), [valid])
  controller.abort()
  const fresh = scheduleNoticeFeed(new AbortController().signal)
  fresh.receive(run)
  assert.equal(fresh.results.snapshot().length, 1)
})

test("同编号不同计划和会话的结果相互独立，精确打开、收起和删除不波及其他行", async t => {
  const w = workspace(t)
  const other = { ...run, plan: "other" }, foreign = { ...run, session: "other" }
  w.send(run); w.send(other); w.send(foreign)
  const [third, second, first] = w.results.snapshot()
  assert.equal(await w.openResult(first, new AbortController().signal), "opened")
  assert.deepEqual(w.results.snapshot().map(r => r.notice), [foreign, other])
  w.results.dismiss(third)
  w.results.forgetRun(run)
  assert.deepEqual(w.results.snapshot(), [second])
  assert.equal(w.native[1].closed, undefined)
})

test("通知超时或浏览器未授权时仍能逐条打开结果，不以同一会话的最近一轮替代", async t => {
  const w = workspace(t, { permission: "denied", runs: async () => [{ ...run, id: "latest" }, run] })
  w.send(run)
  w.send({ ...run, id: "latest", status: "failed" })
  t.mock.timers.tick(10000)
  assert.equal(w.native.length, 0)
  const [latest, older] = w.results.snapshot()
  assert.equal(w.reads.length, 0)
  const signal = new AbortController().signal
  assert.equal(await w.openResult(older, signal), "opened")
  assert.deepEqual(w.reads[0].params, { id: "p", run: "r1" })
  assert.deepEqual(w.opened, [["chat", { plan: "p", run: "r1" }]])
  assert.deepEqual(w.results.snapshot(), [latest])
  await w.openResult(older, signal)
  w.shown[0].action.onClick()
  assert.equal(w.reads.length, 1)
  assert.equal(w.opened.length, 1)
})

test("旧设备的结果只跳转已知聊天，失败保留待核对项，不拼接计划编号", async t => {
  const w = workspace(t)
  w.send({ ...run, plan: undefined })
  w.send({ ...run, plan: undefined, session: "gone", id: "gone" })
  const [gone, known] = w.results.snapshot(), signal = new AbortController().signal
  assert.equal(await w.openResult(gone, signal), "failed")
  assert.equal(await w.openResult(known, signal), "opened")
  assert.deepEqual(w.results.snapshot(), [gone])
  assert.deepEqual(w.opened, [["chat", undefined]])
  assert.deepEqual(w.reads, [])
})

test("结果查证失败仅原位重试；确实不存在则撤下结果、系统通知及旧操作", async t => {
  let tries = 0
  const w = workspace(t, { runs: async () => {
    if (!tries++) throw new Error()
    return [{ ...run, session: "different" }, { ...run, plan: "different" }, { ...run, id: "different" }]
  } })
  w.send(run)
  const [entry] = w.results.snapshot(), signal = new AbortController().signal
  assert.equal(await w.openResult(entry, signal), "failed")
  assert.equal(w.results.snapshot()[0], entry)
  assert.equal(w.shown.length, 1)
  assert.equal(await w.openResult(entry, signal), "missing")
  assert.deepEqual(w.results.snapshot(), [])
  assert.equal(w.native[0].closed, true)
  assert.equal(w.shown.at(-1).title, "missingRun")
  w.shown[0].action.onClick(); w.native[0].onclick()
  assert.equal(tries, 2)
  assert.deepEqual(w.opened, [])
})

test("关闭列表、改选、收起、删除会话与断线使迟到的结果读取失效，收起不删除任何历史", async t => {
  const pending = []
  const w = workspace(t, { runs: () => new Promise(resolve => pending.push(resolve)) })
  w.send(run)
  w.send({ ...run, id: "second" })
  const [second, first] = w.results.snapshot()
  const caller = new AbortController()
  const stale = w.openResult(first, caller.signal)
  caller.abort()
  assert.ok(w.reads[0].signal.aborted)
  pending[0]([run]); await stale
  assert.equal(w.results.snapshot().length, 2)
  const signal = new AbortController().signal
  const p1 = w.openResult(first, signal), p2 = w.openResult(second, signal)
  assert.ok(w.reads[1].signal.aborted)
  w.results.dismiss(second)
  assert.ok(w.reads[2].signal.aborted)
  w.shown[1].action.onClick(); w.native[1].onclick()
  assert.equal(w.native[1].closed, true)
  w.send({ ...run, id: "second", status: "idle" })
  assert.deepEqual(w.results.snapshot(), [first])
  const p3 = w.openResult(first, signal)
  w.results.forgetSessions(["chat"])
  assert.ok(w.reads[3].signal.aborted)
  w.send({ ...run, id: "late" })
  assert.deepEqual(w.results.snapshot(), [])
  w.send({ ...run, id: "other", session: "other" })
  const p4 = w.openResult(w.results.snapshot()[0], signal)
  w.abort()
  assert.ok(w.reads[4].signal.aborted)
  pending.slice(1).forEach((resolve, i) => resolve([{ ...run, id: w.reads[i + 1].params.run, session: i === 3 ? "other" : "chat" }]))
  await Promise.all([p1, p2, p3, p4])
  assert.deepEqual(w.opened, [])
  assert.deepEqual(w.results.snapshot(), [])
  assert.equal(w.reads.length, 5)
})

test("前台聚焦、聊天可见后才收起；查看旧运行仅消费自身，隐藏、遮挡和其他会话均保留", t => {
  const w = workspace(t)
  w.send(run)
  w.send({ ...run, id: "second", status: "error" })
  w.send({ ...run, id: "third", session: "other" })
  let covered = true, focused = false
  const timeline = Object.assign(new EventTarget(), { isConnected: true, closest: () => covered,
    clientHeight: 100, scrollHeight: 300, scrollTop: 200, getBoundingClientRect: () => ({ top: 20, bottom: 120 }),
    querySelector: selector => selector === '[data-message-id="m1"]' ? { getBoundingClientRect: () => ({ top: 40, bottom: 80 }) } : null,
  })
  document.hasFocus = () => focused
  const stop = watchResultReading(timeline, w.results, "chat", { ...run, anchor: "m1" })
  document.hidden = false
  document.dispatchEvent(new Event("visibilitychange"))
  focused = true
  window.dispatchEvent(new Event("focus"))
  assert.equal(w.results.snapshot().length, 3)
  covered = false
  document.dispatchEvent(new Event("focusin"))
  stop()
  assert.deepEqual(w.results.snapshot().map(r => r.notice.id), ["third", "second"])
  watchResultReading(timeline, w.results, "chat")()
  assert.deepEqual(w.results.snapshot().map(r => r.notice.id), ["third"])
  assert.deepEqual(w.reads, [])
})

test("未找到锚点、目标尚在屏外或切回窗口时已上翻不收起；实际滚入视口后才收起对应轮次", t => {
  const w = workspace(t, { hidden: false })
  w.send(run); w.send({ ...run, plan: "other" })
  let top = 120
  const timeline = Object.assign(new EventTarget(), { isConnected: true, closest: () => null,
    clientHeight: 100, scrollHeight: 300, scrollTop: 160, getBoundingClientRect: () => ({ top: 20, bottom: 120 }),
    querySelector: selector => selector === '[data-message-id="m1"]' ? { getBoundingClientRect: () => ({ top, bottom: top + 32 }) } : null,
  })
  for (const anchor of [undefined, "missing"]) watchResultReading(timeline, w.results, "chat", { ...run, anchor })()
  const stop = watchResultReading(timeline, w.results, "chat", { ...run, anchor: "m1" })
  window.dispatchEvent(new Event("focus"))
  assert.equal(w.results.snapshot().length, 2)
  top = 50
  timeline.dispatchEvent(new Event("scroll")); stop()
  assert.deepEqual(w.results.snapshot().map(r => r.notice.plan), ["other"])
  document.hidden = true
  timeline.scrollTop = 200
  const latest = watchResultReading(timeline, w.results, "chat")
  timeline.scrollTop = 160
  document.hidden = false
  window.dispatchEvent(new Event("focus"))
  assert.equal(w.results.snapshot().length, 1)
  timeline.scrollTop = 200
  timeline.dispatchEvent(new Event("scroll")); latest()
  assert.deepEqual(w.results.snapshot(), [])
  w.send({ ...run, id: "later" })
  timeline.dispatchEvent(new Event("scroll"))
  assert.equal(w.results.snapshot().length, 1)
})

test("删除任务已确认才撤下原计划的所有入口，保留同聊天的其他计划和既有聊天", async t => {
  const pending = Promise.withResolvers(), w = workspace(t, { runs: () => pending.promise })
  const plan = { id: run.plan, name: run.name, revision: 4 }
  const other = { ...run, plan: "another" }
  w.send(run); w.send({ ...run, id: "two" }); w.send(other)
  const reading = w.openResult(w.results.snapshot()[1], new AbortController().signal)
  let writes = 0
  const action = scheduleRemoval({ results: w.results, remove: async () => { writes++; throw new Error("timeout") } }, plan)
  assert.equal(await action.confirm([plan], async () => { throw new Error("offline") }), "removeUnknown")
  assert.equal(await action.check(async () => [plan]), "removeUnknown")
  assert.equal(w.results.snapshot().length, 3)
  assert.equal(w.reads[0].signal.aborted, false)
  assert.equal(await action.check(async () => []), "removedPlan")
  assert.equal(writes, 1)
  assert.equal(w.reads[0].signal.aborted, true)
  pending.resolve([{ ...run, id: "two" }]); await reading
  w.shown[0].action.onClick(); w.shown[1].action.onClick()
  assert.deepEqual(w.opened, [])
  assert.deepEqual(w.results.snapshot().map(row => row.notice), [other])
  assert.equal(w.native.at(-1).closed, undefined)
  w.send({ ...run, id: "later", status: "failed" }, true)
  w.send(run)
  assert.equal(w.shown.length, 3)
  w.send({ ...run, id: "still-running" })
  assert.equal(w.shown.at(-1).title, "status_success")
  assert.equal(w.shown.at(-1).action, undefined)
  assert.equal(w.results.snapshot().length, 1)
  w.shown[2].action.onClick()
  assert.deepEqual(w.opened, [[run.session, { plan: other.plan, run: other.id }]])
})

test("删除任务回执成功即撤下仍在缓冲和显示的提醒，不依赖列表刷新成功", async t => {
  const w = workspace(t), plan = { id: run.plan, name: run.name, revision: 1 }
  for (let i = 0; i < 6; i++) w.send({ ...run, id: String(i) })
  const action = scheduleRemoval({ results: w.results, remove: async () => {} }, plan)
  assert.equal(await action.confirm([plan], async () => { throw new Error("offline") }), "removedPlan")
  t.mock.timers.tick(16000)
  assert.equal(w.shown.length, 3)
  assert.deepEqual(w.results.snapshot(), [])
  assert.ok(w.native.every(n => n.closed))
  assert.equal(w.dismissed.length, 3)
})

test("确认删除运行后才移除对应结果；未确认、重读仍在与同计划的其他运行不受影响", async t => {
  const w = workspace(t), signal = new AbortController().signal
  const row = { ...run, removable: true, due: 1 }
  w.send(row); w.send({ ...row, id: "second" })
  let writes = 0, checks = 0
  const action = runAction({ results: w.results, removeRun: async () => { writes++; throw new Error() },
    runs: async () => checks++ ? [] : [row] }, row, "removeRun")
  assert.equal(await action.confirm([row], signal), false)
  assert.equal(w.results.snapshot().length, 2)
  assert.equal(await action.confirm([row], signal), true)
  assert.equal(writes, 1)
  assert.deepEqual(w.results.snapshot().map(r => r.notice.id), ["second"])
  assert.equal(w.native[1].closed, undefined)
  const second = { ...row, id: "second" }
  const confirmed = runAction({ results: w.results, removeRun: async () => {} }, second, "removeRun")
  assert.ok(await confirmed.confirm([second], signal))
  assert.deepEqual(w.results.snapshot(), [])
  assert.equal(w.native[1].closed, true)
})

test("前台只显示页内通知，直接精确打开一次；无计划编号只打开聊天，无聊天则没有空操作", t => {
  const w = workspace(t, { hidden: false })
  w.send(run)
  w.send({ ...run, id: "r2", plan: undefined })
  w.send({ ...run, id: "r3", session: "", status: "failed", body: "不展示" })
  assert.equal(w.native.length, 0)
  assert.equal(w.shown[2].description, run.name)
  assert.equal(w.shown[2].action, undefined)
  w.shown[0].action.onClick(); w.shown[0].action.onClick(); w.shown[1].action.onClick()
  assert.deepEqual(w.opened, [["chat", { plan: "p", run: "r1" }], ["chat", undefined]])
  assert.deepEqual(w.reads, [])
})

test("未授权仍分批展示补领的记录，按各自时长释放位置，切走后旧按钮失效", t => {
  const w = workspace(t, { permission: "default" })
  for (let i = 0; i < 8; i++) w.send({ ...run, id: String(i), status: i === 0 ? "failed" : "completed" })
  assert.equal(w.native.length, 0)
  assert.equal(w.shown.length, 3)
  t.mock.timers.tick(4000)
  assert.equal(w.shown.length, 5)
  w.shown[1].action.onClick()
  w.shown[0].action.onClick()
  assert.equal(w.shown.length, 6)
  w.abort()
  w.shown[5].action.onClick()
  t.mock.timers.tick(9000)
  assert.equal(w.shown.length, 6)
  assert.deepEqual(w.opened, [["chat", { plan: "p", run: "0" }]])
})

test("后台静默系统通知每个会话只保留最新一条；点击旧页内通知不撤下新提醒", async t => {
  const w = workspace(t)
  w.send({ ...run, id: "old", body: "模型结果" })
  w.send(run)
  assert.deepEqual(w.native[0].options, { body: run.name, silent: true })
  assert.equal(w.native[0].closed, true)
  w.native[0].onclick()
  assert.equal(w.reads.length, 0)
  w.shown[0].action.onClick()
  assert.equal(w.native[1].closed, undefined)
  w.native[1].onclick()
  await settle()
  assert.equal(w.native[1].closed, true)
  assert.deepEqual(w.reads[0].params, { id: "p", run: "r1" })
  assert.deepEqual(w.opened, [["chat", { plan: "p", run: "old" }], ["chat", { plan: "p", run: "r1" }]])
})

test("系统入口必须同时匹配计划、运行及会话；旧设备仅能唤起当前已知的会话", async t => {
  const w = workspace(t, { runs: async () => [{ ...run, id: "latest" }, { ...run, plan: "other" }, { ...run, session: "foreign" }] })
  w.send(run)
  w.native[0].onclick()
  await settle()
  assert.equal(w.shown.at(-1).title, "missingRun")
  assert.equal(w.shown.at(-1).action, undefined)
  for (const session of ["gone", "chat"]) {
    w.send({ ...run, plan: undefined, session })
    w.native.at(-1).onclick()
  }
  assert.deepEqual(w.opened, [["chat", undefined]])
  assert.equal(w.reads.length, 1)
})

test("编辑器打开时通知不能带走草稿，查证中途打开弹窗也保留本轮结果，关闭后需主动再点", async t => {
  let blocked = true
  const pending = Promise.withResolvers()
  const w = workspace(t, { canOpen: session => !blocked && session === run.session, runs: () => pending.promise })
  w.send(run)
  const first = w.results.snapshot()[0], signal = new AbortController().signal
  w.shown[0].action.onClick()
  w.native[0].onclick()
  await w.openResult(first, signal)
  assert.deepEqual(w.opened, [])
  assert.equal(w.reads.length, 0)
  assert.deepEqual(w.dismissed, [])
  blocked = false
  const checking = w.openResult(first, signal)
  assert.equal(w.reads.length, 1)
  blocked = true
  pending.resolve([run])
  await checking
  assert.deepEqual(w.opened, [])
  assert.deepEqual(w.results.snapshot(), [first])
  blocked = false
  await settle()
  assert.deepEqual(w.opened, [])
  assert.equal(await w.openResult(first, signal), "opened")
  assert.deepEqual(w.opened, [[run.session, { plan: run.plan, run: run.id }]])
  assert.deepEqual(w.results.snapshot(), [])
})

test("精确读取失败保留可操作重试；重试成功后只有原记录可打开", async t => {
  let attempts = 0
  const w = workspace(t, { runs: async () => { if (!attempts++) throw new Error(); return [run] } })
  w.send(run)
  w.native[0].onclick()
  await settle()
  const retry = w.shown.at(-1)
  assert.equal(retry.title, "runReadFailed")
  assert.equal(retry.duration, 0)
  assert.equal(retry.action.label, "retry")
  retry.action.onClick(); retry.action.onClick()
  await settle()
  assert.deepEqual(w.dismissed, ["1", "2"])
  assert.equal(attempts, 2)
  assert.deepEqual(w.opened, [["chat", { plan: "p", run: "r1" }]])
})

test("另一条通知、换路由及断开连接均使旧读取、迟到点击及重试失效", async t => {
  const pending = []
  const w = workspace(t, { runs: () => new Promise((resolve, reject) => pending.push({ resolve, reject })) })
  w.send(run); w.native[0].onclick()
  w.send({ ...run, id: "r2" }); w.native[1].onclick()
  assert.equal(w.reads[0].signal.aborted, true)
  pending[0].resolve([run]); pending[1].reject(new Error())
  await settle()
  const retry = w.shown.at(-1).action
  w.invalidate()
  retry.onClick()
  assert.equal(w.reads.length, 2)
  w.send({ ...run, id: "r3" }); w.native[2].onclick()
  w.send({ ...run, id: "r4" })
  w.abort()
  pending[2].resolve([{ ...run, id: "r3" }])
  w.native[3].onclick()
  await settle()
  assert.equal(w.native[3].closed, true)
  assert.equal(w.reads.length, 3)
  assert.equal(w.reads[2].signal.aborted, true)
  assert.deepEqual(w.opened, [])
})
