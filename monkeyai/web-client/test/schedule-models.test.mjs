import assert from "node:assert/strict"
import test from "node:test"
import { blankSchedule, pinnedSchedule, scheduleInput } from "../src/lib/schedule-draft.ts"
import { checkScheduleSave, scheduleOptions, scheduleSaveRejection } from "../src/lib/device-schedules.ts"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import labels from "../src/i18n/schedule.json" with { type: "json" }
import {
  readScheduleModels, scheduleModelChange, scheduleModelRepair, scheduleModelView, validScheduleEffort,
} from "../src/lib/schedule-models.ts"

const text = { id: "kimi", protocol: "anthropic", model: "kimi-k3@kimi", display_name: "Kimi", ready: true }
const catalog = readScheduleModels({ models: {
  default_model_id: "kimi", default_image_model_id: "i1", default_video_model_id: "v1",
  thinking: { kimi: { enabled: true, effort: "high" } },
  all: [
    { ...text, id: "old", ready: false }, text,
    { ...text, id: "other", model: "other", ownership_type: "user", user: { id: "alice" },
      reasoning: { supported_efforts: ["high", "low"], default_effort: "low" } },
    { id: "i1", kind: "image" }, { id: "i2", kind: "image" }, { id: "v1", kind: "video" }, { id: "v2", kind: "video" },
    { id: "unknown", protocol: "other" },
  ],
} }, "alice")
const draft = { ...blankSchedule(scheduleOptions({ timeZone: "UTC" })), prompt: "汇总进展" }

test("计划回显设备默认模型与偏好，仅改思考档位不会固化默认模型或媒体选择", () => {
  const view = scheduleModelView(draft, catalog, true)
  assert.equal(view.value.model, "kimi")
  assert.deepEqual(view.value.mediaModels, { image: "i1", video: "v1" })
  assert.equal(view.defaultLevel, "high")
  assert.deepEqual(view.levels, ["default", "low", "high", "max"])
  assert.equal(view.models[0].ready, false)
  assert.equal(view.models.some(model => model.id === "unknown"), false)
  const { spec } = scheduleInput({ ...draft, effort: "max" })
  assert.equal(spec.model, "")
  assert.equal(spec.effort, "max")
  assert.equal(spec.mediaModels, undefined)
})

test("支持推荐档位顺序和已撤下的旧选择，不把开关或其他任务的旧档位放入新菜单", () => {
  const updated = { ...draft, effort: "medium", ...scheduleModelChange(draft, { model: "other" }) }
  const view = scheduleModelView(updated, catalog, false)
  assert.deepEqual(view.levels, ["default", "high", "low", "medium"])
  assert.equal(view.defaultLevel, "low")
  assert.equal(view.models.find(m => m.id === "other").group, "我的模型")
  assert.equal(scheduleInput(updated).spec.effort, "medium")
  assert.deepEqual(scheduleModelView({ ...updated, effort: "default" }, catalog, false).levels, ["default", "high", "low"])
  assert.equal(scheduleModelChange(updated, { model: "" }).model, "")
  for (const effort of ["on", "off", "none", "unknown"]) assert.equal(validScheduleEffort({ ...updated, effort }), false)
})

test("旧目录空用途仍识别对话模型；错误就绪状态、重复或空编号不能成为可选目标", () => {
  const read = all => readScheduleModels({ models: { all } }, "alice")
  assert.equal(read([{ ...text, kind: "" }]).models[0]?.kind, "text")
  for (const ready of [null, "true", 1, 0, {}]) assert.equal(read([{ ...text, ready }]).models[0]?.ready, false)
  for (const other of [{ ...text }, { ...text, kind: "video" }, { ...text, id: " " }])
    assert.throws(() => read([text, other]), /invalid_model_id/)
})

test("配置不合法时用原生档位；关闭默认、空档位和不存在的目录都不生成错误选择", () => {
  for (const reasoning of [null, { supported_efforts: ["max", "max"], default_effort: "max" },
    { supported_efforts: ["on"], default_effort: "none" }, { supported_efforts: ["low"], default_effort: "high" }]) {
    const fallback = readScheduleModels({ models: { all: [{ ...text, reasoning }] } }, "alice")
    assert.deepEqual(scheduleModelView({ ...draft, model: "kimi" }, fallback, false).levels, ["default", "low", "high", "max"])
  }
  const none = readScheduleModels({ models: { all: [{ ...text, model: "basic", reasoning: { supported_efforts: [], default_effort: "none" } }] } }, "alice")
  const view = scheduleModelView({ ...draft, model: "kimi" }, none, true)
  assert.deepEqual(view.levels, ["default"])
  assert.equal(view.defaultLevel, "off")
  assert.throws(() => readScheduleModels({ models: {} }, "alice"), /目录/)
  const old = { ...draft, model: "lost", effort: "high", name: "新名称" }
  assert.equal(validScheduleEffort(old), true)
  assert.equal(scheduleModelView(old, { models: [] }, false).value.model, "lost")
  assert.equal(scheduleInput(old).spec.effort, "high")
})

