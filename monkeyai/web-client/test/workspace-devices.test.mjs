import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { connectWorkspaceDevice } from "../src/lib/device-connection.ts"
import { readHistory, readJoinedHistory, readSteps, traceToolState, revisionReader, transcriptFeed,
  dispatchHistoryNotice, needsStateDetails, mergeLatest, appendTranscriptChunk } from "../src/lib/device-workspace.ts"
import { isSafeClientLaunchURL } from "../src/lib/client-callback.ts"
import {
  beginDeviceAuthorization,
  clearDeviceGrant,
  completeDeviceAuthorization,
  restoreDeviceGrant,
  saveDeviceGrant,
  usableDeviceGrant,
} from "../src/lib/workspace-oauth.ts"
import { endpointAvailability, lastDeviceDirectory, listWorkspaceDevices, rememberDeviceDirectory } from "../src/lib/workspace-devices.ts"

const origin = "http://localhost:5173"
function browser(t) {
  const values = new Map()
  for (const [name, value] of Object.entries({
    location: { origin },
    window: { location: { origin } },
    localStorage: {
      data: new Map(),
      setItem(k, v) { this.data.set(k, v) },
      removeItem(k) { this.data.delete(k) },
      getItem(k) { return this.data.get(k) ?? null },
    },
    sessionStorage: {
      setItem: (k, v) => values.set(k, v),
      removeItem: (k) => values.delete(k),
      getItem: (k) => values.get(k) ?? null,
    },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else delete globalThis[name]
    })
  }
  return values
}

test("普通 HTTP 缺少 crypto.subtle 时仍生成有效的 PKCE S256 挑战", async (t) => {
  const values = browser(t)
  location.origin = "http://192.0.2.1:5173"
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto")
  const getRandomValues = crypto.getRandomValues.bind(crypto)
  Object.defineProperty(globalThis, "crypto", { configurable: true, value: { getRandomValues } })
  t.after(() => Object.defineProperty(globalThis, "crypto", original))
  const url = new URL(await beginDeviceAuthorization("test-user"), location.origin)
  const { verifier } = JSON.parse([...values.values()][0])
  assert.equal(url.pathname, "/oauth/authorize")
  assert.equal(url.searchParams.get("code_challenge_method"), "S256")
  assert.equal(url.searchParams.get("code_challenge"), createHash("sha256").update(verifier).digest("base64url"))
})

test("普通授权对象不能注入刷新凭据，换号时清理授权", (t) => {
  const values = browser(t)
  const grant = { token: "short-lived", expiresAt: Date.now() + 60_000 }
  saveDeviceGrant("alice", { ...grant, refresh_token: "must-not-persist" })
  assert.deepEqual(JSON.parse([...values.values()][0]), {
    user: "alice",
    ...grant,
  })
  assert.deepEqual(restoreDeviceGrant("alice"), grant)
  assert.equal(restoreDeviceGrant("bob"), null)
  assert.equal(restoreDeviceGrant("alice"), null)
  saveDeviceGrant("alice", grant)
  clearDeviceGrant()
  assert.equal(restoreDeviceGrant("alice"), null)
})

test("过期、损坏或退出会话的设备授权不会恢复", (t) => {
  const values = browser(t)
  saveDeviceGrant("alice", { token: "expired", expiresAt: Date.now() })
  const [key] = values.keys()
  assert.equal(restoreDeviceGrant("alice"), null)
  assert.equal(values.has(key), false)
  values.set(key, "not-json")
  assert.equal(restoreDeviceGrant("alice"), null)
  assert.equal(values.has(key), false)
  saveDeviceGrant("alice", { token: "valid", expiresAt: Date.now() + 60_000 })
  assert.equal(restoreDeviceGrant(null), null)
  assert.equal(values.has(key), false)
})

