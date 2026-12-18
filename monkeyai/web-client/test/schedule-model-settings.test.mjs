import assert from "node:assert/strict"
import test from "node:test"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import labels from "../src/i18n/schedule.json" with { type: "json" }
import { filterModelDirectory, readModelDirectory, scheduleModelSettings } from "../src/lib/schedule-model-settings.ts"
import { readScheduleModels, scheduleModelView } from "../src/lib/schedule-models.ts"
import { scheduleInput } from "../src/lib/schedule-draft.ts"

const basic = { id: "a", display_name: "模型 A", protocol: "anthropic", ready: true, ownership_type: "system" }
const personal = { id: "b", model: "weekly@b", display_name: "模型 A", protocol: "openai_responses", ready: true,
  ownership_type: "user", user: { id: "alice", name: "小林" }, shared_users: [{ id: "someone" }], shared_groups: [{ id: "group" }],
  reasoning: { supported_efforts: ["high", "low"], default_effort: "low" }, context_window_tokens: 8191, max_output_tokens: 4096,
  credit_multiplier: 10, supports_vision: true }
const snapshot = () => ({ viewRevision: 10, models: { default_model_id: "a", thinking: {}, all: [
  { ...basic, credit_multiplier: 0 }, personal, { id: "v", kind: "video", ready: true, protocol: "video_generation", scope: "shared" },
  { ...basic, id: "old", ready: false }, { ...basic, id: "future", protocol: "constructor" },
] } })
const signal = new AbortController().signal

test("计划选择器与管理页遵循同一资源归属：本机优先，内置归团队，旧目录按范围回退", () => {
  for (const [fields, group, label] of [
    [{ origin: "local", ownership_type: "system" }, "mine", "我的模型"],
    [{ origin: "builtin", ownership_type: "user", user: { id: "alice" } }, "team", "系统模型"],
    [{ ownership_type: "user", scope: "mine", user: { id: "other" } }, "shared", "分享给我"],
    [{ ownership_type: "user", scope: "shared", user: { id: "alice" } }, "mine", "我的模型"],
    [{ ownership_type: "system", scope: "mine" }, "team", "系统模型"],
    [{ scope: "shared" }, "shared", "分享给我"], [{ scope: "mine" }, "mine", "我的模型"],
    [{ scope: "unknown" }, "team", "系统模型"],
  ]) {
    const all = ["text", "image", "video"].map(kind => ({ id: kind, kind, ready: true, protocol: "anthropic", credit_multiplier: 3, ...fields }))
    const data = { models: { all } }
    const menu = readScheduleModels(data, "alice").models
    const settings = readModelDirectory(data, "alice").rows
    assert.equal(menu.length, 3)
    for (const [i, model] of menu.entries()) {
      assert.equal(model.group, label)
      assert.equal(settings[i].group, group)
      assert.equal(model.rate, group === "team" ? 3 : undefined)
    }
  }
})

test("模型管理按资源归属分组，保留未知、媒体、未就绪条目，展示元数据但不下发无关配置", () => {
  const view = snapshot()
  view.models.status = { error: "private", gatewayBaseUrl: "private" }
  const data = readModelDirectory(view, "alice")
  assert.equal(data.failed, true)
  assert.equal(data.current, "a")
  const [a, b, video, old, unknown] = data.rows
  assert.equal(a.rate, 0)
  assert.equal(b.rate, undefined)
  assert.deepEqual([b.upstream, b.context, b.output, b.vision, b.users, b.groups], ["weekly", 8191, 4096, true, 1, 1])
  assert.equal(b.depth, "default")
  assert.deepEqual(b.choices, ["off", "high", "low"])
  assert.equal(video.chat, false)
  assert.equal(old.ready, false)
  assert.equal(unknown.chat, false)
  assert.equal(unknown.protocol, "constructor")
  assert.deepEqual(filterModelDirectory(data.rows, ""), { team: [a, unknown, old], mine: [b], shared: [video] })
  assert.deepEqual(filterModelDirectory(data.rows, "小林  WEEKLY responses").mine, [b])
  assert.deepEqual(filterModelDirectory(data.rows, "Ｗｅｅｋｌｙ").mine, [b])
  assert.deepEqual(filterModelDirectory([{ ...a, title: "其他", creator: "周报" }, { ...unknown, title: "分析周报" },
    { ...old, title: "周报模板" }, { ...a, id: "exact", title: "周报" }], "周报").team.map(item => item.id), ["exact", "old", "future", "a"])
  assert.equal(readModelDirectory(view, "bob").rows[1].group, "shared")
  assert.doesNotMatch(JSON.stringify(data), /private|someone/)
  view.models.all.push(basic)
  assert.throws(() => readModelDirectory(view, "alice"), /invalid_model_id/)
})

