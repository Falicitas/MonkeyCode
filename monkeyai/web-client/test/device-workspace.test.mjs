import assert from "node:assert/strict"
import test from "node:test"
import {
  beginDeviceAuthorization,
  completeDeviceAuthorization,
  restoreDeviceGrant,
  saveDeviceGrant,
} from "../src/lib/workspace-oauth.ts"
import { directory, pendingInteractionNotice, refreshedRead, sendMessage } from "../src/lib/device-workspace.ts"

test("设备声明分页后顺序拉取小页，保留完整侧栏和归档状态；旧设备只发一次原请求", async () => {
  const calls = []
  const ch = { sessionPageLimit: 2, async request(method, params) {
    calls.push([method, params])
    if (method === "_monkeyai/projects/list") return []
    if (!params?.cursor) return { sessions: [{ sessionId: "a" }, { sessionId: "child", _meta: { parent: "a" } }], nextCursor: "page2" }
    return { sessions: [{ sessionId: "b", _meta: { archivedAt: "today" } }], nextCursor: null }
  } }
  const result = await directory(ch)
  assert.deepEqual(calls, [["_monkeyai/projects/list", undefined],
    ["session/list", { _meta: { sessionPage: { limit: 2 } } }],
    ["session/list", { cursor: "page2", _meta: { sessionPage: { limit: 2 } } }]])
  assert.deepEqual(result.sessions.map(s => [s.id, s.archivedAt]), [["a", ""], ["b", "today"]])
  calls.length = 0
  await directory({ request: ch.request })
  assert.deepEqual(calls, [["_monkeyai/projects/list", undefined], ["session/list", undefined]])
})

test("会话分页：拒绝游标循环与超量页，中途取消不再翻页，不退回全量", async () => {
  for (const mode of ["loop", "large", "cancel"]) {
    let calls = 0
    const controller = new AbortController()
    const ch = { sessionPageLimit: 1, async request(method) {
      if (method === "_monkeyai/projects/list") return []
      calls++
      if (mode === "cancel") controller.abort()
      if (calls > 3) throw new Error("不应继续读取")
      return { sessions: mode === "large" ? [{ sessionId: "a" }, { sessionId: "b" }] : [{ sessionId: String(calls) }],
        nextCursor: calls === 2 ? "b" : "a" }
    } }
    await assert.rejects(directory(ch, controller.signal), mode === "cancel" ? { name: "AbortError" } : /分页/)
    assert.equal(calls, mode === "loop" ? 3 : 1)
  }
})

test("会话分页：翻页中另一端取消置顶，同一会话使用后页最新摘要且只出现一次", async () => {
  const ch = { sessionPageLimit: 2, async request(method, params) {
    if (method === "_monkeyai/projects/list") return []
    return params.cursor ? { sessions: [{ sessionId: "b" }, { sessionId: "a", title: "新标题" }] }
      : { sessions: [{ sessionId: "a", _meta: { pinned: true } }], nextCursor: "page2" }
  } }
  const { sessions } = await directory(ch)
  assert.deepEqual(sessions.map(s => s.id), ["b", "a"])
  assert.equal(sessions[1].pinned, false)
  assert.equal(sessions[1].title, "新标题")
})

test("会话分页：项目列表先失败，迟到的首页不再触发后续请求", async () => {
  const first = Promise.withResolvers()
  let pages = 0
  const ch = { sessionPageLimit: 1, async request(method) {
    if (method === "_monkeyai/projects/list") throw new Error("项目读取失败")
    return ++pages === 1 ? first.promise : { sessions: [] }
  } }
  await assert.rejects(directory(ch), /项目读取失败/)
  first.resolve({ sessions: [{ sessionId: "a" }], nextCursor: "page2" })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(pages, 1)
})

test("侧栏项目请求失败时取消在途会话读，不让失效 RPC 长期占住心跳", async t => {
  let reading
  const ch = { sessionPageLimit: 2, async request(method, params, signal) {
    if (method === "_monkeyai/projects/list") throw new Error("项目读取失败")
    reading = signal
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))
  } }
  const errors = []
  const listing = refreshedRead(signal => directory(ch, signal), assert.fail, error => errors.push(error.message))
  t.after(listing.stop)
  await listing.run()
  assert.deepEqual(errors, ["项目读取失败"])
  assert.equal(reading.aborted, true)
})

test("会话分页：隐藏时停止在途翻页，回到前台只重新加载一次，不回填旧结果", async t => {
  const page = Object.assign(new EventTarget(), { hidden: false })
  const first = Promise.withResolvers(), applied = []
  let pages = 0
  const ch = { sessionPageLimit: 1, async request(method) {
    if (method === "_monkeyai/projects/list") return []
    return ++pages === 1 ? first.promise : { sessions: [{ sessionId: "new" }] }
  } }
  const listing = refreshedRead(signal => directory(ch, signal), value => applied.push(value.sessions.map(s => s.id)), assert.fail, 1500, page)
  t.after(listing.stop)
  const old = listing.run()
  page.hidden = true
  page.dispatchEvent(new Event("visibilitychange"))
  first.resolve({ sessions: [{ sessionId: "old" }], nextCursor: "next" })
  await old
  assert.equal(pages, 1)
  assert.deepEqual(applied, [])
  page.hidden = false
  page.dispatchEvent(new Event("visibilitychange"))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(pages, 2)
  assert.deepEqual(applied, [["new"]])
})

