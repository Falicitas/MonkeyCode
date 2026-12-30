import test from "node:test"
import assert from "node:assert/strict"
import labels from "../src/i18n/schedule.json" with { type: "json" }
import { scheduleNoticeFeed } from "../src/lib/schedule-notices.ts"
import { sidebarActivity } from "../src/lib/device-sidebar-activity.ts"
import { sendMessage } from "../src/lib/device-workspace.ts"
import { quickCreationSupported, recentReplyChats, replyChatNames } from "../src/lib/schedule-reply-destination.ts"
import { composerDrafts, draftKey, receiptAction, resultDraftKey } from "../src/pages/client/composer-drafts.ts"
import { replyTarget, resultReplies, submissionIssue } from "../src/pages/client/schedule-result-reply.ts"

const plan = crypto.randomUUID(), run = crypto.randomUUID(), ref = { plan, run }
const notice = { id: run, plan, session: "chat", name: "日报", status: "completed" }
const target = { serverId: "server", userId: "user", machineId: "device" }
const text = "  请分析原因  "
const record = (id, state = "completed") => ({ version: 1, operationId: id, state, target,
  method: "_monkeyai/session/queue", sessionId: "chat", clientMessageId: id,
  result: { sessionId: "chat", action: "add", clientMessageId: id }, error: { message: "请求被拒绝", code: -32602 } })

function storage(t) {
  const values = new Map(), original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    get length() { return values.size }, key: i => [...values.keys()][i], setItem: (k, v) => values.set(k, v),
    getItem: k => values.get(k) ?? null, removeItem: k => values.delete(k),
  } })
  t.after(() => original ? Object.defineProperty(globalThis, "localStorage", original) : delete globalThis.localStorage)
  return values
}

function setup() {
  const connection = new AbortController(), menu = new AbortController()
  const feed = scheduleNoticeFeed(connection.signal), { results } = feed
  feed.receive({ ...notice, id: crypto.randomUUID() })
  feed.receive(notice)
  const [row, other] = results.snapshot()
  const drafts = composerDrafts(), calls = [], confirmed = []
  const replies = resultReplies(drafts, "user", "device", () => {}, (_, item, session, ref, operation, seq) => {
    confirmed.push({ item, session, ref, operation, seq, position: results.snapshot().indexOf(item) })
  })
  const channel = {
    canWrite: true, quickChatAdd: true, connectionSignal: connection.signal,
    interactions: { pendingKind: () => undefined, deleted: () => false },
    schedules: { results, scope: ["origin", "user", "server", "device"], options: { runFollowUp: true },
      async runs(query) { calls.push(query); return [notice] } },
    async history(session, cursor, options) {
      calls.push([session, cursor, options.reading]); return { session: { id: session }, messages: [] }
    },
    async request(method, params) {
      calls.push([method, params]); return { sessionId: "chat", queueChanged: true, eventSeq: 20 }
    },
  }
  const key = resultDraftKey("user", "device", "chat", ref)
  replies.edit(key, text)
  const submit = (current = () => true, review = () => false) => replies.submit(channel, row, text, menu.signal, current, review)
  return { drafts, key, replies, calls, channel, row, other, results, submit, connection, menu, feed, confirmed }
}

test("同聊天多轮草稿与普通聊天、附件各自独立，核对后只入队一次，只收起所选结果", async t => {
  const values = storage(t)
  const { channel, row, other, key, drafts, calls, replies, submit, confirmed, results } = setup()
  assert.equal(values.size, 0)
  const ordinary = draftKey("user", "device", "chat", "")
  drafts.update(ordinary, { text: "聊天草稿", files: [{ id: "a", size: 1, name: "附件" }] })
  const original = drafts.read(ordinary)
  const second = replies.read(channel, other)
  assert.notEqual(key, second.key)
  replies.edit(second.key, "另一轮")
  assert.equal(replies.read(channel, row).text, text)
  const request = channel.request
  let saved
  channel.request = (...args) => { saved = composerDrafts().read(key); return request(...args) }
  await Promise.all([submit(), submit()])
  const id = saved.pendingOperation
  assert.equal(saved.pending, text)
  assert.equal(saved.pendingServer, "server")
  assert.deepEqual(saved.pendingScheduleRun, ref)
  assert.deepEqual(calls, [{ id: plan, run }, ["chat", undefined, "result"], ["_monkeyai/session/queue", {
    action: "add", sessionId: "chat", scheduleRun: ref, sendIfIdle: true, text: text.trim(), id, _meta: { operationId: id },
  }]])
  assert.deepEqual(confirmed, [{ item: row, session: "chat", ref, operation: id, seq: 20, position: 0 }])
  assert.deepEqual(results.snapshot(), [other])
  assert.equal(replies.read(channel, other).text, "另一轮")
  assert.equal(drafts.read(ordinary), original)
  assert.equal(values.has(key), false)
})

test("无权限、能力未明确支持、缺少原计划及无效标识不显示追问，不借用最近一轮", async t => {
  storage(t)
  const { channel, row, submit, calls } = setup()
  for (const patch of [{ plan: undefined }, { id: "latest" }, { session: "" }])
    assert.equal(replyTarget(channel, { notice: { ...notice, ...patch } }), undefined)
  for (const flag of [false, "true", 1, undefined]) {
    channel.schedules.options.runFollowUp = flag
    assert.equal(replyTarget(channel, row), undefined)
    await submit()
  }
  channel.schedules.options.runFollowUp = true
  channel.canWrite = false
  await submit()
  assert.deepEqual(calls, [])
})

test("运行追问和立即发送都不能替代快捷消息的 add 能力，去向变更或核对过程中失去能力不写入", async t => {
  storage(t)
  const s = setup(), { submit: plain } = destination(s, "other")
  s.channel.scheduleSendNow = true
  for (const supported of [undefined, false, 1, "true"]) {
    s.channel.quickChatAdd = supported
    for (const row of [s.row, { session: "chat", operation: "op", ref }, { session: "chat", operation: "op" }])
      assert.equal(replyTarget(s.channel, row), undefined)
    await s.submit()
    await plain()
  }
  assert.deepEqual(s.calls, [])
  s.channel.quickChatAdd = true
  s.channel.history = async id => {
    s.channel.quickChatAdd = false
    return { session: { id }, messages: [] }
  }
  await s.submit()
  assert.deepEqual(s.calls, [{ id: plan, run }])
  s.channel.quickChatAdd = true
  assert.equal(s.replies.read(s.channel, s.row).text, text)
  assert.equal(s.replies.read(s.channel, s.row, "other").text, "改选后的消息")
  assert.equal(s.drafts.read(s.key).pending, undefined)
})

test("审批、提问、选库核对、原聊天未决提交和待切换专家只转聊天，不写设备", async t => {
  storage(t)
  const { channel, submit, calls, drafts, row, replies } = setup()
  for (const kind of ["question", "permission"]) {
    channel.interactions.pendingKind = () => kind
    assert.equal(await submit(), "handleRequest")
  }
  channel.interactions.pendingKind = () => undefined
  assert.equal(await submit(undefined, () => true), "reviewChat")
  assert.deepEqual(calls, [])
  channel.history = async () => ({ session: { id: "chat" }, messages: [], expertSwitchPending: true })
  assert.equal(await submit(), "reviewChat")
  channel.history = async () => {
    channel.interactions.pendingKind = () => "permission"
    return { session: { id: "chat" }, messages: [] }
  }
  assert.equal(await submit(), "handleRequest")
  channel.interactions.pendingKind = () => undefined
  drafts.begin(draftKey("user", "device", "chat", ""), "其他消息", [], [], crypto.randomUUID())
  assert.equal(await submit(), "reviewChat")
  assert.equal(replies.read(channel, row).text, text)
  assert.deepEqual(calls, [{ id: plan, run }, { id: plan, run }])
})

test("核对运行和聊天失配、切换页面、关闭菜单、连接失效和结果替换均阻止写入", async t => {
  const values = storage(t)
  for (const patch of [{ session: "wrong" }, { id: "wrong" }, { plan: "wrong" }]) {
    const { channel, submit, calls } = setup()
    channel.schedules.runs = async () => [{ ...notice, ...patch }]
    assert.equal(await submit(), "missingRun")
    assert.deepEqual(calls, [])
  }
  for (const action of [s => s.menu.abort(), s => s.connection.abort(), s => s.results.dismiss(s.row),
    s => s.feed.receive({ ...notice, status: "failed" }), s => { s.channel.canWrite = false },
    s => { s.channel.schedules.scope[3] = "other" }, s => { s.route = "other" }]) {
    const s = setup()
    s.channel.history = async () => { action(s); return { session: { id: "chat" }, messages: [] } }
    await s.submit(() => !s.route)
    assert.deepEqual(s.calls, [{ id: plan, run }])
    assert.equal(s.replies.sending, undefined)
  }
  const { channel, submit, calls } = setup()
  channel.history = async () => ({ session: { id: "wrong" }, messages: [] })
  assert.equal(await submit(), "runReadFailed")
  assert.deepEqual(calls, [{ id: plan, run }])
  assert.equal(values.size, 0)
})