test("同一标签休眠超过访问期限：并发恢复只轮换一次，登出后不恢复迟到的令牌", async t => {
  const storage = browser(t)
  let now = Date.now(), rotations = 0, resume, entered
  t.mock.method(Date, "now", () => now)
  const response = n => Response.json({ token_type: "Bearer", access_token: "access-" + n, refresh_token: "rotation-" + n, expires_in: 3600, scope: n ? "device:connect session:read" : "device:connect session:read session:control" })
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "/api/v1/me") return Response.json({ id: "alice" })
    if (url === "/api/auth/v1/session") return Response.json({ authenticated: true, user: { id: "alice" } })
    assert.equal(url, "/oauth/token")
    if (init.body.get("grant_type") === "authorization_code") return response(0)
    assert.equal(init.body.get("refresh_token"), "rotation-" + rotations)
    rotations++
    if (rotations === 2) { entered(); await new Promise(resolve => { resume = resolve }) }
    return response(rotations)
  })
  const url = new URL(await beginDeviceAuthorization("alice"), origin)
  const first = await completeDeviceAuthorization("alice", new URLSearchParams({ state: url.searchParams.get("state"), code: "fixture" }))
  saveDeviceGrant("alice", first)
  const cloned = new Map(storage)
  assert.ok(!JSON.stringify([...localStorage.data]).includes("rotation-"))
  const reloaded = await import("../src/lib/workspace-oauth.ts?reload")
  assert.equal(reloaded.restoreDeviceGrant("alice").refresh, undefined)
  now += 2 * 3600_000
  assert.equal(reloaded.restoreDeviceGrant("alice"), null)
  const [a, b] = await Promise.all([reloaded.usableDeviceGrant("alice"), reloaded.usableDeviceGrant("alice")])
  assert.equal(rotations, 1)
  assert.equal(a.token, "access-1"); assert.deepEqual(a, b)
  assert.equal(a.canReadSessions, true); assert.equal(a.canControlSessions, undefined)
  assert.ok(![...storage.values()].some(value => value.includes("rotation-0")))
  assert.ok([...storage.values()].some(value => value.includes("rotation-1")))
  if (navigator.locks) {
    const active = new Map(storage)
    storage.clear(); cloned.forEach((v, k) => storage.set(k, v))
    const duplicate = await import("../src/lib/workspace-oauth.ts?duplicate")
    assert.equal(await duplicate.usableDeviceGrant("alice"), null)
    assert.equal(rotations, 1)
    storage.clear(); active.forEach((v, k) => storage.set(k, v))
  }
  now += 2 * 3600_000
  const requested = new Promise(resolve => { entered = resolve })
  const inFlight = reloaded.usableDeviceGrant("alice")
  await requested
  assert.ok(![...storage.values()].some(value => value.includes("rotation-")))
  reloaded.clearDeviceGrant(); resume()
  assert.equal(await inFlight, null)
  assert.equal(await usableDeviceGrant("alice"), null)
})

test("核验临时失败可恢复，轮换响应丢失后刷新页面也不重发", async t => {
  const storage = browser(t)
  const grant = { token: "fixture", expiresAt: Date.now() + 30_000 }
  saveDeviceGrant("alice", grant)
  const [key] = storage.keys()
  storage.set(key, JSON.stringify({ user: "alice", ...grant, refresh: "one-use" }))
  let checks = 0, posts = 0
  t.mock.method(globalThis, "fetch", async url => {
    if (url === "/api/auth/v1/session") return ++checks === 1 ? new Response(null, {status: 503})
      : Response.json({ authenticated: true, user: { id: "alice" } })
    posts++
    throw new TypeError("offline")
  })
  await assert.rejects(usableDeviceGrant("alice"), /确认登录/)
  await assert.rejects(usableDeviceGrant("alice"), /offline/)
  const page = await import("../src/lib/workspace-oauth.ts?lost")
  assert.deepEqual(await page.usableDeviceGrant("alice"), grant)
  assert.equal(posts, 1)
})

