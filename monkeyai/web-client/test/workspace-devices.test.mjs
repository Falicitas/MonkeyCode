import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { connectWorkspaceDevice, maintainDeviceConnection } from "../src/lib/device-connection.ts"
import { resolveChatFile } from "../src/lib/device-chat-files.ts"
import { chatFork, forkMenuState } from "../src/lib/device-chat-fork.ts"
import { deviceSkillLibrary } from "../src/lib/device-skill-library.ts"
import { deviceConfigStore, loadDeviceModels } from "../src/lib/device-config-store.ts"
import { changeConnectorDefault, presentation, readConnectorDefaults } from "../src/lib/workspace-connectors.ts"
import { readHistory, readHistoryRange, readJoinedHistory, readSteps, traceToolState, revisionReader, transcriptFeed,
  dispatchHistoryNotice, needsStateDetails, mergeLatest, appendTranscriptChunk, sendMessage } from "../src/lib/device-workspace.ts"
import { selectedRunFromQuery } from "../src/lib/schedule-chat.ts"
import { deviceAuthorizationRoute, deviceAuthorizationTarget, restoredScheduleReceipt } from "../src/lib/device-authorization-route.ts"
import { readResultPreview } from "../src/lib/schedule-result-preview.ts"
import { replyProgress, requestInbox } from "../src/pages/client/schedule-reply-progress.ts"
import { checkToggle, submitToggle } from "../src/lib/schedule-toggle.ts"
import { isSafeClientLaunchURL } from "../src/lib/client-callback.ts"
import {
  beginDeviceAuthorization,
  beginWorkspaceLogin,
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

async function connectedDevice(t, responses, lifetime = 900, resources = false, schedules = false, reminders = false, folders, operations, maintain = false) {
  browser(t)
  if (maintain) {
    Object.defineProperty(globalThis, "window", { configurable: true, value: Object.assign(new EventTarget(), window) })
    const doc = Object.assign(new EventTarget(), { hidden: false })
    Object.defineProperty(globalThis, "document", { configurable: true, value: doc })
    Object.defineProperty(navigator, "onLine", { configurable: true, writable: true, value: true })
    t.after(() => { delete navigator.onLine; delete globalThis.document })
  }
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 })
  const machine = "12345678-1234-1234-1234-123456789012"
  const grant = { token: "access", canReadSessions: true, expiresAt: Date.now() + 3600000,
    ...(folders?.grant),
    ...(schedules && { canControlSessions: true, canReadFiles: true }),
    ...(resources && { canControlSessions: true, canManageResources: true }) }
  saveDeviceGrant("alice", grant)
  const requests = [], states = [], sockets = []
  const original = Object.getOwnPropertyDescriptor(globalThis, "WebSocket")
  class Socket {
    static OPEN = 1; static CLOSING = 2
    protocol = "monkeyai.v1"; readyState = 1
    messages = []
    constructor() { sockets.push(this); queueMicrotask(() => this.onopen()) }
    close() { this.readyState = 3 }
    send(data) {
      const { id, params } = JSON.parse(data)
      this.messages.push(JSON.parse(data))
      const meta = {
        ...(folders?.sessionQueries && { sessionQueries: folders.sessionQueries }),
        ...(folders?.fileLinks && { fileLinks: folders.fileLinks }),
        ...(folders && { directories: folders.support }),
        ...(resources && { configReads: { version: 1, ...(typeof resources === "object" && { resources: resources.version }) } }),
        ...((schedules || reminders || typeof resources === "object") && { sessionReads: { version: 1, maxBytes: 1024, ...(typeof resources === "object" && { state: resources.state }) } }),
        ...(reminders && { sessionReminders: { version: 1 } }),
        ...(operations && { operations }),
        ...(schedules && { schedules: {
          version: 1, httpReads: true, ...(typeof schedules === "object" && schedules),
        } }),
      }
      if (typeof resources === "string") meta.sessionReads = { version: 1, state: 1 }
      if (resources === "compact" && params?.clientCapabilities?._meta.resourceViews === 1) meta.resourceViews = 1
      const result = { protocolVersion: 1, ...((resources || schedules || reminders || folders) && { agentCapabilities: { _meta: meta } }) }
      this.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id, result }) })
    }
  }
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: Socket })
  t.after(() => Object.defineProperty(globalThis, "WebSocket", original))
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body)
    requests.push(body.connection_id)
    const status = responses.shift() ?? 200
    if (status instanceof Response) return status
    if (!status) throw new TypeError("offline")
    if (status !== 200) return new Response(null, {status})
    return Response.json({ machine_id: machine, connection_id: machine, ticket: "fixture", scopes: body.scopes,
      protocol: { acp: 1, runtime_api: 1 }, http_base: origin + "/api/v1/endpoints/" + machine + "/proxy/", expires_in: lifetime })
  })
  let channel
  const update = (state, ch) => {
    states.push(state)
    if (ch) channel = ch
  }
  const stop = maintain ? maintainDeviceConnection("alice", machine, update) : connectWorkspaceDevice("alice", machine, grant, update)
  t.after(stop)
  async function advance(ms) { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)) }
  await advance(0)
  assert.equal(states.at(-1).phase, "connected")
  return { advance, sockets, states, requests, stop, machine, channel, get latestChannel() { return channel } }
}

const maintained = (t, responses) => connectedDevice(t, responses, 900, false, false, false, undefined, undefined, true)
const cachedPage = type => window.dispatchEvent(Object.assign(new Event(type), { persisted: true }))

test("ACP 心跳：前台连续空闲 60 秒才读能力摘要，收发活跃时不打扰，不发 HTTP", async t => {
  const { advance, requests, sockets: [socket] } = await maintained(t, [200])
  const info = t.mock.method(console, "info", () => {})
  await advance(59000)
  socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", method: "notice", params: {} }) })
  await advance(59999)
  assert.equal(socket.messages.length, 1)
  await advance(1)
  assert.deepEqual(socket.messages[1], { jsonrpc: "2.0", id: 2, method: "_monkeyai/capabilities/list", params: {} })
  assert.deepEqual(info.mock.calls.map(c => c.arguments[0]), ["[ACP] 发送心跳", "[ACP] 心跳响应"])
  await advance(60000)
  assert.equal(socket.messages.length, 3)
  assert.equal(requests.length, 1)
})

test("ACP 心跳：后台、离线和已停止的连接不发送，回前台不重复探测", async t => {
  const { advance, sockets: [socket], stop } = await maintained(t, [200])
  document.hidden = true
  document.dispatchEvent(new Event("visibilitychange"))
  await advance(180000)
  assert.equal(socket.messages.length, 1)
  navigator.onLine = false
  window.dispatchEvent(new Event("offline"))
  document.hidden = false
  document.dispatchEvent(new Event("visibilitychange"))
  await advance(60000)
  assert.equal(socket.messages.length, 1)
  navigator.onLine = true
  window.dispatchEvent(new Event("online"))
  window.dispatchEvent(new Event("focus"))
  await advance(0)
  assert.equal(socket.messages.length, 2)
  stop()
  window.dispatchEvent(new Event("online"))
  await advance(120000)
  assert.equal(socket.messages.length, 2)
})

test("ACP 心跳：连续两次无回包才交给原重连，同一时刻只保留一个探测，迟到回包不影响新连接", async t => {
  const { advance, sockets, states, requests } = await maintained(t, [200])
  const warn = t.mock.method(console, "warn", () => {})
  const old = sockets[0]
  old.send = data => old.messages.push(JSON.parse(data))
  await advance(60000)
  window.dispatchEvent(new Event("online"))
  assert.equal(old.messages.length, 2)
  await advance(15000)
  assert.equal(states.at(-1).phase, "connected")
  await advance(45000)
  assert.equal(old.messages.length, 3)
  await advance(15000)
  assert.equal(states.at(-1).phase, "failed")
  assert.equal(old.readyState, 3)
  assert.deepEqual(warn.mock.calls.map(c => c.arguments[0]), ["[ACP] 心跳超时", "[ACP] 心跳超时"])
  await advance(1000)
  old.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id: 3, result: {} }) })
  old.onclose({ code: 1006, wasClean: false })
  await advance(60000)
  assert.equal(sockets.length, 2)
  assert.equal(requests.length, 2)
  assert.deepEqual(sockets[1].messages.map(m => m.method), ["initialize", "_monkeyai/capabilities/list"])
  assert.equal(states.at(-1).phase, "connected")
})

test("ACP 心跳：探测期间有业务回包或页面隐藏，不将健康连接判为断线", async t => {
  const { advance, sockets, states } = await maintained(t, [200])
  const warn = t.mock.method(console, "warn", () => {})
  const socket = sockets[0]
  socket.send = data => socket.messages.push(JSON.parse(data))
  await advance(60000)
  await advance(15000)
  await advance(45000)
  await advance(2000)
  socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", method: "notice", params: {} }) })
  await advance(13000)
  assert.equal(states.at(-1).phase, "connected")
  await advance(47000)
  assert.equal(socket.messages.length, 4)
  document.hidden = true
  document.dispatchEvent(new Event("visibilitychange"))
  await advance(120000)
  assert.equal(warn.mock.calls.length, 1)
  assert.equal(states.at(-1).phase, "connected")
  assert.equal(sockets.length, 1)
})

test("ACP 心跳：有请求在途或积压字节时不探测，发送异常不会立即循环重试", async t => {
  const { channel, advance, sockets: [socket], states } = await maintained(t, [200])
  const sent = []
  socket.send = raw => {
    sent.push(JSON.parse(raw))
    if (sent.length === 2) throw new Error("private")
  }
  const call = channel.request("session/list")
  await advance(60000)
  assert.equal(sent.length, 1)
  socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id: sent[0].id, result: { sessions: [] } }) })
  await call
  socket.bufferedAmount = 128
  await advance(60000)
  assert.equal(sent.length, 1)
  socket.bufferedAmount = 0
  await advance(60000)
  assert.equal(sent.length, 2)
  assert.equal(states.at(-1).phase, "connected")
  await advance(60000)
  assert.equal(sent.length, 3)
})

test("ACP 心跳：内部暂态错误不是协议拒绝，下一轮仍能探测", async t => {
  const { advance, sockets: [socket], states } = await maintained(t, [200])
  const send = socket.send.bind(socket)
  socket.send = raw => {
    const req = JSON.parse(raw)
    socket.messages.push(req)
    socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32603 } }) })
    socket.send = send
  }
  await advance(60000)
  await advance(60000)
  assert.equal(socket.messages.length, 3)
  assert.equal(states.at(-1).phase, "connected")
})

test("ACP 心跳：探测中出现业务请求，不能沿用更早一轮的超时直接断线", async t => {
  const { channel, advance, sockets: [socket], states } = await maintained(t, [200])
  socket.send = data => socket.messages.push(JSON.parse(data))
  await advance(60000)
  await advance(15000)
  await advance(45000)
  const cancel = new AbortController()
  const pending = assert.rejects(channel.request("session/list", {}, cancel.signal), { name: "AbortError" })
  await advance(15000)
  cancel.abort()
  await pending
  await advance(45000)
  await advance(15000)
  assert.equal(states.at(-1).phase, "connected")
})

test("ACP 心跳：设备明确不支持时停用探测，不输出对端文本，不断开聊天", async t => {
  const { advance, sockets: [socket], states } = await maintained(t, [200])
  const warn = t.mock.method(console, "warn", () => {})
  socket.send = data => {
    const req = JSON.parse(data)
    socket.messages.push(req)
    socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: "private" } }) })
  }
  await advance(60000)
  await advance(60000)
  await advance(60000)
  assert.equal(socket.messages.length, 2)
  assert.equal(warn.mock.calls.length, 1)
  assert.doesNotMatch(JSON.stringify(warn.mock.calls[0].arguments), /private/)
  assert.equal(states.at(-1).phase, "connected")
})

test("ACP 会话分页仅采用已协商的 v1 上限，单帧最多请求 30 项", async t => {
  for (const [version, maxPageSize, expected] of [[1, 100, 30], [1, 8, 8], [2, 100, undefined], [1, -1, undefined]]) {
    await t.test(String(version) + ":" + maxPageSize, async t => {
      const { channel } = await connectedDevice(t, [200], 900, false, false, false, { sessionQueries: { version, maxPageSize } })
      assert.equal(channel.sessionPageLimit, expected)
    })
  }
})

test("ACP 自动重连：连续失败退避至 30 秒，稳定后重置，不重放在途请求", async t => {
  const { advance, sockets, requests, channel, states } = await maintained(t, [200, 503, 503, 503, 503, 503, 503, 200])
  sockets[0].send = () => {}
  const pending = channel.request("session/prompt", {})
  sockets[0].onerror()
  sockets[0].onclose({ code: 1006, reason: "", wasClean: false })
  await assert.rejects(pending, /中断/)
  for (const ms of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
    const count = requests.length
    await advance(ms - 1)
    assert.equal(requests.length, count)
    await advance(1)
    assert.equal(requests.length, count + 1)
  }
  assert.equal(states.at(-1).phase, "connected")
  assert.deepEqual(sockets[1].messages.map(m => m.method), ["initialize"])
  await advance(30000)
  sockets[1].onerror()
  await advance(1000)
  assert.equal(sockets.length, 3)
})

test("ACP 自动重连：反复握手成功又断开仍递增退避，只按当前连接的稳定时长清零", async t => {
  const fixture = await maintained(t, [200])
  const { advance, sockets, requests } = fixture
  assert.equal(fixture.latestChannel.configWarmupAt, undefined)
  for (const [index, delay] of [1000, 2000, 4000, 8000, 16000, 30000, 30000, 1000].entries()) {
    await advance(index === 7 ? 30000 : index === 6 ? 29999 : 6000)
    sockets[index].onerror()
    await advance(delay - 1)
    assert.equal(requests.length, index + 1)
    await advance(1)
    assert.equal(sockets.length, index + 2)
    assert.equal(fixture.latestChannel.configWarmupAt, Date.now() + 30000)
  }
})

test("ACP 自动重连：隐藏和离线暂停，前台多个唤醒只连接一次，退出取消重试", async t => {
  const { sockets, advance, stop } = await maintained(t, [200])
  sockets[0].onerror()
  document.hidden = true
  document.dispatchEvent(new Event("visibilitychange"))
  await advance(30000)
  navigator.onLine = false
  document.hidden = false
  document.dispatchEvent(new Event("visibilitychange"))
  await advance(30000)
  assert.equal(sockets.length, 1)
  navigator.onLine = true
  window.dispatchEvent(new Event("online"))
  window.dispatchEvent(new Event("focus"))
  await advance(0)
  assert.equal(sockets.length, 2)
  sockets[1].onerror()
  stop()
  window.dispatchEvent(new Event("focus"))
  await advance(30000)
  assert.equal(sockets.length, 2)
})

test("ACP 自动重连：BFCache 恢复只替换一次，忽略旧连接的迟到关闭", async t => {
  const { sockets, advance, states } = await maintained(t, [200])
  cachedPage("pagehide")
  assert.equal(sockets[0].readyState, 3)
  window.dispatchEvent(new Event("focus"))
  await advance(5000)
  assert.equal(sockets.length, 1)
  cachedPage("pageshow")
  await advance(0)
  sockets[0].onclose({ code: 1006, reason: "", wasClean: false })
  await advance(30000)
  assert.equal(states.at(-1).phase, "connected")
  assert.equal(sockets.length, 2)
})

test("ACP 自动重连：票据要求升级协议时停止，唤醒不再申请票据", async t => {
  const upgrade = Response.json({ error: { code: "upgrade_required" } }, { status: 409 })
  const { sockets, requests, advance, states } = await maintained(t, [200, upgrade])
  sockets[0].onerror()
  await advance(1000)
  assert.equal(states.at(-1).retryable, false)
  assert.equal(states.at(-1).needsAuthorization, false)
  window.dispatchEvent(new Event("focus"))
  await advance(60000)
  assert.equal(requests.length, 2)
})

test("ACP 自动重连：授权被拒后停止，页面恢复也不重试", async t => {
  const { sockets, requests, advance, states } = await maintained(t, [200, 401])
  sockets[0].onerror()
  await advance(1000)
  assert.equal(states.at(-1).needsAuthorization, true)
  cachedPage("pagehide")
  cachedPage("pageshow")
  window.dispatchEvent(new Event("focus"))
  await advance(60000)
  assert.equal(requests.length, 2)
})

test("ACP 断连记录关闭信息及收发间隔，不输出消息正文", async t => {
  const { advance, sockets: [socket], states } = await connectedDevice(t, [200])
  const warn = t.mock.method(console, "warn", () => {})
  await advance(1000)
  socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", method: "notice", params: { text: "private" } }) })
  await advance(240000)
  socket.onclose({ code: 1001, reason: "private close detail", wasClean: true })
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), [["[ACP] 设备通道关闭", {
    code: 1001, wasClean: true, socketError: false, connected: true,
    pendingReads: { sessions: false, resources: false, config: false },
    closedAt: new Date(Date.now()).toISOString(), lastSentAgoMs: 241000, lastReceivedAgoMs: 240000,
  }]])
  assert.equal(states.at(-1).detail, "与设备的连接已断开。")
})

test("ACP error 后仍记录 close，不重复通知失败", async t => {
  const { sockets: [socket], states } = await connectedDevice(t, [200])
  const warn = t.mock.method(console, "warn", () => {})
  socket.onerror()
  socket.onclose({ code: 1006, reason: "", wasClean: false })
  assert.equal(warn.mock.calls.length, 1)
  assert.equal(warn.mock.calls[0].arguments[1].socketError, true)
  assert.equal(states.filter(s => s.phase === "failed").length, 1)
})

