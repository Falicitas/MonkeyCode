import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { connectWorkspaceDevice } from "../src/lib/device-connection.ts"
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
  const stop = connectWorkspaceDevice("alice", machine, grant, state => states.push(state))
  t.after(stop)
  async function advance(ms) { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)) }
  await advance(0)
  assert.equal(states.at(-1).phase, "connected")
  return { advance, sockets, states, requests, stop, machine }
}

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