test("本地写失败不发包；写出后关闭菜单仍按原编号结算，后到错误结果不被旧确认撤回", async t => {
  const values = storage(t)
  const { channel, submit, menu, feed, results, replies, row, calls } = setup()
  const save = localStorage.setItem
  localStorage.setItem = () => { throw new Error("磁盘已满") }
  assert.equal(await submit(), "saveReplyFailed")
  assert.equal(replies.read(channel, row).text, text)
  assert.equal(calls.length, 2)
  localStorage.setItem = save
  channel.request = async () => {
    menu.abort()
    feed.receive({ ...notice, status: "failed" })
    return { sessionId: "chat", queue: {} }
  }
  await submit()
  assert.equal(values.size, 0)
  assert.equal(results.snapshot()[0].notice.status, "failed")
})

test("超时刷新只查原提交；跨目标、错操作和错会话拒绝；未知、未找到和已受理不解锁重发", async t => {
  storage(t)
  const { channel, submit, replies, key, row, results, other } = setup()
  const methods = []
  channel.request = async method => { methods.push(method); throw new Error("超时") }
  await submit()
  await submit()
  assert.equal(replies.read(channel, row).state, "outcome_unknown")
  const drafts = composerDrafts(), recovered = resultReplies(drafts, "user", "device", () => {}, () => {})
  const [item] = drafts.records("user", "device")
  assert.equal(item.quick, true)
  assert.equal(item.entry.pending, text)
  assert.equal(drafts.records("user", "other").length, 0)
  assert.equal(drafts.records("other", "device").length, 0)
  const id = item.entry.pendingOperation
  const check = () => recovered.check(channel, key, "chat", id)
  let response
  channel.request = async (method, params) => {
    methods.push(method)
    assert.deepEqual(params, { operationId: id })
    if (!response) throw Object.assign(new Error("尚无回执"), { code: -32002 })
    return response
  }
  for (const patch of [{ operationId: "other" }, { method: "session/new" }, { sessionId: "another" },
    { clientMessageId: "another" }, { target: { ...target, serverId: "other" } }, { target: { ...target, userId: "another" } },
    { target: { ...target, machineId: "wrong" } }, { result: { ...record(id).result, action: "sendNow" } },
    { result: { ...record(id).result, clientMessageId: "wrong" } }, { state: "failed", sessionId: undefined }]) {
    response = { ...record(id), ...patch }
    await assert.rejects(check())
  }
  for (const state of ["not_found", "outcome_unknown", "accepted", "running"]) {
    response = state === "not_found" ? undefined : record(id, state)
    assert.equal(await check(), state)
    assert.equal(recovered.read(channel, row).pending, true)
    await recovered.submit(channel, row, text, new AbortController().signal, () => true, () => false)
    assert.equal(results.snapshot()[0], row)
  }
  response = record(id)
  const count = methods.length
  await Promise.all([check(), check()])
  assert.equal(methods.length, count + 1)
  assert.equal(methods[0], "_monkeyai/session/queue")
  assert.ok(methods.slice(1).every(m => m === "_monkeyai/operations/get"))
  assert.deepEqual(results.snapshot(), [other])
  assert.equal(composerDrafts().records("user", "device").length, 0)
})

test("不匹配的同步确认仍须核对；仅明确失败恢复可编辑，迟到回执不覆盖后续操作", async t => {
  storage(t)
  const { channel, submit, replies, key, row, drafts, results } = setup()
  channel.request = async () => ({ sessionId: "chat", clientMessageId: "wrong" })
  await submit()
  const { id } = replies.read(channel, row)
  assert.equal(replies.read(channel, row).pending, true)
  channel.request = async () => record(id, "failed")
  await replies.check(channel, key, "chat", id)
  assert.equal(replies.read(channel, row).pending, false)
  assert.equal(replies.read(channel, row).text, text)
  replies.edit(key, "调整后")
  assert.equal(replies.read(channel, row).text, "调整后")
  const next = crypto.randomUUID()
  channel.request = async () => {
    drafts.begin(key, "新提交", [], [], next, ref, "server")
    return record(id)
  }
  await assert.rejects(replies.check(channel, key, "chat", id))
  assert.equal(drafts.read(key).pendingOperation, next)
  assert.equal(results.snapshot()[0], row)
})

test("转去处理请求后只能在原轮次手动回填；不覆盖普通消息、附件、目标输入或未决提交", t => {
  storage(t)
  const { drafts, replies, results, channel } = setup()
  const session = draftKey("user", "device", "chat", "")
  results.viewed("chat", notice)
  assert.equal(replies.unsent("other", ref), undefined)
  assert.equal(replies.unsent("chat", { plan, run: crypto.randomUUID() }), undefined)
  assert.equal(replies.unsent("chat", { plan: crypto.randomUUID(), run }), undefined)
  for (const fields of [{ text: "已有草稿" }, { files: [{ id: "file", name: "附件", size: 1 }] },
    { quotes: [{ messageId: "source" }] }, { text: "", goalArmed: true }, { pending: "待核对" }]) {
    drafts.update(session, fields)
    const before = drafts.read(session)
    assert.equal(replies.restore(channel, "chat", ref), "draftOccupied")
    assert.equal(replies.unsent("chat", ref), text)
    assert.equal(drafts.read(session), before)
    drafts.update(session, { text: "", files: undefined, quotes: undefined, goalArmed: undefined, pending: undefined })
  }
  assert.equal(replies.restore(channel, "chat", ref), undefined)
  assert.equal(replies.unsent("chat", ref), undefined)
  assert.equal(composerDrafts().read(session).text, text)
})

test("回执核对期间切换目标不接纳迟到结果；失败回填保留再次编辑的版本", async t => {
  storage(t)
  const { drafts, replies, channel, key, submit, row } = setup()
  channel.request = async () => { throw new Error("断线") }
  await submit()
  const { id } = replies.read(channel, row)
  assert.equal(replies.restore(channel, "chat", ref, id), "checkReplyFailed")
  channel.request = async () => { channel.schedules.scope[2] = "other"; return record(id) }
  await assert.rejects(replies.check(channel, key, "chat", id))
  assert.equal(drafts.read(key).pendingOperation, id)
  channel.schedules.scope[2] = "server"
  channel.request = async () => record(id, "failed")
  await replies.check(channel, key, "chat", id)
  replies.edit(key, "更新后的追问")
  assert.equal(replies.restore(channel, "chat", ref, "旧操作"), "checkReplyFailed")
  assert.equal(replies.restore(channel, "chat", ref, id), undefined)
  assert.equal(drafts.read(draftKey("user", "device", "chat", "")).text, "更新后的追问")
  assert.equal(drafts.records("user", "device").length, 0)
})

test("最近聊天按更新时间取 12 个，保留已选择但移出窗口的聊天，不按同名合并或替换目标", () => {
  const sessions = Array.from({ length: 17 }, (_, i) => ({ id: "c" + i, title: "同名", updatedAt: new Date(i * 1000).toISOString() }))
  const recent = recentReplyChats([...sessions, { id: "", title: "无目标" }, sessions[0]], "c15")
  assert.deepEqual(recent.map(x => x.id), sessions.slice(5).reverse().map(x => x.id))
  assert.deepEqual(recentReplyChats(sessions, "c0"), [sessions[0], ...recent])
  assert.equal(recentReplyChats(sessions, "unlisted")[0].id, "unlisted")
  assert.equal(recentReplyChats(sessions, "").length, 12)
  assert.equal(sessions[0].id, "c0")
  const names = replyChatNames([{ id: "first000001", title: "日报", updatedAt: "2026-01-02T03:04:05Z" },
    { id: "other000001", title: "日报", updatedAt: "2026-01-02T03:04:05Z" },
    { id: "last", title: "日报", updatedAt: "2026-01-02T03:20:05Z" },
    { id: "single", title: "工作计划", updatedAt: "" }], "zh-CN")
  assert.equal(new Set(names.values()).size, 4)
  assert.equal(names.get("first000001"), "#first000001 · 日报")
  assert.match(names.get("last"), /20.*日报/)
  assert.equal(names.get("single"), "工作计划")
})

function destination(s, target, value = "改选后的消息") {
  const read = () => s.replies.read(s.channel, s.row, target)
  const { key } = read()
  s.replies.edit(key, value)
  const submit = (current = () => true, review = () => false, known) =>
    s.replies.submit(s.channel, s.row, value, s.menu.signal, current, review, target, known)
  return { read, key, submit }
}