test("ACP 先 error 再 close 只保留在途读取类别，不输出参数、业务方法或对端文本", async t => {
  const { sockets: [socket], channel } = await connectedDevice(t, [200], 900, true)
  const warn = t.mock.method(console, "warn", () => {})
  socket.send = () => {}
  t.mock.method(globalThis, "fetch", (_, init) => new Promise((_, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true })
  }))
  const pending = Promise.allSettled([
    channel.request("session/list"), channel.request("_monkeyai/session/resources", { sessionId: "private-id" }),
    channel.request("private-method", { value: "private" }), channel.skillConfig(),
  ])
  socket.onerror()
  socket.onclose({ code: 1006, reason: "private reason", wasClean: false })
  await pending
  const log = warn.mock.calls[0].arguments[1]
  assert.deepEqual(log.pendingReads, { sessions: true, resources: true, config: true })
  assert.doesNotMatch(JSON.stringify(log), /private|fixture/)
})

test("ACP 大回包诊断按 UTF-8 字节计量，只记录固定类别、耗时、通道，不暴露原文和标识", async t => {
  const { channel, sockets: [socket], advance } = await connectedDevice(t, [200])
  const info = t.mock.method(console, "info", () => {})
  socket.send = raw => socket.messages.push(JSON.parse(raw))
  const result = channel.request("session/list", { cursor: "private-cursor" })
  await advance(250)
  const frame = JSON.stringify({ jsonrpc: "2.0", id: socket.messages.at(-1).id, result: { sessions: [{ title: "私密内容".repeat(6000) }] } })
  socket.onmessage({ data: frame })
  await result
  socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", method: "private-name", params: { text: "private".repeat(12000) } }) })
  socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "private" } }) })
  assert.equal(info.mock.calls.length, 2)
  const [label, log] = info.mock.calls[0].arguments
  assert.equal(label, "[ACP] 大回包")
  assert.equal(log.bytes, Buffer.byteLength(frame))
  assert.equal(log.category, "sessions")
  assert.equal(log.lane, "chat")
  assert.equal(log.elapsedMs, 250)
  assert.equal(info.mock.calls[1].arguments[1].category, "other")
  assert.doesNotMatch(JSON.stringify(info.mock.calls.map(c => c.arguments)), /private|私密|fixture/)
})

test("ACP 详情流大回包独立计量，主通道断开时可观察尚未返回的只读请求", async t => {
  const { channel, sockets, advance } = await configReader(t, "compact")
  const info = t.mock.method(console, "info", () => {})
  const warn = t.mock.method(console, "warn", () => {})
  await channel.request("_monkeyai/session/resources", { sessionId: "private" })
  const detail = sockets[1]
  detail.send = raw => detail.messages.push(JSON.parse(raw))
  const next = channel.request("_monkeyai/session/resources", { sessionId: "private" })
  await advance(0); await advance(100)
  detail.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id: detail.messages.at(-1).id, result: { data: "private".repeat(12000) } }) })
  await next
  const log = info.mock.calls.find(c => c.arguments[0] === "[ACP] 大回包")?.arguments[1]
  assert.equal(log?.category, "resources")
  assert.equal(log?.lane, "detail")
  assert.equal(log?.elapsedMs, 100)
  const socket = sockets[0]
  socket.send = () => {}
  const pending = assert.rejects(channel.request("_monkeyai/session/subscribe", { sessionId: "private", mode: "resourceView" }))
  await advance(5200)
  socket.onerror(); socket.onclose({ code: 1006, wasClean: false })
  await pending
  const closed = warn.mock.calls[0].arguments[1]
  assert.deepEqual(closed.slowestRead, { category: "summary", elapsedMs: 5200 })
  assert.doesNotMatch(JSON.stringify([closed, log]), /private|fixture/)
})

test("聊天图片预览只在 ACP 解析引用和申请链接，正文走 HTTP，超限不回退或重连", async t => {
  const { channel, machine, sockets, states } = await connectedDevice(t, [200], 900, "compact", false, false, {
    grant: { canReadFiles: true }, fileLinks: { version: 1, purposes: ["download"] },
  })
  const [socket] = sockets, sent = [], downloads = []
  const sessionId = "s", path = "previews/封面.webp", token = "fg1.test." + "a".repeat(86)
  const fileRef = { serverId: "server", userId: "alice", machineId: machine, sessionId, path }
  socket.send = raw => {
    const { id, method, params } = JSON.parse(raw)
    sent.push([method, params])
    const result = method === "_monkeyai/workspace/resolve"
      ? { sessionId, items: [{ input: path, path, status: "resolved", kind: "file", fileRef }] }
      : { fileRef, url: origin + "/files/" + token + "/" + path }
    socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id, result }) })
  }
  fetch.mock.mockImplementation(async url => {
    downloads.push(url)
    return new Response(new Uint8Array(128 * 1024))
  })
  const resolved = await resolveChatFile(channel, sessionId, { fileRef })
  const image = await channel.download(sessionId, resolved, 12 * 1024 * 1024)
  assert.equal(image.size, 128 * 1024)
  await assert.rejects(channel.download(sessionId, resolved, 1024), /文件过大/)
  const proxy = "/api/v1/endpoints/" + machine + "/proxy/files/" + token + "/previews/" + encodeURIComponent("封面.webp")
  assert.deepEqual(downloads, [proxy, proxy])
  const link = ["_monkeyai/workspace/link", { sessionId, path, purpose: "download" }]
  assert.deepEqual(sent, [["_monkeyai/workspace/resolve", { sessionId, paths: [path] }], link, link])
  assert.equal(sockets.length, 1)
  assert.equal(states.at(-1).phase, "connected")
})

test("ACP 主动停止不报告断连", async t => {
  const { sockets: [socket], stop } = await connectedDevice(t, [200])
  const warn = t.mock.method(console, "warn", () => {})
  stop()
  socket.onclose({ code: 1000, reason: "", wasClean: true })
  assert.equal(warn.mock.calls.length, 0)
})

for (const [label, support, grant, expected] of [
  ["无授权", {}, {}, [false, false]],
  ["缺少控制授权", {}, { canReadFiles: true }, [false, false]],
  ["缺少读取授权", {}, { canControlSessions: true, canUploadFiles: true }, [false, false]],
  ["仅可读取", {}, { canControlSessions: true, canReadFiles: true }, [true, false]],
  ["设备不允许创建", { canCreate: false }, undefined, [true, false]],
  ["页容量不是整数", { maxPageEntries: 1.5 }, undefined, [false, false]],
  ["页容量超限", { maxPageEntries: 101 }, undefined, [false, false]],
  ["能力及权限完整", {}, undefined, [true, true]],
]) {
  test("项目目录协商：" + label, async t => {
    const { channel } = await connectedDevice(t, [200], 900, false, false, false, {
      support: { version: 1, canCreate: true, maxPageEntries: 50, ...support },
      grant: grant ?? { canControlSessions: true, canReadFiles: true, canUploadFiles: true },
    })
    assert.deepEqual([channel.canBrowseFolders, channel.canCreateFolders], expected)
    assert.equal(channel.folderPageLimit, expected[0] ? 50 : undefined)
  })
}

test("定时工具补查只使用已授权的会话读代理，不改变控制通道或信任另一设备", async t => {
  const { channel, machine, sockets: [socket] } = await connectedDevice(t, [200], 900, { version: 1, state: 1 }, true)
  socket.send = () => assert.fail("不允许通过控制通道补查或写入")
  const caller = new AbortController(), target = { sessionId: "s", instance: 4, revision: 8 }
  let reads = 0
  fetch.mock.mockImplementation(async (url, init) => {
    assert.equal(url, "/api/v1/endpoints/" + machine + "/proxy/read/session")
    assert.equal(init.credentials, "omit")
    assert.equal(init.redirect, "error")
    assert.equal(init.cache, "no-store")
    const { method, params } = JSON.parse(init.body)
    assert.equal(method, "_monkeyai/session/resources")
    assert.deepEqual(params._meta, { resourceViews: 1 })
    assert.equal(params.list.scope, "builtinServers")
    assert.equal(params.sessionId, "s")
    reads++
    return Response.json({ target: { userId: "alice", machineId: reads === 2 ? "wrong" : machine, serverId: reads === 3 ? "other" : "server" },
      result: { status: "ready", sessionId: "s", instance: 4, configurationRevision: 8, builtinRevision: 9,
        page: { revision: 9, page: 1, total: 0, items: [] } } })
  })
  assert.equal(await channel.scheduleConnector(target, caller.signal), null)
  await assert.rejects(channel.scheduleConnector(target, caller.signal), /目标不符/)
  await assert.rejects(channel.scheduleConnector(target, caller.signal), /目标不符/)
  caller.abort()
  await assert.rejects(channel.scheduleConnector(target, caller.signal), { name: "AbortError" })
  assert.equal(reads, 3)
})

test("旧设备未提供资源和状态只读能力时不开放定时工具补查", async t => {
  const { channel } = await connectedDevice(t, [200], 900, true, true)
  assert.equal(channel.scheduleConnector, undefined)
})

for (const [label, grant, missing] of [
  ["只读", {}, true],
  ["无文件读取授权", { canControlSessions: true, canUploadFiles: true }, true],
  ["没有控制会话权限", { canReadFiles: true }, true],
  ["权限足够但设备未提供任务库", { canControlSessions: true, canReadFiles: true }, false],
]) test("独立提醒与定时任务重新授权分开判断：" + label, async t => {
  const { channel } = await connectedDevice(t, [200], 900, false, false, true, { grant })
  assert.equal(channel.scheduleGrantMissing, missing)
  assert.equal(typeof channel.reminders, "function")
  assert.equal(channel.schedules, undefined)
  assert.equal(fetch.mock.callCount(), 1)
})

test("有会话资源管理授权、无文件授权时，仅能读取内置定时工具目录，不能管理任务库", async t => {
  const { channel } = await connectedDevice(t, [200], 900, { version: 1, state: 1 })
  assert.equal(typeof channel.scheduleConnector, "function")
  assert.equal(channel.scheduleGrantMissing, true)
  assert.equal(channel.schedules, undefined)
})

test("定时任务通过设备 HTTP 读取，核验目标并接收无会话编号的变更通知", async t => {
  const { channel, machine, sockets: [socket] } = await connectedDevice(t, [200], 900, false, true)
  assert.equal(channel.scheduleGrantMissing, false)
  assert.equal(channel.scheduleConnector, undefined)
  assert.equal(channel.reminders, undefined)
  const target = { machineId: machine, userId: "alice" }
  fetch.mock.mockImplementation(async (url, init) => {
    assert.equal(url, "/api/v1/endpoints/" + machine + "/proxy/read/session")
    assert.deepEqual(JSON.parse(init.body), { method: "_monkeyai/schedules/list", params: {} })
    return Response.json({ target, result: [] })
  })
  const caller = new AbortController()
  assert.deepEqual(await channel.schedules.list(caller.signal), [])
  target.userId = "other"
  await assert.rejects(channel.schedules.list(caller.signal), /目标不符/)
  caller.abort()
  await assert.rejects(channel.schedules.list(caller.signal), { name: "AbortError" })
  const changes = []
  const off = channel.schedules.onChange((changed, writer) => changes.push([changed, writer]))
  const notify = (sessionListChanged, fromWriter) => socket.onmessage({ data: JSON.stringify({
    jsonrpc: "2.0", method: "_monkeyai/schedules/changed", params: { sessionListChanged, fromWriter },
  }) })
  notify(false, true); notify(true); off(); notify(true)
  assert.deepEqual(changes, [[false, true], [true, false]])
})

test("仅授予会话读取也能查看独立设备旧提醒，不启用任务库，不读文件或写聊天", async t => {
  const { channel, machine, sockets: [socket] } = await connectedDevice(t, [200], 900, false, false, true)
  assert.equal(channel.canWrite, false)
  assert.equal(channel.schedules, undefined)
  assert.equal(channel.historyFiles, undefined)
  assert.deepEqual(JSON.parse(fetch.mock.calls[0].arguments[1].body).scopes, ["session:read"])
  const calls = []
  socket.send = () => assert.fail("旧提醒不通过会话写通道访问")
  const result = { items: [{ id: "abc", sessionId: "chat", rule: "once", prompt: "检查日报", next: 100, stopped: false }], unreadable: 2 }
  const target = { userId: "alice", machineId: machine, serverId: "server" }
  fetch.mock.mockImplementation(async (url, init) => {
    assert.equal(url, "/api/v1/endpoints/" + machine + "/proxy/read/session")
    calls.push(JSON.parse(init.body))
    return Response.json({ target, result })
  })
  const signal = new AbortController().signal
  assert.deepEqual(await channel.reminders(signal), result)
  target.machineId = "other"
  await assert.rejects(channel.reminders(signal), /目标不符/)
  target.machineId = machine; target.userId = "someone"
  await assert.rejects(channel.reminders(signal), /目标不符/)
  target.userId = "alice"; target.serverId = "other"
  await assert.rejects(channel.reminders(signal), /目标不符/)
  assert.deepEqual(calls, Array(4).fill({ method: "_monkeyai/session/reminders", params: {} }))
})

test("旧提醒读取期间删除来源会话，迟到的列表和已展示入口都失效，其他会话的同号提醒不受影响", async t => {
  const { channel, machine, sockets: [socket], stop } = await connectedDevice(t, [200], 900, false, false, true)
  const target = { userId: "alice", machineId: machine, serverId: "server" }
  const item = { id: "abc", sessionId: "chat", rule: "once", prompt: "日报", next: 100, stopped: false }
  const other = { ...item, sessionId: "other" }
  const result = { items: [item, other], unreadable: 2 }
  const gate = Promise.withResolvers()
  let reads = 0
  fetch.mock.mockImplementation(async () => {
    if (++reads === 2) await gate.promise
    return Response.json({ target, result })
  })
  socket.send = assert.fail
  const read = channel.reminders, signal = new AbortController().signal
  const previous = await read(signal)
  assert.deepEqual(previous, result)
  const pending = read(signal)
  socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", method: "_monkeyai/session/deleted", params: { sessionId: "chat" } }) })
  gate.resolve()
  assert.deepEqual(await pending, { items: [other], unreadable: 2 })
  assert.deepEqual(previous.items.filter(row => read.available(row.sessionId)), [other])
  assert.equal(reads, 2)
  stop()
  assert.equal(read.available(other.sessionId), false)
})

test("任务和旧提醒并存时按会话通道预算读取，分片多字节内容无损，不信任伪造长度或跨服务器结果", async t => {
  const { channel, machine } = await connectedDevice(t, [200], 900, false, true, true)
  const target = { userId: "alice", machineId: machine, serverId: "a" }
  const signal = new AbortController().signal
  const result = { items: [{ id: "abc", sessionId: "chat", rule: "adaptive", prompt: "跟进📅", next: 0, stopped: true }], unreadable: 0 }
  fetch.mock.mockImplementation(async () => Response.json({ target, result: [] }))
  assert.deepEqual(await channel.schedules.list(signal), [])
  let cancelled = false
  fetch.mock.mockImplementation(async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ target, result }))
    return new Response(new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 2) controller.enqueue(bytes.slice(i, i + 2))
        if (bytes.length <= 1024) controller.close()
      },
      cancel() { cancelled = true },
    }), { headers: { "Content-Length": "10" } })
  })
  assert.deepEqual(await channel.reminders(signal), result)
  target.serverId = "b"
  await assert.rejects(channel.reminders(signal), /目标不符/)
  target.serverId = "a"
  result.items[0].prompt = "字".repeat(400)
  await assert.rejects(channel.reminders(signal), /超过读取上限/)
  assert.ok(cancelled)
})

test("提醒在首字节前断流或设备明确离线只恢复一次，复用原参数且可以中止退避", async t => {
  const { channel, machine, advance } = await connectedDevice(t, [200], 900, false, true, true)
  const target = { machineId: machine, userId: "alice" }
  const signal = new AbortController().signal
  const calls = []
  let mode = "offline"
  fetch.mock.mockImplementation(async (_, init) => {
    const input = JSON.parse(init.body)
    calls.push(input)
    if (mode === "offline") return Response.json({ error: { code: "device_offline" } }, { status: 503 })
    if (mode === "network") throw new TypeError("offline")
    if (mode === "body") return new Response(new ReadableStream({ start(c) { c.error(new TypeError("offline")) } }))
    return Response.json({ target, result: input.method.endsWith("/reminders") ? { items: [], unreadable: 0 } : [] })
  })
  for (const issue of ["network", "offline", "body"]) {
    mode = issue
    const before = calls.length
    const pending = channel.reminders(signal)
    await advance(0); await advance(499)
    assert.equal(calls.length, before + 1)
    mode = "ok"
    await advance(1)
    assert.deepEqual(await pending, { items: [], unreadable: 0 })
    assert.equal(calls.length, before + 2)
    assert.deepEqual(calls.at(-1), calls.at(-2))
  }
  mode = "network"
  const input = { id: "a", run: "old" }
  const pending = channel.schedules.runs(input, signal)
  input.run = "other"
  await advance(0); mode = "ok"; await advance(500)
  assert.deepEqual(await pending, [])
  assert.deepEqual(calls.at(-1).params, { id: "a", run: "old" })
  mode = "network"
  const before = calls.length
  const repeated = assert.rejects(channel.reminders(signal), /读取中断/)
  await advance(0); await advance(500); await repeated
  assert.equal(calls.length, before + 2)
  const controller = new AbortController()
  const cancelled = assert.rejects(channel.reminders(controller.signal), { name: "AbortError" })
  await advance(0); controller.abort(); await advance(500); await cancelled
  assert.equal(calls.length, before + 3)
})