async function connectedDevice(t, responses, lifetime = 900) {
  browser(t)
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 })
  const machine = "12345678-1234-1234-1234-123456789012"
  const grant = { token: "access", canReadSessions: true, expiresAt: Date.now() + 3600000 }
  saveDeviceGrant("alice", grant)
  const requests = [], states = [], sockets = []
  const original = Object.getOwnPropertyDescriptor(globalThis, "WebSocket")
  class Socket {
    static OPEN = 1; static CLOSING = 2
    protocol = "monkeyai.v1"; readyState = 1
    constructor() { sockets.push(this); queueMicrotask(() => this.onopen()) }
    close() { this.readyState = 3 }
    send(data) {
      const { id } = JSON.parse(data)
      this.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id, result: { protocolVersion: 1 } }) })
    }
  }
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: Socket })
  t.after(() => Object.defineProperty(globalThis, "WebSocket", original))
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body)
    requests.push(body.connection_id)
    const status = responses.shift() ?? 200
    if (!status) throw new TypeError("offline")
    if (status !== 200) return new Response(null, {status})
    return Response.json({ machine_id: machine, connection_id: machine, ticket: "fixture", scopes: body.scopes,
      protocol: { acp: 1, runtime_api: 1 }, http_base: origin + "/api/v1/endpoints/" + machine + "/proxy/", expires_in: lifetime })
  })
  let channel
  const stop = connectWorkspaceDevice("alice", machine, grant, (state, ch) => {
    states.push(state)
    if (ch) channel = ch
  })
  t.after(stop)
  async function advance(ms) { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)) }
  await advance(0)
  assert.equal(states.at(-1).phase, "connected")
  return { advance, sockets, states, requests, stop, machine, channel }
}

async function sessionReader(t, respond) {
  const { channel, machine, stop } = await connectedDevice(t, [200])
  const calls = []
  fetch.mock.mockImplementation(async (url, init) => {
    assert.equal(url, "/api/v1/endpoints/" + machine + "/proxy/read/session")
    const body = JSON.parse(init.body)
    calls.push(body)
    const result = await respond(body.params, init.signal)
    return Response.json({ target: { userId: "alice", machineId: machine }, result })
  })
  return { channel, calls, stop }
}

test("超限补读遇连续通知最多合并 5 秒，空闲 1 秒就补，结束通知不等冷却", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 })
  const applied = []
  let seq = 0
  const reader = revisionReader(async () => ({ eventSeq: seq }), page => applied.push(page.eventSeq), assert.fail)
  const tick = async ms => { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)) }
  for (let i = 0; i < 10; i++) { reader.schedule(++seq, true); await tick(500) }
  assert.deepEqual(applied, [10])
  reader.schedule(++seq, true); await tick(1000)
  assert.deepEqual(applied, [10, 11])
  reader.schedule(++seq, true); reader.schedule(++seq); await tick(300)
  assert.deepEqual(applied, [10, 11, 13])
  reader.stop()
})

test("最后一条通知补读失败后自动追赶，旧快照不能满足修订下限", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 })
  const applied = [], errors = []
  let count = 0
  const reader = revisionReader(async () => {
    if (++count === 1) throw new TypeError("网络中断")
    return { eventSeq: count === 2 ? 19 : 20 }
  }, page => applied.push(page.eventSeq), e => errors.push(e))
  const tick = async ms => { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)) }
  reader.schedule(20); await tick(300); await tick(999)
  assert.equal(count, 1)
  await tick(1); await tick(1999)
  assert.equal(count, 2); assert.deepEqual(applied, [])
  await tick(1); await tick(30000)
  assert.deepEqual(applied, [20]); assert.deepEqual(errors, [])
  assert.equal(count, 3)
  reader.stop()
})

test("补读退避可取消、被新快照覆盖或耗尽；明确拒绝不叠加重试", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 })
  const tick = async ms => { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)) }
  for (const mode of ["stop", "cover", "exhaust", "denied"]) {
    let count = 0, errors = 0
    const reader = revisionReader(async () => {
      count++
      throw Object.assign(new Error("读取失败"), { retryable: mode !== "denied" })
    }, assert.fail, () => errors++)
    reader.schedule(20); await tick(300)
    if (mode === "stop") reader.stop()
    if (mode === "cover") reader.cover(20)
    for (const ms of [1000, 2000, 10000]) await tick(ms)
    assert.equal(count, mode === "exhaust" ? 3 : 1, mode)
    assert.equal(errors, ["stop", "cover"].includes(mode) ? 0 : 1, mode)
    reader.stop()
  }
})