test("会话分页：每次都返回新游标也有界，不能把截断结果当成完整目录", async () => {
  let pages = 0
  const ch = { sessionPageLimit: 1, async request(method) {
    if (method === "_monkeyai/projects/list") return []
    if (++pages > 1000) throw new Error("不应持续追读")
    return { sessions: [{ sessionId: String(pages) }], nextCursor: "cursor-" + pages }
  } }
  await assert.rejects(directory(ch), /分页/)
})

test("会话只有待处理摘要时提示去客户端处理，收到真实卡片或设备清除状态后不再提示", async () => {
  const reported = ["permission", "question", null, undefined, "unknown", false]
  const { sessions } = await directory({
    request: async (method) => method === "_monkeyai/projects/list" ? [] : {
      sessions: reported.map((pendingInteraction, i) => ({
        sessionId: String(i), _meta: { pendingInteraction },
      })),
    },
  })
  const kinds = sessions.map((s) => s.pendingInteraction)
  assert.deepEqual(kinds, ["permission", "question", undefined, undefined, undefined, undefined])
  assert.match(pendingInteractionNotice(kinds[0]), /未收到确认卡片/)
  assert.match(pendingInteractionNotice(kinds[1]), /未收到问题卡片/)
  assert.equal(pendingInteractionNotice(kinds[2]), undefined)
  for (const card of ["permission", "question"]) {
    for (const kind of kinds) assert.equal(pendingInteractionNotice(kind, card), undefined)
  }
})

test("授权只按实际授予的 scope 恢复；只读用户不会发出写请求", async (t) => {
  const origin = "http://localhost:5173",
    store = new Map()
  for (const [name, value] of Object.entries({
    location: { origin },
    sessionStorage: {
      setItem: (k, v) => store.set(k, v),
      getItem: (k) => store.get(k) ?? null,
      removeItem: (k) => store.delete(k),
    },
  })) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, name, prior)
      else delete globalThis[name]
    })
  }
  let scopes = "device:connect session:read"
  t.mock.method(globalThis, "fetch", async (url) =>
    Response.json(
      url === "/oauth/token"
        ? {
            token_type: "Bearer",
            access_token: "fixture",
            expires_in: 60,
            scope: scopes,
          }
        : { id: "u" }
    )
  )
  const target = {
    machineId: "00000000-0000-4000-8000-000000000001",
    name: "设备",
    sessionId: "s",
  }
  for (const [write, files, upload] of [
    [false, false, false],
    [false, false, true],
    [true, false, false],
    [true, true, false],
    [true, true, true],
  ]) {
    scopes =
      "device:connect session:read" +
      (write ? " session:control" : "") +
      (files ? " files:read" : "") +
      (upload ? " files:write" : "")
    const url = new URL(await beginDeviceAuthorization("u", target), origin)
    assert.equal(
      url.searchParams.get("scope"),
      "device:connect session:read session:control environment:read environment:manage files:read files:write resources:manage"
    )
    const grant = await completeDeviceAuthorization(
      "u",
      new URLSearchParams({
        code: "fixture",
        state: url.searchParams.get("state"),
      })
    )
    assert.deepEqual(grant.target, target)
    saveDeviceGrant("u", grant)
    assert.equal(!!restoreDeviceGrant("u").canControlSessions, write)
    assert.equal(!!restoreDeviceGrant("u").canReadFiles, files)
    assert.equal(!!restoreDeviceGrant("u").canUploadFiles, write && upload)
  }
  await assert.rejects(
    sendMessage(
      { canWrite: false, request: () => assert.fail("只读授权不可发包") },
      "s",
      "test"
    ),
    /控制授权/
  )
})

test("后台侧栏将多次状态变更合成一次回前台刷新，离开设备后不再读取", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const page = Object.assign(new EventTarget(), { hidden: false })
  let reads = 0
  const listing = refreshedRead(async () => ++reads, () => {}, assert.fail, 1500, page)
  await listing.run()
  listing.schedule()
  page.hidden = true
  page.dispatchEvent(new Event("visibilitychange"))
  for (let i = 0; i < 3; i++) {
    listing.schedule()
    t.mock.timers.tick(2000)
    await Promise.resolve()
  }
  assert.equal(reads, 1)
  page.hidden = false
  page.dispatchEvent(new Event("visibilitychange"))
  await Promise.resolve()
  assert.equal(reads, 2)
  listing.schedule()
  listing.stop()
  page.dispatchEvent(new Event("visibilitychange"))
  t.mock.timers.tick(2000)
  assert.equal(reads, 2)
})

test("切换会话或断开连接后忽略在途历史响应", async () => {
  let done
  const read = new Promise((resolve) => {
    done = resolve
  })
  const applied = []
  const refresh = refreshedRead(
    () => read,
    (v) => applied.push(v),
    (e) => assert.fail(String(e))
  )
  const pending = refresh.run()
  refresh.schedule()
  refresh.stop()
  done("旧会话")
  await pending
  assert.deepEqual(applied, [])
})