test("提醒响应中途断流、授权失败或无效正文均不重放；断开时取消尚未结束的流", async t => {
  const { channel, stop, advance } = await connectedDevice(t, [200], 900, false, false, true)
  const signal = new AbortController().signal
  let stream, reads = 0, cancelled = false
  fetch.mock.mockImplementation(async () => {
    reads++
    if (reads === 2) return Response.json({ error: { code: "authorization_state_unavailable" } }, { status: 503 })
    if (reads === 3) return new Response("{")
    return new Response(new ReadableStream({
      start(c) { stream = c; c.enqueue(new Uint8Array([123])) }, cancel() { cancelled = true },
    }))
  })
  const partial = assert.rejects(channel.reminders(signal), TypeError)
  await advance(0); stream.error(new TypeError("partial")); await partial
  await assert.rejects(channel.reminders(signal))
  await assert.rejects(channel.reminders(signal), SyntaxError)
  const pending = assert.rejects(channel.reminders(signal), { name: "AbortError" })
  await advance(0); stop(); await pending
  assert.equal(reads, 4)
  assert.equal(cancelled, true)
})

test("离开提醒视图、读取超时与连接断开均取消请求，不再读取旧目标", async t => {
  const { channel, stop, advance } = await connectedDevice(t, [200], 900, false, false, true)
  let reads = 0
  fetch.mock.mockImplementation(async (_, init) => new Promise((_, reject) => {
    reads++
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true })
  }))
  const view = new AbortController()
  const pending = channel.reminders(view.signal)
  view.abort()
  await assert.rejects(pending, { name: "AbortError" })
  const signal = new AbortController().signal
  const timeout = assert.rejects(channel.reminders(signal), { name: "AbortError" })
  await advance(120000)
  await timeout
  const late = channel.reminders(signal)
  stop()
  await assert.rejects(late, { name: "AbortError" })
  await assert.rejects(channel.reminders(signal), { name: "AbortError" })
  assert.equal(reads, 3)
})

test("旧版未协商周历时不发送读取", async t => {
  const { channel } = await connectedDevice(t, [200], 900, false, true)
  const calls = fetch.mock.callCount()
  assert.equal(channel.schedules.options.calendar, false)
  assert.equal(channel.schedules.options.runFollowUp, false)
  await assert.rejects(channel.schedules.calendar({ start: 1, end: 50 }, new AbortController().signal), /unsupported/)
  assert.equal(fetch.mock.callCount(), calls)
})

test("固定时区设备按新增、修改消息时的本地时区排期；保留已冻结操作和运行引用，不污染其他队列动作", async t => {
  const { channel, sockets: [socket] } = await connectedDevice(t, [200], 900, false, {
    fixedTimeZone: true, creatorTimeZone: "America/New_York", runFollowUp: true,
  })
  let zone = "Asia/Shanghai"
  t.mock.method(Intl.DateTimeFormat.prototype, "resolvedOptions", () => ({ timeZone: zone }))
  const packets = []
  socket.send = raw => {
    const { method, params, id } = JSON.parse(raw)
    packets.push({ method, params })
    socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id, result: { sessionId: "chat", eventSeq: packets.length } }) })
  }
  const method = "_monkeyai/session/queue", id = crypto.randomUUID(), ref = { plan: crypto.randomUUID(), run: crypto.randomUUID() }
  await sendMessage(channel, "chat", "明早九点提醒我", [], [], id, [], ref)
  assert.deepEqual(packets[0].params._meta, { operationId: id, creatorTimeZone: "Asia/Shanghai" })
  assert.deepEqual(packets[0].params.scheduleRun, ref)
  zone = "Europe/Berlin"
  const edit = { sessionId: "chat", id, action: "update", editId: "edit", text: "明早八点", _meta: { creatorTimeZone: "Asia/Shanghai" } }
  await channel.request(method, edit)
  assert.deepEqual(packets[1].params, { ...edit, _meta: { creatorTimeZone: zone } })
  assert.equal(edit._meta.creatorTimeZone, "Asia/Shanghai")
  await channel.request(method, packets[0].params)
  assert.deepEqual(packets[2], packets[0])
  await sendMessage(channel, "chat", "明早九点提醒我", [], [], id, [], ref, "Asia/Shanghai")
  assert.deepEqual(packets[3], packets[0])
  const executionId = crypto.randomUUID()
  const active = () => channel.followUpInputs.active("chat", "running", executionId, [{ role: "user", queueMessageId: id, executionId }])
  assert.equal(active(), true)
  socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", method: "_monkeyai/session/deleted", params: { sessionId: "chat" } }) })
  assert.equal(active(), false)
  for (zone of ["+08:00", "Invalid/Zone", undefined]) {
    await sendMessage(channel, "chat", "普通消息")
    assert.equal(packets.at(-1).params._meta.creatorTimeZone, "")
  }
  zone = "Asia/Tokyo"
  await channel.request(method, { sessionId: "chat", action: "update", id, editId: "edit", text: "九点" })
  assert.deepEqual(packets.at(-1).params._meta, { creatorTimeZone: zone })
  for (const action of ["get", "move", "beginEdit", "endEdit", "remove", "sendNow", "resume"]) {
    const params = { sessionId: "chat", action, id }
    await channel.request(method, params)
    assert.deepEqual(packets.at(-1), { method, params })
  }
})

test("未明确支持固定时区的设备仍使用原始队列请求", async t => {
  const { channel, sockets: [socket] } = await connectedDevice(t, [200], 900, false, { fixedTimeZone: "true", creatorTimeZone: "Asia/Tokyo" })
  const packets = []
  socket.send = raw => {
    const { params, id } = JSON.parse(raw)
    packets.push(params)
    socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id, result: { sessionId: "chat" } }) })
  }
  const id = crypto.randomUUID()
  await sendMessage(channel, "chat", "明早提醒我", [], [], id)
  await channel.request("_monkeyai/session/queue", { action: "update", id, text: "修改", sessionId: "chat" })
  assert.deepEqual(packets.map(p => p._meta), [{ operationId: id }, undefined])
})

test("聊天分支不依赖定时或资源权限，按需读末条历史并在同一 ACP 连接上创建", async t => {
  const grant = { canControlSessions: true, canReadFiles: true }
  const support = { version: 1, methods: ["session/new"] }
  const { channel, machine, sockets: [socket] } = await connectedDevice(t, [200], 900, false, false, false, { grant }, support)
  const calls = [], opened = []
  fetch.mock.mockImplementation(async (url, init) => {
    calls.push([url, JSON.parse(init.body)])
    return Response.json({ target: { userId: "alice", machineId: machine, serverId: "host" }, result: {
      session: { id: "other" }, newerCursor: null, messages: [{ id: "a", role: "assistant", endedAt: 123 }] } })
  })
  socket.send = raw => {
    const { id, method, params } = JSON.parse(raw)
    calls.push([method, params])
    const result = method === "session/new" ? { sessionId: "branch", _meta: { createdAt: "2026-12-22" } } : { forkWorktree: true }
    socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id, result }) })
  }
  const fork = chatFork(channel, "other")
  const row = { id: "other", status: "idle", updatedAt: "now", cwd: "/repo", isDefaultWorkspace: false }
  assert.equal(forkMenuState(channel, row).canWorktree, true)
  assert.deepEqual(calls, [])
  await fork.run(undefined, "worktree", false, id => !!opened.push(id), row)
  assert.deepEqual(opened, ["branch"])
  assert.deepEqual(calls, [
    ["/api/v1/endpoints/" + machine + "/proxy/read/session", { method: "_monkeyai/session/messages",
      params: { sessionId: "other", limit: 1, _meta: { reading: "page" } } }],
    ["_monkeyai/session/workspace", { sessionId: "other", checkForkWorktree: true }],
    ["session/new", { cwd: "", mcpServers: [], _meta: { operationId: calls[2][1]._meta.operationId,
      chatFork: { source: "other", answer: "a", destination: "worktree" } } }],
  ])
})

test("只读设备不提供创建聊天分支", async t => {
  const { channel } = await connectedDevice(t, [200], 900, false, false, false, { grant: {} }, { version: 1, methods: ["session/new"] })
  assert.equal(channel.chatFork, undefined)
})

test("结果快捷新建需要握手同时声明建聊和入队操作回执", async t => {
  const support = { version: 1, methods: ["session/new", "_monkeyai/session/queue"], queueActions: ["add"] }
  const { channel } = await connectedDevice(t, [200], 900, false, { runFollowUp: true }, false, undefined, support)
  assert.equal(channel.quickChatCreation, true)
  assert.equal(channel.quickChatAdd, true)
  assert.equal(channel.scheduleSendNow, false)
})

test("运行中普通回复只要求入队回执，不借用新建或运行追问权限", async t => {
  const support = { version: 1, methods: ["_monkeyai/session/queue"], queueActions: ["add"] }
  const { channel } = await connectedDevice(t, [200], 900, false, true, false, undefined, support)
  assert.equal(channel.quickChatAdd, true)
  assert.equal(channel.quickChatCreation, false)
  assert.equal(channel.chatFork, undefined)
  assert.equal(channel.schedules.options.runFollowUp, false)
})

test("定时追问立即发送单独协商，不依赖建聊或新增消息能力", async t => {
  const support = { version: 1, methods: ["_monkeyai/session/queue"], queueActions: ["sendNow"] }
  const { channel } = await connectedDevice(t, [200], 900, false, { runFollowUp: true }, false, undefined, support)
  assert.equal(channel.scheduleSendNow, true)
  assert.equal(channel.quickChatAdd, false)
  assert.equal(channel.quickChatCreation, false)
})

test("同一会话切换运行、退出运行和打开单边链接，仅精确选中的两轮随本条消息入队", async t => {
  const { channel, sockets: [socket] } = await connectedDevice(t, [200], 900, false, { runFollowUp: true })
  assert.equal(channel.quickChatCreation, false)
  assert.equal(channel.schedules.options.runFollowUp, true)
  const plan = crypto.randomUUID(), a = crypto.randomUUID(), b = crypto.randomUUID(), packets = []
  socket.send = raw => {
    const { method, params, id } = JSON.parse(raw)
    packets.push({ method, params })
    socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id, result: { sessionId: "chat", eventSeq: packets.length } }) })
  }
  for (const fields of [{ schedule: plan, run: a }, { schedule: plan, run: b }, {}, { run: b }, { schedule: plan }]) {
    const query = new URLSearchParams({ session: "chat", ...fields })
    const ref = selectedRunFromQuery(query, "chat", channel.schedules.options.runFollowUp)
    const seq = await sendMessage(channel, "chat", "这个任务呢？", [], [], undefined, [], ref)
    assert.equal(seq, packets.length)
  }
  assert.deepEqual(packets.map(p => p.params.scheduleRun), [{ plan, run: a }, { plan, run: b }, undefined, undefined, undefined])
  assert.equal(new Set(packets.map(p => p.params.id)).size, 5)
  for (const [i, { method, params }] of packets.entries()) {
    assert.equal(method, "_monkeyai/session/queue")
    assert.deepEqual(params, { sessionId: "chat", id: params.id, action: "add", sendIfIdle: true,
      text: "这个任务呢？", _meta: { operationId: params.id }, ...(i < 2 && { scheduleRun: { plan, run: i ? b : a } }) })
  }
})

test("周历只传时间窗口，通过设备 HTTP 读取并可中止；校验范围与目标", async t => {
  const { channel, machine } = await connectedDevice(t, [200], 900, false, { calendar: true })
  const api = channel.schedules
  const target = { userId: "alice", machineId: machine }, range = { start: 50, end: 150 }
  const reads = [], controller = new AbortController()
  fetch.mock.mockImplementation(async (url, init) => {
    assert.equal(url, "/api/v1/endpoints/" + machine + "/proxy/read/session")
    reads.push(JSON.parse(init.body))
    if (reads.length === 3) return new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true })
    })
    return Response.json({ target, result: [{ plan: "p", due: 50, extra: true }] })
  })
  assert.equal(api.options.calendar, true)
  await assert.rejects(api.calendar({ start: 50, end: 50 }, controller.signal), /invalid_schedule_range/)
  assert.deepEqual(await api.calendar({ ...range, extra: "ignored" }, controller.signal), [{ plan: "p", due: 50 }])
  target.machineId = "other"
  await assert.rejects(api.calendar(range, controller.signal), /目标不符/)
  const pending = api.calendar(range, controller.signal)
  controller.abort()
  await assert.rejects(pending, { name: "AbortError" })
  assert.deepEqual(reads, Array(3).fill({ method: "_monkeyai/schedules/calendar", params: range }))
})

test("计划预览使用设备会话读通道，不调用执行接口，拒绝过期时间", async t => {
  const { channel, machine } = await connectedDevice(t, [200], 900, false, true)
  const reads = []
  const timing = { rule: "daily", zone: "Asia/Shanghai", clock: "09:00", followDeviceZone: true }
  fetch.mock.mockImplementation(async (url, init) => {
    assert.equal(url, "/api/v1/endpoints/" + machine + "/proxy/read/session")
    reads.push(JSON.parse(init.body))
    return Response.json({ target: { machineId: machine, userId: "alice" }, result: Date.now() + (reads.length === 1 ? 5000 : -1) })
  })
  const signal = new AbortController().signal
  assert.equal(await channel.schedules.preview(timing, signal), Date.now() + 5000)
  await assert.rejects(channel.schedules.preview(timing, signal), /下次运行时间无效/)
  assert.deepEqual(reads, Array(2).fill({ method: "_monkeyai/schedules/preview", params: timing }))
})

test("切换新聊天只读一条普通分页并丢弃消息；同一计划连接拒绝其他设备、账号、服务与超限页", async t => {
  const { channel, machine, sockets: [socket] } = await connectedDevice(t, [200], 900, { version: 1, state: 1 }, true)
  socket.send = () => assert.fail("不能打开、准备或写入来源会话")
  const target = { machineId: machine, userId: "alice", serverId: "server" }
  const session = { id: "source", configurationRevision: 4, resourcePreferences: {
    enabled: { "skill/server/a": true }, tool_states: {}, connector_bindings: {}, builtin_tools: {}, knowledge_base_ids: ["private"],
  } }
  let count = 0, message = "正文"
  fetch.mock.mockImplementation(async (url, init) => {
    count++
    assert.equal(url, "/api/v1/endpoints/" + machine + "/proxy/read/session")
    const body = JSON.parse(init.body)
    if (body.method === "_monkeyai/schedules/list") return Response.json({ target, result: [] })
    assert.deepEqual(body, { method: "_monkeyai/session/messages", params: { sessionId: "source", limit: 1, _meta: { reading: "page" } } })
    return Response.json({ target, result: { readingPage: true, session, messages: [{ message }] } })
  })
  const caller = new AbortController()
  const read = () => channel.schedules.originResources({ id: "source", project: "", expert: "", revision: 4 }, caller.signal)
  await channel.schedules.list(caller.signal)
  assert.deepEqual(await read(), { revision: 4, preferencesRevision: 1, enabled: new Map([["skill/server/a", true]]),
    bindings: new Map(), tools: new Map(), filter: {} })
  for (const key of ["userId", "machineId", "serverId"]) {
    const original = target[key]
    target[key] = "other"
    await assert.rejects(read(), /目标不符/)
    target[key] = original
  }
  session.id = "other"
  await assert.rejects(read(), /来源聊天/)
  session.id = "source"
  message = "x".repeat(1024)
  await assert.rejects(read())
  caller.abort()
  await assert.rejects(read(), { name: "AbortError" })
  assert.equal(count, 7)
})

test("计划使用执行设备的默认模型，只读受信配置目录，不发起聊天设置写入", async t => {
  const { channel, machine, sockets: [socket] } = await connectedDevice(t, [200], 900, true, true)
  socket.send = () => assert.fail("模型目录不应写入控制通道")
  const models = { default_model_id: "default", all: [{ id: "default", protocol: "anthropic", ready: true }] }
  let reads = 0
  fetch.mock.mockImplementation(async (url, init) => {
    assert.equal(url, "/api/v1/endpoints/" + machine + "/proxy/read/config")
    assert.deepEqual(JSON.parse(init.body), { method: "_monkeyai/config/get", params: {} })
    return Response.json({ target: { machineId: machine, userId: ++reads === 1 ? "alice" : "bob" }, result: { viewRevision: 4, models } })
  })
  const caller = new AbortController()
  const result = await channel.schedules.models(caller.signal)
  assert.equal(result.defaults.model, "default")
  assert.equal(result.models[0].id, "default")
  await assert.rejects(channel.schedules.models(caller.signal), /目标不符/)
  caller.abort()
  await assert.rejects(channel.schedules.models(caller.signal), { name: "AbortError" })
  assert.equal(reads, 2)
})

test("模型设置复用技能设置在途和已完成的全局配置，不额外读取设备或账号目录", async t => {
  const { channel, reads } = await configReader(t, { version: 1, state: 1 }, true)
  const library = deviceSkillLibrary(channel)
  t.after(library.watch(""))
  const pending = library.readSettings()
  const signal = new AbortController().signal
  const first = channel.schedules.modelSettings.load(signal)
  reads[0].finish({ viewRevision: 5, server: { skills: [] }, resourceSkills: [],
    models: { default_model_id: "m", all: [{ id: "m", protocol: "anthropic", ready: true }], thinking: {} } })
  await pending
  assert.equal((await first).current, "m")
  assert.equal((await channel.schedules.modelSettings.load(signal)).revision, 5)
  assert.equal((await channel.schedules.models(signal)).defaults.model, "m")
  assert.equal(reads.length, 1)
})

