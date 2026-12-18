import test from "node:test"
import { resolveObjectURL } from "node:buffer"
import assert from "node:assert/strict"
import { accountKnowledge, knowledgeFirstPages, knowledgeRevision, subscribeKnowledge } from "../src/lib/knowledge-first-pages.ts"
import { bookSharingSummary, KnowledgeAuthorizationError, KnowledgeReadInterrupted, newImport, RevisionConflict, Unconfirmed } from "../src/lib/knowledge.ts"
import { clearDeviceGrant, restoreDeviceGrant, saveDeviceGrant } from "../src/lib/workspace-oauth.ts"

const signal = new AbortController().signal
const book = { id: "k", name: "手册", enabled: true, revision: 1, ownership_type: "user", user: { id: "me", name: "我" },
  document_count: 7, learned_count: 6, permissions: { can_read: true, can_manage_permissions: true } }
const page = (extra = {}) => Response.json({ knowledge_bases: [{ ...book, ...extra }], total_count: 1, page: 1, page_size: 20 })
function setup(t, respond) {
  const storage = new Map()
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage")
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    setItem: (key, value) => storage.set(key, value), getItem: key => storage.get(key) ?? null, removeItem: key => storage.delete(key),
  } })
  t.after(() => {
    knowledgeFirstPages("", null)
    if (original) Object.defineProperty(globalThis, "sessionStorage", original)
    else delete globalThis.sessionStorage
  })
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  const grant = { token: "test-first-grant", expiresAt: now + 600_000 }
  saveDeviceGrant("me", grant)
  const calls = []
  t.mock.method(globalThis, "fetch", async (path, init) => {
    calls.push({ path, init })
    return respond?.(path, init) ?? page()
  })
  return { calls, storage, grant, cache: knowledgeFirstPages("me"), client: accountKnowledge("me"), tick: ms => { now += ms } }
}

test("设置预热与首次进入合并，整页刷新后只显示名称和数量，必须重新读取才能操作", async t => {
  const gate = Promise.withResolvers()
  const { cache, calls, storage, tick } = setup(t, path => {
    if (path.includes("owner=shared")) return Response.json({ total_count: 0, knowledge_bases: [] })
    return calls.length <= 4 ? page({ description: "私密简介", content: "私密正文", user: { id: "me", name: "私密姓名" },
      tags: [{ id: "t", name: "私密标签" }], shared_users: [{ id: "私密成员" }] }) : gate.promise.then(() => page({ name: "新手册" }))
  })
  const owners = ["all", "team", "mine", "shared"]
  await cache.read("all")
  cache.preloadSettings()
  cache.preloadSettings()
  await Promise.all(owners.map(owner => cache.read(owner)))
  assert.equal(calls.length, 4)
  const saved = [...storage].filter(([key]) => key.includes("knowledge-preview"))
  assert.equal(saved.length, 4)
  assert.doesNotMatch(JSON.stringify(saved), /私密|permissions|test-first-grant|avatar_path|revision/)
  // 新模块实例模拟同一标签页刷新，只有 sessionStorage 可复用。
  const { knowledgeFirstPages: reload } = await import("../src/lib/knowledge-first-pages.ts?settings-reload")
  const fresh = reload("me")
  fresh.preloadSettings()
  assert.deepEqual(fresh.settingsPreview("all"), { total: 1, names: ["手册"] })
  assert.deepEqual(fresh.settingsPreview("shared"), { total: 0, names: [] })
  assert.equal(fresh.peek("all"), undefined)
  assert.equal(fresh.preview("all"), undefined)
  assert.equal(fresh.count("all"), undefined)
  const read = fresh.read("all")
  assert.equal(calls.length, 8)
  gate.resolve()
  await Promise.all(owners.map(owner => fresh.read(owner)))
  assert.equal((await read).knowledge_bases[0].name, "新手册")
  assert.equal(fresh.settingsPreview("all"), undefined)
  assert.ok(fresh.preview("all").ready)
  fresh.preloadSettings()
  assert.equal(calls.length, 8)
  tick(15_000)
  fresh.preloadSettings()
  await Promise.all(owners.map(owner => fresh.read(owner)))
  assert.equal(calls.length, 12)
  assert.ok(calls.every(({ path }) => path.endsWith("&q=&page=1&page_size=20")))
})

test("设置首页不持久化草稿或不可读库名，搜索和翻页不覆盖摘要，刷新、撤权及写入及时失效", async t => {
  let status = 200, name = "目录首页"
  const { cache, client, storage } = setup(t, (path, init) => {
    if (init.method) return new Response(null, { status: 204 })
    if (status !== 200) return new Response(null, { status })
    if (path.includes("q=other")) return page({ name: "搜索结果" })
    if (path.includes("page=2&")) return Response.json({ total_count: 21, knowledge_bases: [{ ...book, name: "第二页" }] })
    return Response.json({ total_count: 3, knowledge_bases: [
      { ...book, name }, { ...book, id: "draft", has_effective_content: false, name: "待审" },
      { ...book, id: "private", permissions: { can_read: false }, name: "无权读取" },
    ] })
  })
  const stored = () => [...storage].filter(([key]) => key.includes("knowledge-preview")).map(([, value]) => value).join("")
  cache.preloadSettings()
  await Promise.all(["all", "team", "mine", "shared"].map(owner => cache.read(owner)))
  assert.equal([...storage.keys()].filter(key => key.includes("knowledge-preview")).length, 4)
  await client.list("mine", "other", 1, signal)
  await client.list("team", "", 2, signal)
  assert.match(stored(), /目录首页/)
  assert.doesNotMatch(stored(), /待审|无权读取|搜索结果|第二页/)
  name = "刷新结果"
  await cache.read("all", true)
  assert.match(stored(), /刷新结果/)
  status = 403
  await assert.rejects(cache.read("all", true), /访问权限/)
  assert.equal(stored(), "")
  status = 200
  await cache.read("all", true)
  await client.remove(book)
  assert.equal(stored(), "")
})

test("知识库展示摘要拒绝过期或损坏的数据，授权轮换及退出后不再恢复", async t => {
  const { cache, grant, storage, tick } = setup(t)
  cache.preloadSettings()
  await Promise.all(["all", "team", "mine", "shared"].map(owner => cache.read(owner)))
  const key = [...storage.keys()].find(key => key.endsWith(".all"))
  const original = storage.get(key)
  const { knowledgeFirstPages: reload } = await import("../src/lib/knowledge-first-pages.ts?settings-expiry")
  const fresh = reload("me")
  for (const patch of [{ user: "other" }, { expiresAt: grant.expiresAt + 1 }, { time: Date.now() + 1 },
    { total: 2 }, { names: [{ name: "注入" }] }, { total: -1 }]) {
    storage.set(key, JSON.stringify({ ...JSON.parse(original), ...patch }))
    assert.equal(fresh.settingsPreview("all"), undefined)
  }
  storage.set(key, "{")
  assert.equal(fresh.settingsPreview("all"), undefined)
  storage.set(key, original)
  tick(299_999)
  assert.deepEqual(fresh.settingsPreview("all"), { total: 1, names: ["手册"] })
  tick(1)
  assert.equal(fresh.settingsPreview("all"), undefined)
  saveDeviceGrant("me", { ...grant, token: "rotated" })
  assert.ok(!storage.has(key))
  const next = reload("me")
  next.preloadSettings()
  await Promise.all(["all", "team", "mine", "shared"].map(owner => next.read(owner)))
  assert.ok(storage.has(key))
  clearDeviceGrant()
  assert.ok(!storage.has(key))
  assert.equal(next.preview("all"), undefined)
})