test("只有明确选择的媒体用途进入计划，切换、清空单项都不会覆盖另一项", () => {
  assert.ok(scheduleModelView(draft, catalog, false).models.every(m => m.kind === "text"))
  assert.equal(scheduleOptions({}).mediaModels, false)
  assert.equal(scheduleOptions({ mediaModels: true }).mediaModels, true)
  const video = { ...draft, ...scheduleModelChange(draft, { mediaModels: { video: "v2" } }) }
  assert.deepEqual(scheduleInput(video).spec.mediaModels, { video: "v2" })
  assert.deepEqual(scheduleModelView(video, catalog, true).value.mediaModels, { video: "v2", image: "i1" })
  const both = { ...video, ...scheduleModelChange(video, { mediaModels: { image: "i2" } }) }
  assert.deepEqual(scheduleInput(both).spec.mediaModels, { video: "v2", image: "i2" })
  assert.deepEqual(scheduleModelChange(both, { mediaModels: { image: "" } }).mediaModels, { video: "v2" })
  assert.equal(scheduleModelChange(video, { mediaModels: { video: "" } }).mediaModels, undefined)
})

test("失效的明确选择不勾选替代项，按用途修复，不重置另一用途和旧档位", () => {
  const old = { ...draft, revision: 3, model: "old", effort: "medium", mediaModels: { image: "gone", video: "v2" } }
  const view = scheduleModelView(old, catalog, true)
  assert.deepEqual(view.unavailable, ["text", "image"])
  assert.deepEqual(view.value, { model: "old", mediaModels: old.mediaModels })
  assert.deepEqual(scheduleInput(old).spec.mediaModels, { image: "gone", video: "v2" })
  const changed = { ...old, ...scheduleModelChange(old, { model: "kimi" }) }
  assert.deepEqual(scheduleModelView(changed, catalog, true).unavailable, ["image"])
  const fixed = { ...changed, ...scheduleModelChange(changed, { mediaModels: { image: "" } }) }
  const actual = scheduleModelView(fixed, catalog, true)
  assert.deepEqual(actual.unavailable, [])
  assert.deepEqual(actual.value.mediaModels, { image: "i1", video: "v2" })
  assert.deepEqual(scheduleInput(fixed).spec.mediaModels, { video: "v2" })
  assert.equal(scheduleInput(fixed).spec.effort, "medium")
  assert.ok(actual.levels.includes("medium"))
})

test("同编号不同用途、已停用及无可选项的媒体仍有修正入口，未指定才回显可用默认项", () => {
  const device = readScheduleModels({ models: { all: [text, { id: "i1", kind: "image", ready: false },
    { id: "i2", kind: "image" }], default_image_model_id: "i1", default_video_model_id: "i2" } }, "alice")
  const defaults = scheduleModelView(draft, device, true)
  assert.deepEqual(defaults.kinds, ["text", "image"])
  assert.deepEqual(defaults.value.mediaModels, { image: "i2", video: undefined })
  assert.deepEqual(defaults.unavailable, [])
  const explicit = { ...draft, mediaModels: { image: "i1", video: "i2" } }
  const view = scheduleModelView(explicit, device, true)
  assert.deepEqual(view.kinds, ["text", "image", "video"])
  assert.deepEqual(view.unavailable, ["image", "video"])
  assert.deepEqual(view.value.mediaModels, explicit.mediaModels)
  const legacy = scheduleModelView(explicit, device, false)
  assert.deepEqual(legacy.kinds, ["text"])
  assert.equal(legacy.value.mediaModels, undefined)
  assert.deepEqual(legacy.unavailable, [])
})

test("目录读取失败或只有账号目录时，不猜设备默认值，不误判失效，保留改名与媒体选择", () => {
  const old = { ...draft, model: "device-only", effort: "high", mediaModels: { video: "hidden" }, name: "新名称" }
  const account = { models: catalog.models }
  const fresh = scheduleModelView(draft, account, true)
  assert.deepEqual(fresh.kinds, ["text", "image", "video"])
  assert.deepEqual(fresh.value, { model: undefined, mediaModels: { image: undefined, video: undefined } })
  for (const source of [account, { models: [] }]) {
    const view = scheduleModelView(old, source, true)
    assert.deepEqual(view.unavailable, [])
    assert.ok(view.kinds.includes("video"))
    assert.equal(view.value.model, "device-only")
    assert.equal(view.value.mediaModels.video, "hidden")
    assert.deepEqual(view.levels, ["default", "high"])
    assert.equal(scheduleModelRepair(old, old, true, ""), undefined)
    const { spec } = scheduleInput(old)
    assert.deepEqual([spec.name, spec.model, spec.effort, spec.mediaModels], ["新名称", "device-only", "high", { video: "hidden" }])
  }
})