test("长短轮次回放：10 次工具调用，首读后按增量渲染，超限缺口合并且结束校准", async t => {
  let seq = 0, tools = [], pending = false
  const { channel, calls } = await sessionReader(t, () => ({ session: { id: "s" }, eventSeq: seq,
    messages: [{ id: "a", role: "assistant", parts: tools.map(toolCallId => ({ type: "tool_call", toolCallId })) }],
    toolCalls: Object.fromEntries(tools.map(id => [id, { status: "completed", deferredDetail: true }])) }))
  const advance = async ms => { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)) }
  for (const large of [false, true]) {
    const feed = transcriptFeed(), signal = new AbortController().signal
    let known, view = { messages: [], older: null }
    tools = []; calls.length = 0
    const reader = revisionReader(() => {
      feed.reading()
      return readJoinedHistory(channel, "s", known, signal, () => assert.fail())
    }, page => {
      known = page.tailIds
      view = feed.snapshot(page.eventSeq).reduce(appendTranscriptChunk, mergeLatest(view, page))
    }, err => { pending = err })
    function emit(method, fields) {
      const p = { sessionId: "s", ...fields }
      if (dispatchHistoryNotice(method, p, "s", feed, c => { view = appendTranscriptChunk(view, c) }, () => {}, false))
        reader.schedule(p.eventSeq, method === "_monkeyai/session/history_changed")
    }
    await reader.run()
    for (let i = 0; i < 10; i++) {
      const id = "t" + i
      const update = status => emit("session/update", { _meta: { messageId: "a", eventSeq: ++seq, updateIndex: 0 },
        update: { sessionUpdate: "tool_call_update", status, toolCallId: id } })
      update("in_progress")
      assert.equal(view.messages[0].parts.at(-1).status, "in_progress")
      tools.push(id)
      if (large) {
        emit("_monkeyai/session/history_changed", { eventSeq: ++seq })
        const state = { eventSeq: ++seq, state: {}, stateDeferred: ["files", "taskSubjects"] }
        assert.equal(needsStateDetails(state), false)
        emit("_monkeyai/session/state", state)
      } else {
        update("completed")
        assert.equal(view.messages[0].parts.at(-1).status, "completed")
      }
      await advance(800)
    }
    emit("_monkeyai/session/state", { eventSeq: ++seq, state: { status: "idle" }, finish: true })
    await advance(300)
    emit("_monkeyai/session/history_changed", { eventSeq: seq })
    await advance(15000)
    assert.equal(pending, false)
    assert.deepEqual(calls.map(c => c.params._meta.reading), large ? ["open", "page", "page"] : ["open", "page"])
    assert.deepEqual(view.messages[0].parts.map(p => [p.id, p.status]), tools.map(id => [id, "completed"]))
    reader.stop()
  }
})

test("断线重连只追到旧页交集，补页期间到达的 ACP 工具进度保留，旧快照不回滚", async t => {
  const feed = transcriptFeed(), signal = new AbortController().signal
  const message = id => ({ id, role: "assistant", parts: [{ type: "text", text: id }] })
  let view = { messages: [message("m1"), message("m2")], older: "before" }
  const { channel, calls } = await sessionReader(t, ({ cursor }) => {
    if (!cursor) return { session: { id: "s", status: "running" }, eventSeq: 43, messages: [message("m5")], olderCursor: "gap" }
    assert.equal(cursor, "gap")
    feed.update({ _meta: { eventSeq: 44, messageId: "m5", updateIndex: 0 },
      update: { sessionUpdate: "tool_call", toolCallId: "t", status: "in_progress" } }, c => { view = appendTranscriptChunk(view, c) })
    return { session: { id: "s", status: "idle" }, eventSeq: 44, messages: [message("m2"), message("m3"), message("m4")], olderCursor: "unused" }
  })
  feed.reading()
  const fresh = await readJoinedHistory(channel, "s", new Set(["m2"]), signal)
  view = feed.snapshot(fresh.eventSeq).reduce(appendTranscriptChunk, mergeLatest(view, fresh))
  assert.deepEqual(calls.map(c => [c.params._meta.reading, c.params.cursor]), [["page", undefined], ["page", "gap"]])
  assert.deepEqual(view.messages.map(m => m.id), ["m1", "m2", "m3", "m4", "m5"])
  assert.equal(view.messages.at(-1).parts.at(-1).status, "in_progress")
  assert.equal(fresh.status, "running")
  assert.equal(view.older, "before")
})