test("手动改为同一聊天或其他聊天均解除运行引用，不读原运行、不清原提醒或草稿", async t => {
  storage(t)
  for (const id of ["chat", "other"]) {
    const s = setup(), { key, read, submit } = destination(s, id)
    assert.notEqual(s.key, key)
    assert.equal(read().ref, undefined)
    const normal = draftKey("user", "device", id, "")
    s.drafts.update(normal, { text: "主输入框原文" })
    const packets = []
    s.channel.request = async (method, params) => { packets.push([method, params]); return { sessionId: id } }
    const closed = [], off = s.replies.onQueued(key => closed.push(key))
    await submit()
    off()
    assert.deepEqual(closed, [key])
    assert.deepEqual(s.calls, [[id, undefined, "result"]])
    assert.equal(packets.length, 1)
    assert.equal(packets[0][0], "_monkeyai/session/queue")
    assert.equal(packets[0][1].sessionId, id)
    assert.equal(Object.hasOwn(packets[0][1], "scheduleRun"), false)
    assert.equal(s.drafts.read(normal).text, "主输入框原文")
    assert.equal(s.replies.read(s.channel, s.row).text, text)
    assert.equal(read().text, "")
    assert.deepEqual(s.results.snapshot(), [s.row, s.other])
  }
})

test("改选后的目标在打开或读取短页时已删除，保留输入和原结果，不投递、回填或换回原聊天", async t => {
  storage(t)
  for (const before of [true, false]) {
    const s = setup(), { submit, read } = destination(s, "other")
    let deleted = before, reads = 0
    s.channel.interactions.deleted = session => session === "other" && deleted
    s.channel.history = async id => {
      reads++
      deleted = true
      return { session: { id }, messages: [] }
    }
    await submit()
    assert.deepEqual(s.calls, [])
    assert.equal(reads, before ? 0 : 1)
    assert.equal(read().text, "改选后的消息")
    assert.equal(s.replies.restore(s.channel, "other"), "session_unavailable")
    assert.equal(s.replies.read(s.channel, s.row).text, text)
    assert.deepEqual(s.results.snapshot(), [s.row, s.other])
  }
})

test("快捷追问在精确读取后固定执行实例，已确认的空标识不能被另一实例接管", async t => {
  storage(t)
  for (const ready of [true, false]) {
    const s = setup()
    s.channel.schedules.scopeReady = ready
    s.channel.schedules.scope[2] = ""
    s.channel.schedules.runs = async () => {
      s.channel.schedules.scopeReady = true
      return [notice]
    }
    s.channel.history = async id => {
      s.channel.schedules.scope[2] = "another"
      return { session: { id }, messages: [] }
    }
    await s.submit()
    assert.deepEqual(s.calls, [])
    assert.equal(s.replies.read(s.channel, s.row).text, text)
    assert.equal(s.drafts.read(s.key).pending, undefined)
  }
})

test("改选后核验所选聊天的审批、知识库和返回身份，不借用原轮次权限", async t => {
  storage(t)
  const s = setup(), { submit, read } = destination(s, "other")
  s.channel.interactions.pendingKind = id => id === "other" ? "permission" : undefined
  assert.equal(await submit(), "handleRequest")
  s.channel.interactions.pendingKind = id => id === "chat" ? "permission" : undefined
  assert.equal(await submit(undefined, id => id === "other"), "reviewChat")
  s.channel.history = async () => ({ session: { id: "chat" }, messages: [] })
  assert.equal(await submit(), "chatReadFailed")
  assert.deepEqual(s.calls, [])
  assert.equal(read().text, "改选后的消息")
  assert.equal(s.replies.read(s.channel, s.row, "bad&id"), undefined)
})

const creation = (id, state = "completed") => ({ version: 1, operationId: id, state, target, method: "session/new",
  sessionId: "created", result: { sessionId: "created" }, error: { message: "无法创建", code: -32602 } })

test("只有同时协商操作与 add 能力才能新建；无权限、无存储时不建聊天", async t => {
  const support = { version: 1, methods: ["session/new", "_monkeyai/session/queue"], queueActions: ["add"] }
  assert.equal(quickCreationSupported(support), true)
  for (const patch of [{ version: 2 }, { version: "1" }, { methods: [...support.methods, null] }, { methods: ["session/new"] },
    { methods: ["_monkeyai/session/queue"] }, { queueActions: "add" }, { queueActions: ["sendNow"] }])
    assert.equal(quickCreationSupported({ ...support, ...patch }), false)
  storage(t)
  const s = setup(), { submit } = destination(s, "")
  await submit()
  s.channel.quickChatCreation = true
  s.channel.canWrite = false
  await submit()
  s.channel.canWrite = true
  localStorage.setItem = () => { throw new Error("无可用存储") }
  assert.equal(await submit(), "saveReplyFailed")
  assert.deepEqual(s.calls, [])
})

test("新建和首条消息各自先保存操作号，首条只发往新聊天，普通草稿、当前项目和运行均不随行", async t => {
  const values = storage(t)
  const s = setup(), { key, submit } = destination(s, "")
  s.channel.quickChatCreation = true
  const packets = [], snapshots = []
  s.channel.request = async (method, params) => {
    packets.push([method, params]); snapshots.push(composerDrafts().records("user", "device"))
    return { sessionId: "created" }
  }
  await Promise.all([submit(), submit()])
  assert.deepEqual(packets.map(([name]) => name), ["session/new", "_monkeyai/session/queue"])
  const create = packets[0][1], message = packets[1][1]
  assert.deepEqual(create, { cwd: "", mcpServers: [], _meta: { operationId: create._meta.operationId,
    capabilities: { design: { profile: "media", required: false } } } })
  assert.notEqual(create._meta.operationId, message.id)
  assert.deepEqual(snapshots.map(([r]) => [r.key, r.session, r.entry.pendingOperation, r.entry.pending]),
    [[key, "", create._meta.operationId, "改选后的消息"], [key, "created", message.id, "改选后的消息"]])
  assert.deepEqual(message, { sessionId: "created", text: "改选后的消息", action: "add", sendIfIdle: true,
    id: message.id, _meta: { operationId: message.id } })
  assert.equal(values.size, 0)
  assert.equal(s.results.snapshot()[0], s.row)
  assert.equal(s.replies.read(s.channel, s.row).text, text)
})

test("建聊后关闭面板、目标改变或会话已有输入，保留新会话和原文，不代发第一条", async t => {
  storage(t)
  for (const reason of ["关闭", "路由变化", "已有输入"]) {
    const s = setup(), { submit } = destination(s, "")
    s.channel.quickChatCreation = true
    let current = true
    const writes = []
    s.channel.request = async method => {
      writes.push(method)
      if (reason === "关闭") s.menu.abort()
      if (reason === "路由变化") current = false
      return { sessionId: "created" }
    }
    s.channel.history = async () => ({ session: { id: "created" }, messages: [{ role: "user" }] })
    await submit(() => current)
    const [record] = composerDrafts().records("user", "device")
    assert.equal(record.session, "created")
    assert.equal(record.entry.receiptState, "completed")
    assert.deepEqual(writes, ["session/new"])
    assert.equal(s.replies.restore(s.channel, "created", undefined, record.entry.pendingOperation), undefined)
    const normal = draftKey("user", "device", "created", "")
    assert.equal(composerDrafts().read(normal).text, "改选后的消息")
    s.drafts.update(normal, { text: "" })
  }
})

test("建聊断线后只查创建操作，拒绝错目标和错误会话；确认创建不代表投递，手动继续不再新建", async t => {
  storage(t)
  const s = setup(), { key, submit } = destination(s, "")
  s.channel.quickChatCreation = true
  const writes = []
  s.channel.request = async method => { writes.push(method); throw new Error("断线") }
  await submit()
  await submit()
  const drafts = composerDrafts(), recovered = resultReplies(drafts, "user", "device", () => {}, () => {})
  const id = drafts.read(key).pendingOperation, check = () => recovered.check(s.channel, key, "", id)
  let response
  s.channel.request = async (method, params) => {
    if (method !== "_monkeyai/operations/get") { writes.push(method); return { sessionId: "created" } }
    assert.deepEqual(params, { operationId: id })
    if (!response) throw Object.assign(new Error("尚无记录"), { code: -32002 })
    return response
  }
  assert.equal(await check(), "not_found")
  for (const patch of [{ target: { ...target, serverId: "other" } }, { target: { ...target, machineId: "other" } },
    { target: { ...target, userId: "other" } }, { sessionId: "other" }, { operationId: "other" },
    { result: { sessionId: "other" } }, { method: "_monkeyai/session/queue" }, { clientMessageId: "wrong" }]) {
    response = { ...creation(id), ...patch }
    await assert.rejects(check())
  }
  for (const state of ["accepted", "running", "outcome_unknown"]) {
    response = creation(id, state)
    assert.equal(await check(), state)
    assert.equal(recovered.read(s.channel, s.row, "").pending, true)
  }
  response = creation(id)
  assert.equal(await check(), "completed")
  assert.deepEqual(writes, ["session/new"])
  assert.equal(recovered.createdSession(s.channel), "created")
  assert.equal(recovered.read(s.channel, s.row, "created").key, key)
  assert.equal(recovered.read(s.channel, s.row, "created").created, true)
  await recovered.submit(s.channel, s.row, "改选后的消息", s.menu.signal, () => true, () => false, "created")
  assert.deepEqual(writes, ["session/new", "_monkeyai/session/queue"])
  assert.equal(recovered.createdSession(s.channel), undefined)
  assert.equal(s.results.snapshot()[0], s.row)
})