test("设备明确拒绝后才能提供相应修复动作，原聊天锁、能力检查和未知回执优先", () => {
  const old = { ...draft, model: "kimi", effort: "high", mediaModels: { image: "i1" } }
  const rpc = (message, code = -32602) => scheduleSaveRejection(Object.assign(new Error(message), { code }))
  assert.deepEqual(scheduleModelRepair(old, old, true, rpc("model_unavailable")), { reason: "invalidModel", action: "select" })
  assert.deepEqual(scheduleModelRepair(old, old, true, rpc("unsupported_thinking_effort")), { reason: "invalidEffort", action: "resetEffort" })
  assert.equal(scheduleModelRepair(draft, draft, true, rpc("unsupported_thinking_effort")).action, "select")
  assert.equal(scheduleModelRepair(old, old, true, rpc("model_unavailable", -32603)), undefined)
  assert.throws(() => checkScheduleSave(scheduleInput(old), {}), /media_unsupported/)
  assert.deepEqual(scheduleModelRepair(old, old, false, ""), { reason: "mediaUnsupported", action: "removeMedia" })
  const reset = { ...old, mediaModels: undefined }
  assert.doesNotThrow(() => checkScheduleSave(scheduleInput(reset, old), {}))
  const pinned = { ...reset, originSession: "chat", newChat: false }
  assert.equal(scheduleModelRepair(pinned, old, true, "invalidModel"), undefined)
  assert.deepEqual(scheduleModelRepair(pinned, old, false, ""), { reason: "mediaUnsupported", action: undefined })
  assert.equal(scheduleModelRepair({ ...pinned, mediaModels: old.mediaModels }, reset, false, ""), undefined)
  assert.deepEqual(scheduleModelView({ ...pinned, model: "lost" }, catalog, true).unavailable, [])
})

test("模型用途、修复、分组、目录状态和思考档位均有十语标签", () => {
  for (const language of SUPPORTED_LANGUAGES) {
    const menu = labels[language].modelMenu
    for (const key of ["select", "kind", "defaultModel", "unavailable", "search", "team", "mine", "shared", "rate",
      "loading", "loadFailed", "refresh", "noMatch", "empty", "depth", "resetEffort", "removeMedia"]) assert.ok(menu[key].trim(), language + key)
    for (const kind of ["text", "image", "video"]) assert.ok(menu[kind].trim() && menu.reset[kind].trim())
    for (const level of ["default", "off", "on", "minimal", "low", "medium", "high", "xhigh", "max"]) assert.ok(menu.effort[level].trim())
  }
})

test("原聊天模型不可单独修改；切到新聊天才可选，普通复用聊天任务不受影响", () => {
  const original = { ...draft, originSession: "session", newChat: false }
  assert.equal(pinnedSchedule(original), true)
  assert.deepEqual(scheduleModelChange(original, { model: "other" }), {})
  assert.deepEqual(scheduleModelChange(original, { mediaModels: { image: "i1" } }), {})
  for (const plan of [{ ...original, newChat: true }, { ...draft, newChat: false }]) {
    assert.equal(pinnedSchedule(plan), false)
    assert.deepEqual(scheduleModelChange(plan, { model: "other" }), { model: "other" })
  }
})

test("回到原聊天不提交临时选择的模型、思考档位和媒体，改回新聊天仍保留独立草稿", () => {
  for (const newChat of [false, true]) {
    const initial = { ...draft, newChat, originSession: "source", revision: 4, model: "kimi", effort: "high",
      mediaModels: { image: "i1" }, notice: "important", runMode: "auto", frozenBuiltinTools: { blacklist: ["Bash"] } }
    const independent = { ...initial, newChat: true, model: "other", effort: "low", mediaModels: { video: "v2" }, name: "新名称" }
    const original = { ...independent, newChat: false }
    const { spec } = scheduleInput(original, initial)
    assert.equal(spec.model, "kimi")
    assert.equal(spec.effort, "high")
    assert.deepEqual(spec.mediaModels, { image: "i1" })
    assert.deepEqual(spec.frozenBuiltinTools, initial.frozenBuiltinTools)
    assert.deepEqual([spec.originSession, spec.runMode, spec.notice, spec.name], ["source", "auto", "important", "新名称"])
    const defaults = scheduleInput(original, { ...initial, model: "", effort: "default", mediaModels: undefined }).spec
    assert.equal(defaults.model, "")
    assert.equal(defaults.effort, "default")
    assert.equal(Object.hasOwn(defaults, "mediaModels"), false)
    for (const restored of [{ ...original, newChat: true }, { ...original, originSession: undefined }]) {
      const saved = scheduleInput(restored, initial).spec
      assert.equal(saved.model, "other")
      assert.equal(saved.effort, "low")
      assert.deepEqual(saved.mediaModels, { video: "v2" })
    }
  }
})