test("四类首页按来源去重；热缓存直接读，过期后先展示摘要，手动刷新绕开热缓存", async t => {
  const { calls, cache, tick } = setup(t)
  const owners = ["all", "team", "mine", "shared"]
  const reads = owners.map(owner => cache.read(owner))
  const other = knowledgeFirstPages("me", restoreDeviceGrant("me"))
  assert.equal(cache, other)
  assert.equal(other.read("all", true), reads[0])
  const [first] = await Promise.all(reads)
  assert.deepEqual(calls.map(c => c.path), owners.map(owner => "/api/v1/kb?owner=" + owner + "&q=&page=1&page_size=20"))
  assert.ok(calls.every(({ init }) => init.headers.Authorization === "Bearer test-first-grant" && init.cache === "no-store" && init.credentials === "omit"))
  tick(14_999)
  assert.equal(await cache.read("all"), first)
  assert.equal(calls.length, 4)
  tick(1)
  const reload = other.read("all")
  assert.equal(cache.peek("all"), first)
  assert.notEqual(await reload, first)
  await other.read("all", true)
  assert.equal(calls.length, 6)
  tick(300_000)
  assert.equal(cache.peek("all"), undefined)
})

function progress(learned, running, failed = 0) {
  return { learned_count: learned, index_job_summary: { pending: 0, running, failed } }
}

test("同库学习完成、失败或重学时跨分类复用统计，不替换其他字段、不重查、不延长首页有效期", async t => {
  let state = progress(6,1)
  const { cache, calls, tick } = setup(t, path => path.includes("owner=mine")
    ? page({ ...state, name: "另一分类名称", description: "不应带入", index_job_summary: { ...state.index_job_summary, by_operation: { detail: "私密" } } })
    : page({ ...state, name: "资料" }))
  const [first] = await Promise.all([cache.read("all"),cache.read("mine")])
  const before = knowledgeRevision()
  tick(14_000)
  for (state of [progress(7,0), progress(6,1), progress(6,0,1)]) {
    await cache.read("mine",true)
    const current = await cache.read("all")
    assert.equal(cache.currentPage("all",first),current)
    const visible = current.knowledge_bases[0]
    assert.equal(visible.learned_count,state.learned_count)
    assert.deepEqual(visible.index_job_summary,state.index_job_summary)
    assert.equal(visible.name,"资料"); assert.equal(visible.description,undefined)
    assert.doesNotMatch(JSON.stringify(visible),/私密/)
    assert.equal(cache.preview("all").ready,true)
  }
  assert.equal(first.knowledge_bases[0].index_job_summary.running,1)
  assert.equal(knowledgeRevision(),before); assert.equal(calls.length,5)
  tick(1_000); assert.equal(cache.preview("all").ready,false)
  await cache.read("all")
  assert.equal(cache.currentPage("all",first),undefined)
})

test("先发后到的预热不能覆盖已观察到的学习结果，不同版本及不可读的库不互传统计", async t => {
  const delayed = Promise.withResolvers()
  let shared = 0
  const { cache, calls } = setup(t, path => {
    if (path.includes("owner=shared")) return shared++ ? page({ ...progress(1,0), revision: 2 }) : delayed.promise
    if (path.includes("owner=team")) return page({ id: "other", ...progress(4,1), permissions:{ can_read:false } })
    if (path.includes("owner=mine")) return page({ id: "other", ...progress(6,0), permissions:{ can_read:false } })
    return page(progress(7,0))
  })
  const preheat = cache.read("shared")
  await cache.read("all")
  delayed.resolve(page(progress(6,1)))
  assert.equal((await preheat).knowledge_bases[0].learned_count,7)
  assert.equal(cache.peek("all").knowledge_bases[0].learned_count,7)
  await cache.read("shared", true)
  assert.equal(cache.peek("shared").knowledge_bases[0].learned_count,1)
  assert.equal(cache.peek("all").knowledge_bases[0].learned_count,7)
  await cache.read("team"); await cache.read("mine")
  assert.equal(cache.peek("team").knowledge_bases[0].learned_count,4)
  assert.equal(calls.length,5)
})

test("从详情和搜索返回热首页时采用最新同库学习统计，取消的详情不能回填", async t => {
  const delayed = Promise.withResolvers()
  let detail = 0
  const { cache, client, calls } = setup(t, path => path.endsWith("/k")
    ? detail++ ? delayed.promise : Response.json({ ...book, ...progress(7,0), content:"正文" })
    : path.includes("q=test") ? page(progress(5,1,1)) : page(progress(6,1)))
  await cache.read("all")
  await client.book("k", signal)
  assert.equal(cache.peek("all").knowledge_bases[0].learned_count,7)
  assert.doesNotMatch(JSON.stringify(cache.peek("all")),/正文/)
  const controller = new AbortController()
  const late = client.book("k", controller.signal).catch(e=>e)
  controller.abort()
  await client.list("mine","test",1,signal)
  delayed.resolve(Response.json({...book,...progress(2,5)})); await late
  assert.equal((await cache.read("all")).knowledge_bases[0].learned_count,5)
  assert.equal(calls.length,4)
})

test("来源数量随预热分别就绪，区分空目录与未知，不为计数发请求或触发选库重读", async t => {
  const delayed = Promise.withResolvers()
  const { cache, calls, client, tick } = setup(t, path => {
    const params = new URL(path, "https://example.com").searchParams
    if (params.get("q")) return page()
    if (params.get("owner") === "shared") return delayed.promise
    const owner = params.get("owner")
    const total = { all: 45, team: 42, mine: 0 }[owner]
    const rows = Array.from({ length: Math.min(total, 20) }, (_, i) => ({ ...book, id: owner + i }))
    return Response.json({ knowledge_bases: rows, total_count: total })
  })
  const owners = ["all", "team", "mine", "shared"]
  const totals = () => owners.map(owner => cache.count(owner))
  const revision = knowledgeRevision(), seen = []
  assert.deepEqual(totals(), [undefined, undefined, undefined, undefined])
  const [all, team, mine, shared] = owners.map(owner => cache.read(owner))
  const unsubscribe = cache.subscribeCounts(() => seen.push(totals()))
  await Promise.all([all, team, mine])
  assert.deepEqual(seen.at(-1), [45, 42, 0, undefined])
  delayed.resolve(Response.json({ knowledge_bases: [1, 2, 3].map(id => ({ ...book, id: "shared" + id })), total_count: 3 }))
  await shared
  assert.deepEqual(seen.at(-1), [45, 42, 0, 3])
  await Promise.all(owners.map(owner => cache.read(owner)))
  assert.equal(calls.length, 4)
  assert.equal(knowledgeRevision(), revision)
  const updates = seen.length
  await client.list("team", "入职", 1, signal)
  assert.deepEqual(totals(), [45, 42, 0, 3])
  assert.equal(seen.length, updates)
  unsubscribe()
  await cache.read("mine", true)
  assert.equal(seen.length, updates)
  tick(300_000)
  assert.deepEqual(totals(), [undefined, undefined, undefined, undefined])
  assert.equal(calls.length, 6)
})

