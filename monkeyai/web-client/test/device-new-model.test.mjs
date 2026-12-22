import assert from "node:assert/strict"
import test from "node:test"
import { catalogModel, chatLevels, newModelSelection } from "../src/lib/device-models.ts"
import { createSession } from "../src/lib/device-workspace.ts"
import { createModelPreference } from "../src/pages/client/model-preference.ts"
import { readModelDirectory } from "../src/lib/schedule-model-settings.ts"

const model = (
  id,
  kind = "text",
  levels = ["off", "low", "medium", "high"],
  ready = true
) => ({ id, kind, levels, ready })
const catalog = [
  model("image", "image"),
  model("unavailable", "text", [], false),
  model("z"),
  model("a", "text", ["on"]),
]

test("普通会话使用服务端档位和默认值，未指定能力时支持最高档", () => {
  const item = { id: "custom", protocol: "openai_responses", context_window_tokens: 1000 }
  const [fallback] = catalogModel(item, "user")
  assert.deepEqual(fallback.levels, ["off", "minimal", "low", "medium", "high", "xhigh", "max"])
  const configured = default_effort => catalogModel({ ...item, reasoning: {
    supported_efforts: ["low", "max"], default_effort,
  } }, "user")
  assert.deepEqual(chatLevels(configured("max")[0]), ["off", "low", "max"])
  assert.deepEqual(chatLevels({ ...configured("max")[0], levels: ["low"] }), ["low", "max"])
  assert.equal(newModelSelection(configured("max"), {}).thinking.effort, "max")
  assert.deepEqual(newModelSelection(configured("none"), {}).thinking, { enabled: false })
  const invalid = { depths: { custom: { enabled: true, effort: "high" } } }
  assert.equal(newModelSelection(configured("max"), invalid).thinking.effort, "max")
})

test("设备模型与对话使用相同的回退档位和推荐档位", () => {
  const item = { id: "custom", protocol: "openai_responses", context_window_tokens: 1000 }
  for (const reasoning of [undefined, { supported_efforts: ["low", "max"], default_effort: "low" }]) {
    const row = { ...item, reasoning }
    const [model] = catalogModel(row, "u")
    const [setting] = readModelDirectory({ models: { all: [row] } }, "u").rows
    assert.deepEqual(setting.choices, chatLevels(model))
  }
})

test("只记主动选择的模型与深度，跨会话恢复，失败或过期回执不覆盖", t => {
  const storage = new Map([["device:last-chat-model:" + JSON.stringify(["u", "d"]), "a"]])
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
  } })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original)
    else delete globalThis.localStorage
  })
  const pref = createModelPreference("u", "d")
  assert.equal(pref.read().model, "a")
  const slow = pref.prepare({ model: "a" }, undefined, catalog)
  const high = { enabled: true, effort: "high" }
  const depth = pref.prepare({ thinking: high }, { model: "z" }, catalog)
  assert.deepEqual(depth.change, { thinking: high })
  depth.remember(high)
  slow.remember({ enabled: true })
  pref.prepare({ model: "a" }, undefined, catalog) // 未确认
  assert.equal(pref.prepare({ mediaModels: { image: "image" } }, { model: "a" }, catalog).remember, undefined)
  const restored = createModelPreference("u", "d").read()
  assert.deepEqual(newModelSelection(catalog, restored), { model: "z", thinking: high })
  pref.prepare({ model: "a" }, undefined, catalog).remember({ enabled: false })
  assert.deepEqual(pref.prepare({ model: "z" }, undefined, catalog).change, { model: "z", thinking: high })
  assert.deepEqual(pref.read().depths.a, { enabled: false })
  assert.equal(createModelPreference("other", "d").read().model, undefined)
  assert.equal(createModelPreference("u", "other").read().model, undefined)
  const confirmed = depth => ({ status: "saved", data: { current: "z", rows: [{ id: "z", depth }] } })
  const changes = []
  const unsubscribe = pref.onDeviceChange(() => changes.push(newModelSelection(catalog, pref.read())))
  for (const status of ["unknown", "rejected", "changed"]) {
    pref.prepareDevice("z")({ ...confirmed("off"), status })
    assert.equal(pref.read().model, "a")
  }
  pref.prepareDevice("z")(confirmed("off"))
  assert.deepEqual(newModelSelection(catalog, pref.read()), { model: "z", thinking: { enabled: false } })
  pref.prepareDevice("z")(confirmed("default"))
  assert.equal(pref.read().depths.z, undefined)
  const delayed = pref.prepareDevice("z")
  pref.prepare({ model: "a" }, undefined, catalog).remember({ enabled: true })
  delayed(confirmed("high"))
  assert.equal(pref.read().model, "a")
  unsubscribe()
  pref.prepareDevice("z")(confirmed("high"))
  assert.deepEqual(changes, [
    { model: "z", thinking: { enabled: false } },
    { model: "z", thinking: { enabled: true, effort: "medium" } },
  ])
})

test("新建会话首选目录中可用的对话模型，创建参数不夹带媒体回显", async () => {
  const selection = newModelSelection(catalog, {})
  assert.deepEqual(selection, {
    model: "z",
    thinking: { enabled: true, effort: "medium" },
  })
  await createSession(
    {
      canWrite: true,
      request: async (method, { _meta: { operationId, ...meta } }) => {
        assert.equal(method, "session/new")
        assert.ok(operationId)
        assert.deepEqual(meta, {
          ...selection,
          mode: "auto",
          profile: "specialist",
        })
        return { sessionId: "new" }
      },
    },
    undefined,
    { mode: "auto", expertId: "specialist" },
    selection
  )
})

test("切换模型仅取本模型的草稿档位，保留显式媒体选择", () => {
  const draft = {
    model: "z",
    depths: { z: { enabled: true, effort: "high" } },
    mediaModels: { image: "image" },
  }
  assert.equal(newModelSelection(catalog, draft).thinking.effort, "high")
  assert.deepEqual(newModelSelection(catalog, { ...draft, model: "a" }), {
    model: "a",
    thinking: { enabled: true },
    mediaModels: { image: "image" },
  })
  assert.equal(newModelSelection([catalog[3], ...catalog], draft).model, "z")
})

test("无可用对话模型时不指定模型与思考，不阻止普通发送", () => {
  assert.deepEqual(
    newModelSelection([], {
      model: "removed",
      depths: { removed: { enabled: false } },
    }),
    {}
  )
  assert.deepEqual(newModelSelection(catalog.slice(0, 2), {}), {})
})

test("可关闭则保留关闭，协议档位变化后重新选择有效档位", () => {
  const draft = { depths: { z: { enabled: false } } }
  assert.deepEqual(newModelSelection(catalog, draft).thinking, {
    enabled: false,
  })
  assert.deepEqual(
    newModelSelection([model("z", "text", ["low", "medium"])], draft).thinking,
    { enabled: true, effort: "low" }
  )
  assert.deepEqual(
    newModelSelection([model("z", "text", ["high"])], {}).thinking,
    { enabled: true, effort: "high" }
  )
})
