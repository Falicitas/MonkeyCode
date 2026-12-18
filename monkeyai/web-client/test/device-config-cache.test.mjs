import assert from "node:assert/strict"
import test from "node:test"
import { deviceConfigCache, previewLimit } from "../src/lib/device-config-cache.ts"
import { deviceConfigStore, loadDeviceModels } from "../src/lib/device-config-store.ts"
import { newModelSelection } from "../src/lib/device-models.ts"
import { filterModelDirectory, modelPreviewRows } from "../src/lib/schedule-model-settings.ts"
import { deviceSkillLibrary } from "../src/lib/device-skill-library.ts"
import { clearDeviceGrant } from "../src/lib/workspace-oauth.ts"

// Node 不提供 IndexedDB。只模拟本模块使用的事务，并按结构化克隆隔离读写。
function storage(t) {
  const records = new Map(), original = Object.getOwnPropertyDescriptor(globalThis, "indexedDB")
  const store = {
    get: key => ({ result: structuredClone(records.get(JSON.stringify(key))) }),
    put: (value, key) => { records.set(JSON.stringify(key), structuredClone(value)); return {} },
    delete: key => { records.delete(JSON.stringify(key)); return {} },
  }
  const db = {
    transaction() {
      const tx = { objectStore: () => store }
      queueMicrotask(() => tx.oncomplete?.())
      return tx
    },
    close() {},
  }
  const api = {
    open() {
      const request = { result: db }
      queueMicrotask(() => request.onsuccess())
      return request
    },
    deleteDatabase() { records.clear() },
  }
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: api })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "indexedDB", original)
    else delete globalThis.indexedDB
  })
  return { api, records }
}

test("跨连接的展示缓存按用户和设备隔离；撤权只清当前设备，退出阻止旧连接回填", async t => {
  storage(t)
  const first = deviceConfigCache("u", "d"), second = deviceConfigCache("u", "e")
  const data = { budget: null, skills: ["weekly"], experts: [{ id: "writer", name: "写作" }], counts: { skills: 1 } }
  first.save(data)
  const copy = await deviceConfigCache("u", "d").read()
  assert.deepEqual(copy, data)
  copy.skills.length = 0
  assert.deepEqual(await first.read(), data)
  assert.equal(await second.read(), undefined)
  assert.equal(await deviceConfigCache("other", "d").read(), undefined)
  second.save(data); first.remove()
  assert.equal(await first.read(), undefined)
  assert.deepEqual(await second.read(), data)
  const pending = second.read()
  clearDeviceGrant()
  second.save(data)
  assert.equal(await pending, undefined)
  assert.equal(await deviceConfigCache("u", "e").read(), undefined)
})

test("过期、时间异常、格式损坏或存储被禁用时当作缓存未命中", async t => {
  const { api, records } = storage(t)
  const cache = deviceConfigCache("u", "d"), data = { budget: 200, counts: {} }
  cache.save(data)
  assert.deepEqual(await cache.read(), data)
  const [entry] = records.values()
  entry.savedAt = Date.now() - 30 * 60_000
  assert.equal(await cache.read(), undefined)
  entry.savedAt = Date.now() + 60_000
  assert.equal(await cache.read(), undefined)
  entry.savedAt = Date.now(); entry.preview.skills = [42]
  assert.equal(await cache.read(), undefined)
  api.open = () => { throw new Error("存储不可用") }
  cache.save(data); cache.remove()
  assert.equal(await cache.read(), undefined)
})

const model = { id: "chat", name: "对话模型", kind: "text", group: "分享给我" }
const live = { ...model, upstream: "上游", owner: "分享者", ready: true, window: 4096, levels: ["low"], rate: 2 }