test("来源数量在刷新中断、搜索失权、写入和授权轮换时撤下，不把旧值或异常显示成零", async t => {
  let status = 200
  const { cache, client, grant } = setup(t, (_, init) => init.method ? new Response(null, { status: 204 })
    : status === 200 ? page() : new Response(null, { status }))
  let seen
  t.after(cache.subscribeCounts(() => { seen = [cache.count("all"), cache.count("mine")] }))
  await Promise.all([cache.read("all"), cache.read("mine")])
  assert.deepEqual(seen, [1, 1])
  status = 503
  await assert.rejects(cache.read("all", true), KnowledgeReadInterrupted)
  assert.ok(cache.peek("all"))
  assert.deepEqual(seen, [undefined, 1])
  status = 403
  await assert.rejects(client.list("mine", "手册", 1, signal), /访问权限/)
  assert.deepEqual(seen, [undefined, undefined])
  status = 200
  await cache.read("mine", true)
  assert.deepEqual(seen, [undefined, 1])
  await client.remove(book)
  assert.deepEqual(seen, [undefined, undefined])
  await cache.read("all")
  assert.equal(cache.count("all"), 1)
  saveDeviceGrant("me", { ...grant, token: "next" })
  assert.equal(knowledgeFirstPages("me").count("all"), undefined)
  assert.equal(cache.count("all"), undefined)
})

test("切换设置分区时热首页首帧即可操作，预热中、过期和手动刷新中的摘要不能提前解锁", async t => {
  let response
  const { cache, calls, tick } = setup(t, () => response ?? page())
  const owners = ["all", "team", "mine", "shared"]
  const reads = owners.map(owner => cache.read(owner))
  for (const owner of owners) assert.equal(cache.preview(owner), undefined)
  const loaded = await Promise.all(reads)
  tick(14_999)
  for (const owner of [...owners, "all"]) {
    const preview = cache.preview(owner)
    assert.equal(preview.page, loaded[owners.indexOf(owner)])
    assert.equal(preview.ready, true)
    assert.equal(await cache.read(owner), preview.page)
  }
  assert.equal(calls.length, 4)
  const gate = Promise.withResolvers()
  response = gate.promise
  const refresh = cache.read("all", true)
  assert.deepEqual(cache.preview("all"), { page: loaded[0], ready: false })
  assert.equal(cache.preview("mine").ready, true)
  tick(1)
  assert.deepEqual(cache.preview("mine"), { page: loaded[2], ready: false })
  gate.resolve(page({ name: "新资料" }))
  const next = await refresh
  assert.deepEqual(cache.preview("all"), { page: next, ready: true })
  tick(300_000)
  assert.equal(cache.preview("all"), undefined)
  assert.equal(calls.length, 5)
})

test("空首页也能直接展示，刷新中断后只能预览，失去授权后立即撤下", async t => {
  let offline = false
  const { cache } = setup(t, () => {
    if (offline) throw new TypeError("连接中断")
    return Response.json({ knowledge_bases: [], total_count: 0 })
  })
  const empty = await cache.read("shared")
  assert.deepEqual(cache.preview("shared"), { page: empty, ready: true })
  offline = true
  await assert.rejects(cache.read("shared", true), KnowledgeReadInterrupted)
  assert.deepEqual(cache.preview("shared"), { page: empty, ready: false })
  clearDeviceGrant()
  assert.equal(cache.preview("shared"), undefined)
})

test("首页预热卡住时合并等待，超时只释放该分类，重试后不接收迟到的摘要", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const old = Promise.withResolvers(), team = Promise.withResolvers()
  let reads = 0
  const { cache, calls } = setup(t, path => {
    if (path.includes("owner=team")) return team.promise
    return ++reads === 1 ? old.promise : page({ name: "新资料" })
  })
  const initial = cache.read("all")
  const failure = initial.catch(error => error)
  t.mock.timers.tick(14_999)
  assert.equal(cache.read("all", true), initial)
  assert.equal(calls[0].init.signal.aborted, false)
  const other = cache.read("team")
  t.mock.timers.tick(1)
  assert.equal(calls[0].init.signal.aborted, true)
  assert.ok(await failure instanceof KnowledgeReadInterrupted)
  assert.equal(calls[1].init.signal.aborted, false)
  assert.equal(cache.peek("all"), undefined)
  assert.equal(reads, 1)
  const retry = cache.read("all", true)
  assert.notEqual(retry, initial)
  assert.equal(cache.read("all"), retry)
  const fresh = await retry
  assert.equal(fresh.knowledge_bases[0].name, "新资料")
  old.resolve(page({ name: "迟到的资料" }))
  team.resolve(page({ id: "other" }))
  assert.equal((await other).knowledge_bases[0].id, "other")
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(await cache.read("all"), fresh)
  assert.equal(calls.length, 3)
})

test("刷新超时保留旧摘要供预览，下一次普通读取也必须重新核实", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const delayed = Promise.withResolvers()
  let reads = 0
  const { cache } = setup(t, () => ++reads === 2 ? delayed.promise : page({ revision: reads }))
  const before = await cache.read("mine")
  const pending = cache.read("mine", true)
  const failure = pending.catch(error => error)
  t.mock.timers.tick(15_000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(cache.peek("mine"), before)
  const retry = cache.read("mine")
  assert.notEqual(retry, pending)
  assert.ok(await failure instanceof KnowledgeReadInterrupted)
  const next = await retry
  assert.equal(next.knowledge_bases[0].revision, 3)
  delayed.resolve(page({ revision: 2 }))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(cache.peek("mine"), next)
  assert.equal(reads, 3)
})