test("切换默认模型首次即生效，写前写后只读 defaults，任务选择器直接复用刷新结果", async t => {
  const { channel, machine, sockets: [socket] } = await connectedDevice(t, [200], 900, { version: 1, state: 1 }, true)
  const settings = channel.schedules.modelSettings
  const signal = new AbortController().signal
  const reads = [], writes = [], updates = []
  let current = "a", thinking = null, pages = 0
  fetch.mock.mockImplementation(async (url, init) => {
    if (url === "/api/v1/models?page=1&page_size=100") {
      pages++
      return Response.json({ total_count: 3, models: [
        ...["a", "b"].map(id => ({ id, protocol: "anthropic", context_window_tokens: 8192 })),
        { id: "photo", kind: "image" },
      ] })
    }
    assert.equal(url, "/api/v1/endpoints/" + machine + "/proxy/read/config")
    reads.push(JSON.parse(init.body))
    return Response.json({ target: { machineId: machine, userId: "alice" }, result: {
      status: "ready", modelsReady: true, model: { id: current, thinking }, mediaModels: { image: { id: "photo" } },
    } })
  })
  socket.send = raw => {
    const { method, params, id } = JSON.parse(raw)
    writes.push([method, params])
    if (method === "_monkeyai/config/models/default") current = params.id
    else thinking = params.thinking
    const result = { _meta: { configRead: { version: 1, viewRevision: 7 } } }
    socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id, result }) })
  }
  t.after(settings.subscribe(() => updates.push(channel.schedules.models(signal))))
  const first = await settings.load(signal)
  assert.equal(first.rows[1].depth, undefined)
  const switched = await settings.change(first, { id: "b" }, signal)
  assert.equal(switched.status, "saved")
  assert.equal((await updates[0]).defaults.model, "b")
  assert.equal(reads.length, 3)
  const edited = await settings.change(switched.data, { id: "b", depth: "high" }, signal)
  assert.equal(edited.status, "saved")
  assert.equal((await updates[1]).defaultDepths.get("b"), "high")
  await settings.load(signal, true)
  assert.equal((await updates[2]).defaults.mediaModels.image, "photo")
  assert.equal(pages, 2)
  assert.deepEqual(reads, Array(6).fill({ method: "_monkeyai/config/get", params: { section: "defaults", _meta: { resourceViews: 1 } } }))
  assert.deepEqual(writes, [["_monkeyai/config/models/default", { id: "b" }],
    ["_monkeyai/preferences/model-thinking/set", { model: "b", thinking: { enabled: true, effort: "high" } }]])
})

test("模型设置无共享配置时共用在途账号目录，重进不读，刷新只读设备 defaults，失败不回退全量", async t => {
  const { channel, machine } = await connectedDevice(t, [200], 900, { version: 1, state: 1 }, true)
  const settings = channel.schedules.modelSettings
  const signal = new AbortController().signal
  const configs = []
  let pages = 0, status = "ready"
  fetch.mock.mockImplementation(async (url, init) => {
    if (url === "/api/v1/models?page=1&page_size=100") {
      pages++
      return Response.json({ total_count: 2, models: [
        { id: "a", display_name: "A" + pages, protocol: "anthropic", context_window_tokens: 1000 },
        { id: "other", protocol: "future" },
      ] })
    }
    assert.equal(url, "/api/v1/endpoints/" + machine + "/proxy/read/config")
    configs.push(JSON.parse(init.body))
    return Response.json({ target: { machineId: machine, userId: "alice" }, result: {
      status, modelsReady: true, model: { id: "a", thinking: { enabled: true, effort: "high" } },
    } })
  })
  const pending = loadDeviceModels(channel)
  const first = await settings.load(signal)
  await pending
  assert.equal(first.current, "a")
  assert.equal(first.rows[0].depth, "high")
  assert.equal(first.rows[1].protocol, "future")
  assert.equal((await settings.load(signal)).rows[0].title, "A1")
  assert.equal(pages, 1)
  assert.equal(configs.length, 1)
  assert.equal((await settings.load(signal, true)).rows[0].title, "A2")
  assert.equal(pages, 2)
  status = "pending"
  await assert.rejects(settings.load(signal, true), /invalid_model_defaults/)
  assert.deepEqual(configs, Array(3).fill({ method: "_monkeyai/config/get", params: { section: "defaults", _meta: { resourceViews: 1 } } }))
})

test("任务模型管理使用同一设备的只读配置，显式刷新只同步模型，默认项与思考偏好不发送会话写入", async t => {
  const { channel, machine, sockets: [socket] } = await connectedDevice(t, [200], 900, true, true)
  const settings = channel.schedules.modelSettings
  const target = { userId: "alice", machineId: machine, serverId: "server" }
  const models = { default_model_id: "a", thinking: {}, all: ["a", "b"].map(id => ({ id, ready: true, protocol: "anthropic" })) }
  const writes = [], signal = new AbortController().signal
  let revision = 1
  fetch.mock.mockImplementation(async (url, init) => {
    assert.equal(url, "/api/v1/endpoints/" + machine + "/proxy/read/config")
    assert.deepEqual(JSON.parse(init.body), { method: "_monkeyai/config/get", params: {} })
    return Response.json({ target, result: { viewRevision: ++revision, models } })
  })
  socket.send = raw => {
    const { method, params, id } = JSON.parse(raw)
    writes.push([method, params])
    if (method === "_monkeyai/config/models/default") models.default_model_id = params.id
    if (method === "_monkeyai/preferences/model-thinking/set") models.thinking[params.model] = params.thinking
    const result = params.model ? params : { _meta: { configRead: { version: 1, viewRevision: ++revision } } }
    socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id, result }) })
  }
  const initial = await settings.load(signal)
  assert.deepEqual(writes, [])
  assert.equal((await settings.load(signal, true)).current, "a")
  const changed = await settings.change(initial, { id: "b" }, signal)
  assert.equal(changed.status, "saved")
  assert.equal((await settings.change(changed.data, { id: "b", depth: "high" }, signal)).status, "saved")
  assert.equal((await channel.schedules.models(signal)).defaultDepths.get("b"), "high")
  target.serverId = "other"
  await assert.rejects(settings.change(changed.data, { id: "a" }, signal), /目标不符/)
  assert.deepEqual(writes, [["_monkeyai/config/sync", { kind: "model" }], ["_monkeyai/config/models/default", { id: "b" }],
    ["_monkeyai/preferences/model-thinking/set", { model: "b", thinking: { enabled: true, effort: "high" } }]])
})

test("没有设备资源管理授权时只用账号可见模型，不将首个可用模型误认为默认模型", async t => {
  const { channel } = await connectedDevice(t, [200], 900, false, true)
  assert.equal(channel.schedules.originResources, undefined)
  assert.equal(channel.schedules.modelSettings, undefined)
  const reasoning = { supported_efforts: ["max"], default_effort: "max" }
  fetch.mock.mockImplementation(async url => {
    assert.equal(url, "/api/v1/models?page=1&page_size=100")
    return Response.json({ total_count: 1, models: [{ id: "available", protocol: "anthropic", context_window_tokens: 8192, reasoning }] })
  })
  const result = await channel.schedules.models(new AbortController().signal)
  assert.equal(result.defaults, undefined)
  assert.deepEqual(result.models.map(m => m.id), ["available"])
  assert.deepEqual(result.models[0].recommended.levels, ["max"])
  assert.ok(result.models[0].levels.includes("medium"), "单独保留普通聊天的原生档位")
  const caller = new AbortController()
  fetch.mock.mockImplementation((_, init) => new Promise((_, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true })
  }))
  const pending = channel.schedules.models(caller.signal)
  caller.abort()
  await assert.rejects(pending, { name: "AbortError" })
})

test("远程定时草稿在发包前拦截非快照、失效清单与缺少来源的副本；修正后仅传合法引用", async t => {
  const caps = { attachments: true, copyAttachments: true, onboardingSamples: true,
    onboardingSampleFiles: { "fr-FR/accounts": "Accès.md" } }
  const { channel, sockets: [socket] } = await connectedDevice(t, [200], 900, false, caps)
  const writes = []
  socket.send = raw => {
    const { id, method, params } = JSON.parse(raw)
    writes.push({ method, params })
    socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id, result: {} }) })
  }
  const sample = { uri: "schedule-sample:fr-FR/accounts", name: "Accès.md" }
  const snapshot = { uri: "schedule-attachment:" + crypto.randomUUID(), name: "流程.md" }
  const copyFrom = { id: "original", revision: 3 }
  const input = { id: "copy", revision: 0, enabled: false, spec: { name: "报告", rule: "daily", clock: "09:00" } }
  for (const attachments of [[snapshot], [{ ...sample, name: "旧文件.md" }], [sample, { name: "a.md", uri: "file:///tmp/a.md" }],
    Array(17).fill(sample)]) {
    await assert.rejects(channel.schedules.save({ ...input, spec: { ...input.spec, attachments } }), /schedule_attachment_/)
  }
  assert.deepEqual(writes, [])
  const corrected = { ...input, copyFrom, spec: { ...input.spec, attachments: [sample, snapshot] } }
  await channel.schedules.save(corrected)
  assert.deepEqual(writes, [{ method: "_monkeyai/schedules/save", params: corrected }])
})

test("任务启停走版本化设备写入，冲突不重放，不支持的配置不提交", async t => {
  const { channel, sockets: [socket] } = await connectedDevice(t, [200], 900, false, true)
  const writes = []
  socket.send = raw => {
    const { method, params, id } = JSON.parse(raw)
    writes.push({ method, params })
    const reply = writes.length === 1 ? { result: {} } : { error: { code: -32600, data: { reason: "schedule_conflict" } } }
    socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id, ...reply }) })
  }
  const input = { id: "a", revision: 2, enabled: false, spec: { name: "周报", rule: "weekdays", clock: "09:00" } }
  await channel.schedules.save(input)
  assert.deepEqual(writes, [{ method: "_monkeyai/schedules/save", params: input }])
  await assert.rejects(channel.schedules.save(input), /schedule_conflict/)
  await assert.rejects(channel.schedules.save({ ...input, spec: { ...input.spec, zoneMode: "fixed" } }), /unsupported/)
  assert.equal(writes.length, 2)
})

test("启停超时和损坏回执都走原设备列表核验，核对不补发保存，明确拒绝只显示对应操作", async t => {
  const { channel, machine, sockets: [socket], advance } = await connectedDevice(t, [200], 900, false, true)
  const source = channel.schedules
  const paused = { id: "a", revision: 4, enabled: false, name: "周报", prompt: "汇总", rule: "weekdays", clock: "09:00",
    next: 0, zone: "Asia/Shanghai", model: "", project: "", effort: "default", notice: "all", newChat: true }
  const enabled = { ...paused, enabled: true, next: 2000000, revision: 5 }
  let current = paused, reads = 0
  const writes = []
  socket.send = raw => {
    const { id, method, params } = JSON.parse(raw)
    writes.push([method, params.id, params.enabled, params.revision])
    if (writes.length === 1) return
    const reply = writes.length === 2 ? { result: null } : writes.length === 3
      ? { error: { code: -32602, data: { reason: "schedule_no_future_run" } } } : { result: { ok: false } }
    socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id, ...reply }) })
  }
  fetch.mock.mockImplementation(async (url, init) => {
    assert.equal(url, "/api/v1/endpoints/" + machine + "/proxy/read/session")
    assert.deepEqual(JSON.parse(init.body), { method: "_monkeyai/schedules/list", params: {} })
    reads++
    return Response.json({ target: { machineId: machine, userId: "alice" }, result: [current] })
  })
  const refresh = () => source.list(new AbortController().signal)
  const pending = submitToggle(source, paused, refresh)
  assert.equal(reads, 0)
  await advance(120001)
  assert.equal(await pending, "toggleUnconfirmed")
  current = enabled
  assert.equal(await checkToggle(paused, refresh), "enabledStatus")
  assert.equal(writes.length, 1)
  current = { ...paused, revision: 6 }
  assert.equal(await submitToggle(source, enabled, refresh), "paused")
  assert.equal(await submitToggle(source, current, refresh), "noFuture")
  const revised = { ...current, clock: "10:00", revision: 7 }
  current = { ...enabled, revision: 8, clock: "11:30" }
  assert.equal(await submitToggle(source, revised, refresh), "conflict")
  assert.equal(reads, 5)
  assert.deepEqual(writes, [true, false, true, true].map((on, i) => ["_monkeyai/schedules/save", "a", on, 4 + i]))
})

test("删除计划固定编号和修订，设备冲突和无效回执均不重发", async t => {
  const { channel, sockets: [socket] } = await connectedDevice(t, [200], 900, false, true)
  const replies = [{ result: {} }, { error: { code: -32600, data: { reason: "schedule_conflict" } } }, { result: null }]
  const writes = []
  socket.send = raw => {
    const { method, params, id } = JSON.parse(raw)
    writes.push({ method, params })
    socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id, ...replies.shift() }) })
  }
  const input = { id: "a", revision: 2, name: "周报", originSession: "chat" }
  await channel.schedules.remove(input)
  await assert.rejects(channel.schedules.remove({ ...input, id: "b" }), /schedule_conflict/)
  await assert.rejects(channel.schedules.remove({ ...input, id: "c" }), /schedule_unconfirmed/)
  assert.deepEqual(writes, ["a", "b", "c"].map(id => ({ method: "_monkeyai/schedules/remove", params: { id, revision: 2 } })))
})

test("删除、复核和保存只接受设备 v1 的空回执，不能用否定字段或其他目标冒充成功", async t => {
  const { channel, sockets: [socket] } = await connectedDevice(t, [200], 900, false, true)
  const api = channel.schedules, sent = []
  const calls = [
    () => api.save({ id: "p", revision: 1, enabled: false, spec: { name: "日报", rule: "daily", clock: "09:00" } }),
    () => api.remove({ id: "p", revision: 1 }),
    () => api.removeRun({ plan: "p", id: "r" }),
    () => api.review("r"),
  ]
  for (const result of [{ deleted: false }, { id: "other" }, { error: "schedule_conflict" }, [], null]) {
    socket.send = raw => {
      const { id, method } = JSON.parse(raw)
      sent.push(method)
      socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id, result }) })
    }
    for (const call of calls) await assert.rejects(call(), /schedule_unconfirmed/)
  }
  assert.equal(sent.length, 20)
})

test("订阅后才补领定时通知，合并并发变更，空批次继续，临时卸载不丢已领取记录", async t => {
  const { channel, sockets: [socket], advance, stop } = await connectedDevice(t, [200], 900, false, { recoveredNotices: true })
  const sent = [], events = []
  socket.send = raw => sent.push(JSON.parse(raw))
  const emit = message => socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", ...message }) })
  const changed = () => emit({ method: "_monkeyai/schedules/changed", params: {} })
  const live = { id: "r", plan: "p", session: "s", status: "completed", name: "任务" }
  const reply = async (items, more) => { emit({ id: sent.at(-1).id, result: { items, more } }); await advance(0) }
  changed()
  emit({ method: "_monkeyai/schedules/finished", params: { ...live, body: "模型输出" } })
  assert.equal(sent.length, 0)
  const off = channel.schedules.onFinished(item => events.push(item))
  assert.deepEqual(events, [live])
  assert.equal(sent.length, 1)
  assert.equal(sent[0].method, "_monkeyai/schedules/takeRecoveredNotices")
  assert.deepEqual(sent[0].params, {})
  changed(); changed()
  assert.equal(sent.length, 1)
  await reply([live, null], false)
  assert.equal(sent.length, 2)
  await reply([], true)
  assert.equal(sent.length, 3)
  off()
  const recovered = { ...live, id: "older" }
  await reply([recovered], true)
  assert.deepEqual(events, [live])
  assert.equal(sent.length, 3)
  channel.schedules.onFinished(item => events.push(item))
  assert.deepEqual(events, [live, recovered])
  assert.equal(sent.length, 4)
  stop()
  await reply([{ ...live, id: "stale" }], true)
  emit({ method: "_monkeyai/schedules/finished", params: { ...live, id: "stale" } })
  assert.deepEqual(events, [live, recovered])
  assert.equal(sent.length, 4)
})

test("定时聊天、旧运行和原聊天的请求直接取自设备通道；没有就绪事件也可展示，不订阅、不读正文、不补领", async t => {
  const { channel, sockets: [socket], stop } = await connectedDevice(t, [200], 900, false, { recoveredNotices: true })
  const sent = [], interactions = channel.interactions, progress = replyProgress(channel)
  const off = progress.connect()
  const reads = fetch.mock.callCount()
  socket.send = raw => sent.push(JSON.parse(raw))
  const emit = (method, params, id) => socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", method, params, id }) })
  const sessions = [{ id: "automatic", scheduledSession: true }, { id: "older", previousScheduleSession: true }, { id: "origin" }]
  const rows = () => requestInbox(sessions.flatMap(({ id }) => {
    const alert = interactions.alert(id)
    return alert ? [{ alert, name: id }] : []
  }), progress.snapshot(), "", progress.requestVisible).menu
  const initial = interactions.revision
  for (const { id } of sessions) emit("_monkeyai/session/state", { sessionId: id, state: { status: "running", pendingInteraction: "question" } })
  interactions.applyList(sessions, initial)
  const before = rows()
  assert.deepEqual(before.map(r => r.alert.session), ["automatic", "older", "origin"])
  const reference = { sessionId: "automatic", kind: "question", requestId: "private-id", interactionVersion: crypto.randomUUID(), deliveryId: crypto.randomUUID() }
  emit("_monkeyai/session/interaction/request", reference, 91)
  assert.equal(rows()[0].alert, before[0].alert)
  assert.equal(typeof interactions.current("automatic").load, "function")
  assert.doesNotMatch(JSON.stringify(rows()), /private-id|interactionVersion|deliveryId/)
  emit("_monkeyai/schedules/finished", { id: "old", plan: "p", session: "origin", status: "completed", name: "上次运行" })
  assert.equal(rows()[2].alert, before[2].alert)
  emit("_monkeyai/session/deleted", { sessionId: "older" })
  emit("_monkeyai/session/state", { sessionId: "older", state: { pendingInteraction: "permission" } })
  assert.equal(progress.requestVisible(before[1].alert), false)
  progress.dismissRequest(before[0].alert)
  assert.equal(interactions.current("automatic").kind, "question")
  assert.deepEqual(rows().map(r => r.alert.session), ["origin"])
  assert.deepEqual(sent, [])
  emit("_monkeyai/session/request_cancelled", reference)
  assert.deepEqual(sent, [{ jsonrpc: "2.0", id: 91, result: { _meta: { abandoned: true } } }])
  emit("_monkeyai/session/state", { sessionId: "origin", state: { pendingInteraction: null } })
  assert.deepEqual(rows(), [])
  assert.equal(channel.schedules.results.snapshot().length, 1)
  assert.equal(fetch.mock.callCount(), reads)
  stop(); off()
  emit("_monkeyai/session/state", { sessionId: "origin", state: { pendingInteraction: "question" } })
  assert.equal(interactions.alert("origin"), undefined)
  assert.equal(sent.length, 1)
})