test("模型只保存有上限的可用目录摘要；按用户、设备和接口独立过期、删除", async t => {
  const { records } = storage(t)
  const cache = deviceConfigCache("u", "d")
  cache.save({ counts: {} })
  cache.saveModels([{ ...live, ready: false, id: "disabled" }, live, ...Array.from({ length: previewLimit }, (_, i) => ({ ...live, id: String(i) }))])
  const list = await cache.readModels()
  assert.equal(list.length, previewLimit)
  assert.deepEqual(list[0], model)
  assert.equal(await deviceConfigCache("other", "d").readModels(), undefined)
  assert.equal(await deviceConfigCache("u", "other").readModels(), undefined)
  const entry = [...records.values()].find(entry => Array.isArray(entry.preview))
  entry.preview[0].owner = "不应恢复"
  assert.equal(await cache.readModels(), undefined)
  delete entry.preview[0].owner
  entry.savedAt -= 31 * 60_000
  assert.equal(await cache.readModels(), undefined)
  assert.deepEqual(await cache.read(), { counts: {} })
  cache.saveModels([live]); cache.remove()
  assert.equal(await cache.readModels(), undefined)
  assert.equal(await cache.read(), undefined)
  clearDeviceGrant(); cache.saveModels([live])
  assert.equal(await deviceConfigCache("u", "d").readModels(), undefined)
})

test("配置白名单双向拒绝未知字段、非布尔显示选项、越界摘要和绑定", async t => {
  const { records } = storage(t)
  const cache = deviceConfigCache("u", "d"), row = { id: "test", name: "测试" }
  for (const invalid of [
    { server: {} }, { display: { auto_title: 1 } }, { display: { other: true } },
    { skillRows: [{ ...row, content: "正文" }] }, { connectorRows: [{ ...row, credential_id: "账号" }] },
    { skillRows: Array(previewLimit + 1).fill(row) }, { counts: { rules: -1 } },
  ]) cache.save({ counts: {}, ...invalid })
  assert.equal(await cache.read(), undefined)
  const config = { counts: {}, display: { auto_title: false }, skillRows: [row] }
  cache.save(config)
  assert.deepEqual(await cache.read(), config)
  const [entry] = records.values()
  entry.preview.skillRows[0].body = "额外字段"
  assert.equal(await cache.read(), undefined)
})

test("Redux 模型预览不参与发送，真实响应共用一次，断开和新连接不能继承已确认目录", async t => {
  storage(t)
  const controller = new AbortController(), pending = Promise.withResolvers()
  const cache = deviceConfigCache("u", "d")
  cache.saveModels([live])
  let reads = 0
  const channel = { configCache: cache, connectionSignal: controller.signal, models() { reads++; return pending.promise } }
  const store = deviceConfigStore(channel)
  const request = loadDeviceModels(channel)
  assert.equal(reads, 1)
  await loadDeviceModels(channel)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(reads, 1)
  const cached = store.getState().catalog
  assert.equal(cached.status, "loading")
  assert.deepEqual(cached.preview, [model])
  const rows = modelPreviewRows(cached.preview)
  assert.deepEqual(filterModelDirectory(rows, "对话").shared, [
    { id: "chat", title: "对话模型", kind: "text", group: "shared" },
  ])
  assert.deepEqual(newModelSelection(cached.models ?? [], { model: live.id }), {})
  pending.resolve([{ ...live, id: "new" }]); await request
  const ready = store.getState().catalog
  assert.equal(ready.status, "ready")
  assert.equal(ready.preview, undefined)
  assert.equal(modelPreviewRows(ready.models)[0].id, "new")
  assert.equal(newModelSelection(ready.models, {}).model, "new")
  assert.deepEqual(await cache.readModels(), [{ ...model, id: "new" }])
  assert.equal(deviceConfigStore({ ...channel }).getState().catalog.status, "idle")
  controller.abort()
  assert.deepEqual(store.getState().catalog, { status: "idle" })
})

test("模型目录临时错误可保留预览并重试，授权拒绝同时清理内存和磁盘", async t => {
  storage(t)
  const cache = deviceConfigCache("u", "d"), pending = Promise.withResolvers()
  cache.saveModels([live]); cache.save({ counts: {} })
  const channel = { configCache: cache, models: () => pending.promise }
  const store = deviceConfigStore(channel)
  const request = loadDeviceModels(channel)
  await new Promise(resolve => setImmediate(resolve))
  pending.reject(new Error("临时失败")); await request
  assert.equal(store.getState().catalog.error, "临时失败")
  assert.deepEqual(store.getState().catalog.preview, [model])
  channel.models = async () => { throw Object.assign(new Error("未授权"), { modelsAccessDenied: true }) }
  await loadDeviceModels(channel, true)
  assert.equal(store.getState().catalog.preview, undefined)
  assert.equal(await cache.readModels(), undefined)
  assert.deepEqual(await cache.read(), { counts: {} })
  channel.models = async () => []
  await loadDeviceModels(channel, true)
  assert.deepEqual(store.getState().catalog, { status: "ready", models: [] })
})