test("搜索超时后，迟到的授权或权限错误不能清除同账号的新首页", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let delayed
  const { cache, client, calls } = setup(t, path => path.includes("q=old") ? delayed.promise : page())
  for (const status of [401, 403, 404]) {
    delayed = Promise.withResolvers()
    const failure = client.list("all", "old", 1, signal).catch(error => error)
    t.mock.timers.tick(15_000)
    assert.equal(calls.at(-1).init.signal.aborted, true)
    assert.ok(await failure instanceof KnowledgeReadInterrupted)
    const latest = await cache.read("all", true)
    const revision = knowledgeRevision()
    delayed.resolve(new Response(null, { status }))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(knowledgeRevision(), revision)
    assert.equal(cache.peek("all"), latest)
  }
  assert.equal(calls.length, 6)
})

test("预热和刷新保留服务端的 SHA-256 图标版本，换图、撤权和额外参数不会沿用旧标识", async t => {
  const path = "/api/v1/kb/k/avatar?v=sha256:"
  const first = path + "1".repeat(64), next = path + "a".repeat(64)
  let fields = { avatar_path: first }
  const { cache, calls } = setup(t, () => page(fields))
  const read = async (force = false) => (await cache.read("all", force)).knowledge_bases[0].avatar_path
  assert.equal(await read(), first)
  assert.equal(await read(), first)
  assert.equal(calls.length, 1)
  fields = { avatar_path: next }
  assert.equal(await read(true), next)
  fields = { avatar_path: next + "&token=extra" }
  assert.equal(await read(true), undefined)
  fields = { avatar_path: next, permissions: { can_read: false } }
  assert.equal(await read(true), undefined)
})

const iconPath = (id, digit = "a") => "/api/v1/kb/" + id + "/avatar?v=sha256:" + digit.repeat(64)
const iconResponse = (size = 32) => new Response(new Uint8Array(size), { headers: { "Content-Type": "image/webp" } })

test("设置和选库共享同版本图标，一个入口关闭不打断另一个；换图、到期和解码失败重新读取", async t => {
  const pending = Promise.withResolvers()
  const { client, calls, tick, storage } = setup(t, () => calls.length === 1 ? pending.promise : iconResponse())
  const other = accountKnowledge("me"), before = [...storage], closing = new AbortController()
  const read = (digit = "a") => other.bookIcon("k", iconPath("k", digit), signal)
  const menu = client.bookIcon("k", iconPath("k"), closing.signal).catch(e => e)
  const settings = read()
  assert.equal(calls.length, 1)
  closing.abort()
  assert.equal(calls[0].init.signal.aborted, false)
  pending.resolve(iconResponse())
  assert.equal((await menu).name, "AbortError")
  const first = await settings
  tick(14_999)
  assert.equal((await read()).blob, first.blob)
  assert.equal(calls.length, 1)
  tick(1)
  assert.notEqual((await read()).blob, first.blob)
  const updated = await read("b")
  first.discard()
  assert.equal((await read("b")).blob, updated.blob)
  assert.equal(calls.length, 3)
  updated.discard()
  assert.notEqual((await read("b")).blob, updated.blob)
  assert.equal(calls.length, 4)
  assert.ok(calls.every(({ path, init }) => path === "/api/v1/kb/k/avatar" && init.cache === "no-store" && init.credentials === "omit"))
  assert.deepEqual([...storage], before)
})

test("更多操作重开后复用同版本知识库图标和地址，换图后只取一次新版", async t => {
  const { client, calls, tick } = setup(t, () => iconResponse())
  const read = (digit = "a") => client.bookIcon("k", iconPath("k", digit), signal, true)
  const first = await read()
  tick(60_000)
  const reopened = await read()
  assert.equal(calls.length, 1)
  assert.match(first.src, /^blob:/)
  assert.equal(reopened.src, first.src)
  const changed = await read("b")
  assert.notEqual(changed.src, first.src)
  first.discard()
  assert.equal((await read("b")).src, changed.src)
  assert.equal(calls.length, 2)
})

test("快速翻页时在途请求不挤掉当前页正在展示的知识库图标，卸载后恢复容量限制", async t => {
  const gate = Promise.withResolvers()
  const { client } = setup(t, path => path.includes("/old") ? gate.promise.then(() => iconResponse()) : iconResponse())
  const read = (id, view) => client.bookIcon(id, iconPath(id), view.signal, true)
  const first = new AbortController(), second = new AbortController()
  const old = Array.from({ length: 20 }, (_, i) => read("old" + i, first).catch(error => error))
  const current = await Promise.all(Array.from({ length: 20 }, (_, i) => read("new" + i, second)))
  first.abort()
  gate.resolve()
  await Promise.all(old)
  for (const image of current) assert.ok(resolveObjectURL(image.src))
  second.abort()
  for (let i = 0; i < 32; i++) await client.bookIcon(String(i), iconPath(String(i)), signal)
  for (const image of current) assert.equal(resolveObjectURL(image.src), undefined)
})

test("图标缓存随目录权限、写入和授权失效，旧授权的迟到响应不能回填", async t => {
  let status = 200, delayed
  const { client, cache, grant, calls } = setup(t, (path, init) => {
    if (init.method) return new Response(null, { status: 204 })
    if (path.endsWith("/avatar")) return delayed?.promise ?? iconResponse()
    return status === 200 ? page({ avatar_path: iconPath("k") }) : new Response(null, { status })
  })
  const read = () => client.bookIcon("k", iconPath("k"), signal)
  await cache.read("mine")
  const first = await read()
  status = 403
  await assert.rejects(cache.read("mine", true), /访问权限/)
  status = 200
  await cache.read("mine", true)
  const fresh = await read()
  assert.notEqual(fresh.blob, first.blob)
  await client.remove(book)
  delayed = Promise.withResolvers()
  const old = read().catch(e => e), request = calls.at(-1)
  assert.equal(request.path, "/api/v1/kb/k/avatar")
  saveDeviceGrant("me", { ...grant, token: "next" })
  const gate = delayed
  delayed = undefined
  const next = await read()
  assert.equal(request.init.signal.aborted, true)
  assert.equal(calls.at(-1).init.headers.Authorization, "Bearer next")
  gate.resolve(iconResponse())
  assert.ok(await old instanceof KnowledgeAuthorizationError)
  assert.equal((await read()).blob, next.blob)
  clearDeviceGrant()
  await assert.rejects(read(), KnowledgeAuthorizationError)
})

test("目录撤权、分类拒绝和换图都会中止旧图标，忽略取消的迟到响应不能重新展示", async t => {
  let gate, status = 200, canRead = true
  const { client, cache, calls } = setup(t, path => path.endsWith("/avatar") ? gate?.promise ?? iconResponse()
    : status === 200 ? page({ avatar_path: iconPath("k"), permissions: { can_read: canRead } }) : new Response(null, { status }))
  const read = (digit = "a") => client.bookIcon("k", iconPath("k", digit), signal)
  for (const change of ["撤权", "拒绝", "换图"]) {
    canRead = true; status = 200
    await cache.read("mine", true)
    gate = Promise.withResolvers()
    const old = read().catch(e => e), request = calls.at(-1), delayed = gate
    gate = undefined
    if (change === "撤权") {
      canRead = false
      await cache.read("mine", true)
    } else if (change === "拒绝") {
      status = 403
      await assert.rejects(cache.read("mine", true), /访问权限/)
    } else {
      await read("b")
    }
    delayed.resolve(iconResponse())
    const result = await old
    assert.equal(request.init.signal.aborted, true, change)
    assert.ok(result instanceof Error, change)
  }
})