test("删除定时聊天立即释放该会话的题卡和审批，不恢复迟到投递，也不影响其他聊天", async t => {
  const { channel, sockets: [socket], stop } = await connectedDevice(t, [200], 900, false, true)
  const inbox = channel.interactions, sent = []
  socket.send = raw => sent.push(JSON.parse(raw))
  const emit = (method, params, id) => socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", method, params, id }) })
  const question = { sessionId: "scheduled", requestId: "q", questions: [{ header: "任务", question: "继续？", options: [] }] }
  const reference = { sessionId: "scheduled", requestId: "r", kind: "permission", interactionVersion: crypto.randomUUID(), deliveryId: crypto.randomUUID() }
  emit("_monkeyai/session/question", question, 1)
  emit("_monkeyai/session/interaction/request", reference, 2)
  emit("_monkeyai/session/question", { ...question, sessionId: "other" }, 3)
  const original = inbox.current("scheduled"), other = inbox.current("other")
  assert.equal(original.kind, "question")
  assert.equal(inbox.alert("scheduled").kind, "permission")
  emit("_monkeyai/session/deleted", { sessionId: "scheduled" })
  await assert.rejects(original.answer({ cancelled: true }))
  assert.equal(inbox.current("scheduled"), undefined)
  assert.equal(inbox.alert("scheduled"), undefined)
  emit("_monkeyai/session/interaction/request", reference, 4)
  emit("_monkeyai/session/state", { sessionId: "scheduled", state: { pendingInteraction: "question" } })
  inbox.applyList([{ id: "scheduled", pendingInteraction: "permission" }], inbox.revision)
  assert.equal(inbox.current("scheduled"), undefined)
  assert.equal(inbox.alert("scheduled"), undefined)
  assert.equal(inbox.current("other"), other)
  assert.deepEqual(sent.map(p => p.id), [1, 2, 4])
  assert.ok(sent.every(p => p.result._meta.abandoned === true && !p.method))
  stop()
})

test("设备的结果列表不另领通知，其他客户端删除聊天时清掉已缓存和待投递结果，不按用户或机器复用", async t => {
  const { channel, sockets: [socket], stop } = await connectedDevice(t, [200], 900, false, true)
  const results = channel.schedules.results, events = [], requests = []
  socket.send = raw => requests.push(raw)
  const send = (method, params) => socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", method, params }) })
  const finish = (session, id) => send("_monkeyai/schedules/finished", { id, session, plan: "p", name: "日报", status: "completed" })
  finish("chat", "one"); finish("other", "two"); finish("chat", "three")
  assert.equal(results.snapshot().length, 3)
  send("_monkeyai/session/deleted", { sessionId: "chat" })
  finish("chat", "late")
  channel.schedules.onFinished(n => events.push(n.id))
  assert.deepEqual(events, ["two"])
  assert.deepEqual(results.snapshot().map(r => r.notice.id), ["two"])
  assert.deepEqual(requests, [])
  stop()
  assert.deepEqual(results.snapshot(), [])
})

test("连接早于登录时按明确拒绝码退避补领，结果不明时不自动重发", async t => {
  const { channel, sockets: [socket], advance } = await connectedDevice(t, [200], 900, false, { recoveredNotices: true })
  const sent = []
  socket.send = raw => sent.push(JSON.parse(raw))
  const reject = async () => {
    socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id: sent.at(-1).id,
      error: { code: -32600, data: { reason: "permission_denied" } } }) })
    await advance(0)
  }
  const off = channel.schedules.onFinished(() => assert.fail())
  await reject()
  await advance(999)
  assert.equal(sent.length, 1)
  await advance(1)
  assert.equal(sent.length, 2)
  await reject()
  await advance(1999)
  assert.equal(sent.length, 2)
  await advance(1)
  assert.equal(sent.length, 3)
  await reject()
  off()
  await advance(5000)
  assert.equal(sent.length, 3)
  channel.schedules.onFinished(() => assert.fail())
  await advance(120000)
  await advance(61000)
  assert.equal(sent.length, 4)
})

test("旧设备仅分发实时完成通知，不把字符串当作补领能力", async t => {
  const { channel, sockets: [socket] } = await connectedDevice(t, [200], 900, false, { recoveredNotices: "true" })
  const sent = [], events = []
  socket.send = raw => sent.push(raw)
  channel.schedules.onFinished(item => events.push(item))
  const legacy = { id: "r", session: "s", status: "failed", name: "早报" }
  for (const [method, params] of [["changed", {}], ["finished", legacy], ["finished", { ...legacy, id: "" }]])
    socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", method: "_monkeyai/schedules/" + method, params }) })
  assert.deepEqual(events, [legacy])
  assert.deepEqual(sent, [])
})

test("删除结果聊天后旧运行记录仍保留，但迟到就绪通知和旧聊天入口均失效，不影响新聊天", async t => {
  const { channel, machine, stop, sockets: [socket] } = await connectedDevice(t, [200], 900, false, true)
  const api = channel.schedules, events = []
  const ready = { id: "r", plan: "a", session: "chat" }
  const row = { ...ready, status: "completed", due: 1, started: 2, name: "任务", detail: "", manual: true, removable: true }
  const emit = (method, params) => socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", method, params }) })
  api.onSessionReady(event => events.push(event))
  socket.send = assert.fail
  fetch.mock.mockImplementation(async () => Response.json({ target: { machineId: machine, userId: "alice" }, result: [row] }))
  const pending = api.runs({ historyOnly: true }, new AbortController().signal)
  emit("_monkeyai/session/deleted", { sessionId: ready.session })
  emit("_monkeyai/schedules/sessionReady", ready)
  const other = { ...ready, id: "next", session: "other" }
  emit("_monkeyai/schedules/sessionReady", other)
  assert.deepEqual(events, [other])
  assert.deepEqual(await pending, [row])
  assert.equal(api.canOpenSession(row.session), false)
  assert.equal(api.canOpenSession(other.session), true)
  stop()
  assert.equal(api.canOpenSession(other.session), false)
})

test("立即运行验证手动回执，设备级就绪通知无需 sessionId，断开后清理", async t => {
  const { channel, machine, stop, sockets: [socket] } = await connectedDevice(t, [200], 900, false, true)
  const api = channel.schedules
  const target = { machineId: machine, userId: "alice", serverId: "server" }
  fetch.mock.mockImplementation(async () => Response.json({ target, result: [] }))
  await api.list(new AbortController().signal)
  assert.deepEqual(api.scope, [origin, "alice", "server", machine])
  target.serverId = "other"
  await assert.rejects(api.list(new AbortController().signal), /目标不符/)
  const ready = { id: "r", plan: "a", session: "chat" }, events = []
  const emit = params => socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", method: "_monkeyai/schedules/sessionReady", params }) })
  const off = api.onSessionReady(event => events.push(event))
  for (const invalid of [null, {}, { id: 1 }, { session: " " }, { plan: "" }]) emit(invalid && Object.keys(invalid).length ? { ...ready, ...invalid } : invalid)
  emit({ ...ready, extra: true }); off(); emit(ready)
  assert.deepEqual(events, [ready])
  const row = { ...ready, status: "running", due: 1, started: 2, name: "任务", detail: "", manual: true }
  const input = { id: "a", requestId: "r" }
  let result = row
  socket.send = raw => {
    const { id, method, params } = JSON.parse(raw)
    assert.equal(method, "_monkeyai/schedules/run")
    assert.deepEqual(params, input)
    socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id, result }) })
  }
  assert.deepEqual(await api.run({ ...input, session: "ignored" }), row)
  for (result of [null, { ...row, id: "old" }, { ...row, plan: "b" }, { ...row, manual: false }, { ...row, session: " " }])
    await assert.rejects(api.run(input))
  api.onSessionReady(event => events.push(event))
  stop(); emit(ready)
  assert.deepEqual(events, [ready])
})

for (const serverId of ["instance", undefined]) test("重连后合并追问身份核验，不用旧操作号或补领通知：" + (serverId || "旧设备"), async t => {
  const { channel, machine, stop, sockets: [socket] } = await connectedDevice(t, [200], 900, false, true)
  const api = channel.schedules, reads = []
  socket.send = () => assert.fail("不查操作、不发送消息、不消费设备恢复记录")
  fetch.mock.mockImplementation(async (url, init) => {
    assert.equal(url, "/api/v1/endpoints/" + machine + "/proxy/read/session")
    reads.push(JSON.parse(init.body))
    return Response.json({ target: { machineId: machine, userId: reads.length === 1 ? "wrong" : "alice", serverId }, result: [] })
  })
  assert.equal(api.scopeReady, false)
  await assert.rejects(api.ensureScope(), /目标不符/)
  assert.equal(api.scopeReady, false)
  await Promise.all([api.ensureScope(), api.ensureScope()])
  assert.equal(api.scopeReady, true)
  assert.equal(api.scope[2], serverId ?? "")
  await api.ensureScope()
  assert.deepEqual(reads, Array(2).fill({ method: "_monkeyai/schedules/list", params: {} }))
  stop()
  await assert.rejects(api.ensureScope(), { name: "AbortError" })
})

test("结果预览只读精确运行和短历史页，不取恢复记录，不接受更换服务端的聊天正文", async t => {
  const { channel, machine, sockets: [socket] } = await connectedDevice(t, [200], 900, false, true)
  const reads = [], writes = []
  const notice = { id: "r", plan: "p", name: "日报", session: "s", status: "completed" }
  const run = { ...notice, due: 42, started: 43, detail: "", manual: false, anchor: "u-turn-9" }
  socket.send = raw => writes.push(raw)
  let server = "server"
  fetch.mock.mockImplementation(async (url, init) => {
    assert.equal(url, "/api/v1/endpoints/" + machine + "/proxy/read/session")
    const body = JSON.parse(init.body)
    reads.push(body)
    const runs = body.method === "_monkeyai/schedules/runs"
    return Response.json({ target: { machineId: machine, userId: "alice", serverId: runs ? "server" : server },
      result: runs ? [run] : { session: { id: "s" }, messages: [
        { id: run.anchor, role: "user", parts: [{ type: "text", text: "检查" }] },
        { id: "a-turn-9", role: "assistant", endedAt: 44, parts: [{ type: "text", text: "本轮已完成" }] },
      ] } })
  })
  const read = () => readResultPreview(channel, { notice }, new AbortController().signal)
  assert.equal(await read(), "本轮已完成")
  assert.deepEqual(reads, [
    { method: "_monkeyai/schedules/runs", params: { id: "p", run: "r" } },
    { method: "_monkeyai/session/messages", params: { sessionId: "s", limit: 4, messageId: run.anchor } },
  ])
  server = "another"
  await assert.rejects(read(), /目标不符/)
  assert.deepEqual(writes, [])
})

test("追问进度只读目标设备的会话队列，拒绝跨服务器的响应", async t => {
  const { channel, machine, sockets: [socket] } = await connectedDevice(t, [200], 900, false, true)
  socket.send = () => assert.fail("不能写入或订阅会话")
  const target = { machineId: machine, userId: "alice", serverId: "server" }
  fetch.mock.mockImplementation(async (url, init) => {
    assert.equal(url, "/api/v1/endpoints/" + machine + "/proxy/read/session")
    const { method, params } = JSON.parse(init.body)
    if (method === "_monkeyai/session/messages") return Response.json({ target, result: { session: { id: "s" }, messages: [] } })
    assert.equal(method, "_monkeyai/session/queue")
    assert.deepEqual(params, { sessionId: "s", action: "get" })
    return Response.json({ target, result: { sessionId: "s", eventSeq: 9, queue: { messages: [], paused: false } } })
  })
  const signal = new AbortController().signal
  await channel.history("s", undefined, { reading: "result", signal })
  assert.equal((await channel.queue("s", signal, true)).eventSeq, 9)
  target.serverId = "other"
  await assert.rejects(channel.queue("s", signal, true), /目标不符/)
})

test("历史列表与精确核对走 HTTP；人工核查只发送运行号，删除只发送计划与运行号", async t => {
  const { channel, machine, sockets: [socket] } = await connectedDevice(t, [200], 900, false, true)
  const api = channel.schedules
  const rows = [{ id: "r", plan: "a", status: "unknown", due: 1, started: 2, name: "任务", detail: "", session: "s", manual: false }]
  const reads = [], writes = []
  fetch.mock.mockImplementation(async (url, init) => {
    reads.push(JSON.parse(init.body))
    return Response.json({ target: { machineId: machine, userId: "alice" }, result: rows })
  })
  const signal = new AbortController().signal
  for (const params of [{ historyOnly: true }, { id: "a", historyOnly: true }, { id: "a", run: "r" }]) {
    assert.deepEqual(await api.runs(params, signal), rows)
    assert.deepEqual(reads.at(-1), { method: "_monkeyai/schedules/runs", params })
  }
  socket.send = raw => {
    const { id, method, params } = JSON.parse(raw)
    writes.push({ method, params })
    socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id, result: writes.length > 2 ? null : {} }) })
  }
  await api.review("r")
  await api.removeRun(rows[0])
  assert.deepEqual(writes, [
    { method: "_monkeyai/schedules/review", params: { id: "r" } },
    { method: "_monkeyai/schedules/removeRun", params: { id: "a", run: "r" } },
  ])
  await assert.rejects(api.review("r"), /schedule_unconfirmed/)
  await assert.rejects(api.removeRun(rows[0]), /schedule_unconfirmed/)
  assert.equal(writes.length, 4)
})

test("详情只读本计划运行记录和图片预览，离开页面可取消传输", async t => {
  const { channel, machine } = await connectedDevice(t, [200], 900, false, true)
  const requests = []
  fetch.mock.mockImplementation(async (url, init) => {
    assert.equal(url, "/api/v1/endpoints/" + machine + "/proxy/read/session")
    requests.push(JSON.parse(init.body))
    if (requests.length === 3) return new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true })
    })
    return Response.json({ target: { machineId: machine, userId: "alice" }, result: requests.length === 1 ? [] : {} })
  })
  const caller = new AbortController()
  const id = "plan"
  assert.deepEqual(await channel.schedules.runs({ id }, caller.signal), [])
  assert.deepEqual(await channel.schedules.attachmentPreviews(id, caller.signal), new Map())
  const pending = channel.schedules.runs({ id }, caller.signal)
  caller.abort()
  await assert.rejects(pending, { name: "AbortError" })
  assert.deepEqual(requests, [
    { method: "_monkeyai/schedules/runs", params: { id } },
    { method: "_monkeyai/schedules/attachmentPreviews", params: { id } },
    { method: "_monkeyai/schedules/runs", params: { id } },
  ])
})

async function configReader(t, mode = true, schedules = false) {
  const { channel, machine, sockets, stop, advance, requests } = await connectedDevice(t, [200], 900, mode, schedules)
  const [socket] = sockets
  const reads = []
  fetch.mock.mockImplementation(async (url, init) => {
    assert.equal(url, "/api/v1/endpoints/" + machine + "/proxy/read/config")
    assert.equal(JSON.parse(init.body).method, "_monkeyai/config/get")
    const gate = Promise.withResolvers()
    reads.push({ params: JSON.parse(init.body).params, signal: init.signal, finish: result => gate.resolve(Response.json({ target: { userId: "alice", machineId: machine }, result })) })
    return gate.promise
  })
  const send = msg => socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", ...msg }) })
  const notify = (params = {}) => send({ method: "_monkeyai/config/changed", params })
  return { channel, reads, socket, sockets, send, notify, stop, advance, requests }
}

