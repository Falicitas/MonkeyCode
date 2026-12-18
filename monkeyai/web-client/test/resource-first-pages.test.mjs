import test from "node:test"
import { resolveObjectURL } from "node:buffer"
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
test("更多操作反复悬停只取一次同版头像和图标，内联 WebP 不访问接口", async t => {
  const { cache, data } = harness(t)
  const calls = []
  const pending = Promise.withResolvers()
  t.mock.method(globalThis, "fetch", async url => {
    calls.push(url)
    await pending.promise
    return new Response("icon", { headers: { "Content-Type": "image/webp" } })
  })
  const experts = expertClient(() => "current-grant", user), connectors = connectorClient(() => "current-grant")
  const view = new AbortController()
  const avatar = () => experts.avatar("x", view.signal, "/api/v1/experts/x/avatar?v=a")
  const icon = () => connectors.icon({ id: "x", icon_path: "/api/v1/connectors/x/icon?v=b" }, view.signal)
  const first = avatar(), second = avatar(), other = icon()
  pending.resolve()
  const a = await first, b = await other
  assert.equal((await second).url, a.url)
  assert.equal((await avatar()).url, a.url)
  assert.equal((await icon()).url, b.url)
  assert.notEqual(a.url, b.url)
  view.abort()
  assert.equal((await cache.images.read("expert:x", "/api/v1/experts/x/avatar?v=a", assert.fail)).src, a.url)
  const inline = () => cache.images.read("connector:inline", "data:image/webp;base64,UklGRg==", assert.fail)
  assert.equal((await inline()).src, (await inline()).src)
  assert.deepEqual(calls, ["/api/v1/experts/x/avatar", "/api/v1/connectors/x/icon?v=b"])
  assert.doesNotMatch(JSON.stringify([...data]), /data:image|blob:/)
})

test("菜单图标换版、解码失败、撤权和账号切换均失效，旧请求不能覆盖新图", async t => {
  const { cache, auth } = harness(t)
  const pending = Promise.withResolvers()
  const load = async () => new Blob(["icon"], { type: "image/webp" })
  const read = (path, fetch = load) => cache.images.read("expert:x", path, fetch)
  const old = read("old", () => pending.promise)
  const next = await read("new")
  pending.resolve(await load())
  assert.notEqual((await old).src, next.src)
  assert.equal((await read("new")).src, next.src)
  next.discard()
  await assert.rejects(read("new", async () => { throw new Error("暂时离线") }), /暂时离线/)
  const fresh = await read("new")
  assert.notEqual(fresh.src, next.src)
  next.discard()
  assert.equal((await read("new")).src, fresh.src)
  cache.invalidate()
  const restored = await read("new")
  assert.notEqual(restored.src, fresh.src)
  const rotated = resourceFirstPages(user, { ...auth, token: "next" })
  assert.notEqual((await rotated.images.read("expert:x", "new", load)).src, restored.src)
})

test("旧目录后发请求不取消新版图片，同版并发仍共享下载", async t => {
  const { cache } = harness(t)
  const gate = Promise.withResolvers()
  const load = () => new Blob(["icon"], { type: "image/webp" })
  const read = (version, fetch) => cache.images.read("connector:x", "/icon?v=" + version, fetch)
  const newer = read("new", () => gate.promise)
  const older = await read("old", async () => load())
  const shared = read("new", assert.fail)
  gate.resolve(load())
  const [a, b] = await Promise.all([newer, shared])
  assert.equal(a.src, b.src)
  assert.notEqual((await newer).src, older.src)
})

test("图片 403 仅失效该资源各版本，不打断其他图标，401 仍清空授权缓存", async t => {
  const { auth, cache } = harness(t)
  const client = connectorClient(() => auth.token)
  const gate = Promise.withResolvers()
  t.mock.method(globalThis, "fetch", async path => {
    if (path.includes("/slow/")) await gate.promise
    if (path.endsWith("v=denied")) return new Response(null, { status: 403 })
    if (path.endsWith("v=expired")) return new Response(null, { status: 401 })
    return new Response("icon", { headers: { "Content-Type": "image/webp" } })
  })
  const read = (id, v = "1") => client.icon({ id, icon_path: "/icon?v=" + v }, new AbortController().signal)
  const ok = await read("ok")
  await read("private")
  const slow = read("slow")
  await assert.rejects(read("private", "denied"))
  gate.resolve()
  await slow
  assert.equal(cache.images.has("connector:private", "/icon?v=1"), false)
  assert.equal((await read("ok")).url, ok.url)
  await assert.rejects(read("private", "expired"), WorkspaceAuthError)
  assert.equal(cache.images.has("connector:ok", "/icon?v=1"), false)
})