test("状态详情只补任务和计划；在途读取覆盖的新修订不重复请求", async t => {
  let resolve
  const { channel, calls } = await sessionReader(t, () => new Promise(done => { resolve = done }))
  const state = { eventSeq: 10, state: {}, stateDeferred: ["tasks"] }
  assert.equal(needsStateDetails(state), true)
  assert.equal(needsStateDetails({ ...state, taskSummary: { agentsRunning: false, processesRunning: false } }), false)
  assert.equal(needsStateDetails({ ...state, stateDeferred: ["plan"] }), true)
  const applied = []
  const reader = revisionReader(() => channel.stateDetails("s", new AbortController().signal), p => applied.push(p), assert.fail)
  const loading = reader.run()
  reader.schedule(10, true)
  resolve({ sessionId: "s", eventSeq: 11, state: { tasks: [] } })
  await loading
  t.mock.timers.tick(20000)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, "_monkeyai/session/state/get")
  assert.deepEqual(applied[0].state.tasks, [])
  reader.schedule(12, true); reader.stop(); t.mock.timers.tick(20000)
  assert.equal(calls.length, 1)
})

test("首屏一次轻量读取；上翻、展开步骤和工具详情各自按需读取", async t => {
  const session = { id: "s", status: "idle" }
  const answer = { id: "a", role: "assistant", parts: [{ type: "text", text: "结束" }] }
  const { channel, calls } = await sessionReader(t, ({ _meta }) => {
    switch (_meta.reading) {
      case "open": return { session, readingPage: true, olderCursor: "prev", messages: [{ ...answer, deferredSteps: 1 }] }
      case "page": return { session, readingPage: true, messages: [{ id: "q", role: "user", parts: [] }] }
      case "steps": return { session, messages: [{ ...answer, parts: [{ type: "tool_call", toolCallId: "t" }, ...answer.parts] }],
        toolCalls: { t: { name: "Read", status: "completed", deferredDetail: true } } }
      case "detail": return { input: { line: 1 }, output: "完整日志", hasOutput: true }
      default: assert.fail("不应额外请求")
    }
  })
  const signal = new AbortController().signal
  const first = await readJoinedHistory(channel, "s", undefined, signal, () => assert.fail("无预览"))
  assert.equal(first.messages[0].deferredSteps, 1)
  assert.equal(first.messages[0].text, "结束")
  assert.deepEqual(calls, [{ method: "_monkeyai/session/messages", params: { sessionId: "s", limit: 20, _meta: { reading: "open" } } }])
  const older = await readHistory(channel, "s", first.older, signal)
  assert.equal(older.older, null)
  assert.equal(older.messages[0].id, "q")
  assert.deepEqual(calls[1].params, { sessionId: "s", cursor: "prev", direction: "older", limit: 20, _meta: { reading: "page" } })
  const [tool] = await readSteps(channel, "s", "a", signal)
  assert.deepEqual(calls[2].params, { sessionId: "s", limit: 2, messageId: "a", _meta: { reading: "steps" } })
  assert.equal(traceToolState(tool, [], true, false).expandable, true)
  assert.equal(tool.output, undefined)
  assert.equal(calls.length, 3)
  assert.deepEqual(await channel.toolDetail("s", tool.id, signal), { input: { line: 1 }, output: "完整日志" })
  assert.deepEqual(calls[3], { method: "_monkeyai/session/tool_output", params: { sessionId: "s", toolCallId: "t", _meta: { reading: "detail" } } })
})