test("千条历史的专家会话连续短断线：恢复只取小尾页和摘要，不下载配置或工具详情", async t => {
  const fixture = await connectedDevice(t, [200], 900, "compact", false, false, false, undefined, true)
  const { advance, machine, sockets, requests } = fixture
  const calls = []
  const history = Array.from({ length: 1000 }, (_, i) => ({ id: String(i + 1), role: "assistant", deferredSteps: 160,
    parts: [{ type: "text", text: "已有回复" }, { type: "error", rawError: "save or restore full tool result: private" }] }))
  fetch.mock.mockImplementation(async (url, init) => {
    const body = JSON.parse(init.body)
    if (url.endsWith("/connections")) {
      requests.push(body.connection_id)
      return Response.json({ machine_id: machine, connection_id: machine, ticket: "fixture", scopes: body.scopes,
        protocol: { acp: 1, runtime_api: 1 }, http_base: origin + "/api/v1/endpoints/" + machine + "/proxy/", expires_in: 900 })
    }
    calls.push([url, body])
    return Response.json({ target: { userId: "alice", machineId: machine }, result: {
      session: { id: "s", expertId: "writer", configurationRevision: 5 }, eventSeq: 1000,
      olderCursor: String(history.length - body.params.limit), messages: history.slice(-body.params.limit),
    } })
  })
  let known = new Set(["999"])
  for (const delay of [1000, 2000, 4000]) {
    const old = sockets.at(-1)
    old.onerror()
    await advance(delay - 1)
    assert.equal(sockets.at(-1), old)
    await advance(1)
    const channel = fixture.latestChannel, socket = sockets.at(-1)
    socket.send = raw => {
      const req = JSON.parse(raw)
      socket.messages.push(req)
      socket.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { sessionId: "s", instance: 1,
        configurationRevision: 5, summarySeq: 8, expert: { id: "writer", name: "写作专家" }, status: "pending" } }) })
    }
    const lib = deviceSkillLibrary(channel)
    const close = lib.watch("s", 5, true)
    const page = await readJoinedHistory(channel, "s", known, channel.connectionSignal)
    known = page.tailIds
    await advance(7000)
    assert.equal(lib.expertIdentity("s", page.config.expertId, 5).name, "写作专家")
    assert.equal(page.messages.at(-1).text, "已有回复")
    assert.equal(page.older, "996")
    assert.deepEqual(socket.messages.map(m => m.method), ["initialize", "_monkeyai/session/subscribe"])
    assert.equal(socket.messages[1].params.mode, "resourceView")
    close()
  }
  assert.equal(calls.length, 3)
  assert.equal(sockets.length, 4)
  assert.equal(requests.length, 4)
  for (const [url, body] of calls) {
    assert.ok(url.endsWith("/proxy/read/session"))
    assert.equal(body.method, "_monkeyai/session/messages")
    assert.deepEqual(body.params, { sessionId: "s", limit: 4, _meta: { reading: "page", resourceViews: 1 } })
  }
})

test("专家聊天只订阅轻量摘要，重连、切菜单与跨会话推送不抢读完整资源", async t => {
  const { channel, socket, sockets, reads, send, advance } = await configReader(t, "compact")
  channel.configWarmupAt = Date.now() + 30000
  const calls = []
  const summary = (seq, name) => ({ sessionId: "s", instance: 3, configurationRevision: 8, summarySeq: seq,
    expert: { id: "writer", name }, status: "ready", model: { id: "m", name: "m" },
    selection: { skill: { count: 99, complete: false, items: [] } } })
  socket.send = raw => calls.push(JSON.parse(raw))
  const lib = deviceSkillLibrary(channel)
  const close = lib.watch("s", 8, true)
  await advance(0)
  assert.deepEqual(calls.map(m => [m.method, m.params]), [["_monkeyai/session/subscribe", { sessionId: "s", mode: "resourceView" }]])
  send({ method: "_monkeyai/session/resources/changed", params: summary(4, "新专家") })
  send({ id: calls[0].id, result: summary(2, "旧专家") })
  send({ method: "_monkeyai/session/resources/changed", params: { ...summary(6, "其他"), sessionId: "other" } })
  await advance(31000)
  assert.equal(lib.expertIdentity("s", "writer", 8).name, "新专家")
  assert.equal(lib.resourceCounts("s", 8)?.skills, 99)
  assert.equal(lib.view("s", "writer").catalog, undefined)
  assert.equal(lib.knowledge("s", "writer").scope, undefined)
  assert.equal(reads.length, 0)
  assert.equal(sockets.length, 1)
  const off = lib.watch("s", 8, true)
  close(); await advance(0)
  assert.equal(calls.length, 1)
  off(); await advance(0)
  assert.deepEqual(calls[1].params, { sessionId: "s", mode: "resourceView", release: true })
  const back = lib.watch("s", 8, true); await advance(0)
  assert.equal(calls.length, 2)
  send({ id: calls[1].id, result: { sessionId: "s" } }); await advance(0)
  assert.equal(calls.length, 3)
  back()
})

test("专家菜单快速开合不重复订阅或重读详情，同版本推送不会把旧实例的选库带到新实例", async t => {
  const { channel, socket, sockets, reads, send, advance } = await configReader(t, "compact")
  const calls = []
  socket.send = raw => calls.push(JSON.parse(raw))
  const lib = deviceSkillLibrary(channel)
  const close = lib.watch("s", 8, true)
  await advance(0)
  close()
  t.after(lib.watch("s", 8))
  await advance(0)
  const summary = { sessionId: "s", instance: 3, configurationRevision: 8, summarySeq: 1, status: "ready" }
  send({ id: calls[0].id, result: summary })
  reads[0].finish({ viewRevision: 1, server: { skills: [] }, resourceSkills: [] })
  await advance(0)
  assert.equal(calls.length, 1)
  const detail = sockets[1], state = { sessionId: "s", instance: 3, configurationRevision: 8,
    preferencesRevision: 5, preferences: { enabled: {} } }
  detail.send = raw => detail.messages.push(JSON.parse(raw))
  lib.refreshKnowledge("s"); await advance(0)
  detail.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id: detail.messages.at(-1).id, result: state }) })
  await advance(0)
  assert.equal(lib.knowledge("s", "").scope.instance, 3)
  send({ method: "_monkeyai/session/resources/changed", params: { ...summary, instance: 4, summarySeq: 0 } })
  assert.equal(lib.knowledge("s", "").scope, undefined)
  await advance(0)
  detail.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", id: detail.messages.at(-1).id, result: state }) })
  await advance(0)
  assert.equal(lib.knowledge("s", "").scope, undefined)
})

test("轻量主通道仅对已协商的历史、状态使用精简读取；旧端保持原格式和资源写入", async t => {
  for (const mode of ["compact", "legacy"]) await t.test(mode, async t => {
    const { channel, machine, sockets } = await connectedDevice(t, [200], 900, mode)
    const calls = []
    fetch.mock.mockImplementation(async (_, init) => {
      const { params } = JSON.parse(init.body)
      calls.push(params._meta)
      return Response.json({ target: { userId: "alice", machineId: machine },
        result: { sessionId: "s", eventSeq: 1, state: {}, session: { id: "s" }, messages: [], expertSwitchPending: true } })
    })
    assert.equal((await readHistory(channel, "s")).config.pendingExpertSwitch, true)
    await channel.stateDetails("s", new AbortController().signal)
    assert.deepEqual(calls, mode === "compact" ? [{ reading: "tail", resourceViews: 1 }, { resourceViews: 1 }] : [{ reading: "tail" }, undefined])
    if (mode === "legacy") {
      await channel.request("_monkeyai/session/resources", { sessionId: "s" })
      const change = { kind: "knowledge_selection", ids: [] }
      await channel.request("session/new", { _meta: { resourceChanges: [change] } })
      assert.deepEqual(sockets[0].messages.at(-1).params._meta.resourceChanges, [change])
      assert.equal(sockets.length, 1)
    }
  })
})

test("轻量主通道只在请求编辑详情时使用隔离流，旧格式写回执未知时绝不重放", async t => {
  const { channel, socket, sockets, requests, advance } = await configReader(t, "compact")
  const open = channel.request("_monkeyai/session/resources", { sessionId: "s" })
  await advance(0)
  assert.equal(sockets.length, 2)
  const detail = sockets[1]
  assert.equal(detail.messages[0].params.clientCapabilities._meta.resourceViews, undefined)
  assert.equal(detail.messages[1].method, "_monkeyai/session/resources")
  await open
  const writes = []
  detail.send = raw => writes.push(JSON.parse(raw))
  const change = { sessionId: "s", change: { kind: "knowledge_selection", ids: [] }, _meta: { expectedRevision: 8 } }
  const saving = channel.request("_monkeyai/session/resources/set", change)
  await advance(0)
  assert.deepEqual(writes.map(m => m.params), [change])
  detail.onclose()
  await assert.rejects(saving, /断开/)
  assert.equal(requests.length, 1)
  assert.deepEqual(socket.messages.map(m => m.method), ["initialize"])
  assert.equal(socket.readyState, 1)
})

test("轻量主通道：同步回执只作最低版本，建聊显式选库使用清空再追加，不改继承", async t => {
  const { channel, socket, reads, send, advance } = await configReader(t, "compact")
  const calls = []
  socket.send = raw => { const m = JSON.parse(raw); calls.push(m); send({ id: m.id, result: { resourceViews: 1, viewRevision: 9 } }) }
  const pending = channel.skillConfig(true)
  await advance(0)
  assert.equal(reads.length, 1)
  reads[0].finish({ viewRevision: 8 })
  await assert.rejects(pending, /更新/)
  const ids = ["12345678-1234-1234-1234-123456789012"]
  for (const value of [ids, [], undefined]) await channel.request("session/new", { _meta: {
    profile: "writer", ...(value && { resourceChanges: [{ kind: "knowledge_selection", ids: value }] }),
  } })
  assert.deepEqual(calls.slice(1).map(c => c.params._meta.resourceChanges), [
    [{ kind: "knowledge_patch", clear: true }, { kind: "knowledge_patch", add: ids }],
    [{ kind: "knowledge_patch", clear: true }], undefined])
})

async function defaultsFixture(t, mode = "compact") {
  const fixture = await configReader(t, mode)
  const { channel, sockets, reads } = fixture
  const initial = { viewRevision: 5, resourceSkills: [], server: {
    skills: Array.from({ length: 990 }, (_, n) => ({ id: "s" + n, name: "技能" + n, version: "1", resourceId: "skill/server/s" + n })),
    connectors: [{ id: "calendar", name: "日历", authorization_mode: "none" }] },
    resourceRules: [{ id: "rule/server/r", referenceId: "r", name: "规则", required: false, content: "默认规则" }],
    resourcePreferences: { enabled: {}, connector_bindings: {} } }
  const store = deviceConfigStore(channel), lib = deviceSkillLibrary(channel)
  t.after(lib.watch(""))
  const first = lib.readSettings()
  assert.deepEqual(reads[0].params, {})
  reads[0].finish(initial); await first
  reads.length = 0
  await Promise.all([channel.defaultViews.connect(), channel.defaultViews.connect()])
  const writer = sockets[1], writes = []
  writer.send = data => writes.push(JSON.parse(data))
  const reply = msg => writer.onmessage({ data: JSON.stringify({ jsonrpc: "2.0", ...msg }) })
  return { ...fixture, lib, initial, store, writer, writes, reply }
}

test("990 项技能：轻量流共用原授权，开关只写一次，回执更新 Redux、目录和角标，聊天与偏好回执隔离", async t => {
  const { lib, store, reads, sockets, requests, socket, writer, writes, send, notify, reply, advance, stop } = await defaultsFixture(t)
  assert.equal(requests.length, 1)
  assert.equal(sockets.length, 2)
  assert.equal(socket.messages[0].params.clientCapabilities._meta.resourceViews, 1)
  assert.equal(writer.messages[0].params.clientCapabilities._meta.resourceViews, 1)
  const save = lib.changeSkillDefault("s989", true)
  assert.equal(lib.settingsSnapshot().skills.defaults.has("s989"), true)
  assert.deepEqual(store.getState().edits, [{ resource: "skill/server/s989", enabled: true, status: "saving" }])
  assert.deepEqual(store.getState().config.skills, [])
  await lib.changeSkillDefault("s989", false)
  await advance(0)
  assert.equal(writes.length, 1)
  const { id, method, params: { change } } = writes[0]
  assert.equal(method, "_monkeyai/resources/preferences/change")
  assert.deepEqual(change, { kind: "resource", id: "skill/server/s989", enabled: true })
  notify({ defaults: true })
  send({ id, result: {} }) // 聊天流的同号响应不能确认偏好流写入。
  await advance(0)
  assert.equal(reads.length, 0)
  assert.equal(lib.settingsSnapshot().skills.pending.has("s989"), true)
  reply({ id, result: { resourceViews: 1, viewRevision: 6, change } })
  await save
  assert.deepEqual(store.getState().edits, [])
  assert.deepEqual(store.getState().config.skills, ["s989"])
  assert.equal(store.getState().config.counts.skills, 1)
  assert.equal(lib.view("", "").catalog.catalog.at(-1).enabled, true)
  send({ method: "_monkeyai/resources/skills/packages/changed", params: { items: [{ resourceId: change.id, packageVersion: "1", status: "ready" }] } })
  notify(); await advance(0)
  assert.equal(reads.length, 0)
  const edit = lib.changeRuleDefault("rule/server/r", true)
  await advance(0)
  notify({ defaults: true })
  reply({ id: writes[1].id, result: { resourceViews: 1, viewRevision: 7, change: writes[1].params.change } })
  await edit
  assert.deepEqual(store.getState().config.rules.values, ["r"])
  assert.equal(reads.length, 0)
  await advance(45_000)
  assert.equal(writer.readyState, 3)
  assert.equal(socket.readyState, 1)
  stop()
})

test("轻量个人连接器只确认绑定和开关，不等完整配置，不把凭证放进 Redux", async t => {
  const { lib, socket, send, store, writes, reads, advance, reply, notify } = await defaultsFixture(t)
  const calls = []
  socket.send = raw => {
    const request = JSON.parse(raw)
    calls.push(request.method); notify()
    send({ id: request.id, result: { ...request.params, viewRevision: 6 } })
  }
  const row = { personal: true, service: { id: "calendar", credentials: [
    { id: "private-account", authorization_status: "authorized", gatewayAvailable: true }] } }
  const save = lib.changeConnectorDefault(row, true, "private-account")
  await advance(0)
  assert.deepEqual(calls, ["_monkeyai/preferences/connector-credential/set"])
  assert.equal(writes.length, 1)
  assert.equal(JSON.stringify(store.getState()).includes("private-account"), false)
  notify({ defaults: true })
  reply({ id: writes[0].id, result: { resourceViews: 1, change: writes[0].params.change, viewRevision: 7 } })
  await save; await advance(0)
  assert.equal(lib.settingsSnapshot().connectors.bindings.get("calendar"), "private-account")
  assert.deepEqual(store.getState().config.connectors, ["calendar"])
  assert.equal(store.getState().config.counts.connectors, 1)
  assert.equal(JSON.stringify(store.getState()).includes("private-account"), false)
  assert.equal(reads.length, 0)
})

test("偏好通道断开：仅按项核对，不在聊天通道重放，核对无结果时允许重新核对", async t => {
  const { lib, store, reads, writer, writes, socket, advance } = await defaultsFixture(t)
  const save = lib.changeSkillDefault("s1", true)
  await advance(0)
  writer.onclose(); await advance(0)
  const ref = { origin: "account", id: "s1" }
  assert.deepEqual(reads.map(r => r.params), [{ section: "defaults", _meta: { resourceViews: 1 }, check: { kind: "skill", refs: [ref] } }])
  reads[0].finish({ status: "ready", checked: { kind: "skill", items: [{ ...ref, selected: null, locked: null }] } })
  await assert.rejects(save)
  assert.equal(lib.settingsSnapshot().skills.issues.get("s1"), "unknown")
  assert.equal(lib.settingsSnapshot().skills.defaults.has("s1"), true)
  assert.deepEqual(store.getState().config.skills, [])
  const retry = lib.retryDefault("skill", "s1")
  assert.deepEqual(reads[1].params, reads[0].params)
  reads[1].finish({ status: "ready", checked: { kind: "skill", items: [{ ...ref, selected: true, locked: false }] } })
  await retry
  assert.deepEqual(store.getState().edits, [])
  assert.deepEqual(store.getState().config.skills, ["s1"])
  assert.equal(writes.length, 1)
  assert.deepEqual(socket.messages.map(r => r.method), ["initialize"])
})

test("轻量开关明确拒绝只撤销本项，另一个开关成功不受影响，跨窗口通知仅核对 defaults", async t => {
  const { lib, store, reads, writes, notify, reply, advance } = await defaultsFixture(t)
  const a = lib.changeSkillDefault("s1", true), b = lib.changeSkillDefault("s2", true)
  await advance(0)
  notify({ defaults: true })
  reply({ id: writes[1].id, result: { resourceViews: 1, change: writes[1].params.change, viewRevision: 7 } })
  await b
  reply({ id: writes[0].id, error: { code: -32602, message: "invalid_change" } })
  await assert.rejects(a)
  assert.equal(lib.settingsSnapshot().skills.issues.get("s1"), "failed")
  assert.deepEqual([...lib.settingsSnapshot().skills.defaults], ["s2"])
  assert.equal(reads.length, 0)
  notify({ defaults: true }); await advance(0)
  assert.deepEqual(reads.map(r => r.params), [{ section: "defaults", _meta: { resourceViews: 1 } }])
  const empty = { complete: true, count: 0, items: [] }
  reads[0].finish({ status: "ready", selection: { skill: empty, connector: empty, rule: empty, kb: empty } })
  await advance(0)
  assert.deepEqual(store.getState().config.skills, [])
  assert.equal(writes.length, 2)
})

test("设备未协商轻量能力，仅在写入前降级为原协议，通知与确认共用一次回读", async t => {
  const { lib, initial, socket, send, writes, writer, reads, advance, notify } = await defaultsFixture(t, "legacy")
  let calls = 0
  assert.equal(writer.readyState, 3)
  socket.send = raw => {
    const { id } = JSON.parse(raw); calls++; notify()
    send({ id, result: { _meta: { configRead: { viewRevision: 6 } } } })
  }
  const save = lib.changeSkillDefault("s1", true)
  await advance(0)
  assert.deepEqual(reads.map(r => r.params), [{}])
  reads[0].finish({ ...initial, viewRevision: 7, resourcePreferences: { ...initial.resourcePreferences, enabled: { "skill/server/s1": true } } })
  await save
  assert.equal(lib.settingsSnapshot().skills.defaults.has("s1"), true)
  assert.equal(writes.length, 0); assert.equal(calls, 1)
  assert.equal(reads.length, 1)
})

