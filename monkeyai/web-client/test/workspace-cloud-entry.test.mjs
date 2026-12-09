import assert from "node:assert/strict"
import test from "node:test"
import { cloudEntryPolicy, readCloudEntry } from "../src/lib/workspace-cloud.ts"

const capabilities = "/api/auth/v1/capabilities"
const hosts = "/api/v1/environment-hosts?page=1&page_size=100"

test("新申请先看团队空间能力，只有首次申请且已开通才查本账号宿主目录", async t => {
  const signal = new AbortController().signal
  let capability, directory
  const paths = []
  t.mock.method(globalThis, "fetch", async (path, init) => {
    paths.push(path)
    assert.equal(init.method ?? "GET", "GET")
    assert.equal(init.signal, signal)
    assert.equal(init.cache, "no-store")
    assert.equal(init.credentials, "omit")
    assert.equal(init.redirect, "error")
    if (path === capabilities) {
      assert.equal(init.headers?.Authorization, undefined)
      return Response.json(capability)
    }
    assert.equal(path, hosts)
    assert.equal(init.headers.Authorization, "Bearer member")
    return Response.json(directory)
  })
  for (const [flag, first, page, expected] of [
    [false, true, null, "not-enabled"], [false, false, null, "not-enabled"],
    [true, false, null, "available"],
    [true, true, { page: 1, items: [] }, "no-visible-hosts"],
    [true, true, { page: 1, items: [{ id: "host", available: false }] }, "hosts-unavailable"],
    [true, true, { page: 1, items: [{ id: "host" }] }, "unknown"],
    [true, true, { page: 1, items: [{ id: "host", available: true }] }, "available"],
    [true, true, { page: 2, items: [] }, "unknown"], [true, true, { page: 1 }, "unknown"],
    [undefined, true, null, "unknown"], ["false", true, null, "unknown"],
  ]) {
    capability = { allow_cloud_computer: flag }; directory = page; paths.length = 0
    assert.equal(await readCloudEntry("member", first, signal), expected)
    assert.deepEqual(paths, flag === true && first ? [capabilities, hosts] : [capabilities])
  }
})

test("接口不支持、授权过期或目录请求失败都不是未分配宿主机的证据", async t => {
  let available = false, status = 404
  t.mock.method(globalThis, "fetch", async path => path === capabilities && available
    ? Response.json({ allow_cloud_computer: true })
    : new Response(null, { status }))
  const read = () => readCloudEntry("member", true, new AbortController().signal)
  assert.equal(await read(), "unknown")
  available = true
  for (status of [401, 403, 404, 503]) await assert.rejects(read(), { status })
})

test("宿主分页时只要有一台可用就保留申请入口；无法读完目录不报宿主故障", async t => {
  const offline = Array.from({ length: 100 }, (_, i) => ({ id: String(i), available: false }))
  let lastPage, pages
  t.mock.method(globalThis, "fetch", async path => {
    if (path === capabilities) return Response.json({ allow_cloud_computer: true })
    const page = Number(new URLSearchParams(path.split("?")[1]).get("page")); pages.push(page)
    assert.ok(page === 1 || page === 2)
    if (page === 2 && lastPage === null) return new Response(null, { status: 503 })
    return Response.json({ page, items: page === 1 ? offline : lastPage })
  })
  const read = () => readCloudEntry("member", true, new AbortController().signal)
  for (const [items, expected] of [[[{ id: "ready", available: true }], "available"], [[], "hosts-unavailable"]]) {
    lastPage = items; pages = []; assert.equal(await read(), expected); assert.deepEqual(pages, [1, 2])
  }
  lastPage = null; pages = []; await assert.rejects(read(), { status: 503 })
})

test("团队空间未开放新申请时仍可恢复原申请", () => {
  for (const [status, mayCreate] of [["checking", false], ["not-enabled", false], ["no-visible-hosts", false], ["hosts-unavailable", false], ["unknown", true], ["available", true]]) {
    const fresh = cloudEntryPolicy(status, false)
    const pending = cloudEntryPolicy(status, true)
    assert.equal(fresh.action, mayCreate ? "申请云电脑" : null)
    assert.equal(pending.action, "恢复原申请")
    assert.equal(pending.notice, fresh.notice)
  }
  assert.match(cloudEntryPolicy("not-enabled", false).notice, /团队空间.*未开放/)
  assert.match(cloudEntryPolicy("no-visible-hosts", false).notice, /暂无可申请/)
  assert.match(cloudEntryPolicy("hosts-unavailable", false).notice, /暂不可用.*刷新/)
  for (const status of ["not-enabled", "no-visible-hosts", "hosts-unavailable"]) {
    const { notice } = cloudEntryPolicy(status, false)
    assert.match(notice, /联系管理员.*管理平台 → 资源管理 → 云电脑/)
    assert.doesNotMatch(notice, /下载|桌面客户端/)
  }
})