test("超长首屏先交付只读预览，仅用 tail 正文和游标建立快照", async t => {
  const session = { id: "s" }, shown = []
  const { channel, calls } = await sessionReader(t, ({ _meta }) => {
    if (_meta.reading === "open") return { session, readingPreview: [{ id: "a", role: "assistant", text: "片段" }] }
    assert.deepEqual(shown, [{ role: "assistant", text: "片段" }])
    return { session, olderCursor: "c", eventSeq: 23, messages: [{ id: "a", role: "assistant", parts: [{ type: "text", text: "完整消息" }] }] }
  })
  const first = await readJoinedHistory(channel, "s", undefined, new AbortController().signal, lines => shown.push(...lines))
  assert.deepEqual(calls.map(c => c.params._meta.reading), ["open", "tail"])
  assert.deepEqual(first.messages.map(m => m.text), ["完整消息"])
  assert.equal(first.eventSeq, 23)
  assert.equal(first.older, "c")
  assert.deepEqual([...first.tailIds], ["a"])
})

test("旧设备可返回普通页，错会话的预览和错消息的详情不显示", async t => {
  const { channel } = await sessionReader(t, ({ sessionId, messageId }) => {
    if (sessionId === "wrong") return { session: { id: "other" }, readingPreview: [] }
    return { session: { id: sessionId }, messages: [{ id: messageId ? "other" : "a", role: "assistant", parts: [] }] }
  })
  const signal = new AbortController().signal
  const first = await readJoinedHistory(channel, "s", undefined, signal, () => assert.fail())
  assert.equal(first.messages[0].id, "a")
  await assert.rejects(readJoinedHistory(channel, "wrong", undefined, signal, () => assert.fail()), /不符/)
  await assert.rejects(readSteps(channel, "s", "a", signal), /不可用/)
})

test("切换会话取消旧历史与队列，断开通道取消工具详情，不再追读", async t => {
  const { channel, calls, stop } = await sessionReader(t, (_, signal) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true })
  }))
  const view = new AbortController()
  const history = readJoinedHistory(channel, "s", undefined, view.signal, () => assert.fail())
  const queue = channel.queue("s", view.signal)
  view.abort()
  await Promise.all([history, queue].map(p => assert.rejects(p, { name: "AbortError" })))
  const detail = channel.toolDetail("s", "t", new AbortController().signal)
  stop()
  await assert.rejects(detail, { name: "AbortError" })
  assert.equal(calls.length, 3)
})

test("队列 429 遵守 Retry-After 自动恢复，切换页面取消退避，不重复发送消息", async t => {
  const { channel } = await connectedDevice(t, [200])
  const calls = []
  fetch.mock.mockImplementation(async (_, init) => {
    const { method, params } = JSON.parse(init.body)
    calls.push([method, params.action])
    if (calls.length === 2) return Response.json({ target: { userId: "alice", machineId: "12345678-1234-1234-1234-123456789012" }, result: { sessionId: "s" } })
    return Response.json({ error: { message: "Invalid request", data: { reason: "session_read_busy" } } }, { status: 429, headers: { "Retry-After": "2" } })
  })
  const flush = () => new Promise(resolve => setImmediate(resolve))
  const result = channel.queue("s")
  await flush(); t.mock.timers.tick(1999); await flush()
  assert.equal(calls.length, 1)
  t.mock.timers.tick(1)
  assert.equal((await result).sessionId, "s")
  const view = new AbortController(), pending = channel.queue("s", view.signal)
  await flush(); view.abort()
  await assert.rejects(pending, { name: "AbortError" })
  t.mock.timers.tick(10000); await flush()
  assert.equal(calls.length, 3)
  const exhausted = assert.rejects(channel.queue("s"), /设备繁忙.*待发送队列/)
  for (const ms of [2000, 2000, 4000]) { await flush(); t.mock.timers.tick(ms) }
  await exhausted
  assert.equal(calls.length, 7)
  assert.ok(calls.every(([method, action]) => method === "_monkeyai/session/queue" && action === "get"))
})