test("专家头像和连接器图标跨实例合并并发请求，重开复用，仅版本变化时重取", async (t) => {
  const { auth } = harness(t)
  const token = () => auth.token
  const signal = new AbortController().signal
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(new Blob(["icon"], { type: "image/webp" })))
  const open = version => Promise.all([
    expertClient(token, user).avatar("x", signal, "/experts/x/avatar?v=" + version),
    connectorClient(token).icon({ id: "x", icon_path: "/connectors/x/icon?v=" + version }, signal),
  ])
  await Promise.all([open(1), open(1)])
  await open(1)
  assert.equal(fetch.mock.callCount(), 2)
  await open(2)
  assert.equal(fetch.mock.callCount(), 4)
  clearResourceFirstPages()
  resourceFirstPages(user, auth)
  await open(2)
  assert.equal(fetch.mock.callCount(), 6)
})
test("专家和连接器反复挂载复用同一个 URL，缓存清理不影响仍在使用的视图", async (t) => {
  const { auth } = harness(t)
  const token = () => auth.token
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(new Blob(["icon"], { type: "image/webp" })))
  const create = t.mock.method(URL, "createObjectURL")
  const read = (signal) => Promise.all([
    expertClient(token, user).avatar("x", signal, "/avatar?v=1"),
    connectorClient(token).icon({ id: "x", icon_path: "/icon?v=1" }, signal),
  ])
  const urls = new Set()
  for (let i = 0; i < 3; i++) {
    const view = new AbortController()
    for (const image of await read(view.signal)) urls.add(image.url)
    view.abort()
    for (const url of urls) assert.ok(resolveObjectURL(url))
  }
  const a = new AbortController(), b = new AbortController()
  await Promise.all([read(a.signal), read(b.signal)])
  assert.equal(urls.size, 2)
  assert.equal(fetch.mock.callCount(), 2)
  assert.equal(create.mock.callCount(), 2)
  clearResourceFirstPages()
  a.abort()
  for (const url of urls) assert.ok(resolveObjectURL(url))
  b.abort()
  for (const url of urls) assert.equal(resolveObjectURL(url), undefined)
})
test("超过十五秒目录尚未返回时，摘要只展示已缓存的图标，路径不落盘", async (t) => {
  const { cache, auth, data } = harness(t)
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  const token = () => auth.token
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(new Blob(["icon"], { type: "image/webp" })))
  for (const kind of ["expert", "connector"]) {
    const field = kind === "expert" ? "avatar_path" : "icon_path"
    const page = cache.for(kind)
    const items = await page.read(async () => [row, { ...row, id: "y" }].map(item => ({ ...item, [field]: "/private-image?v=1" })))
    const read = (item, signal) => kind === "expert"
      ? expertClient(token, user).avatar(item.id, signal, item.avatar_path)
      : connectorClient(token).icon(item, signal)
    const first = new AbortController()
    const image = await read(items[0], first.signal)
    first.abort()
    now += 16000
    const preview = page.peek()
    assert.equal(preview[0][field], items[0][field])
    assert.equal(preview[1][field], undefined)
    const next = new AbortController()
    assert.equal((await read(preview[0], next.signal)).url, image.url)
    next.abort()
    image.discard()
    assert.equal(page.peek()[0][field], undefined)
  }
  assert.equal(fetch.mock.callCount(), 2)
  assert.doesNotMatch([...data.values()].join(""), /private-image/)
})
test("卸载不打断共享下载，错误响应与解码失败不污染后续读取", async (t) => {
  const { auth } = harness(t)
  const client = connectorClient(() => auth.token)
  const read = (signal = new AbortController().signal) => client.icon({ id: "x", icon_path: "/icon?v=1" }, signal)
  const pending = Promise.withResolvers()
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    await pending.promise
    return new Response(new Blob(["icon"], { type: "image/webp" }))
  })
  fetch.mock.mockImplementationOnce(async () => new Response("not an image"))
  await assert.rejects(read())
  const first = new AbortController()
  const gone = read(first.signal)
  first.abort()
  const visible = read()
  pending.resolve()
  await assert.rejects(gone, { name: "AbortError" })
  const image = await visible
  assert.equal((await read()).blob, image.blob)
  assert.equal(fetch.mock.callCount(), 2)
  image.discard()
  assert.notEqual((await read()).blob, image.blob)
  image.discard()
  await read()
  assert.equal(fetch.mock.callCount(), 3)
})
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