test("模型缓存迟到不能覆盖真实空目录，断线后的返回不写 Redux 或磁盘", async () => {
  const cache = Promise.withResolvers(), pending = Promise.withResolvers(), controller = new AbortController()
  const saves = []
  const channel = { connectionSignal: controller.signal, models: async () => [],
    configCache: { readModels: () => cache.promise, saveModels: rows => saves.push(rows) } }
  const store = deviceConfigStore(channel)
  await loadDeviceModels(channel)
  cache.resolve([model]); await cache.promise
  assert.deepEqual(store.getState().catalog, { status: "ready", models: [] })
  channel.models = () => pending.promise
  const request = loadDeviceModels(channel, true)
  controller.abort(); pending.resolve([live]); await request
  assert.deepEqual(store.getState().catalog, { status: "idle" })
  assert.deepEqual(saves, [[]])
})

test("模型接口先失败时，仅临时错误允许稍后补上缓存；重试不接受上一次迟到的目录", async () => {
  for (const outcome of ["temporary", "denied", "retry"]) {
    const cache = Promise.withResolvers(), pending = Promise.withResolvers()
    const channel = { configCache: { readModels: () => cache.promise, removeModels() {}, saveModels() {} },
      models: async () => { throw Object.assign(new Error("读取失败"), { modelsAccessDenied: outcome === "denied" }) } }
    const store = deviceConfigStore(channel)
    await loadDeviceModels(channel)
    channel.models = () => pending.promise
    const retry = outcome === "retry" && loadDeviceModels(channel, true)
    cache.resolve([model]); await cache.promise
    assert.deepEqual(store.getState().catalog.preview, outcome === "temporary" ? [model] : undefined)
    pending.resolve([]); await retry
  }
})

test("真实配置投影经 IndexedDB 恢复到另一连接的 Redux，预览限量不影响完整计数，撤权时一并清理", async t => {
  storage(t)
  const configCache = deviceConfigCache("u", "d"), n = previewLimit + 4
  const skills = Array.from({ length: n }, (_, i) => ({ id: "s" + i, resourceId: "skill/server/s" + i, version: "1", name: "技能" + i }))
  const connectors = Array.from({ length: n }, (_, i) => ({ id: "c" + i, name: "连接器" + i, credentials: [{ id: "secret" }] }))
  const config = { viewRevision: 42, display: { auto_title: true }, resourceSkills: [], server: { skills, connectors },
    resourcePreferences: { enabled: Object.fromEntries(skills.map(s => [s.resourceId, true])), connector_bindings: { c0: "secret" } } }
  const channel = { canWrite: true, configCache, skillConfig: async () => config }
  await deviceSkillLibrary(channel).readSettings()
  const snapshot = await configCache.read()
  assert.equal(snapshot.skillRows.length, previewLimit)
  assert.equal(snapshot.connectorRows.length, previewLimit)
  assert.equal(snapshot.counts.skills, n)
  assert.equal(JSON.stringify(snapshot).includes("secret"), false)
  configCache.saveModels([live])
  const next = Promise.withResolvers(), models = Promise.withResolvers()
  const other = { ...channel, configCache: deviceConfigCache("u", "d"), skillConfig: () => next.promise, models: () => models.promise }
  const lib = deviceSkillLibrary(other), store = deviceConfigStore(other)
  t.after(lib.watch(""))
  const loading = loadDeviceModels(other)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(store.getState().source, "cache")
  assert.deepEqual(store.getState().config, snapshot)
  assert.deepEqual(store.getState().catalog.preview, [model])
  assert.equal(lib.settingsSnapshot().display.auto_title, true)
  next.reject(Object.assign(new Error("拒绝访问"), { configAccessDenied: true }))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(store.getState().source, "denied")
  assert.equal(store.getState().config, undefined)
  assert.equal(store.getState().catalog.preview, undefined)
  models.resolve([live]); await loading
  assert.equal(await configCache.read(), undefined)
  assert.equal(await configCache.readModels(), undefined)
})