test("设备续期：弱网、503、429 退避后原通道续期，成功重排定时器，停止取消重试", async t => {
  const { advance, sockets, states, requests, stop, machine } = await connectedDevice(t, [200, 0, 503, 429, 200, 0])
  await advance(720000)
  for (const delay of [1000, 2000, 4000]) {
    const count = requests.length
    await advance(delay - 1); assert.equal(requests.length, count)
    await advance(1); assert.equal(requests.length, count + 1)
  }
  assert.deepEqual(requests, [undefined, machine, machine, machine, machine])
  await advance(720000)
  assert.equal(states.at(-1).phase, "connected")
  assert.equal(sockets.length, 1); assert.equal(sockets[0].readyState, 1)
  stop(); await advance(30000); assert.equal(requests.length, 6)
})

test("不支持 AbortSignal.any 时仍能为原连接续期", async t => {
  const original = Object.getOwnPropertyDescriptor(AbortSignal, "any")
  Object.defineProperty(AbortSignal, "any", { configurable: true, value: undefined })
  t.after(() => Object.defineProperty(AbortSignal, "any", original))
  const { advance, states, requests, machine } = await connectedDevice(t, [200, 200])
  await advance(720000)
  assert.deepEqual(requests, [undefined, machine])
  assert.equal(states.at(-1).phase, "connected")
})

test("设备续期：明确拒绝不重试", async t => {
  const { advance, states, requests } = await connectedDevice(t, [200, 401])
  await advance(720000); await advance(10000)
  assert.equal(states.at(-1).needsAuthorization, true); assert.equal(requests.length, 2)
})

test("设备续期：超过原票据期限停止重试", async t => {
  const { advance, states, requests } = await connectedDevice(t, [200, 503, 503], 10)
  await advance(8000); await advance(1000); await advance(1000)
  assert.equal(states.at(-1).phase, "failed"); assert.equal(requests.length, 3)
})

test("同源回调和 PKCE 授权码只兑换一次，令牌与当前账号匹配", async (t) => {
  browser(t)
  let exchanges = 0
  const fetchMock = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "/oauth/token") {
      exchanges++
      assert.equal(
        createHash("sha256")
          .update(init.body.get("code_verifier"))
          .digest("base64url"),
        request.get("code_challenge")
      )
      return Response.json({
        access_token: "fixture",
        token_type: "Bearer",
        expires_in: 60,
      })
    }
    assert.equal(url, "/api/v1/me")
    assert.equal(init.headers.Authorization, "Bearer fixture")
    return Response.json({ id: "test-user" })
  })
  const entry = new URL(await beginDeviceAuthorization("test-user"), origin)
  assert.equal(fetchMock.mock.callCount(), 0)
  assert.equal(entry.origin + entry.pathname, origin + "/oauth/authorize")
  const request = entry.searchParams
  assert.equal(request.get("redirect_uri"), origin + "/client/oauth/callback")
  assert.equal(
    request.get("scope"),
    "device:connect session:read session:control environment:read environment:manage files:read files:write resources:manage"
  )
  assert.equal(request.get("client_id"), "monkeyai-web")
  const redirect = request.get("redirect_uri"),
    params = new URLSearchParams({
      code: "fixture",
      state: request.get("state"),
    })
  assert.equal(
    isSafeClientLaunchURL("monkeyai-web", redirect, redirect + "?" + params, origin + "/client-login", []),
    true
  )
  assert.equal(
    isSafeClientLaunchURL(
      "monkeyai-web",
      origin + "/login",
      origin + "/login?" + params,
      origin + "/client-login", []
    ),
    false
  )
  assert.equal(
    (await completeDeviceAuthorization("test-user", params)).token,
    "fixture"
  )
  await assert.rejects(completeDeviceAuthorization("test-user", params))
  assert.equal(exchanges, 1)
  await beginDeviceAuthorization("test-user")
  await assert.rejects(completeDeviceAuthorization("test-user", params))
  assert.equal(exchanges, 1)
})

