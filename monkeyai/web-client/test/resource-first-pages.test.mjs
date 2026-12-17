import test from "node:test"
import assert from "node:assert/strict"
import { clearResourceFirstPages, resourceFirstPages } from "../src/lib/resource-first-pages.ts"
import { connectorClient, WorkspaceAuthError } from "../src/lib/workspace-connectors.ts"
import { expertClient } from "../src/lib/workspace-experts.ts"
import { ruleClient } from "../src/lib/workspace-rules.ts"
import { saveDeviceGrant, clearDeviceGrant } from "../src/lib/workspace-oauth.ts"
const user = "u",
  grant = () => ({ token: "current-grant", expiresAt: Date.now() + 600000 })
function harness(t) {
  const old = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage"),
    data = new Map()
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: { setItem: (k, v) => data.set(k, v), getItem: (k) => data.get(k), removeItem: (k) => data.delete(k) },
  })
  clearResourceFirstPages()
  t.after(() => {
    clearResourceFirstPages()
    if (old) Object.defineProperty(globalThis, "sessionStorage", old)
    else delete globalThis.sessionStorage
  })
  const auth = grant(),
    cache = resourceFirstPages(user, auth)
  return { data, cache, auth }
}
const row = {
  id: "x",
  name: "目录项",
  user: { id: user, email: "private-email" },
  ownership_type: "user",
  required: false,
  content: "private-content",
  prompt: "private-prompt",
  shared_users: [{ id: "private-member" }],
  authorization_mode: "independent",
  credentials: [
    {
      id: "private-id",
      name: "private-label",
      mcp_gateway: { url: "private-address" },
      http_headers: { secret: "private-header" },
    },
  ],
}
test("三类首屏同时预取与进入共用请求，短时间切换复用，展示缓存不持久化敏感信息", async (t) => {
  const { cache, data } = harness(t),
    pending = Promise.withResolvers()
  let calls = 0
  const load = async () => {
    calls++
    await pending.promise
    return [row]
  }
  const tasks = []
  for (const kind of ["connector", "expert", "rule"]) {
    const page = cache.for(kind)
    tasks.push(page.read(load, true), page.read(load), page.read(load))
  }
  pending.resolve()
  await Promise.all(tasks)
  assert.equal(calls, 3)
  for (const kind of ["connector", "expert", "rule"]) {
    const page = cache.for(kind)
    assert.equal(page.peek()[0].name, "目录项")
    await page.read(load)
  }
  assert.equal(calls, 3)
  const stored = [...data.values()].join("")
  assert.match(stored, /目录项/)
  assert.doesNotMatch(stored, /private-|current-grant|authorization_status|credentials|shared_users/)
  const item = cache.for("connector").peek()[0]
  assert.equal(item.sharedUserCount, 1)
  assert.ok(!item.credentials[0].mcp_gateway)
  assert.ok(!item.credentials[0].http_headers)
  assert.ok(item.credentials[0].gatewayAvailable)
})
test("专家预读和刷新保留不可用及依赖失权提示，详情和权限状态不写入持久摘要", async (t) => {
  const { cache, data } = harness(t)
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  const page = cache.for("expert")
  const load = async () => [
    { ...row, available: false, issues: [{ code: "knowledge_access_missing", message: "private-detail" }] },
  ]
  await page.read(load, true)
  for (const result of [page.peek(), await page.read(load)]) {
    assert.equal(result[0].available, false)
    assert.deepEqual(result[0].issues, [{ code: "knowledge_access_missing" }])
  }
  assert.doesNotMatch([...data.values()].join(""), /available|issues|knowledge_access_missing|private-/)
  now += 16000
  assert.equal(page.peek()[0].available, undefined)
  assert.equal(page.peek()[0].issues, undefined)
  assert.equal((await page.read(load))[0].available, false)
  cache.invalidate("expert")
  await page.read(async () => [
    { ...row, available: true, issues: [{ code: "authorization_required", connector_id: "private-connector" }] },
  ])
  assert.equal(page.peek()[0].available, true)
  assert.deepEqual(page.peek()[0].issues, [{ code: "authorization_required" }])
  assert.doesNotMatch([...data.values()].join(""), /authorization_required|private-/)
})
test("预读只取一页，进入再按原接口补完，重复进入不重复请求第一页或尾页", async (t) => {
  const { cache, auth } = harness(t),
    calls = []
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(url)
    const kind = url.split("/").at(-1).split("?")[0],
      second = url.endsWith("page=2")
    return Response.json({
      total_count: 101,
      [kind]: Array.from({ length: second ? 1 : 100 }, (_, i) => ({ ...row, id: second ? "final" : "x" + i })),
    })
  })
  const token = () => auth.token,
    expert = expertClient(token, user)
  for (const [kind, load] of [
    ["connector", connectorClient(token).catalog],
    ["expert", (s, o) => expert.catalog("experts", s, false, false, o)],
    ["rule", ruleClient(token, user).catalog],
  ]) {
    calls.length = 0
    const page = cache.for(kind)
    assert.equal((await page.read(load, true)).length, 100)
    assert.equal(calls.length, 1)
    const [a, b] = await Promise.all([page.read(load), page.read(load)])
    assert.equal(a.length, 101)
    assert.equal(a[100].id, "final")
    assert.deepEqual(a, b)
    assert.equal(calls.length, 2)
    assert.ok(calls[1].endsWith("page=2"))
    assert.equal((await page.read(load)).length, 101)
    assert.equal(calls.length, 2)
  }
})
test("展示摘要最长五分钟，只在十五秒内复用数据；强制刷新和旧请求乱序不覆盖新目录", async (t) => {
  const { cache } = harness(t)
  let now = Date.now(),
    calls = 0
  t.mock.method(Date, "now", () => now)
  const page = cache.for("rule"),
    load = async () => [{ ...row, id: "v" + ++calls }]
  await page.read(load)
  now += 16000
  assert.equal(page.peek()[0].content, "")
  assert.equal((await page.read(load))[0].id, "v2")
  now += 300001
  assert.equal(page.peek(), undefined)
  const pending = Promise.withResolvers()
  const before = page.read(() => pending.promise)
  cache.invalidate("rule")
  await page.read(load)
  pending.resolve([row])
  await assert.rejects(before)
  assert.equal(page.peek()[0].id, "v3")
})
test("账号、同账号令牌更新、过期与退出都会停止复用并隔离旧请求", async (t) => {
  const { cache, auth, data } = harness(t)
  let page = cache.for("expert")
  await page.read(async () => [row])
  const other = resourceFirstPages("other", auth)
  assert.equal(page.peek(), undefined)
  assert.equal(other.for("expert").peek(), undefined)
  page = other.for("expert")
  const deferred = Promise.withResolvers()
  let aborted = false
  const p = page.read(async (s) => {
    s.addEventListener("abort", () => (aborted = true))
    return deferred.promise
  })
  const next = { ...auth, token: "replacement" }
  saveDeviceGrant("other", next)
  assert.ok(aborted)
  deferred.resolve([row])
  await assert.rejects(p)
  const fresh = resourceFirstPages("other", next).for("expert")
  assert.equal(fresh.peek(), undefined)
  await fresh.read(async () => [row])
  clearDeviceGrant()
  assert.equal(fresh.peek(), undefined)
  assert.equal(data.size, 0)
  await assert.rejects(
    resourceFirstPages(user, { ...auth, expiresAt: Date.now() - 1 })
      .for("rule")
      .read(async () => [row])
  )
})
test("共享策略撤权清空可见摘要，授权成功、写入结果不明及 ZIP 依赖创建均失效", async (t) => {
  const { cache, auth } = harness(t),
    get = () => auth.token,
    client = connectorClient(get),
    expert = expertClient(get, user),
    signal = new AbortController().signal
  const warm = async () => {
    for (const k of ["connector", "expert", "rule"]) await cache.for(k).read(async () => [row])
  }
  let response = () => new Response(null, { status: 403 })
  t.mock.method(globalThis, "fetch", async () => response())
  await warm()
  await assert.rejects(client.policies(signal))
  for (const k of ["connector", "expert", "rule"]) assert.equal(cache.for(k).peek(), undefined)
  await warm()
  response = () => Response.json({ id: "req", status: "succeeded", credential_id: "new" })
  await client.status("req", signal)
  assert.equal(cache.for("connector").peek(), undefined)
  assert.equal(cache.for("expert").peek(), undefined)
  await warm()
  response = () => Response.json({ id: "r", name: "新规则" }, { status: 201 })
  await expert.createDependency({ kind: "rule", name: "新规则", content: "正文" }, signal)
  assert.equal(cache.for("rule").peek(), undefined)
  await warm()
  response = () => {
    throw Error("unknown")
  }
  await assert.rejects(client.disconnect(row, signal, { id: "a", revision: 1 }))
  assert.equal(cache.for("connector").peek(), undefined)
  await warm()
  response = () => new Response(null, { status: 401 })
  await assert.rejects(client.catalog(signal), WorkspaceAuthError)
  assert.equal(cache.for("connector").peek(), undefined)
})
