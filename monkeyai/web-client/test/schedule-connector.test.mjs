import assert from "node:assert/strict"
import test from "node:test"
import { scheduleConnectorReader } from "../src/lib/schedule-connector.ts"

const key = "desktop_schedules"
const target = { sessionId: "s", instance: 7, revision: 2 }
const row = (name, fields) => ({ origin: "builtin", id: name, name, selected: true, ...fields })
const page = (items, fields) => ({
  sessionId: "s", instance: 7, configurationRevision: 2, summarySeq: 12, builtinRevision: 23, status: "ready",
  page: { page: 1, revision: 23, total: items.length, items, ...fields },
})
const servers = (count = 1) => page([
  row("engine", { builtin: "engine", locked: true, toolCount: 123 }),
  row(key, { builtin: "schedules", toolCount: count }),
])
const read = (responses, signal = new AbortController().signal) =>
  scheduleConnectorReader(async () => responses.shift())(target, signal)

test("同会话只加载定时服务，使用目录修订和游标续页，丢弃无关服务及私有字段", async () => {
  const cursor = "a".repeat(64), requests = []
  const tools = Array.from({ length: 50 }, (_, i) => row("tool_" + i))
  const responses = [servers(51), page(tools, { total: 51, nextCursor: cursor }),
    page([row("CronCreate", { selected: false, issue: "restricted", private: "ignored" })], { total: 51, page: 2 })]
  const result = await scheduleConnectorReader(async params => {
    requests.push(params)
    return responses.shift()
  })(target, new AbortController().signal)
  const base = { kind: "connector", format: 1, page: 1, size: 50, q: "" }
  assert.deepEqual(requests, [
    { ...base, scope: "builtinServers" },
    { ...base, scope: "builtinTools", connectorId: key },
    { ...base, scope: "builtinTools", connectorId: key, revision: 23, page: 2, cursor },
  ].map(list => ({ sessionId: "s", _meta: { resourceViews: 1 }, list })))
  assert.equal(result.revision, 23)
  assert.equal(result.name, key)
  assert.equal(result.tools.length, 51)
  assert.deepEqual(result.tools.at(-1), { name: "CronCreate", issue: "restricted", selected: false, locked: true })
  assert.ok(!JSON.stringify(result).includes("ignored"))
})

test("没有内置定时服务或工具总数为零时不猜测工具名，也不读取其他分组", async () => {
  assert.equal(await read([page([row("engine", { builtin: "engine" })])]), null)
  assert.deepEqual((await read([servers(0)])).tools, [])
  const adaptive = await read([servers(), page([row("ScheduleWakeup")])])
  assert.deepEqual(adaptive.tools.map(t => t.name), ["ScheduleWakeup"])
})

test("拒绝跨会话、换实例、目录变化、来源错配、错误页和被截断的结果", async () => {
  for (const fields of [{ sessionId: "other" }, { instance: 8 }, { configurationRevision: 1 }, { status: "pending" },
    { status: "blocked" }, { builtinRevision: 24 }, { snapshot: null }, { builtinRevision: 0 }]) {
    await assert.rejects(read([{ ...servers(), ...fields }]))
    await assert.rejects(read([servers(), { ...page([row("CronCreate")]), ...fields }]))
  }
  for (const fields of [{ origin: "local" }, { id: "other" }, { selected: 1 }, { locked: "false" },
    { issue: "unknown" }, { builtin: "skills" }, { toolCount: 2 }]) {
    await assert.rejects(read([servers(), page([row("CronCreate", fields)])]))
  }
  for (const fields of [{ total: 2 }, { revision: 22 }, { page: 2 }, { nextCursor: "a".repeat(64) },
    { discoveryPending: false }, { needsCredential: true }, { authorization: "none" }]) {
    await assert.rejects(read([servers(), page([row("CronCreate")], fields)]))
  }
  for (const group of [row(key, { builtin: "skills" }), row("other", { builtin: "schedules" }),
    row(key, { builtin: "schedules", origin: "account" }), row(key, { builtin: "schedules", toolCount: -1 })]) {
    await assert.rejects(read([page([group])]))
  }
  const first = Array.from({ length: 50 }, (_, i) => row("name_" + i))
  await assert.rejects(read([servers(51), page(first, { total: 51 })]))
  await assert.rejects(read([servers(51), page(first, { total: 51, nextCursor: "b".repeat(64) }),
    page([first[0]], { page: 2, total: 51 })]))
  await assert.rejects(read([servers(257)]))
})

test("关闭菜单后即使上一页迟到，也不能继续读取或交付半份工具", async () => {
  const controller = new AbortController()
  let reads = 0
  const load = scheduleConnectorReader(async () => {
    reads++
    controller.abort()
    return servers()
  })
  await assert.rejects(load(target, controller.signal), { name: "AbortError" })
  await assert.rejects(load(target, controller.signal), { name: "AbortError" })
  assert.equal(reads, 1)
})
