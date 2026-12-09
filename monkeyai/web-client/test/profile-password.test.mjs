import assert from "node:assert/strict"
import test from "node:test"
import { changePassword, validatePassword } from "../src/lib/profile-password.ts"
import { restoreDeviceGrant, saveDeviceGrant } from "../src/lib/workspace-oauth.ts"

function storage(t) {
  const data = new Map()
  const old = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage")
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  } })
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "sessionStorage", old)
    else delete globalThis.sessionStorage
  })
}

function grant(user = "alice", expiresAt = Date.now() + 60_000) {
  saveDeviceGrant(user, { token: "interactive-test-token", expiresAt })
}

test("按 Unicode 字符和 UTF-8 字节校验密码，不裁剪空格", () => {
  const unit = String.fromCodePoint(0x20000)
  const next = unit.repeat(12)
  assert.equal(validatePassword("old", next, next), null)
  assert.equal(validatePassword("old", unit.repeat(11), unit.repeat(11)).key, "passwordHint")
  assert.equal(validatePassword("old", unit.repeat(256), unit.repeat(256)), null)
  assert.equal(validatePassword("old", unit.repeat(256) + "a", "").key, "passwordTooLong")
  assert.equal(validatePassword(unit.repeat(257), next, next).field, "current")
  assert.equal(validatePassword("", next, next).key, "currentPasswordRequired")
  assert.equal(validatePassword(next, next, next).key, "passwordUnchanged")
  assert.equal(validatePassword("old", next, next + " ").key, "passwordMismatch")
  assert.equal(validatePassword(next, next + " ", next + " "), null)
})

test("缺失、过期或属于其他账号的授权都不发请求，不回退到 Cookie", async t => {
  storage(t)
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("不应发送密码"))
  const change = () => changePassword("alice", "current", "next password")
  assert.deepEqual(await change(), { kind: "authorizationRequired" })
  grant("bob")
  assert.deepEqual(await change(), { kind: "authorizationRequired" })
  grant("alice", Date.now() - 1)
  assert.deepEqual(await change(), { kind: "authorizationRequired" })
  assert.equal(fetch.mock.callCount(), 0)
})

test("只发当前账号的 Bearer 和两个密码字段；204 无需读取响应体", async t => {
  storage(t)
  grant()
  const response = new Response(null, { status: 204 })
  const json = t.mock.method(response, "json", () => assert.fail("204 没有 JSON 响应体"))
  const fetch = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/api/v1/me/password")
    assert.equal(init.method, "POST")
    assert.equal(init.credentials, "omit")
    assert.equal(init.redirect, "error")
    assert.deepEqual(Object.fromEntries(new Headers(init.headers)), {
      authorization: "Bearer interactive-test-token", "content-type": "application/json",
    })
    assert.deepEqual(JSON.parse(init.body), { current_password: " old ", new_password: " new password " })
    return response
  })
  assert.deepEqual(await changePassword("alice", " old ", " new password "), { kind: "saved" })
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(json.mock.callCount(), 0)
})

test("错密、未设密码和授权过期由不同结果驱动，不把 403 一律当成退出", async t => {
  storage(t)
  grant()
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("未预期的重试或退出请求"))
  for (const [status, code, expected] of [
    [403, "invalid_password", "invalidPassword"],
    [400, "password_not_set", "unset"],
    [401, "invalid_token", "authorizationRequired"],
  ]) {
    fetch.mock.mockImplementationOnce(() => Response.json({ error: { code, message: "不同语言的提示" } }, { status }))
    assert.deepEqual(await changePassword("alice", "wrong", "next password"), { kind: expected })
    assert.equal(restoreDeviceGrant("alice")?.token, "interactive-test-token")
  }
  assert.equal(fetch.mock.callCount(), 3)
})

test("限流使用 Retry-After 的秒数或 HTTP 日期，无有效提示时不猜测、不重试", async t => {
  storage(t)
  const now = Date.UTC(2026, 0, 1)
  t.mock.method(Date, "now", () => now)
  grant()
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("不应自动重试"))
  for (const [header, seconds] of [["900", 900], ["0", 0], [new Date(now + 3000).toUTCString(), 3], ["invalid", undefined], [null, undefined]]) {
    fetch.mock.mockImplementationOnce(() => new Response(null, {
      status: 429, headers: header === null ? {} : { "Retry-After": header },
    }))
    assert.deepEqual(await changePassword("alice", "old", "next password"), { kind: "rateLimited", seconds })
  }
  assert.equal(fetch.mock.callCount(), 5)
  assert.ok(restoreDeviceGrant("alice"))
})

test("权限不足、并发冲突、服务异常和其他 2xx 都不是改密成功", async t => {
  storage(t)
  grant()
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("不应自动重试"))
  for (const [status, code] of [[403, "permission_denied"], [409, "password_changed"], [503, "server_error"], [200, null]]) {
    fetch.mock.mockImplementationOnce(() => Response.json(code ? { error: { code, message: "服务端提示" } } : {}, { status }))
    await assert.rejects(changePassword("alice", "old", "next password"), code ? { status, message: "服务端提示" } : { status })
  }
  fetch.mock.mockImplementationOnce(() => Promise.reject(new TypeError("网络中断")))
  await assert.rejects(changePassword("alice", "old", "next password"), TypeError)
  assert.equal(fetch.mock.callCount(), 5)
  assert.ok(restoreDeviceGrant("alice"))
})