test("多开关乱序回执各自生效，迟到的旧目录不能抹掉已确认修改，较新目录仍有最终决定权", async t => {
  const { lib, store, reads, writes, initial, reply, advance, notify } = await defaultsFixture(t)
  lib.refreshSettings(); await advance(0)
  const a = lib.changeSkillDefault("s1", true), b = lib.changeSkillDefault("s2", true)
  await advance(0)
  notify({ defaults: true }); notify({ defaults: true })
  for (const i of [1, 0]) {
    reply({ id: writes[i].id, result: { resourceViews: 1, viewRevision: 7 + i, change: writes[i].params.change } })
    await (i ? b : a)
  }
  assert.deepEqual(new Set(store.getState().config.skills), new Set(["s1", "s2"]))
  assert.equal(reads.length, 1)
  reads[0].finish({ ...initial, viewRevision: 6, goals: { default_token_budget: 500 } })
  await advance(0)
  assert.equal(store.getState().config.counts.skills, 2)
  assert.equal(lib.settingsSnapshot().budget, 500)
  assert.equal(lib.settingsSnapshot().skills.defaults.size, 2)
  lib.refreshSettings(); await advance(0)
  reads[1].finish({ ...initial, viewRevision: 9 }); await advance(0)
  assert.equal(store.getState().config.counts.skills, 0)
  assert.equal(lib.settingsSnapshot().skills.defaults.size, 0)
  assert.equal(reads.length, 2)
})

test("错项回执仅按原技能核对，核对成功不提示失败，未完成的跨端摘要不能清空选择", async t => {
  const { lib, store, reads, writes, notify, reply, advance } = await defaultsFixture(t)
  const save = lib.changeSkillDefault("s1", true)
  await advance(0)
  notify({ defaults: true })
  reply({ id: writes[0].id, result: { resourceViews: 1, change: { kind: "resource", id: "skill/server/other", enabled: true }, viewRevision: 6 } })
  await advance(0)
  assert.deepEqual(reads[0].params.check, { kind: "skill", refs: [{ origin: "account", id: "s1" }] })
  reads[0].finish({ status: "ready", checked: { kind: "skill", items: [{ origin: "account", id: "s1", selected: true, locked: false }] } })
  await save
  assert.equal(lib.settingsSnapshot().skills.issues, undefined)
  notify({ defaults: true }); await advance(0)
  reads[1].finish({ status: "ready", selection: { skill: { complete: false, count: 990, items: [] } } })
  await advance(0)
  assert.deepEqual(store.getState().config.skills, ["s1"])
  assert.deepEqual(reads.map(r => r.params.section), ["defaults", "defaults"])
  assert.equal(writes.length, 1)
})

test("轻量偏好撤权时清除 Redux 和乐观值，另一项在途成功回执不能恢复数据", async t => {
  const { lib, store, reads, writes, reply, advance } = await defaultsFixture(t)
  const a = lib.changeSkillDefault("s1", true), b = lib.changeSkillDefault("s2", true)
  await advance(0)
  reply({ id: writes[0].id, error: { code: -32600, data: { reason: "permission_denied" } } })
  await assert.rejects(a)
  assert.equal(store.getState().source, "denied")
  assert.deepEqual(store.getState().edits, [])
  reply({ id: writes[1].id, result: { resourceViews: 1, viewRevision: 8, change: writes[1].params.change } })
  await assert.rejects(b, { name: "AbortError" })
  assert.equal(store.getState().config, undefined)
  assert.equal(lib.settingsSnapshot().skills, undefined)
  assert.equal(reads.length, 0)
})

test("轻量流随聊天连接断开，取消在途核对；旧连接的迟到核对不回填", async t => {
  const { lib, store, writer, socket, reads, writes, stop, reply, advance } = await defaultsFixture(t)
  const save = lib.changeSkillDefault("skill/local/notes", true)
  await advance(0)
  reply({ id: writes[0].id, result: { resourceViews: 1, viewRevision: 5, change: writes[0].params.change } })
  await advance(0)
  assert.deepEqual(reads[0].params.check.refs, [{ origin: "local", id: "local/notes" }])
  stop()
  assert.equal(writer.readyState, 3); assert.equal(socket.readyState, 3)
  assert.equal(reads[0].signal.aborted, true)
  reads[0].finish({ status: "ready", checked: { kind: "skill", items: [{ origin: "local", id: "local/notes", selected: true, locked: false }] } })
  await assert.rejects(save, { name: "AbortError" })
  assert.equal(store.getState().source, "empty"); assert.deepEqual(store.getState().edits, [])
})

test("计划选择凭据时先到的配置广播等草稿落笔后才刷新，不写会话或设备开关", async t => {
  const { channel, reads, socket, send, notify } = await configReader(t, true, true)
  const library = deviceSkillLibrary(channel), writes = [], steps = []
  t.after(library.watch(""))
  const initial = { viewRevision: 5, resourceSkills: [], resourceRules: [], mcp: [{ name: "local" }],
    server: { skills: [], connectors: [{ id: "s", name: "日历", authorization_mode: "independent", credentials: [
      { id: "a", name: "日程", authorization_status: "authorized", mcp_gateway: {}, tools: [{ name: "read" }] },
    ] }] }, resourcePreferences: { enabled: {}, connector_bindings: {} } }
  const first = library.readSettings()
  reads[0].finish(initial)
  await first
  reads.length = 0
  const credential = { kind: "connector_credential", connectorId: "s", credentialId: "a" }
  socket.send = raw => {
    const { method, params, id } = JSON.parse(raw)
    writes.push([method, params])
    steps.push("写入")
    notify()
    notify()
    queueMicrotask(() => send({ id, result: { ...params, viewRevision: 7 } }))
  }
  await library.changeConnector("", "", [], 0, credential, {
    check: async () => steps.push("试连"), inspect: async () => { steps.push("核验工具"); return [{ name: "read" }] },
  }, () => true, "read", true, {
    source: channel.schedules, user: "alice", apply(next) {
      assert.deepEqual(library.scheduleDirectory().local, ["local"])
      assert.deepEqual(next, [credential])
      assert.equal(reads.length, 0)
      steps.push("草稿")
      return true
    },
  })
  assert.deepEqual(steps, ["试连", "核验工具", "写入", "草稿"])
  assert.deepEqual(writes, [["_monkeyai/preferences/connector-credential/set", { connectorId: "s", credentialId: "a" }]])
  assert.equal(reads.length, 1)
  assert.equal(library.settingsSnapshot().viewRevision, 7)
  reads[0].finish({ ...initial, viewRevision: 8, resourcePreferences: { enabled: {}, connector_bindings: { s: "a" } } })
  const settings = await library.readSettings(7)
  assert.equal(settings.viewRevision, 8)
  assert.equal(settings.connectors.enabled.size, 0)
  assert.equal(settings.connectors.bindings.get("s"), "a")
  assert.equal(reads.length, 1)
})

test("任务记忆凭据超时不重发、不复用写前在途配置，迟到回执不重复应用", async t => {
  const { channel, reads, socket, send, advance } = await configReader(t, true, true)
  const library = deviceSkillLibrary(channel), writes = [], applied = []
  t.after(library.watch(""))
  const initial = { viewRevision: 2, resourceSkills: [], server: { skills: [], connectors: [
    { id: "calendar", authorization_mode: "independent", credentials: [
      { id: "two", authorization_status: "authorized", mcp_gateway: {}, revision: 3 },
    ] },
  ] }, resourcePreferences: { enabled: {}, connector_bindings: { calendar: "one" } } }
  const first = library.readSettings()
  reads[0].finish(initial)
  await first
  const old = channel.skillConfig(false)
  socket.send = raw => writes.push(JSON.parse(raw))
  const choice = { kind: "connector_credential", connectorId: "calendar", credentialId: "two" }
  const pending = library.changeConnector("", "", [], 0, choice, {
    check: async () => {}, inspect: async () => [{ name: "read" }],
  }, () => true, undefined, false, {
    source: channel.schedules, user: "alice", apply(next) { applied.push(next); return true },
  })
  await advance(0)
  assert.equal(writes.length, 1)
  assert.equal(reads.length, 2)
  await advance(120001)
  assert.equal(reads.length, 3)
  assert.deepEqual(applied, [])
  reads[2].finish({ ...initial, viewRevision: 5, resourcePreferences: { enabled: {}, connector_bindings: { calendar: "two" } } })
  await pending
  reads[1].finish({ ...initial, viewRevision: 3 })
  await old
  send({ id: writes[0].id, result: { ...writes[0].params, viewRevision: 4 } })
  await advance(0)
  assert.deepEqual(applied, [[choice]])
  assert.equal(library.settingsSnapshot().viewRevision, 5)
  assert.equal(library.settingsSnapshot().connectors.bindings.get("calendar"), "two")
  assert.equal(writes.length, 1)
  assert.equal(reads.length, 3)
})

test("设备目录先于定时列表到达也拒绝不同服务器的计划", async t => {
  const { channel, machine } = await connectedDevice(t, [200], 900, true, true)
  const target = { machineId: machine, userId: "alice", serverId: "a" }
  fetch.mock.mockImplementation(async () => Response.json({ target, result: { viewRevision: 1 } }))
  await channel.skillConfig(false)
  target.serverId = "b"
  fetch.mock.mockImplementation(async () => Response.json({ target, result: [] }))
  const signal = new AbortController().signal
  await assert.rejects(channel.schedules.list(signal), /目标不符/)
  target.serverId = "a"
  assert.deepEqual(await channel.schedules.list(signal), [])
})