test("首条消息超时只查入队编号，刷新不再创建，不收原结果，也不误用普通聊天的记录", async t => {
  storage(t)
  const s = setup(), { key, submit } = destination(s, "")
  s.channel.quickChatCreation = true
  const requests = []
  s.channel.request = async (method, params) => {
    requests.push([method, params])
    if (method === "session/new") return { sessionId: "created" }
    if (method === "_monkeyai/session/queue") throw new Error("超时")
    const r = record(params.operationId)
    return { ...r, sessionId: "created", result: { ...r.result, sessionId: "created" } }
  }
  await submit()
  const drafts = composerDrafts(), recovered = resultReplies(drafts, "user", "device", () => {}, () => {})
  const [receipt] = drafts.records("user", "device")
  assert.equal(receipt.entry.receiptState, "outcome_unknown")
  assert.equal(recovered.read(s.channel, s.row, "created").pending, true)
  assert.equal(receipt.entry.pendingOperation, requests[1][1].id)
  await recovered.check(s.channel, key, "created", receipt.entry.pendingOperation)
  assert.deepEqual(requests.map(([method]) => method), ["session/new", "_monkeyai/session/queue", "_monkeyai/operations/get"])
  assert.equal(requests[2][1].operationId, requests[1][1].id)
  assert.equal(drafts.records("user", "device").length, 0)
  assert.deepEqual(s.results.snapshot(), [s.row, s.other])
})

test("原聊天、已知聊天和不匹配的创建回执都不投递；旧回执也无法接管后来的操作", async t => {
  const values = storage(t)
  for (const response of [{ sessionId: "chat" }, { sessionId: "prior" }, { sessionId: "bad&id" },
    { sessionId: "created", operationId: "another" }]) {
    const s = setup(), { submit, key } = destination(s, "")
    s.channel.quickChatCreation = true
    const methods = []
    s.channel.request = async method => { methods.push(method); return response }
    await submit(undefined, undefined, id => id === "prior")
    assert.deepEqual(methods, ["session/new"])
    assert.equal(s.drafts.read(key).receiptState, "outcome_unknown")
    const id = s.drafts.read(key).pendingOperation, next = crypto.randomUUID()
    s.channel.request = async () => {
      s.drafts.begin(key, "另一条", undefined, undefined, next, undefined, "server")
      return creation(id)
    }
    await assert.rejects(s.replies.check(s.channel, key, "", id))
    assert.equal(s.drafts.read(key).pendingOperation, next)
    assert.equal(s.replies.createdSession(s.channel), undefined)
    values.clear()
  }
})

test("建聊明确失败才允许恢复到空白新聊天，绝不改写原有项目、专家或资源选择", async t => {
  storage(t)
  const s = setup(), { submit, key } = destination(s, "")
  s.channel.quickChatCreation = true
  const normal = draftKey("user", "device", "", "")
  s.drafts.update(normal, { expertId: "expert", destination: "project", knowledgeIds: [] })
  s.channel.request = async () => { throw new Error("拒绝") }
  await submit()
  const id = s.drafts.read(key).pendingOperation
  assert.equal(s.replies.restore(s.channel, "", undefined, id), "checkReplyFailed")
  s.channel.request = async () => creation(id, "failed")
  assert.equal(await s.replies.check(s.channel, key, "", id), "failed")
  assert.equal(s.replies.restore(s.channel, "", undefined, id), "draftOccupied")
  assert.equal(s.drafts.read(normal).expertId, "expert")
  s.drafts.update(normal, { expertId: undefined, destination: undefined, knowledgeIds: "inherit" })
  assert.equal(s.replies.restore(s.channel, "", undefined, id), undefined)
  assert.equal(composerDrafts().read(normal).text, "改选后的消息")
})

function runningReply(t) {
  storage(t)
  const s = setup(), turns = sidebarActivity()
  const state = (eventSeq, status) => turns.observe("chat", { eventSeq, state: { status } })
  state(1, "running")
  const row = { running: turns.running("chat"), name: "日报", scheduled: true, updatedAt: "", schedulePlanId: plan, scheduleRunId: run }
  s.channel.quickChatAdd = true
  const history = s.channel.history
  s.channel.history = async (...args) => {
    const page = await history(...args)
    page.session.status = "running"
    return page
  }
  const read = dest => s.replies.read(s.channel, row, dest)
  const key = read().key
  s.replies.edit(key, text)
  const current = turn => turns.running(turn.session) === turn
  const submit = (dest = "chat", active = current) => s.replies.submit(s.channel, row, text, s.menu.signal,
    () => true, () => false, dest, undefined, active)
  return { ...s, live: row, quick: key, state, read, submit }
}

test("从定时执行行普通回复只附聊天和消息号，不消费同会话历史，不覆盖原追问及主草稿", async t => {
  const s = runningReply(t)
  const { channel, live, replies, calls, quick } = s
  const ordinary = draftKey("user", "device", "chat", "")
  s.drafts.update(ordinary, { text: "输入区" })
  assert.equal(quick, resultDraftKey("user", "device", "chat"))
  assert.notEqual(quick, s.key)
  assert.equal(replies.initialDestination(channel, live), "chat")
  assert.equal(s.read().ref, undefined)
  channel.schedules.options.runFollowUp = false
  assert.equal(replyTarget(channel, s.row), undefined)
  assert.equal(replyTarget(channel, { operation: "op", session: "chat", ref }), undefined)
  assert.equal(replyTarget(channel, live).session, "chat")
  await Promise.all([s.submit(), s.submit()])
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], ["chat", undefined, "result"])
  const [method, message] = calls[1]
  assert.equal(method, "_monkeyai/session/queue")
  assert.deepEqual(message, { sessionId: "chat", text: text.trim(), id: message.id, action: "add", sendIfIdle: true, _meta: { operationId: message.id } })
  assert.deepEqual(s.confirmed, [{ session: "chat", ref: undefined, item: undefined, operation: message.id, seq: 20, position: -1 }])
  assert.equal(s.read().text, "")
  channel.schedules.options.runFollowUp = true
  assert.equal(replies.read(channel, s.row).text, text)
  assert.equal(s.drafts.read(ordinary).text, "输入区")
  assert.deepEqual(s.results.snapshot(), [s.row, s.other])
})

test("运行行必须有明确的入队能力、当前轮和真实目录；已收起、重开或失去权限不能提交", async t => {
  const s = runningReply(t)
  for (const value of [false, undefined, "true", 1]) {
    s.channel.quickChatAdd = value
    assert.equal(replyTarget(s.channel, s.live), undefined)
    await s.submit()
  }
  s.channel.quickChatAdd = true
  s.channel.canWrite = false
  await s.submit()
  s.channel.canWrite = true
  await s.submit("chat", () => false)
  await s.replies.submit(s.channel, s.live, text, s.menu.signal, () => true, () => false)
  assert.deepEqual(s.calls, [])
  const history = s.channel.history
  s.channel.history = (...args) => { s.state(2, "idle"); s.state(3, "running"); return history(...args) }
  await s.submit()
  await s.submit()
  assert.deepEqual(s.calls, [["chat", undefined, "result"]])
  assert.equal(s.read().text, text)
  assert.equal(s.confirmed.length, 0)
})

test("运行行改选其他目标后独立核验；原聊天的请求不转移，目标有请求时不发送", async t => {
  const s = runningReply(t)
  s.replies.edit(s.read("other").key, text)
  let waiting = "other"
  s.channel.interactions.pendingKind = session => waiting === session ? "permission" : undefined
  assert.equal(await s.submit("other"), "handleRequest")
  assert.equal(s.calls.length, 0)
  waiting = "chat"
  const sent = []
  s.channel.request = async (method, message) => { sent.push(message); return { sessionId: "other" } }
  await s.submit("other")
  assert.equal(sent.length, 1)
  assert.equal(sent[0].sessionId, "other")
  assert.equal(Object.hasOwn(sent[0], "scheduleRun"), false)
  assert.equal(s.read().text, text)
  assert.equal(s.read("other").text, "")
  assert.deepEqual(s.results.snapshot(), [s.row, s.other])
})