test("图标读取失败不缓存，无版本和大图不留存，连续浏览只复用最近的图标", async t => {
  let response = () => new Response(null, { status: 404 })
  const { client, calls } = setup(t, () => response())
  const read = (id = "k", path = iconPath(id)) => client.bookIcon(id, path, signal)
  await assert.rejects(read(), /访问权限/)
  response = () => iconResponse(256 * 1024 + 1)
  assert.notEqual((await read()).blob, (await read()).blob)
  response = () => iconResponse()
  const plain = "/api/v1/kb/k/avatar"
  assert.notEqual((await read("k", plain)).blob, (await read("k", plain)).blob)
  const first = await read()
  for (let i = 1; i <= 32; i++) await read(String(i))
  await read("32")
  assert.equal(calls.length, 38)
  assert.notEqual((await read()).blob, first.blob)
  assert.equal(calls.length, 39)
})

test("只复用卡片摘要，不存正文、凭据、草稿、共享名单或嵌套附加字段", async t => {
  const { cache, storage } = setup(t, () => page({ content: "私密正文", draft: { name: "私密草稿" }, token: "私密凭据",
    user: { ...book.user, email: "私密邮箱" }, permissions: { ...book.permissions, extra: "私密内容" },
    shared_users: [{ id: "私密成员" }], shared_groups: [{ id: "私密分组" }], grants: ["私密授权"], sharingSummary: "私密注入",
    tags: [{ id: "tag", name: "培训", secret: "私密标签" }], avatar_path: "/api/v1/kb/k/avatar?v=a&token=私密票据",
    index_job_summary: { pending: 0, running: 1, failed: 0, data: "私密数据" } }))
  const before = [...storage]
  const result = await cache.read("mine")
  const [item] = result.knowledge_bases
  assert.equal(item.enabled, true)
  assert.equal(item.learned_count, 6)
  assert.equal(item.index_job_summary.running, 1)
  assert.equal(bookSharingSummary(item, "me"), "已共享给 1 人、1 个分组")
  assert.equal(bookSharingSummary(item, "other"), "")
  assert.doesNotMatch(JSON.stringify([cache, result, cache.peek("mine")]), /私密|test-first-grant/)
  assert.deepEqual([...storage], before)
})

test("换账号后拒绝旧缓存、旧客户端和迟到响应，不清除新授权", async t => {
  const delayed = Promise.withResolvers()
  const { cache, calls, grant, client } = setup(t, path => path.includes("owner=mine") ? delayed.promise : page())
  await cache.read("all")
  const pending = cache.read("mine")
  saveDeviceGrant("other", { ...grant, token: "test-next" })
  assert.equal(cache.peek("all"), undefined)
  await assert.rejects(client.list("all", "", 1, signal), KnowledgeAuthorizationError)
  const next = knowledgeFirstPages("other")
  assert.equal(calls[1].init.signal.aborted, true)
  delayed.resolve(page({ name: "旧账号" }))
  await assert.rejects(pending, KnowledgeAuthorizationError)
  await assert.rejects(cache.read("all"), KnowledgeAuthorizationError)
  assert.equal(restoreDeviceGrant("other").token, "test-next")
  assert.equal(next.peek("mine"), undefined)
  assert.equal((await next.read("all")).knowledge_bases[0].name, "手册")
  assert.equal(calls.length, 3)
  assert.equal(calls.at(-1).init.headers.Authorization, "Bearer test-next")
})

test("同账号、相同过期时间的授权轮换也隔离，注销和过期后不能继续读取旧目录", async t => {
  const { cache, grant, tick, client, calls } = setup(t)
  await cache.read("all")
  saveDeviceGrant("me", { ...grant, token: "test-rotated" })
  assert.equal(cache.peek("all"), undefined)
  await assert.rejects(cache.read("all"), KnowledgeAuthorizationError)
  const next = knowledgeFirstPages("me")
  assert.notEqual(next, cache)
  await next.read("all")
  await client.list("mine", "搜索", 1, signal)
  assert.equal(calls.at(-1).init.headers.Authorization, "Bearer test-rotated")
  assert.equal(next.peek("mine"), undefined)
  clearDeviceGrant()
  assert.equal(next.peek("all"), undefined)
  await assert.rejects(next.read("all"), KnowledgeAuthorizationError)
  saveDeviceGrant("me", { ...grant, token: "test-renewed" })
  const renewed = knowledgeFirstPages("me")
  await renewed.read("team")
  tick(600_000)
  assert.equal(renewed.peek("team"), undefined)
  await assert.rejects(renewed.read("team"), KnowledgeAuthorizationError)
  assert.equal(knowledgeFirstPages("me"), undefined)
})

test("授权轮换早于下一次渲染时，不缓存旧授权的迟到结果", async t => {
  const delayed = Promise.withResolvers()
  const { cache, grant } = setup(t, () => delayed.promise)
  const pending = cache.read("team")
  saveDeviceGrant("me", { ...grant, token: "test-rotated" })
  delayed.resolve(page())
  await assert.rejects(pending, KnowledgeAuthorizationError)
  assert.equal(knowledgeFirstPages("me").peek("team"), undefined)
})

test("中断时保留摘要，权限错误和残缺列表清掉对应来源，其他预热不被中断", async t => {
  let status = 200
  const delayed = Promise.withResolvers()
  const { cache, calls } = setup(t, path => {
    if (path.includes("owner=team")) return delayed.promise
    if (!status) throw new TypeError()
    if (status === 206) return Response.json({ total_count: 2, knowledge_bases: [book] })
    return status === 200 ? page() : new Response(null, { status })
  })
  const team = cache.read("team")
  const earlier = await cache.read("all")
  for (status of [503, 0]) {
    await assert.rejects(cache.read("all", true), KnowledgeReadInterrupted)
    assert.equal(cache.peek("all"), earlier)
  }
  for (const code of [403, 404, 206]) {
    status = 200
    await cache.read("all", true)
    status = code
    await assert.rejects(cache.read("all", true), code === 206 ? /不完整/ : code === 404 ? /暂不支持知识库/ : /没有知识库访问权限/)
    assert.equal(cache.peek("all"), undefined)
  }
  assert.equal(calls[0].init.signal.aborted, false)
  delayed.resolve(page())
  assert.equal(await team, cache.peek("team"))
  status = 401
  await assert.rejects(cache.read("mine"), KnowledgeAuthorizationError)
  assert.equal(cache.peek("team"), undefined)
  const count = calls.length
  await assert.rejects(cache.read("all"), KnowledgeAuthorizationError)
  assert.equal(calls.length, count)
  status = 200
  await cache.read("mine", true)
  assert.equal(calls.length, count + 1)
})