test("管理页只允许就绪对话模型，只有设备默认模型允许设置支持的深度，跨目标快照不能用于写入", async () => {
  const view = snapshot()
  const api = scheduleModelSettings("alice", signal, async () => view, assert.fail)
  const base = await api.load(signal)
  for (const edit of [{ id: "a" }, { id: "v" }, { id: "future" }, { id: "old" }, { id: "missing" },
    { id: "b", depth: "high" }, { id: "a", depth: "wrong" }, { id: "a", depth: "default" }]) {
    await assert.rejects(api.change(base, edit, signal), /invalid_model_choice/)
  }
  const other = scheduleModelSettings("bob", signal, assert.fail, assert.fail)
  await assert.rejects(other.change(base, { id: "b" }, signal), /invalid_model_choice/)
  for (const thinking of [null, undefined, { a: { enabled: true, effort: "bad" } }]) {
    view.models.thinking = thinking
    const data = await api.load(signal)
    assert.equal(data.rows[0].depth, undefined)
    await assert.rejects(api.change(data, { id: "a", depth: "high" }, signal), /invalid_model_choice/)
  }
})

test("写前查证默认项、真实型号和偏好是否已被更改，不用陈旧目录覆盖设备", async () => {
  for (const mutate of [v => { v.default_model_id = "b" }, v => { v.all[0].model = "new" },
    v => { v.thinking.a = { enabled: false } }, v => { v.all[0].ready = false }]) {
    const view = snapshot()
    const api = scheduleModelSettings("alice", signal, async () => view, assert.fail)
    const base = await api.load(signal)
    mutate(view.models)
    const result = await api.change(base, { id: "a", depth: "high" }, signal)
    assert.equal(result.status, "changed")
  }
})

test("任务选择器确认的新目录也是管理页和并发旧读取的版本下限，失效目录不得抬高下限", async () => {
  const slow = Promise.withResolvers()
  let view = snapshot(), count = 0
  const api = scheduleModelSettings("alice", signal, async () => ++count === 1 ? slow.promise : view, assert.fail)
  const previous = api.catalog(signal)
  view.viewRevision = 12
  view.models.default_model_id = "b"
  assert.equal((await api.catalog(signal)).defaults.model, "b")
  slow.resolve(snapshot())
  await assert.rejects(previous, /stale_model_directory/)
  view = snapshot()
  await assert.rejects(api.load(signal), /stale_model_directory/)
  const broken = snapshot()
  broken.viewRevision = 99
  broken.models.all.push({ ...basic, kind: "image" })
  view = broken
  await assert.rejects(api.catalog(signal), /invalid_model_id/)
  view = { ...snapshot(), viewRevision: 13 }
  assert.equal((await api.load(signal)).current, "a")
})

test("默认模型写入回执修订是后续读取下限；过期或失败只返回未确认，不能重发", async () => {
  const view = snapshot(), writes = []
  const api = scheduleModelSettings("alice", signal, async () => view, async (method, params) => {
    writes.push([method, params])
    view.models.default_model_id = "b"
    return { _meta: { configRead: { viewRevision: 20, version: 1 } } }
  })
  const result = await api.change(await api.load(signal), { id: "b" }, signal)
  assert.equal(result.status, "unknown")
  assert.equal(result.data, undefined)
  await assert.rejects(api.load(signal), /stale_model_directory/)
  await assert.rejects(api.catalog(signal), /stale_model_directory/)
  view.viewRevision = 20
  assert.equal((await api.load(signal)).current, "b")
  assert.deepEqual(writes, [["_monkeyai/config/models/default", { id: "b" }]])
})

test("默认项回退到同一模型不代表偏好已落盘，未确认回执与旧版完整回执分开处理", async () => {
  for (const acknowledged of [false, true]) {
    const view = snapshot()
    const api = scheduleModelSettings("alice", signal, async () => view, async () => {
      view.models.all.shift()
      view.models.default_model_id = "b"
      view.viewRevision++
      if (!acknowledged) throw new Error("丢失回执")
      return view
    })
    const result = await api.change(await api.load(signal), { id: "b" }, signal)
    assert.equal(result.data.current, "b")
    assert.equal(result.status, acknowledged ? "saved" : "unknown")
  }
})