test("运行行核验期间的审批、风格选择和已结束快照均阻止发送，保留原文", async t => {
  const s = runningReply(t)
  for (const status of ["idle", "error", "interrupted", undefined]) {
    s.channel.history = async () => ({ session: { id: "chat", status }, messages: [] })
    assert.equal(await s.submit(), "reviewChat")
  }
  s.channel.history = async () => ({ session: { id: "chat", status: "running" }, messages: [], newerCursor: "more" })
  assert.equal(await s.submit(), "reviewChat")
  s.channel.history = async () => ({ session: { id: "chat", status: "running" }, messages: [],
    toolCalls: { style: { name: "design_await_style_choice", status: "pending" } } })
  assert.equal(await s.submit(), "handleRequest")
  s.channel.history = async () => {
    s.channel.interactions.pendingKind = () => "question"
    return { session: { id: "chat", status: "running" }, messages: [] }
  }
  assert.equal(await s.submit(), "handleRequest")
  assert.equal(s.read().text, text)
  assert.deepEqual(s.calls, [])
})

test("普通快捷消息回执未知时不重复发送，只按原编号查询并保留同聊天的定时结果", async t => {
  const s = runningReply(t), packets = []
  s.channel.schedules.options.runFollowUp = false
  s.channel.request = async (method, params) => {
    packets.push([method, params])
    if (method === "_monkeyai/operations/get") return record(params.operationId)
    throw new Error("断线")
  }
  await s.submit(); await s.submit()
  const id = packets[0][1].id
  assert.equal(s.read().id, id)
  assert.equal(s.read().pending, true)
  assert.equal(s.drafts.read(s.quick).pendingServer, "server")
  assert.equal(s.drafts.read(s.quick).pendingScheduleRun, undefined)
  s.state(2, "idle")
  assert.equal(await s.replies.check(s.channel, s.quick, "chat", id), "completed")
  assert.equal(packets.length, 2)
  assert.deepEqual(packets[1], ["_monkeyai/operations/get", { operationId: id }])
  assert.equal(s.confirmed[0].operation, id)
  assert.equal(s.confirmed[0].ref, undefined)
  assert.deepEqual(s.results.snapshot(), [s.row, s.other])
})

function continuation(t, scheduled = true) {
  storage(t)
  const s = setup(), confirmations = []
  const row = { session: "chat", order: 1, name: "日报", phase: "status_success", operation: "previous", ...(scheduled && { ref }) }
  const visible = [row]
  s.results.dismiss(s.row)
  const replies = resultReplies(s.drafts, "user", "device", () => {},
    (_, owner, session, target, operation) => confirmations.push({ owner, session, target, operation }),
    ch => ch === s.channel ? visible : [])
  const read = dest => replies.read(s.channel, row, dest)
  const submit = dest => replies.submit(s.channel, row, text, s.menu.signal, () => true, () => false, dest)
  return { ...s, row, replies, visible, read, submit, confirmations }
}

test("原位再次追问沿用原运行，收起后只有明确草稿/待核对回执才默认沿用，不猜同聊天的其他轮次", async t => {
  const s = continuation(t)
  const { row, replies, channel, calls } = s
  const initial = pinned => replies.initialDestination(channel, row, pinned)
  assert.equal(initial(row.operation), undefined)
  assert.equal(initial("unrelated"), "chat")
  assert.equal(initial(), "chat")
  replies.edit(s.read("chat").key, "普通聊天的快速输入")
  replies.edit(s.read().key, text)
  assert.equal(initial(), undefined)
  const pending = []
  const off = replies.onQueued((key, op) => pending.push([key, op]))
  await s.submit()
  off()
  const id = calls[2][1].id
  assert.deepEqual(calls.slice(0, 2), [{ id: plan, run }, ["chat", undefined, "result"]])
  assert.deepEqual(calls[2][1].scheduleRun, ref)
  assert.deepEqual(pending, [[s.key, id]])
  assert.deepEqual(s.confirmations, [{ owner: row, session: "chat", target: ref, operation: id }])
  assert.equal(initial(), "chat")
  assert.equal(s.read("chat").text, "普通聊天的快速输入")
  assert.deepEqual(s.results.snapshot(), [s.other])
})

for (const scheduled of [true, false]) test("普通回复不附带计划，也不读取原运行：" + (scheduled ? "从追问切回普通聊天" : "继续普通消息"), async t => {
  const s = continuation(t, scheduled)
  const { replies, channel, row, calls } = s
  const dest = replies.initialDestination(channel, row)
  assert.equal(dest, "chat")
  if (scheduled) replies.edit(s.key, "保留原轮次草稿")
  else assert.equal(replies.initialDestination(channel, row, row.operation), "chat")
  replies.edit(s.read(dest).key, text)
  await s.submit(dest)
  assert.deepEqual(calls[0], ["chat", undefined, "result"])
  assert.equal(calls.length, 2)
  assert.equal(Object.hasOwn(calls[1][1], "scheduleRun"), false)
  assert.equal(s.confirmations[0].owner, scheduled ? undefined : row)
  assert.equal(s.confirmations[0].target, undefined)
  if (scheduled) assert.equal(s.read().text, "保留原轮次草稿")
  assert.deepEqual(s.results.snapshot(), [s.other])
})

test("结果行转为手动处理时不把再次追问当作重发，短页返回后再次检查并保留草稿", async t => {
  const s = continuation(t)
  s.replies.edit(s.key, text)
  const history = s.channel.history
  for (const phase of ["queue.unsent", "pendingReceipt"]) {
    s.visible[0] = { ...s.row, phase }
    assert.equal(await s.submit(), "reviewChat")
    s.visible[0] = { ...s.row, phase: "queued" }
    s.channel.history = async (...args) => {
      s.visible[0] = { ...s.row, phase }
      return history(...args)
    }
    assert.equal(await s.submit(), "reviewChat")
    assert.equal(s.read().text, text)
    assert.equal(s.confirmations.length, 0)
    assert.ok(s.calls.every(c => c[0] !== "_monkeyai/session/queue"))
  }
})

test("再次回复只接受同一操作的状态变化；失效、错会话、错运行和等待交互时不发送", async t => {
  const s = continuation(t)
  const { row, visible, replies, channel, calls } = s
  assert.equal(replyTarget(channel, { ...row, ref: { run: "invalid" } }), undefined)
  assert.equal(replyTarget(channel, { ...row, session: "" }), undefined)
  replies.edit(s.key, text)
  for (const next of [undefined, { ...row, operation: "other" }, { ...row, session: "other" },
    { ...row, ref: undefined }, { ...row, ref: { ...ref, plan: crypto.randomUUID() } }]) {
    visible.splice(0, 1, ...(next ? [next] : []))
    await s.submit()
  }
  visible[0] = { ...row, phase: "handleRequest" }
  assert.equal(await s.submit(), "handleRequest")
  assert.deepEqual(calls, [])
  visible[0] = { ...row, phase: "status_running" }
  const history = channel.history
  channel.history = async () => ({ session: { id: "chat", status: "running" }, messages: [],
    toolCalls: { a: { name: "design_await_style_choice", status: "pending" } } })
  assert.equal(await s.submit(), "handleRequest")
  channel.history = async (...args) => { visible.length = 0; return history(...args) }
  await s.submit()
  assert.equal(s.read().text, text)
  assert.equal(s.confirmations.length, 0)
  visible[0] = { ...row, phase: "status_success" }
  channel.history = history
  channel.schedules.runs = async () => [{ ...notice, session: "other" }]
  assert.equal(await s.submit(), "missingRun")
  assert.ok(calls.every(c => c[0] !== "_monkeyai/session/queue"))
  channel.schedules.runs = async () => [notice]
  await s.submit()
  assert.equal(s.confirmations.length, 1)
})

test("再次追问结果未知只能核对原编号，确认时不收走后来到达的同轮通知", async t => {
  const s = continuation(t)
  const methods = []
  s.channel.request = async (method, args) => {
    methods.push(method)
    if (method === "_monkeyai/session/queue") throw new Error("中断")
    return record(args.operationId)
  }
  s.replies.edit(s.key, text)
  await s.submit()
  const id = s.read().id
  assert.equal(s.read().pending, true)
  assert.equal(s.replies.initialDestination(s.channel, s.row), undefined)
  assert.deepEqual(s.confirmations, [])
  const later = scheduleNoticeFeed(s.connection.signal)
  s.channel.schedules.results = later.results
  later.receive({ ...notice, status: "failed" })
  const before = later.results.snapshot()
  assert.equal(before[0].notice.id, run)
  await s.submit()
  await s.replies.check(s.channel, s.key, "chat", id)
  assert.deepEqual(methods, ["_monkeyai/session/queue", "_monkeyai/operations/get"])
  assert.deepEqual(s.confirmations, [{ owner: s.row, session: "chat", target: ref, operation: id }])
  assert.equal(later.results.snapshot(), before)
})