test("只有搜索结果时，首页、搜索、图标或管理读取收到 401 都会通知撤下结果，手动恢复只通知其他入口", async t => {
  let expired = false
  const { cache, client, calls } = setup(t, () => expired ? new Response(null, { status: 401 }) : page())
  const reader = Symbol(), search = (retry = false) => client.list("shared", "manual", 1, signal, { reader, retry })
  const events = []
  t.after(subscribeKnowledge(() => events.push(knowledgeRevision())))
  for (const fail of [() => cache.read("all"), () => client.list("team", "test", 1, signal),
    () => client.bookIcon("k", iconPath("k"), signal), () => client.writePolicy(signal)]) {
    const before = knowledgeRevision(), count = events.length
    assert.equal((await search()).knowledge_bases[0].name, "手册")
    assert.equal(cache.peek("shared"), undefined)
    expired = true
    await assert.rejects(fail(), KnowledgeAuthorizationError)
    assert.deepEqual(events.slice(count), [before + 1])
    assert.equal(knowledgeRevision(reader), before + 1)
    const blocked = calls.length
    await assert.rejects(search(), KnowledgeAuthorizationError)
    await assert.rejects(cache.read("all"), KnowledgeAuthorizationError)
    assert.equal(calls.length, blocked)
    await assert.rejects(search(true), KnowledgeAuthorizationError)
    assert.equal(events.length, count + 1)
    expired = false
    await search(true)
    assert.deepEqual(events.slice(count), [before + 1, before + 2])
    assert.equal(knowledgeRevision(reader), before + 1)
    assert.equal(calls.length, blocked + 2)
  }
})

test("授权失效同步取消在途翻页，首页手动恢复后其他入口复用新页面，迟到的旧结果不能回填", async t => {
  const delayed = Promise.withResolvers()
  let expired = false
  const { cache, client, calls } = setup(t, path => path.includes("page=2&") ? delayed.promise
    : expired ? new Response(null, { status: 401 }) : page({ name: "新资料" }))
  const pending = client.list("shared", "", 2, signal).catch(error => error)
  const changes = []
  t.after(subscribeKnowledge(() => changes.push(cache.peek("all"))))
  expired = true
  await assert.rejects(cache.read("mine"), KnowledgeAuthorizationError)
  assert.equal(calls[0].init.signal.aborted, true)
  assert.ok(await pending instanceof KnowledgeAuthorizationError)
  assert.deepEqual(changes, [undefined])
  expired = false
  const fresh = await cache.read("all", true)
  assert.deepEqual(changes, [undefined, fresh])
  delayed.resolve(new Response(null, { status: 401 }))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(await cache.read("all"), fresh)
  assert.equal(changes.length, 2); assert.equal(calls.length, 3)
})

test("共享首页失权或不可用时立即通知其他入口，不自动重试，手动刷新成功后同步恢复", async t => {
  let status = 200
  const { cache, calls } = setup(t, path => path.includes("owner=team") || status === 200
    ? page({ name: "资料" }) : new Response(null, { status }))
  const team = await cache.read("team")
  await cache.read("all")
  const changes = []
  t.after(subscribeKnowledge(() => changes.push(cache.peek("all"))))
  for (const code of [403, 404]) {
    const prior = changes.length, count = calls.length
    status = code
    const error = code === 403 ? /没有知识库访问权限/ : /暂不支持知识库/
    await assert.rejects(cache.read("all", true), error)
    assert.deepEqual(changes.slice(prior), [undefined])
    assert.equal(cache.preview("all"), undefined)
    await assert.rejects(cache.read("all"), error)
    assert.equal(await cache.read("team"), team)
    assert.equal(calls.length, count + 1)
    await assert.rejects(cache.read("all", true), error)
    assert.equal(changes.length, prior + 1)
    status = 200
    const retry = cache.read("all", true)
    assert.equal(cache.read("all"), retry)
    const fresh = await retry
    assert.deepEqual(changes.slice(prior), [undefined, fresh])
    assert.equal(await cache.read("all"), fresh)
    assert.equal(calls.length, count + 3)
  }
})

test("搜索受限时同步保留具体原因，不因切词、翻页或订阅通知反复请求，允许手动恢复", async t => {
  let status = 0
  const { cache, client, calls } = setup(t, path => status && path.includes("q=manual")
    ? new Response(null, { status }) : page())
  const mine = await cache.read("mine")
  await cache.read("all")
  const reader = Symbol(), other = Symbol()
  const search = (force = false) => client.list("all", "manual", 1, signal, { reader, retry: force })
  for (const code of [403, 404]) {
    const start = calls.length, version = knowledgeRevision()
    status = code
    const error = code === 403 ? /没有知识库访问权限/ : /暂不支持知识库/
    await assert.rejects(search(), error)
    assert.equal(cache.peek("all"), undefined)
    assert.equal(cache.peek("mine"), mine)
    assert.equal(knowledgeRevision(), version + 1)
    await assert.rejects(cache.read("all"), error)
    await assert.rejects(client.list("all", "other", 1, signal), error)
    await assert.rejects(client.list("all", "", 2, signal), error)
    assert.equal(calls.length, start + 1)
    await assert.rejects(search(true), error)
    assert.equal(knowledgeRevision(), version + 1)
    assert.equal(knowledgeRevision(reader), version + 1)
    status = 0
    assert.equal((await search(true)).knowledge_bases[0].name, "手册")
    assert.equal(cache.peek("all"), undefined)
    assert.equal(knowledgeRevision(), version + 2)
    assert.equal(knowledgeRevision(reader), version + 1)
    assert.equal(knowledgeRevision(other), version + 2)
    await cache.read("all")
    assert.equal(calls.length, start + 4)
  }
})