test("设备目录同步或偏好变更才通知选择器重读，普通查看和取消订阅不刷新草稿", async () => {
  const view = snapshot(), updates = []
  const api = scheduleModelSettings("alice", signal, async sync => {
    if (sync) view.viewRevision++
    return view
  }, async (_, { id }) => { view.models.default_model_id = id; return {} })
  const unsubscribe = api.subscribe(() => updates.push(view.models.default_model_id))
  await api.load(signal)
  assert.equal((await api.catalog(signal)).defaults.model, "a")
  assert.deepEqual(updates, [])
  await api.change(await api.load(signal, true), { id: "b" }, signal)
  assert.equal((await api.catalog(signal)).defaults.model, "b")
  unsubscribe()
  await api.load(signal, true)
  assert.deepEqual(updates, ["a", "b"])
})

test("明确拒绝不被并发变更伪装成写入成功；响应丢失且未读到目标值时仍只读核对", async () => {
  for (const refused of [true, false]) {
    const view = snapshot()
    let writes = 0
    const api = scheduleModelSettings("alice", signal, async () => view, async () => {
      writes++
      if (refused) view.models.default_model_id = "b"
      throw Object.assign(new Error(), { code: refused ? -32602 : -32603 })
    })
    const result = await api.change(await api.load(signal), { id: "b" }, signal)
    assert.equal(result.status, refused ? "rejected" : "unknown")
    await api.load(signal)
    assert.equal(writes, 1)
  }
})

test("思考深度用显式开关、强度或 null；不信任回显，断线前已生效则只读确认，不改任务配置", async () => {
  const view = snapshot(), writes = []
  view.models.default_model_id = "b"
  const api = scheduleModelSettings("alice", signal, async () => view, async (method, params) => {
    writes.push([method, params])
    if (params.thinking === null) delete view.models.thinking.b
    else view.models.thinking.b = params.thinking
    throw new Error("丢失回执")
  })
  const draft = { id: "p", name: "计划", prompt: "周报", model: "", effort: "default", newChat: true }
  const input = scheduleInput(draft)
  let data = await api.load(signal)
  for (const [depth, expected] of [["high", { enabled: true, effort: "high" }], ["off", { enabled: false }], ["default", null]]) {
    const result = await api.change(data, { id: "b", depth }, signal)
    assert.equal(result.status, "saved")
    data = result.data
    assert.equal(data.rows[1].depth, depth)
    assert.deepEqual(writes.at(-1), ["_monkeyai/preferences/model-thinking/set", { model: "b", thinking: expected }])
    const catalog = readScheduleModels(view, "alice")
    assert.equal(scheduleModelView(draft, catalog, false).defaultLevel, depth === "default" ? "low" : depth)
    assert.equal(scheduleModelView({ ...draft, model: "a" }, catalog, false).value.model, "a")
    assert.deepEqual(scheduleInput(draft), input)
  }
  assert.equal(writes.length, 3)
  const stale = scheduleModelSettings("alice", signal, async () => view, async (_, params) => params)
  assert.equal((await stale.change(await stale.load(signal), { id: "b", depth: "high" }, signal)).status, "unknown")
})

test("重复操作和断开连接时的迟到预读都不能发起写入", async () => {
  const connection = new AbortController(), view = snapshot()
  const pending = Promise.withResolvers()
  const api = scheduleModelSettings("alice", connection.signal, async (_, __, fresh) => fresh ? pending.promise : view, assert.fail)
  const base = await api.load(signal)
  const change = api.change(base, { id: "b" }, signal)
  await assert.rejects(api.change(base, { id: "b" }, signal), /invalid_model_choice/)
  connection.abort()
  pending.resolve(view)
  await assert.rejects(change, { name: "AbortError" })
  await assert.rejects(api.load(signal), { name: "AbortError" })
})

test("十语区分选择模型和管理模型、设备默认与任务默认，并带齐目录与核对反馈", () => {
  for (const lang of SUPPORTED_LANGUAGES) {
    const { modelMenu, modelSettings } = labels[lang]
    assert.ok(modelMenu.manage && modelMenu.manage !== modelMenu.select, lang)
    assert.notEqual(modelSettings.deviceDefault, modelMenu.defaultModel, lang)
    for (const key of ["title", "type", "model", "search", "creator", "more", "deviceDepth", "setDefault", "changed", "unknown", "rejected"]) assert.ok(modelSettings[key]?.trim(), lang + key)
    for (const key of ["users", "groups"]) assert.ok(modelSettings.shared.includes("{{" + key + "}}"), lang)
    assert.ok(modelSettings.context.includes("{{size}}"), lang)
  }
})