test("远端授权页只返回同源或已登记的本地来源，且须与申请地址一致", (t) => {
  browser(t)
  window.location.origin = "https://auth.example.test"
  const local = origin + "/client/oauth/callback"
  const remote = window.location.origin + "/client/oauth/callback"
  const valid = (registered, destination = registered, origins = []) =>
    isSafeClientLaunchURL(
      "monkeyai-web",
      registered,
      destination + "?code=c&state=s",
      window.location.origin + "/client-login",
      origins
    )
  assert.equal(valid(local), false)
  assert.ok(valid(local, local, [origin]))
  assert.ok(valid(remote))
  assert.equal(valid(remote, local, [origin]), false)
  assert.equal(valid(local, remote, [origin]), false)
  for (const other of [
    "https://other.example.test/client/oauth/callback",
    "http://localhost:5174/client/oauth/callback",
    origin + "/login",
  ])
    assert.equal(valid(other), false)
})

test("设备设置重开可恢复同账号列表，空结果也会替换旧列表", (t) => {
  browser(t)
  assert.equal(lastDeviceDirectory("alice"), null)
  const directory = { devices: [{ machine_id: "desktop", status: "online" }], clouds: [{ id: "cloud", name: "云电脑" }] }
  rememberDeviceDirectory({ user: "alice", ...directory })
  assert.deepEqual(lastDeviceDirectory("alice"), directory)
  assert.equal(lastDeviceDirectory("bob"), null)
  for (const clouds of [[], null]) {
    rememberDeviceDirectory({ user: "alice", devices: [], clouds })
    assert.deepEqual(lastDeviceDirectory("alice"), { devices: [], clouds })
  }
  clearDeviceGrant()
  assert.equal(lastDeviceDirectory("alice"), null)
})

test("损坏的设备列表缓存按首次打开处理", (t) => {
  const storage = browser(t)
  rememberDeviceDirectory({ user: "alice", devices: [], clouds: [] })
  const [key] = storage.keys()
  for (const broken of ["not-json", JSON.stringify({ user: "alice", devices: [null], clouds: [] })]) {
    storage.set(key, broken)
    assert.equal(lastDeviceDirectory("alice"), null)
  }
})

test("区分未开启远程访问和实际离线，只有远程就绪的设备可连接", () => {
  const ready = { status: "online", remote_access_state: "enabled", execution_supported: true, protocols: { acp: [1], runtime_api: [1] } }
  for (const [fields, status, label, canConnect] of [
    [{ status: "offline", remote_access_state: "disabled" }, "disabled", "未开启远程访问", false],
    [{ status: "offline" }, "offline", "离线", false],
    [{ status: "auth_required" }, "auth_required", "需要重新登录", false],
    [{ protocols: { acp: [1], runtime_api: [2] } }, "incompatible", "版本不兼容", false],
    [{}, "online", "在线", true],
  ]) {
    assert.deepEqual(endpointAvailability({ ...ready, ...fields }), { status, label, canConnect })
  }
})

test("设备列表分页只发 Bearer、保留离线设备、权限错误不是空列表", async (t) => {
  const pages = []
  const request = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.headers.Authorization, "Bearer sample")
    assert.equal(init.credentials, "omit")
    const parsed = new URL(url, origin)
    assert.equal(parsed.pathname, "/api/v1/endpoints")
    assert.equal(parsed.searchParams.get("capability"), "execute")
    const page = Number(parsed.searchParams.get("page"))
    pages.push(page)
    return Response.json({
      page,
      total: 101,
      items: Array.from({ length: page === 1 ? 100 : 1 }, (_, i) => ({
        machine_id: page + ":" + i,
        status: page === 1 ? "online" : "offline",
      })),
    })
  })
  const result = await listWorkspaceDevices(
    "sample",
    new AbortController().signal
  )
  assert.deepEqual(pages, [1, 2])
  assert.equal(result.length, 101)
  assert.equal(result.at(-1).status, "offline")
  for (const status of [401, 403]) {
    request.mock.mockImplementation(async () => new Response(null, { status }))
    await assert.rejects(
      listWorkspaceDevices("sample", new AbortController().signal),
      { status }
    )
  }
})