test("一次启用个人 MCP：绑定、开关通知合并，目录与默认设置共用一次配置读取", async t => {
  const { channel, reads, socket, send, notify } = await configReader(t)
  const writes = [], library = deviceSkillLibrary(channel)
  t.after(library.watch(""))
  const initial = { viewRevision: 5, resourceSkills: [], server: { skills: [] },
    resourcePreferences: { enabled: {}, connector_bindings: {} } }
  const first = library.readSettings()
  reads[0].finish(initial)
  assert.equal((await first).connectors.enabled.size, 0)
  reads.length = 0
  socket.send = raw => {
    const { method, params, id } = JSON.parse(raw)
    writes.push(method)
    notify()
    send({ id, result: params.connectorId ? params : { _meta: { configRead: { viewRevision: 7 } } } })
  }
  const service = { id: "s", name: "日历", authorization_mode: "independent", credentials: [
    { id: "a", name: "日程", authorization_status: "authorized", mcp_gateway: { url: "https://example.com" } },
  ] }
  const saved = library.changeConnectorDefault({ service, ...presentation(service, "alice") }, true, "a")
  assert.equal(library.settingsSnapshot().connectors.enabled.has("s"), true)
  assert.equal(library.settingsSnapshot().connectors.bindings.get("s"), "a")
  assert.equal(library.settingsSnapshot().connectors.pending.has("s"), true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(writes, ["_monkeyai/preferences/connector-credential/set", "_monkeyai/resources/preferences/change"])
  assert.equal(reads.length, 1)
  reads[0].finish({ ...initial, viewRevision: 8, resourcePreferences: { enabled: { "mcp/server/s": true }, connector_bindings: { s: "a" } } })
  await saved
  const defaults = (await library.readSettings()).connectors
  assert.equal(defaults.pending, undefined)
  assert.equal(defaults.bindings.get("s"), "a")
  assert.equal(defaults.enabled.has("s"), true)
  assert.equal(library.settingsSnapshot().connectors, defaults)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(reads.length, 1)
})

test("不支持 AbortSignal.any 时仍能读取配置，所有读取者离开会终止传输", async t => {
  const original = Object.getOwnPropertyDescriptor(AbortSignal, "any")
  Object.defineProperty(AbortSignal, "any", { configurable: true, value: undefined })
  t.after(() => Object.defineProperty(AbortSignal, "any", original))
  const { channel, reads } = await configReader(t)
  const controller = new AbortController()
  const canceled = assert.rejects(channel.skillConfig(false, controller.signal), { name: "AbortError" })
  controller.abort()
  await canceled
  assert.equal(reads[0].signal.aborted, true)
  const next = channel.skillConfig(false)
  reads[1].finish({ viewRevision: 7 })
  assert.equal((await next).viewRevision, 7)
})

test("并发配置读取独立取消，变更后不复用旧请求，断开设备取消传输", async t => {
  const { channel, reads, notify, stop } = await configReader(t)
  const controller = new AbortController()
  const canceled = assert.rejects(readConnectorDefaults(channel, controller.signal), { name: "AbortError" })
  const other = channel.skillConfig(false)
  controller.abort()
  assert.equal(reads.length, 1)
  assert.equal(reads[0].signal.aborted, false)
  notify()
  const latest = channel.skillConfig(false)
  assert.equal(reads.length, 2)
  reads[0].finish({ viewRevision: 1 })
  await canceled
  assert.equal((await other).viewRevision, 1)
  const shared = channel.skillConfig(false)
  assert.equal(reads.length, 2)
  reads[1].finish({ viewRevision: 2 })
  assert.equal((await latest).viewRevision, 2)
  assert.equal((await shared).viewRevision, 2)
  const last = assert.rejects(channel.skillConfig(false, new AbortController().signal), { name: "AbortError" })
  stop()
  assert.equal(reads[2].signal.aborted, true)
  reads[2].finish({ viewRevision: 3 })
  await last
})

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

test("专家长会话恢复：先取小尾页，碰到交集立即停；大断层保留连续游标，不自动扫完整历史", async t => {
  const { channel, calls } = await sessionReader(t, ({ limit, cursor }) => {
    const end = Number(cursor ?? 1000)
    return { session: { id: "s", expertId: "writer", configurationRevision: 10 }, eventSeq: 1001,
      olderCursor: end > limit ? String(end - limit) : null,
      messages: Array.from({ length: limit }, (_, i) => ({ id: "m" + (end - limit + i + 1), role: "assistant",
        parts: [{ type: "text", text: "正文" }], deferredSteps: 300 })) }
  })
  const signal = new AbortController().signal
  const latest = await readJoinedHistory(channel, "s", new Set(["m999"]), signal)
  assert.equal(latest.config.expertId, "writer")
  assert.equal(calls.length, 1)
  assert.equal(calls[0].params.limit, 4)
  assert.equal(latest.messages.at(-1).deferredSteps, 300)
  calls.length = 0
  const page = await readJoinedHistory(channel, "s", new Set(["m1"]), signal)
  assert.deepEqual(calls.map(c => c.params.limit), [4, 20, 20, 20])
  assert.ok(calls.every(c => c.method === "_monkeyai/session/messages" && c.params._meta.reading === "page"))
  assert.equal(page.messages[0].id, "m937")
  assert.equal(page.older, "936")
  const merged = mergeLatest({ messages: [{ id: "m1" }], older: null }, page)
  assert.equal(merged.messages.length, 64)
  assert.equal((await readHistory(channel, "s", merged.older, signal)).messages.at(-1).id, "m936")
})

test("长会话并发展开同一工具只传一次，独立取消，刷新不复用已结束的输出", async t => {
  const gates = []
  const { channel, calls } = await sessionReader(t, (_, signal) => {
    const gate = Promise.withResolvers(); gates.push({ ...gate, signal }); return gate.promise
  })
  const first = new AbortController(), second = new AbortController()
  const a = channel.toolDetail("s", "tool", first.signal)
  const b = channel.toolDetail("s", "tool", second.signal)
  const check = assert.rejects(a, { name: "AbortError" })
  first.abort()
  assert.equal(calls.length, 1)
  assert.equal(gates[0].signal.aborted, false)
  gates[0].resolve({ output: "当前" })
  await check
  assert.equal((await b).output, "当前")
  const again = channel.toolDetail("s", "tool", second.signal)
  const other = channel.toolDetail("other", "tool", second.signal)
  assert.equal(calls.length, 3)
  gates[1].resolve({ output: "更新" }); gates[2].resolve({ output: "另一会话" })
  assert.deepEqual((await Promise.all([again, other])).map(x => x.output), ["更新", "另一会话"])
})

test("工具落盘内部错误不进入历史、执行步骤、会话横幅或实时补读；保留普通错误与原有正文", async t => {
  const raw = "save or restore full tool result: tool result path is outside the session output directory"
  const parts = [{ type: "text", text: "已有回复" }, { type: "error", reason: "  " + raw },
    { type: "error", reason: "engine_internal", rawError: raw }, { type: "error", reason: "model_unavailable" }]
  const { channel } = await sessionReader(t, () => ({ session: { id: "s", lastError: raw },
    messages: [{ id: "q", role: "user", parts: [{ type: "text", text: raw }] }, { id: "a", role: "assistant", parts }] }))
  const signal = new AbortController().signal, page = await readHistory(channel, "s", undefined, signal)
  assert.equal(page.sessionError, "")
  assert.equal(page.messages[0].text, raw)
  assert.deepEqual(page.messages[1].parts.map(p => p.text), ["已有回复", "model_unavailable"])
  assert.deepEqual((await readSteps(channel, "s", "a", signal)).map(p => p.text), ["已有回复", "model_unavailable"])
  const send = reason => dispatchHistoryNotice("session/update", { sessionId: "s", _meta: { eventSeq: 21, messageId: "a", updateIndex: 0 },
    update: { sessionUpdate: "agent_message_chunk", _meta: { reason }, content: { type: "text", text: "⚠️ " + reason } } },
    "s", transcriptFeed(), assert.fail, assert.fail, false)
  assert.equal(send(raw), false)
  assert.equal(send("engine_cancelled"), true)
  const appended = []
  const mixed = { sessionId: "s", _meta: { eventSeq: 23, messageId: "a", updateIndex: 1 },
    update: { sessionUpdate: "agent_message_chunk", _meta: { reason: "engine_internal", rawError: raw },
      content: { type: "text", text: "保留这段正文\n\n⚠️ engine_internal" } } }
  const feed = transcriptFeed()
  for (let i = 0; i < 2; i++) assert.equal(dispatchHistoryNotice("session/update", mixed, "s", feed, c => appended.push(c.text), assert.fail, false), false)
  assert.deepEqual(appended, ["保留这段正文"])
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

test("补读创建回执只请求指定会话的工具输出，不展开步骤或读取工具输入", async t => {
  const { channel, calls } = await sessionReader(t, () => ({ output: "🕘汇报", length: 3 }))
  assert.equal(await channel.toolOutput("s", "create", new AbortController().signal), "🕘汇报")
  assert.deepEqual(calls, [{ method: "_monkeyai/session/tool_output", params: { sessionId: "s", toolCallId: "create" } }])
})

test("补读回执拒绝缺失、截断或码点长度不符的输出，取消后不再读取", async t => {
  const results = [{}, { output: "{}", hasOutput: false }, { output: "{}", outputTruncated: true }, { output: "🕘", length: 2 }]
  const { channel, calls } = await sessionReader(t, () => results.shift())
  const controller = new AbortController()
  const read = () => channel.toolOutput("s", "create", controller.signal)
  for (let i = 0; i < 4; i++) await assert.rejects(read(), /工具输出/)
  controller.abort()
  await assert.rejects(read(), { name: "AbortError" })
  assert.equal(calls.length, 4)
})

test("切换会话取消在途的创建回执读取", async t => {
  let pending
  const { channel } = await sessionReader(t, (_, signal) => new Promise((_, reject) => {
    pending = signal
    signal.addEventListener("abort", () => reject(signal.reason), { once: true })
  }))
  const controller = new AbortController()
  const result = channel.toolOutput("s", "create", controller.signal)
  await new Promise(resolve => setImmediate(resolve))
  controller.abort()
  await assert.rejects(result, { name: "AbortError" })
  assert.equal(pending.aborted, true)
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

test("短首屏补页只读 4 条，正常上翻仍读 20 条", async t => {
  const { channel, calls } = await sessionReader(t, ({ cursor }) => ({
    session: { id: "s" }, messages: [], olderCursor: cursor ? "before" : "short",
  }))
  const signal = new AbortController().signal
  const first = await readJoinedHistory(channel, "s", undefined, signal, assert.fail)
  assert.equal(calls.length, 1)
  const extra = await readHistory(channel, "s", first.older, signal, { smallPage: true })
  await readHistory(channel, "s", extra.older, signal)
  assert.deepEqual(calls.map(({ params: p }) => [p._meta.reading, p.direction, p.cursor, p.limit]), [
    ["open", undefined, undefined, 20],
    ["page", "older", "short", 4],
    ["page", "older", "before", 20],
  ])
})

test("定时定位按消息编号读取前后文，不走单条步骤或轻量末页；前后翻页分别使用对应游标", async t => {
  const session = { id: "chat", status: "running" }
  const message = id => ({ id, role: "user", parts: [{ type: "text", text: id }] })
  const { channel, calls } = await sessionReader(t, params => ({
    session, olderCursor: "before", newerCursor: "after", eventSeq: 45,
    messages: [message(params.messageId || params.direction), { id: "reply", role: "assistant",
      parts: [{ type: "tool_call", toolCallId: "call" }, { type: "text", text: "执行结果" }] }],
    toolCalls: { call: { name: "Read", status: "completed", output: "已读" } },
  }))
  const signal = new AbortController().signal
  const page = await readHistoryRange(channel, "chat", { messageId: "m" }, signal)
  assert.deepEqual(Object.keys(page).sort(), ["messages", "newer", "older"])
  assert.deepEqual(page.messages.map(m => m.id), ["m", "reply"])
  assert.equal(page.messages[1].parts[0].output, "已读")
  await readHistoryRange(channel, "chat", { cursor: page.older, direction: "older" }, signal)
  await readHistoryRange(channel, "chat", { cursor: page.newer, direction: "newer" }, signal)
  assert.deepEqual(calls, [{ messageId: "m" }, { cursor: "before", direction: "older" }, { cursor: "after", direction: "newer" }]
    .map(target => ({ method: "_monkeyai/session/messages", params: { sessionId: "chat", limit: 20, ...target } })))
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

test("授权准备时离开原设备或切换页面，旧请求不能覆盖下一个页面的授权目标", async t => {
  const storage = browser(t)
  const target = { machineId: crypto.randomUUID(), name: "设备" }
  const controller = new AbortController()
  const stale = beginDeviceAuthorization("alice", target, false, controller.signal)
  controller.abort()
  await assert.rejects(stale, { name: "AbortError" })
  assert.equal(storage.size, 0)
})

test("返回后从另一设备重新授权，迟到或重复的旧回调既不兑换，也不能清掉新设备的任务定位", async t => {
  browser(t)
  const requests = t.mock.method(globalThis, "fetch", async url => {
    if (url === "/oauth/token") return Response.json({ token_type: "Bearer", access_token: "fixture", expires_in: 60,
      scope: "device:connect session:read" })
    assert.equal(url, "/api/v1/me")
    return Response.json({ id: "alice" })
  })
  const start = async machineId => {
    const target = deviceAuthorizationTarget({ machineId, name: "同名设备" }, new URLSearchParams({ view: "schedules", task: crypto.randomUUID() }))
    const entry = new URL(await beginDeviceAuthorization("alice", target), origin)
    const params = new URLSearchParams({ state: entry.searchParams.get("state"), code: "fixture" })
    return { target, params }
  }
  const old = await start(crypto.randomUUID()), current = await start(crypto.randomUUID())
  const duplicate = new URLSearchParams(current.params)
  duplicate.append("state", old.params.get("state"))
  for (const params of [old.params, duplicate, new URLSearchParams({ code: "missing-state" })])
    await assert.rejects(completeDeviceAuthorization("alice", params))
  assert.equal(requests.mock.callCount(), 0)
  const granted = await completeDeviceAuthorization("alice", current.params)
  assert.deepEqual(granted.target, current.target)
  await assert.rejects(completeDeviceAuthorization("alice", current.params))
  assert.equal(requests.mock.callCount(), 2)
})

test("工作台登录时从 A 换到 B，首次回调即可授权，令牌必须属于当前账号 B", async t => {
  browser(t)
  const start = async () => {
    const entry = new URL(await beginWorkspaceLogin("alice"), origin)
    return new URLSearchParams({ state: entry.searchParams.get("state"), code: "fixture" })
  }
  let owner = "bob"
  const requests = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "/oauth/token") return Response.json({ access_token: "fixture", token_type: "Bearer", expires_in: 60 })
    assert.equal(url, "/api/v1/me")
    assert.equal(init.headers.Authorization, "Bearer fixture")
    return Response.json({ id: owner })
  })
  const params = await start()
  await assert.rejects(completeDeviceAuthorization("bob", new URLSearchParams({ state: "wrong", code: "fixture" })))
  assert.equal(requests.mock.callCount(), 0)
  const grant = await completeDeviceAuthorization("bob", params)
  assert.equal(grant.target, undefined)
  assert.equal(grant.cloud, undefined)
  saveDeviceGrant("bob", grant)
  assert.equal(restoreDeviceGrant("bob").token, "fixture")
  assert.equal(restoreDeviceGrant("alice"), null)
  await assert.rejects(completeDeviceAuthorization("bob", params))
  assert.equal(requests.mock.callCount(), 2)

  owner = "alice"
  await assert.rejects(completeDeviceAuthorization("bob", await start()), /授权账号与工作台账号不同/)
})

test("设置、设备会话和云电脑重新授权仍绑定原账号，回调参数不能放开换号", async t => {
  const storage = browser(t)
  const requests = t.mock.method(globalThis, "fetch", assert.fail)
  const target = { machineId: crypto.randomUUID(), name: "设备", sessionId: "原会话" }
  for (const args of [[], [target], [undefined, true]]) {
    const entry = new URL(await beginDeviceAuthorization("alice", ...args), origin)
    const params = new URLSearchParams({ state: entry.searchParams.get("state"), code: "fixture", workspaceLogin: "true" })
    await assert.rejects(completeDeviceAuthorization("bob", params), /账号已切换/)
    assert.equal(storage.size, 0)
  }
  assert.equal(requests.mock.callCount(), 0)
})

test("取消或未完成的定时任务授权只消费原请求一次，拒绝复用、换号和过期，绝不自动补交", async t => {
  const storage = browser(t)
  const requests = t.mock.method(globalThis, "fetch", assert.fail)
  for (const reason of ["cancelled", "missing", "account", "expired"]) {
    const target = deviceAuthorizationTarget({ machineId: crypto.randomUUID(), name: "设备" }, new URLSearchParams("view=schedules"))
    const entry = new URL(await beginDeviceAuthorization("alice", target), origin)
    const params = new URLSearchParams({ state: entry.searchParams.get("state"), code: "fixture" })
    if (reason === "cancelled") params.set("error", "access_denied")
    if (reason === "missing") params.delete("code")
    if (reason === "expired") {
      const [key, raw] = [...storage][0]
      storage.set(key, JSON.stringify({ ...JSON.parse(raw), created: Date.now() - 610_000 }))
    }
    await assert.rejects(completeDeviceAuthorization(reason === "account" ? "other" : "alice", params))
    assert.equal(storage.size, 0)
    params.delete("error")
    params.set("code", "fixture")
    await assert.rejects(completeDeviceAuthorization("alice", params))
  }
  assert.equal(requests.mock.callCount(), 0)
})

test("设备重新授权只恢复原机器的定时列表、周历、详情或历史筛选，不携带动作和授权字段", async t => {
  const storage = browser(t), machineId = crypto.randomUUID(), plan = crypto.randomUUID(), run = crypto.randomUUID()
  const pathname = "/client/devices/" + machineId
  const base = { machineId, name: "设备" }
  const filters = { layout: "week", day: "2027-01-04", filter: "paused", q: "日报 & #1" }
  const history = { tab: "runs", plan, trigger: "manual", status: "exception", keyword: "周报 + 汇总" }
  const detail = { task: plan, due: "1799110800000", run }
  const fixture = t.mock.method(globalThis, "fetch", async url => {
    if (url === "/oauth/token") return Response.json({ access_token: "fixture", token_type: "Bearer", expires_in: 60,
      scope: "device:connect session:read session:control files:read" })
    assert.equal(url, "/api/v1/me")
    return Response.json({ id: "alice" })
  })
  const views = [{}, { layout: "cards", filter: "active" }, filters, { ...filters, ...detail },
    { ...filters, ...history }, { ...history, task: plan, run }]
  for (const fields of views) {
    const params = { view: "schedules", ...fields }
    const query = new URLSearchParams({ ...params, code: "ignored", state: "ignored", access_token: "ignored",
      draft: "ignored", create: "ignored", action: "ignored", redirect: "ignored" })
    const target = deviceAuthorizationTarget(base, query)
    const entry = new URL(await beginDeviceAuthorization("alice", target), origin)
    assert.equal(entry.searchParams.has("view"), false)
    assert.ok(![...storage.values()].some(value => value.includes("ignored")))
    const callback = new URLSearchParams({ code: "fixture", state: entry.searchParams.get("state"),
      machineId: crypto.randomUUID(), session: "wrong", run: crypto.randomUUID(), redirect: "//other" })
    const grant = await completeDeviceAuthorization("alice", callback)
    const route = deviceAuthorizationRoute(grant.target, "alice")
    assert.equal(route.pathname, pathname)
    assert.deepEqual(Object.fromEntries(new URLSearchParams(route.search)), params)
    assert.equal(route.state.fromTaskList, undefined)
    await assert.rejects(completeDeviceAuthorization("alice", callback))
    saveDeviceGrant("alice", grant)
    assert.ok(![...storage.values()].some(value => value.includes("schedules")))
  }
  assert.equal(fixture.mock.callCount(), views.length * 2)
})

test("授权回到精确运行并保留同设备列表来源；普通会话和项目不继承轮次", () => {
  const machineId = crypto.randomUUID(), schedule = crypto.randomUUID(), run = crypto.randomUUID()
  const pathname = "/client/devices/" + machineId, base = { machineId, name: "设备" }
  const chat = { ...base, sessionId: "chat" }, params = { session: "chat", schedule, run }
  const query = new URLSearchParams(params)
  const from = pathname + "?view=schedules&tab=runs&keyword=abc"
  const route = deviceAuthorizationRoute(deviceAuthorizationTarget(chat, query, from + "&task=" + schedule + "&code=ignored"), "alice")
  assert.deepEqual(Object.fromEntries(new URLSearchParams(route.search)), params)
  assert.deepEqual(selectedRunFromQuery(new URLSearchParams(route.search), "chat", true), { plan: schedule, run })
  assert.equal(route.state.from, from)
  for (const invalid of ["//other" + from, from.replace(machineId, crypto.randomUUID()), from + "&session=other"])
    assert.equal(deviceAuthorizationRoute(deviceAuthorizationTarget(chat, query, invalid), "alice").state.from, undefined)
  assert.deepEqual([...new URLSearchParams(deviceAuthorizationRoute(chat, "alice").search)], [["session", "chat"]])
  const project = deviceAuthorizationRoute({ ...base, projectId: "p" }, "alice")
  assert.equal(project.state.projectId, "p")
  assert.equal(project.search, "")
  assert.throws(() => deviceAuthorizationRoute({ ...base, machineId: "../other" }, "alice"))
})

test("从聊天回执授权后只恢复本账号、设备和聊天的弹层，创建任务不接管当前追问轮次", async t => {
  const storage = browser(t)
  const machineId = crypto.randomUUID(), session = "chat", schedule = crypto.randomUUID(), run = crypto.randomUUID()
  const scheduleReceipt = crypto.randomUUID()
  const target = { machineId, name: "设备", sessionId: session, scheduleReceipt }
  const request = t.mock.method(globalThis, "fetch", async url => {
    if (url === "/oauth/token") return Response.json({ access_token: "fixture", token_type: "Bearer", expires_in: 60,
      scope: "device:connect session:read session:control files:read" })
    assert.equal(url, "/api/v1/me")
    return Response.json({ id: "alice" })
  })
  for (const fields of [{ session }, { session, schedule, run }]) {
    const entry = new URL(await beginDeviceAuthorization("alice", deviceAuthorizationTarget(target, new URLSearchParams(fields))), origin)
    assert.ok(!entry.toString().includes(scheduleReceipt))
    const callback = new URLSearchParams({ code: "fixture", state: entry.searchParams.get("state"),
      scheduleReceipt: crypto.randomUUID(), run: crypto.randomUUID(), session: "unrelated" })
    const grant = await completeDeviceAuthorization("alice", callback)
    const { search, state } = deviceAuthorizationRoute(grant.target, "alice")
    assert.deepEqual(Object.fromEntries(new URLSearchParams(search)), fields)
    assert.equal(restoredScheduleReceipt(state, "alice", machineId, session), scheduleReceipt)
    for (const scope of [["other", machineId, session], ["alice", crypto.randomUUID(), session], ["alice", machineId, "other"]])
      assert.equal(restoredScheduleReceipt(state, ...scope), undefined)
    saveDeviceGrant("alice", grant)
    assert.ok(![...storage.values()].some(value => value.includes(scheduleReceipt)))
  }
  for (const patch of [{ scheduleReceipt: "bad" }, { scheduleReceipt: [scheduleReceipt] }, { sessionId: undefined },
    { scheduleSearch: "session=other" }, { scheduleSearch: "session=chat&session=chat" }]) {
    const { state } = deviceAuthorizationRoute({ ...target, ...patch }, "alice")
    assert.equal(restoredScheduleReceipt(state, "alice", machineId, session), undefined)
  }
  assert.equal(request.mock.callCount(), 4)
})

test("重复、损坏、跨会话的完整链接不生成追问或悄悄降级为普通消息；单边链接不补齐", () => {
  const base = { machineId: crypto.randomUUID(), name: "设备" }, chat = { ...base, sessionId: "chat" }
  const schedule = crypto.randomUUID(), run = crypto.randomUUID()
  const route = query => new URLSearchParams(deviceAuthorizationRoute(deviceAuthorizationTarget(chat, query), "alice").search)
  for (const extra of ["&session=chat", "&schedule=" + schedule, "&run=" + run, "&view=schedules"]) {
    const query = new URLSearchParams("session=chat&schedule=" + schedule + "&run=" + run + extra)
    assert.equal(route(query).has("session"), false)
  }
  for (const patch of [{ schedule: "bad" }, { run: "latest" }, { session: "other" }])
    assert.equal(route(new URLSearchParams({ session: "chat", schedule, run, ...patch })).has("session"), false)
  for (const patch of [{ schedule }, { run }]) {
    const params = route(new URLSearchParams({ session: "chat", ...patch }))
    assert.equal(params.get("session"), "chat")
    assert.equal(selectedRunFromQuery(params, "chat", true), undefined)
  }
  const invalid = new URLSearchParams("view=schedules&day=2026-02-30&filter=a&status=z&trigger=x&task=bad&due=-1&run=" + run + "&q=a&q=b")
  const target = deviceAuthorizationTarget(base, invalid)
  assert.equal(deviceAuthorizationRoute(target, "alice").search, "view=schedules")
  assert.equal(deviceAuthorizationRoute({ ...target, scheduleSearch: "//other?session=chat&run=" + run }, "alice").search, "")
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