test("旧版已确认消息不再占用输入框或显示提交记录，保留当前草稿", t => {
  storage(t)
  const key = draftKey("user", "device", "chat", "")
  localStorage.setItem(key, JSON.stringify({ text: "下一条", pending: text,
    pendingOperation: crypto.randomUUID(), receiptState: "completed" }))
  const drafts = composerDrafts()
  assert.deepEqual(drafts.records("user", "device"), [])
  assert.equal(drafts.read(key).pending, undefined)
  assert.equal(drafts.read(key).text, "下一条")
})

for (const quick of [false, true]) test((quick ? "快捷" : "聊天") + "追问只在同实例核对原操作，缺失标识、旧连接和身份变化都不能触发查证", async t => {
  storage(t)
  const { drafts, channel, row, key: result } = setup()
  const key = quick ? result : draftKey("user", "device", "chat", ""), id = crypto.randomUUID()
  drafts.begin(key, text, [], [], id, ref, "server")
  drafts.settle(key, false)
  const restored = composerDrafts(), entry = restored.read(key)
  assert.equal(entry.pendingServer, "server")
  const confirmed = [], calls = []
  const replies = resultReplies(restored, "user", "device", () => {}, (...args) => confirmed.push(args))
  const remembered = []
  channel.followUpInputs = { remember: (...args) => remembered.push(args) }
  const check = () => replies.check(channel, key, "chat", id)
  channel.request = async (method, params) => { calls.push([method, params]); return record(id) }
  const original = channel.schedules
  for (const [source, issue] of [[undefined, "unsupported"], [{ ...original, scopeReady: false }, "loading"],
    ...[[1, "other"], [2, "other"], [2, ""], [3, "other"]].map(([index, value]) =>
      [{ ...original, scope: original.scope.with(index, value) }, "receiptOtherDevice"])]) {
    channel.schedules = source
    assert.equal(submissionIssue(channel, "user", "device", entry, quick), issue)
    await assert.rejects(check())
    if (quick && source) {
      const draft = replies.read(channel, row)
      assert.equal(draft.blocked, issue)
      assert.equal(draft.text, "")
      assert.equal(draft.id, undefined)
      await replies.submit(channel, row, text, new AbortController().signal, () => true, () => false)
    }
  }
  assert.deepEqual(calls, [])
  assert.equal(restored.read(key).pendingOperation, id)
  channel.schedules = original
  assert.equal(submissionIssue(channel, "user", "device", entry, quick), undefined)
  await Promise.all([check(), check()])
  assert.deepEqual(calls, [["_monkeyai/operations/get", { operationId: id }]])
  assert.equal(confirmed.length, quick ? 1 : 0)
  assert.equal(restored.read(key).receiptState, undefined)
  assert.equal(restored.read(key).pending, undefined)
  assert.equal(restored.read(key).pendingOperation, undefined)
  assert.deepEqual(remembered, [["chat", id]])
  assert.equal(original.results.snapshot().includes(row), !quick)
})

test("主聊天的未找到错误没有设备标识：切换实例、断线或操作被替换后不能解锁恢复", async t => {
  storage(t)
  const { drafts, replies, channel, connection } = setup()
  const key = draftKey("user", "device", "chat", ""), id = crypto.randomUUID()
  drafts.begin(key, text, [], [], id, ref, "server")
  drafts.settle(key, false)
  const check = () => replies.check(channel, key, "chat", id)
  channel.request = async () => ({ ...record(id, "failed"), target: { ...target, serverId: "other" } })
  await assert.rejects(check())
  for (const change of [() => { channel.schedules.scope[2] = "" }, () => drafts.update(key, { pendingOperation: "later" }), () => connection.abort()]) {
    channel.request = async () => { change(); throw Object.assign(new Error("未找到"), { code: -32002 }) }
    await assert.rejects(check())
    assert.equal(drafts.read(key).receiptState, "outcome_unknown")
    assert.equal(drafts.read(key).pending, text)
    channel.schedules.scope[2] = "server"
    drafts.update(key, { pendingOperation: id })
  }
})

const chatKey = draftKey("user", "device", "chat", "")
const quote = { sessionId: "chat", messageId: "m", role: "user", at: 1, text: "来源" }
function missing() { throw Object.assign(new Error("未找到"), { code: -32002 }) }

function observeChat(t, s, response) {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const page = Object.assign(new EventTarget(), { hidden: false })
  const id = crypto.randomUUID(), calls = []
  s.drafts.begin(chatKey, text, [quote], [], id)
  s.drafts.settle(chatKey, false)
  s.channel.request = async (method, params) => {
    calls.push([method, params])
    return response(id, calls.length)
  }
  const records = () => s.drafts.records("user", "device")
  const stop = s.replies.watchReceipts(s.channel, records(), page)
  t.after(stop)
  t.after(() => assert.deepEqual(calls, calls.map(() => ["_monkeyai/operations/get", { operationId: id }])))
  const advance = async ms => { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)) }
  function hide(hidden) {
    page.hidden = hidden
    page.dispatchEvent(new Event("visibilitychange"))
  }
  return { id, calls, records, advance, hide, stop }
}

test("同连接按原操作号复查已受理、执行中、超时和未知结果，确认后释放发送锁且保留新输入", async t => {
  storage(t)
  const s = setup(), { drafts } = s
  const { advance, calls } = observeChat(t, s, (id, attempt) => {
    if (attempt === 3) throw new Error("超时")
    return record(id, ["accepted", "running", "", "outcome_unknown", "completed"][attempt - 1])
  })
  drafts.update(chatKey, { text: "下一条" })
  await advance(0)
  for (const [i, delay] of [2000, 4000, 8000, 16000].entries()) {
    await advance(delay - 1)
    assert.equal(calls.length, i + 1)
    assert.equal(drafts.read(chatKey).pending, text)
    await advance(1)
  }
  assert.equal(drafts.read(chatKey).pending, undefined)
  assert.equal(drafts.read(chatKey).text, "下一条")
  await advance(60000)
  assert.equal(calls.length, 5)
})

for (const state of ["failed", "not_found"]) test("新输入清空后原消息才进入恢复列表：" + state, async t => {
  storage(t)
  const s = setup(), { drafts } = s
  const { id, advance, calls, records } = observeChat(t, s, (id, attempt) => {
    if (attempt === 1) throw new Error("回执中断")
    return state === "failed" ? record(id, state) : missing()
  })
  drafts.update(chatKey, { text: "新草稿" })
  await advance(0); await advance(2000)
  assert.equal(drafts.read(chatKey).text, "新草稿")
  assert.equal(drafts.read(chatKey).receiptState, state)
  const restoreIds = () => records().filter(row => receiptAction(row) === "restore").map(row => row.entry.pendingOperation)
  for (const change of [{}, { text: "", quotes: [quote] }, { quotes: [], files: [{ name: "a", size: 1 }] }, { files: [], goalArmed: true }]) {
    drafts.update(chatKey, change)
    assert.deepEqual(restoreIds(), [])
  }
  drafts.update(chatKey, { goalArmed: false })
  assert.deepEqual(restoreIds(), [id])
  assert.equal(drafts.restore(chatKey, id), undefined)
  assert.equal(drafts.read(chatKey).text, text)
  assert.deepEqual(drafts.read(chatKey).quotes, [quote])
  assert.equal(drafts.read(chatKey).pending, undefined)
  await advance(60000)
  assert.equal(calls.length, 2)
})

test("同连接核对不并发，页面隐藏暂停，回前台立即核对，断线后取消定时器", async t => {
  storage(t)
  const s = setup(), first = Promise.withResolvers()
  const { id, advance, calls, hide } = observeChat(t, s, (id, n) => n === 1 ? first.promise : record(id, "running"))
  hide(true); hide(false); await advance(60000)
  assert.equal(calls.length, 1)
  first.resolve(record(id, "accepted")); await advance(0)
  hide(true); await advance(60000)
  assert.equal(calls.length, 1)
  hide(false); await advance(0)
  assert.equal(calls.length, 2)
  s.connection.abort(); hide(true); hide(false); await advance(60000)
  assert.equal(calls.length, 2)
  assert.equal(s.drafts.read(chatKey).pendingOperation, id)
})

test("设备不支持回执查询时停止轮询，不将请求被拒当成投递失败", async t => {
  storage(t)
  const s = setup()
  const { advance, calls, id } = observeChat(t, s, () => {
    throw Object.assign(new Error("不支持此方法"), { rejected: true, code: -32601 })
  })
  await advance(0); await advance(60000)
  assert.equal(calls.length, 1)
  assert.equal(s.drafts.read(chatKey).pendingOperation, id)
  assert.equal(s.drafts.read(chatKey).receiptState, "outcome_unknown")
})