test("搜索得知权限已收回时撤下重叠首页和图标，不清除无关来源，也不让发起搜索的入口重复读取", async t => {
  let restricted = false
  const { cache, client, calls } = setup(t, path => {
    if (path.endsWith("/avatar")) return iconResponse()
    if (path.includes("owner=team")) return page({ id: "other" })
    return page({ avatar_path: iconPath("k"), permissions: { can_manage_permissions: !restricted, can_read: true },
      ...(path.includes("q=manual") ? { name: "搜索结果", draft: { name: "私密草稿" } } : {}) })
  })
  const [all, shared, team] = await Promise.all([cache.read("all"), cache.read("shared"), cache.read("team")])
  const icon = await client.bookIcon("k", iconPath("k"), signal)
  const reader = Symbol(), before = knowledgeRevision(), counts = [], updates = []
  t.after(cache.subscribeCounts(() => counts.push([cache.count("all"), cache.count("shared"), cache.count("team")])))
  t.after(subscribeKnowledge(() => updates.push([cache.peek("all"), cache.peek("shared"), cache.peek("team")])))
  const search = () => client.list("shared", "manual", 1, signal, { reader, retry: false })
  await search()
  assert.equal(cache.peek("all"), all); assert.equal(cache.peek("shared"), shared)
  assert.equal(knowledgeRevision(), before)
  restricted = true
  assert.equal((await search()).knowledge_bases[0].permissions.can_manage_permissions, false)
  assert.deepEqual(updates, [[undefined, undefined, team]])
  assert.deepEqual(counts, [[undefined, undefined, 1]])
  assert.equal(knowledgeRevision(), before + 1); assert.equal(knowledgeRevision(reader), before)
  assert.equal(calls.length, 6)
  assert.notEqual((await client.bookIcon("k", iconPath("k"), signal)).blob, icon.blob)
  for (const owner of ["shared", "all"]) {
    const first = await cache.read(owner)
    assert.equal(first.knowledge_bases[0].permissions.can_manage_permissions, false)
    assert.doesNotMatch(JSON.stringify(first), /搜索结果|私密草稿/)
  }
  assert.equal(await cache.read("team"), team); assert.equal(calls.length, 9)
})

test("翻页发现停用时，预热的旧首页不得回填，重叠读取合并核实一次", async t => {
  const delayed = Promise.withResolvers()
  let reads = 0
  const { cache, client, calls } = setup(t, path => path.includes("page=2&")
    ? Response.json({ knowledge_bases: [{...book, enabled: false}], total_count: 21, page: 2, page_size: 20 })
    : ++reads === 1 ? delayed.promise : page({ enabled: false }))
  const first = cache.read("shared")
  await client.list("all", "", 2, signal)
  assert.equal(cache.read("shared"), first)
  delayed.resolve(page())
  assert.equal((await first).knowledge_bases[0].enabled, false)
  assert.equal(cache.peek("shared").knowledge_bases[0].enabled, false)
  assert.equal(cache.peek("all"), undefined); assert.equal(calls.length, 3)
})

test("搜索和首页持续返回相反权限时不循环读回旧权限，手动刷新仍可恢复", async t => {
  let conflict = true
  const { cache, client, calls } = setup(t, path => page({ enabled: conflict && !path.includes("q=manual") }))
  await cache.read("all")
  await client.list("all", "manual", 1, signal)
  assert.equal(cache.preview("all"), undefined)
  await assert.rejects(cache.read("all"), /权限.*刷新/)
  await assert.rejects(cache.read("all"), /权限.*刷新/)
  assert.equal(calls.length, 3)
  conflict = false
  const current = await cache.read("all", true)
  assert.equal(current.knowledge_bases[0].enabled, false)
  assert.equal(await cache.read("all"), current); assert.equal(calls.length, 4)
})

test("翻页失权只中止同分类在途请求，迟到的首页不能覆盖恢复后的结果", async t => {
  const delayed = Promise.withResolvers()
  let hold = true
  const { cache, client, calls } = setup(t, path => path.includes("page=2&") ? new Response(null, { status: 403 })
    : hold ? delayed.promise : page({ name: "新资料" }))
  const all = cache.read("all").catch(e => e), team = cache.read("team").catch(e => e)
  const search = client.list("all", "old", 1, signal).catch(e => e)
  await assert.rejects(client.list("all", "", 2, signal), /访问权限/)
  assert.equal(calls[0].init.signal.aborted, true)
  assert.equal(calls[1].init.signal.aborted, false)
  assert.equal(calls[2].init.signal.aborted, true)
  assert.match((await all).message, /访问权限/)
  assert.match((await search).message, /访问权限/)
  hold = false
  const restored = await cache.read("all", true)
  delayed.resolve(page({ name: "旧资料" }))
  assert.equal((await team).knowledge_bases[0].name, "旧资料")
  assert.equal(cache.peek("all"), restored)
  assert.equal(restored.knowledge_bases[0].name, "新资料")
})

test("首次预热失败没有可撤下的卡片，打开分类时仍能读取；换授权不继承此前的拒绝", async t => {
  let status = 403
  const { cache, grant, calls } = setup(t, () => status === 200 ? page() : new Response(null, { status }))
  const initial = knowledgeRevision()
  await assert.rejects(cache.read("mine"), /访问权限/)
  assert.equal(knowledgeRevision(), initial)
  status = 200
  await cache.read("mine")
  status = 403
  await assert.rejects(cache.read("mine", true), /访问权限/)
  assert.equal(knowledgeRevision(), initial + 1)
  status = 200
  saveDeviceGrant("me", { ...grant, token: "replacement" })
  const renewed = knowledgeFirstPages("me")
  assert.equal((await renewed.read("mine")).total_count, 1)
  assert.equal(calls.length, 4)
})

test("刷新中断后不把旧数据当作热缓存，恢复时清除其他分类中已撤销的权限", async t => {
  let state = "initial"
  const { cache, calls } = setup(t, () => {
    if (state === "offline") throw new TypeError()
    if (state === "read") return page({ permissions: { can_read: true, can_manage_permissions: false } })
    if (state === "deleted") return Response.json({ knowledge_bases: [], total_count: 0 })
    return page()
  })
  const [first] = await Promise.all([cache.read("all"), cache.read("mine")])
  state = "offline"
  await assert.rejects(cache.read("all", true), KnowledgeReadInterrupted)
  assert.equal(cache.peek("all"), first)
  state = "read"
  const next = await cache.read("all")
  assert.equal(calls.length, 4)
  assert.equal(next.knowledge_bases[0].permissions.can_manage_permissions, false)
  assert.equal(cache.peek("mine"), undefined)
  await cache.read("mine")
  state = "deleted"
  await cache.read("mine", true)
  assert.equal(cache.peek("all"), undefined)
})

test("已观察到的移除不能被迟到的共享首页恢复；订阅先撤下旧卡片，所有读取合并一次核对", async t => {
  const old = Promise.withResolvers(), latest = Promise.withResolvers(), other = Promise.withResolvers()
  const empty = () => Response.json({ knowledge_bases: [], total_count: 0 })
  let shared = 0, revoked = false
  const { cache, calls } = setup(t, path => {
    if (path.includes("owner=team")) return other.promise
    if (path.includes("owner=shared")) return [page(), old.promise, latest.promise][shared++]
    return revoked ? empty() : page()
  })
  await Promise.all([cache.read("all"),cache.read("shared")])
  const pending = cache.read("shared",true), team = cache.read("team")
  const observations = []
  t.after(subscribeKnowledge(() => observations.push([cache.peek("all")?.total_count,cache.peek("shared")])))
  revoked = true
  await cache.read("all",true)
  assert.deepEqual(observations,[[0,undefined]])
  old.resolve(page({name:"旧权限摘要"})); await new Promise(resolve=>setImmediate(resolve))
  assert.equal(cache.peek("shared"),undefined)
  assert.equal(cache.read("shared"),pending); assert.equal(cache.read("shared",true),pending)
  assert.equal(shared,3)
  other.resolve(page({id:"other"})); assert.equal((await team).knowledge_bases[0].id,"other")
  latest.resolve(empty()); assert.equal((await pending).total_count,0)
  assert.equal((await cache.read("shared")).total_count,0)
  assert.equal(calls.length,6); assert.equal(observations.length,1)
})