for (const reason of ["离开页面", "操作被替换", "删除聊天"]) test(reason + "后不再查询旧操作", async t => {
  storage(t)
  const s = setup()
  const { calls, advance, stop } = observeChat(t, s, id => record(id, "accepted"))
  await advance(0)
  if (reason === "离开页面") stop()
  if (reason === "操作被替换") s.drafts.begin(chatKey, "后来的消息", [], [], crypto.randomUUID())
  if (reason === "删除聊天") s.channel.interactions.deleted = () => true
  await advance(60000)
  assert.equal(calls.length, 1)
})

function recoveredFollowUp({ drafts, channel }, { files, uploads, zone, state = "not_found" } = {}) {
  const id = crypto.randomUUID()
  channel.schedules.options.fixedTimeZone = zone !== undefined
  drafts.begin(chatKey, text, [quote], files, id, ref, "server", uploads, zone)
  drafts.update(chatKey, { receiptState: state })
  assert.equal(drafts.restore(chatKey, id, "server"), undefined)
  return id
}

test("恢复未找到的原追问只回填；主动重试先只读核对，上传引用、操作号、时区和引用逐项不变", async t => {
  const values = storage(t), s = setup(), { drafts, channel, replies, calls } = s
  const uploads = [{ name: "记录.txt", uploadId: crypto.randomUUID() }]
  const files = [{ id: "local", name: "记录.txt", size: 1, file: new File(["a"], "记录.txt") }]
  const zone = "Asia/Shanghai"
  const id = recoveredFollowUp(s, { files, uploads, zone })
  assert.deepEqual(calls, [])
  assert.equal(values.get(chatKey).includes(uploads[0].uploadId), false)
  const draft = drafts.read(chatKey)
  assert.equal(draft.files[0].file, files[0].file)
  assert.deepEqual(draft.retry, { id, session: "chat", server: "server", ref, creatorTimeZone: zone })
  channel.fileGrant = true; channel.uploads = {}; channel.quoteLimit = 1
  const request = channel.request
  channel.request = async (method, params) => {
    if (method !== "_monkeyai/operations/get") return request(method, params)
    calls.push([method, params]); missing()
  }
  await sendMessage(channel, "chat", text.trim(), [quote], uploads, id, [], ref, zone)
  const retry = await replies.prepareRetry(channel, "chat", ref, draft.retry, () => true)
  assert.deepEqual(calls.slice(1), [["_monkeyai/operations/get", { operationId: id }]])
  await sendMessage(channel, "chat", draft.text.trim(), draft.quotes, retry.uploads, retry.id, [], ref, retry.creatorTimeZone)
  assert.deepEqual(calls[2], calls[0])
  assert.equal(calls[2][1]._meta.creatorTimeZone, zone)
  assert.equal(calls[2][1].attachments[0].uploadId, uploads[0].uploadId)
})

test("画布追问保留运行编号和原选区，刷新后不得缺少画布引用重放", async t => {
  const values = storage(t), { drafts, channel, replies, calls } = setup()
  const node = { id: "node", nodeType: "text", title: "画布标题" }
  const canvas = { canvasNodes: [node], picks: [{ ...node, empty: false }], attachments: [] }
  const id = crypto.randomUUID()
  channel.design = { supports: name => name === "canvas_select" }
  await sendMessage(channel, "chat", text, [], [], id, [], ref, undefined, canvas.canvasNodes)
  assert.deepEqual(calls[0][1].canvasNodes, canvas.canvasNodes)
  assert.deepEqual(calls[0][1].scheduleRun, ref)
  drafts.begin(chatKey, text, [], [], id, ref, "server", [], undefined, canvas)
  drafts.update(chatKey, { receiptState: "not_found" })
  assert.equal(drafts.restore(chatKey, id, "server"), undefined)
  channel.request = async () => missing()
  const retry = drafts.read(chatKey).retry
  assert.deepEqual((await replies.prepareRetry(channel, "chat", ref, retry, () => true)).canvas, canvas)
  assert.equal(values.get(chatKey).includes("画布标题"), false)
  const restored = resultReplies(composerDrafts(), "user", "device", () => {}, () => assert.fail())
  assert.equal(await restored.prepareRetry(channel, "chat", ref, retry, () => true), "checkReplyFailed")
})

test("原追问刷新后保留重试号和空时区；附件只有占位不可直接重传，重选后解除编号", async t => {
  storage(t)
  const s = setup(), { channel } = s
  channel.request = async () => missing()
  for (const attached of [false, true]) {
    const files = attached ? [{ id: "local", name: "a", size: 1, file: new File(["a"], "a") }] : []
    const id = recoveredFollowUp(s, { files, zone: "", uploads: attached ? [{ name: "a", uploadId: "old" }] : [] })
    const drafts = composerDrafts(), draft = drafts.read(chatKey)
    const replies = resultReplies(drafts, "user", "device", () => {}, () => assert.fail())
    assert.equal(draft.uploads, undefined)
    assert.equal(draft.retry.id, id)
    assert.equal(draft.retry.creatorTimeZone, "")
    const retry = await replies.prepareRetry(channel, "chat", ref, draft.retry, () => true)
    if (!attached) assert.deepEqual(retry, { id, uploads: [], creatorTimeZone: "" })
    else {
      assert.equal(draft.files[0].file, undefined)
      assert.equal(retry, "checkReplyFailed")
      drafts.update(chatKey, { files })
      assert.equal(drafts.read(chatKey).retry, undefined)
    }
  }
})

test("草稿被占用、状态未知或实例不符均不恢复；明确失败恢复原文但不用旧操作号", t => {
  storage(t)
  const { drafts } = setup(), id = crypto.randomUUID()
  drafts.begin(chatKey, text, [quote], [], id, ref, "server")
  for (const receiptState of ["outcome_unknown", "pending", "accepted", "running", "completed"]) {
    drafts.update(chatKey, { receiptState })
    assert.equal(drafts.restore(chatKey, id, "server"), "checkReplyFailed")
  }
  drafts.update(chatKey, { receiptState: "not_found" })
  assert.equal(drafts.restore(chatKey, id, "other"), "checkReplyFailed")
  assert.equal(drafts.restore(chatKey, "wrong", "server"), "checkReplyFailed")
  drafts.update(chatKey, { text: "另一条" })
  assert.equal(drafts.restore(chatKey, id, "server"), "draftOccupied")
  drafts.update(chatKey, { text: "", receiptState: "failed" })
  assert.equal(drafts.restore(chatKey, id, "server"), undefined)
  assert.equal(drafts.read(chatKey).retry, undefined)
  assert.equal(drafts.read(chatKey).text, text)
  assert.deepEqual(drafts.read(chatKey).quotes, [quote])
})

test("修改正文、引用、附件或改为目标后再改回也不复用；核对时改稿不收走新内容", async t => {
  storage(t)
  for (const change of [{ text: "后来" }, { quotes: [] }, { files: [] }, { goalArmed: true }]) {
    const s = setup(), { drafts, channel, replies } = s
    recoveredFollowUp(s)
    const draft = drafts.read(chatKey)
    channel.request = async () => { drafts.update(chatKey, change); return record(draft.retry.id) }
    assert.equal(await replies.prepareRetry(channel, "chat", ref, draft.retry, () => true), undefined)
    assert.equal(drafts.read(chatKey).text, change.text ?? text)
    drafts.update(chatKey, { text, quotes: draft.quotes, files: draft.files, goalArmed: false })
    assert.equal(drafts.read(chatKey).retry, undefined)
    assert.equal(composerDrafts().read(chatKey).retry, undefined)
  }
})

test("恢复后迟到的回执只核对：已确认清稿，明确失败保留可编辑原稿，其余回待确认", async t => {
  storage(t)
  for (const state of ["completed", "failed", "accepted", "running", "outcome_unknown"]) {
    const s = setup(), { drafts, channel, replies } = s
    const id = recoveredFollowUp(s, { zone: "Asia/Tokyo" })
    const remembered = []
    channel.followUpInputs = { remember: (...args) => remembered.push(args) }
    const calls = []
    channel.request = async (method, params) => { calls.push([method, params]); return record(id, state) }
    const result = await replies.prepareRetry(channel, "chat", ref, drafts.read(chatKey).retry, () => true)
    assert.deepEqual(remembered, state === "completed" ? [["chat", id]] : [])
    assert.deepEqual(calls, [["_monkeyai/operations/get", { operationId: id }]])
    const draft = composerDrafts().read(chatKey)
    assert.equal(draft.retry, undefined)
    assert.equal(draft.text, state === "failed" ? text : "")
    if (state === "completed" || state === "failed") {
      assert.equal(result, state === "completed" ? "receiptDone" : "receiptFailed")
      assert.equal(draft.pending, undefined)
    } else {
      assert.equal(result, state === "outcome_unknown" ? "pendingReceipt" : "receiptAccepted")
      assert.equal(draft.pending, text)
      assert.equal(draft.receiptState, state)
      assert.equal(draft.pendingOperation, id)
      assert.deepEqual(draft.pendingScheduleRun, ref)
      assert.equal(draft.pendingCreatorTimeZone, "Asia/Tokyo")
    }
  }
})

test("重试前后绑定原实例、会话和轮次；权限、连接、目标或时区能力变化均不重投", async t => {
  storage(t)
  const s = setup(), { drafts, channel, replies, calls, connection } = s
  recoveredFollowUp(s)
  const { retry } = drafts.read(chatKey)
  let current = true
  const prepare = (session = "chat", target = ref) => replies.prepareRetry(channel, session, target, retry, () => current)
  assert.equal(await prepare("other"), undefined)
  for (const target of [{ ...ref, run: crypto.randomUUID() }, { ...ref, plan: crypto.randomUUID() }])
    assert.equal(await prepare("chat", target), undefined)
  channel.schedules.scopeReady = false
  assert.equal(await prepare(), undefined)
  channel.schedules.scopeReady = true
  channel.schedules.scope[2] = "other"
  assert.equal(await prepare(), undefined)
  assert.deepEqual(calls, [])
  channel.schedules.scope[2] = "server"
  channel.request = async () => missing()
  channel.schedules.options.fixedTimeZone = true
  assert.equal(await prepare(), "checkReplyFailed")
  channel.schedules.options.fixedTimeZone = false
  channel.request = async () => { throw new Error("网络异常") }
  assert.equal(await prepare(), "checkReplyFailed")
  for (const change of [() => { current = false }, () => { channel.canWrite = false },
    () => { channel.schedules.scope[2] = "other" }, () => connection.abort()]) {
    channel.request = async () => { change(); missing() }
    assert.equal(await prepare(), undefined)
    assert.equal(drafts.read(chatKey).retry.id, retry.id)
    current = true; channel.canWrite = true; channel.schedules.scope[2] = "server"
  }
})

test("损坏的追问恢复记录不能隐式降级普通消息，持久化失败不释放原操作", t => {
  const values = storage(t), s = setup(), id = crypto.randomUUID()
  s.drafts.begin(chatKey, text, [quote], [], id, ref, "server")
  s.drafts.update(chatKey, { receiptState: "not_found" })
  const pending = JSON.parse(values.get(chatKey))
  const save = localStorage.setItem
  localStorage.setItem = () => { throw new Error("存储不可用") }
  assert.equal(s.drafts.restore(chatKey, id, "server"), "saveReplyFailed")
  assert.equal(s.drafts.read(chatKey).pendingOperation, id)
  localStorage.setItem = save
  assert.equal(s.drafts.restore(chatKey, id, "server"), undefined)
  const retry = JSON.parse(values.get(chatKey))
  for (const bad of [{ ...pending, pendingScheduleRun: { plan } }, { ...pending, pendingScheduleRun: undefined },
    { ...pending, pendingQuotes: [{ ...quote, sessionId: "other" }] }, { ...retry, files: [{}] }, { ...retry, goalArmed: true },
    ...[{ session: "other" }, { server: null }, { ref: { run } }, { id: "bad" }, { creatorTimeZone: "Bad/Zone" }]
      .map(patch => ({ ...retry, retry: { ...retry.retry, ...patch } }))]) {
    values.set(chatKey, JSON.stringify(bad))
    const drafts = composerDrafts(), entry = drafts.read(chatKey)
    assert.equal(entry.invalidRecovery, true)
    assert.equal(entry.text, "")
    assert.equal(entry.pendingOperation, undefined)
    assert.equal(drafts.restore(chatKey, id, "server"), "checkReplyFailed")
    assert.throws(() => drafts.begin(chatKey, "其他", [], [], crypto.randomUUID()))
    assert.equal(values.get(chatKey), JSON.stringify(bad))
  }
})

test("无标识旧端同实例可查追问；普通消息仍可在没有定时任务能力的连接核对", async t => {
  storage(t)
  const { drafts, replies, channel } = setup()
  const key = draftKey("user", "device", "chat", "")
  channel.schedules.scope[2] = ""
  channel.schedules.scopeReady = true
  for (const scheduled of [true, false]) {
    const id = crypto.randomUUID()
    if (scheduled) drafts.begin(key, text, [], [], id, ref, "")
    else { channel.schedules = undefined; drafts.begin(key, text, [], [], id) }
    if (scheduled) {
      channel.request = async () => record(id)
      await assert.rejects(replies.check(channel, key, "chat", id))
    }
    channel.request = async () => ({ ...record(id), target: { machineId: "device", userId: "user" } })
    assert.equal(await replies.check(channel, key, "chat", id), "completed")
    drafts.settle(key, true)
    assert.equal(drafts.read(key).pendingServer, undefined)
  }
})

test("失败追问和已创建聊天不向另一实例展示、恢复或投递，回到原设备才可恢复", async t => {
  storage(t)
  const { drafts, replies, channel, row, key } = setup()
  const created = resultDraftKey("user", "device", "")
  drafts.begin(created, "未发首条", [], [], "new", undefined, "server")
  drafts.update(created, { quickSession: "private", receiptState: "completed" })
  drafts.begin(key, text, [], [], "failed", ref, "server")
  drafts.update(key, { receiptState: "failed" })
  channel.schedules.scope[2] = "other"
  assert.equal(replies.createdSession(channel), undefined)
  for (const destination of ["", "private", undefined]) {
    const current = replies.read(channel, row, destination)
    assert.equal(current.blocked, "receiptOtherDevice")
    assert.equal(current.text, "")
    if (destination === "") assert.equal(current.session, "")
  }
  for (const change of [() => {}, () => { channel.schedules.scope[2] = "server"; channel.canWrite = false },
    () => { channel.canWrite = true; channel.quickChatAdd = false; channel.schedules.options.runFollowUp = false }]) {
    change()
    assert.equal(replies.restore(channel, "private", undefined, "new"), "checkReplyFailed")
    assert.equal(replies.restore(channel, "chat", ref, "failed"), "checkReplyFailed")
    assert.equal(drafts.records("user", "device").length, 2)
  }
  channel.quickChatAdd = true
  channel.schedules.options.runFollowUp = true
  assert.equal(replies.createdSession(channel), "private")
  assert.equal(replies.restore(channel, "private", undefined, "new"), undefined)
  assert.equal(replies.restore(channel, "chat", ref, "failed"), undefined)
  assert.equal(drafts.read(draftKey("user", "device", "private", "")).text, "未发首条")
  assert.equal(drafts.read(draftKey("user", "device", "chat", "")).text, text)
})

test("快捷建聊在任何写入之前确认实例，未通过或确认期间离开都保留输入", async t => {
  storage(t)
  const s = setup(), { key, submit } = destination(s, "")
  s.channel.quickChatCreation = true
  s.channel.schedules.scopeReady = false
  s.channel.schedules.scope[2] = ""
  let current = true
  s.channel.schedules.ensureScope = async () => { throw new Error("断线") }
  assert.equal(await submit(), "checkReplyFailed")
  s.channel.schedules.ensureScope = async () => { current = false }
  await submit(() => current)
  assert.equal(s.drafts.read(key).pending, undefined)
  assert.deepEqual(s.calls, [])
  s.channel.schedules.ensureScope = async () => { s.channel.schedules.scope[2] = "server"; s.channel.schedules.scopeReady = true }
  let before
  s.channel.request = async () => { before = composerDrafts().read(key); throw new Error("超时") }
  await submit()
  assert.equal(before.pendingServer, "server")
  assert.equal(before.pending, "改选后的消息")
})

test("快捷追问、处理请求和回执恢复在十种语言都有操作名称与反馈", () => {
  assert.equal(Object.keys(labels).length, 10)
  for (const [lang, t] of Object.entries(labels)) {
    assert.ok(t.replyChat.includes("{{name}}"))
    for (const key of ["replyDestination", "replyNewChat", "replyCreated", "chatReadFailed", "messageQueued", "replyCreatePending",
      "replyAction", "replyAgain", "sendReply", "closeReply", "handleRequest", "reviewChat", "saveReplyFailed", "checkReplyFailed",
      "replyQueued", "chatMessage", "restoreDraft", "draftOccupied", "pendingReceipt", "receiptMissing", "receiptFailed", "receiptAccepted", "receiptDone",
      "receiptOtherDevice", "forgetReceipt"])
      assert.ok(t[key]?.trim(), lang + ": " + key)
    assert.ok(t.submissionRecords.includes("{{count}}"))
  }
})