test("首次预热发生权限冲突也必须核对，已与新权限一致的结果不增加请求", async t => {
  const old = Promise.withResolvers(), same = Promise.withResolvers()
  const restricted = () => page({permissions:{can_read:true,can_manage_permissions:false}})
  let shared = 0
  const { cache, calls } = setup(t, path => {
    if (path.includes("owner=shared")) return shared++ === 0 ? old.promise : restricted()
    if (path.includes("owner=mine")) return same.promise
    return restricted()
  })
  const early = cache.read("shared"), current = cache.read("mine")
  await cache.read("all")
  old.resolve(page()); same.resolve(restricted())
  assert.equal((await early).knowledge_bases[0].permissions.can_manage_permissions,false)
  assert.equal((await current).knowledge_bases[0].permissions.can_manage_permissions,false)
  assert.equal(cache.peek("all").knowledge_bases[0].permissions.can_manage_permissions,false)
  assert.equal(calls.length,4)
})

test("同一批读取中权限反复变化时最多补读一次，不发布冲突摘要也不循环加载", async t => {
  const old = Promise.withResolvers(), retry = Promise.withResolvers()
  let shared = 0, enabled = true
  const { cache } = setup(t, path => path.includes("owner=shared") ? (shared++ === 0 ? old.promise : retry.promise) : page({enabled}))
  await cache.read("all")
  const pending = cache.read("shared")
  enabled = false; await cache.read("all",true)
  old.resolve(page()); await new Promise(resolve=>setImmediate(resolve))
  assert.equal(shared,2)
  enabled = true; await cache.read("all",true)
  retry.resolve(page({enabled:false}))
  await assert.rejects(pending,/变化/)
  assert.equal(cache.peek("shared"),undefined); assert.equal(cache.peek("all").knowledge_bases[0].enabled,true)
  assert.equal(shared,2)
})

test("两个入口持续返回相反权限时停止自动刷新，撤下冲突页并允许逐项手动恢复", async t => {
  let inconsistent = true, events = 0
  const { cache, calls } = setup(t,path => page({permissions:{can_read:true,can_manage_permissions:inconsistent && path.includes("owner=shared")}}))
  const read = () => Promise.allSettled([cache.read("all"),cache.read("shared")])
  t.after(subscribeKnowledge(()=>{ if (++events < 5) queueMicrotask(read) }))
  await read(); await new Promise(resolve=>setImmediate(resolve))
  assert.equal(events,1); assert.equal(calls.length,3)
  for (const owner of ["all","shared"]) {
    assert.equal(cache.peek(owner),undefined)
    await assert.rejects(cache.read(owner),/权限.*刷新/)
  }
  assert.equal(calls.length,3)
  inconsistent = false
  for (const owner of ["all","shared"]) {
    const latest = await cache.read(owner,true)
    assert.equal(latest.knowledge_bases[0].permissions.can_manage_permissions,false)
    assert.equal(await cache.read(owner),latest)
  }
  assert.equal(calls.length,5); assert.equal(events,1)
})

test("同账号换授权后，旧请求迟到的拒绝不能撤下新目录", async t => {
  const delayed = Promise.withResolvers()
  const { grant, client } = setup(t, (_, init) => init.method ? delayed.promise : page())
  const old = client.remove(book)
  saveDeviceGrant("me", { ...grant, token: "test-rotated" })
  const next = knowledgeFirstPages("me")
  const current = await next.read("all")
  delayed.resolve(new Response(null, { status: 401 }))
  await assert.rejects(old, KnowledgeAuthorizationError)
  assert.equal(next.peek("all"), current)
})

test("写入失效清除全部来源，丢弃旧请求且不打断新一轮并发复用", async t => {
  const old = Promise.withResolvers(), fresh = Promise.withResolvers()
  let count = 0
  const { calls, cache, client } = setup(t, (path, init) => {
    if (init.method === "DELETE") return new Response(null, { status: 204 })
    if (path.includes("owner=all")) return ++count === 1 ? old.promise : fresh.promise
  })
  await cache.read("shared")
  const pending = cache.read("all")
  const revision = knowledgeRevision()
  let notified = 0
  t.after(subscribeKnowledge(() => { notified++ }))
  await client.remove(book)
  assert.equal(cache.peek("shared"), undefined)
  assert.equal(notified, 1)
  assert.equal(knowledgeRevision(), revision + 1)
  assert.equal(calls[1].init.signal.aborted, true)
  const next = cache.read("all")
  old.resolve(page({ name: "过期" }))
  await assert.rejects(pending, { name: "AbortError" })
  assert.equal(cache.read("all"), next)
  fresh.resolve(page({ name: "新记录" }))
  await next
  assert.equal(cache.peek("all").knowledge_bases[0].name, "新记录")
  assert.equal(count, 2)
})

test("权限被收回、版本冲突和写入回执丢失使缓存失效，普通参数错误不影响缓存", async t => {
  let status = 400
  const { cache, client } = setup(t, (_, init) => {
    if (!init.method) return page()
    if (!status) throw new TypeError()
    return new Response(null, { status })
  })
  const first = await cache.read("mine")
  await assert.rejects(client.remove(book))
  assert.equal(cache.peek("mine"), first)
  for (const [code, error] of [[401, KnowledgeAuthorizationError], [403, /访问权限/], [404, /访问权限/], [412, RevisionConflict], [502, Unconfirmed], [0, Unconfirmed]]) {
    await cache.read("mine", true)
    status = code
    await assert.rejects(client.remove(book), error)
    assert.equal(cache.peek("mine"), undefined)
  }
})

test("导入待解析、未入库和再次查询不重复失效，确认入库后再刷新", async t => {
  const states = []
  const { cache, client } = setup(t, path => {
    if (!path.includes("/imports/")) return page()
    states.push([path.split("/").at(-1), !!cache.peek("mine")])
    if (path.endsWith("/result")) return Response.json({ exists: false })
    if (path.endsWith("/upload")) return Response.json({ status: "pending", task_context: "task", poll_after_seconds: 1 })
    return Response.json({ status: "completed", document_id: "d" })
  })
  await cache.read("mine")
  const before = knowledgeRevision()
  const job = { ...newImport(new File(["test"], "说明.pdf")), receipt: "receipt" }
  assert.equal(await client.importFile("k", null, job, signal, () => {}), "d")
  assert.deepEqual(states, [["result", true], ["upload", true], ["query", true]])
  assert.equal(cache.peek("mine"), undefined)
  assert.equal(knowledgeRevision(), before + 1)
})
