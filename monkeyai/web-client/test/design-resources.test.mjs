import test from "node:test"
import assert from "node:assert/strict"
import { designReader } from "../src/lib/device-design-read.ts"
import { cachedPickerOptions, cleanPreferences, loadDesignOptions, loadPickerOptions } from "../src/lib/design-resources.ts"
import { createSession } from "../src/lib/device-workspace.ts"
import { composerDrafts, draftKey, toggleDesignCategory } from "../src/pages/client/composer-drafts.ts"
import { designId } from "../src/lib/device-experts.ts"

const style = {
  ref: { kind: "style", id: "image-ink-line", digest: "sha256:" + "a".repeat(64), version: "catalog-v1", publisherId: "publisher" },
  name: "Ink", localizedTitle: { "zh-CN": "墨线" }, context: "image", previewUrl: "/design-styles/image-ink-line.webp",
}
const system = {
  ref: { ...style.ref, kind: "design-system", id: "test-system" }, name: "测试色板", colors: ["#fff", "#101010"],
}

test("并行读目录共享设备会话，按请求编号接收分段 SSE，后续请求读取当前票据", async t => {
  const controller = new AbortController(), calls = []
  let generation = 1
  const read = designReader("device", () => String(generation), controller.signal)
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(path, "/api/v1/endpoints/device/proxy/cap/monkeyai-design/mcp")
    assert.equal(init.credentials, "omit")
    assert.equal(init.redirect, "error")
    assert.equal(init.headers.Authorization, "Bearer " + generation)
    const { id, method, params } = JSON.parse(init.body)
    calls.push(method)
    if (method === "initialize") return Response.json({ jsonrpc: "2.0", id, result: { protocolVersion: "2025-11-25" } }, { headers: { "Mcp-Session-Id": "session" } })
    assert.equal(init.headers["Mcp-Session-Id"], "session")
    if (method === "notifications/initialized") return new Response(null, { status: 202 })
    assert.equal(params.name, "design_catalog")
    const data = JSON.stringify({ jsonrpc: "2.0", id, result: { structuredContent: { result: { designSystems: [system] } } } })
    const bytes = new TextEncoder().encode('data: {"jsonrpc":"2.0","id":"other"}\n\nevent: message\r\ndata: ' + data + '\r\n\r\n')
    return new Response(new ReadableStream({ start(c) {
      for (let offset = 0; offset < bytes.length; offset += 7) c.enqueue(bytes.slice(offset, offset + 7))
    } }), { headers: { "content-type": "text/event-stream" } })
  })
  const load = () => loadDesignOptions(read, "design-system", controller.signal)
  const [first, second] = await Promise.all([load(), load()])
  assert.equal(first.items[0].name, system.name)
  assert.deepEqual(second.items[0].colors, system.colors)
  assert.deepEqual(calls, ["initialize", "notifications/initialized", "tools/call", "tools/call"])
  generation++
  assert.equal((await load()).failed, false)
  controller.abort()
  await assert.rejects(load(), { name: "AbortError" })
  assert.equal(calls.length, 5)
})

test("类型分组去重并保留可用结果，错误分组可重试；无效引用不会进入选项", async () => {
  const { items, failed } = await loadDesignOptions(async (_, args) => {
    assert.equal(args.resource, "style")
    if (args.context === "deck") throw new Error()
    return { styles: [style, system, { ...style, ref: { ...style.ref, id: "bad", digest: "" } }] }
  }, "style", new AbortController().signal)
  assert.equal(failed, true)
  assert.equal(items.length, 1)
  assert.equal(items[0].name, "墨线")
  assert.match(items[0].search, /ink/)
})

test("弹窗再次打开同步命中目录，风格、设计系统及不同设备互不串用", async () => {
  let calls = 0
  const read = async () => { calls++; return { styles: [style], designSystems: [system] } }
  const signal = new AbortController().signal
  const first = await loadPickerOptions(read, "style", signal)
  const count = calls
  assert.equal(cachedPickerOptions(read, "style"), first)
  assert.equal(cachedPickerOptions(read, "design-system"), undefined)
  assert.equal(cachedPickerOptions(async () => ({}), "style"), undefined)
  assert.equal(await loadPickerOptions(read, "style", signal), first)
  assert.equal(calls, count)
  const second = await loadPickerOptions(read, "design-system", signal)
  assert.equal(await loadPickerOptions(read, "design-system", signal), second)
  assert.equal(calls, count + 1)
  assert.equal(cachedPickerOptions(read, "style"), first)
})

test("弹窗目录过期时保留旧列表，读取失败可重试，取消不写入缓存", async t => {
  let now = 0, fail = false
  t.mock.method(Date, "now", () => now)
  const signal = new AbortController().signal
  const read = async () => fail ? {} : { designSystems: [system] }
  const first = await loadPickerOptions(read, "design-system", signal)
  now += 61_000
  fail = true
  assert.equal((await loadPickerOptions(read, "design-system", signal)).failed, true)
  assert.equal(cachedPickerOptions(read, "design-system"), first)
  fail = false
  assert.notEqual(await loadPickerOptions(read, "design-system", signal), first)
  const controller = new AbortController()
  const cancelled = async () => { controller.abort(); return { designSystems: [system] } }
  await assert.rejects(loadPickerOptions(cancelled, "design-system", controller.signal), { name: "AbortError" })
  assert.equal(cachedPickerOptions(cancelled, "design-system"), undefined)
})

test("草稿只保存安全字段，清除、切换分类和切出专家不会残留不适用的偏好", async t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  let saved
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: () => saved, setItem: (_, text) => { saved = text }, removeItem: () => { saved = undefined },
  } })
  t.after(() => { if (old) Object.defineProperty(globalThis, "localStorage", old); else delete globalThis.localStorage })
  const key = draftKey("u", "device", "", "p"), drafts = composerDrafts()
  const prefs = { style, "design-system": { ...system, content: "正文", ref: { ...system.ref, url: "临时地址" } } }
  drafts.update(key, { text: "工作简报", expertId: designId, designPreferences: prefs })
  assert.doesNotMatch(saved, /previewUrl|正文|临时地址/)
  const restored = composerDrafts().read(key)
  assert.deepEqual(restored.designPreferences, cleanPreferences(prefs))
  const ch = { canWrite: true, design: { mode: () => "full" }, request: async (_, params) => {
    const { styleRef, designSystemRef } = params._meta.capabilities.design
    assert.deepEqual(styleRef, style.ref)
    assert.deepEqual(designSystemRef, system.ref)
    return { sessionId: "session" }
  } }
  await createSession(ch, undefined, { ...restored, mode: "auto" })
  const poster = toggleDesignCategory(restored, "poster")
  assert.equal(poster.designPreferences.style.ref.id, style.ref.id)
  assert.equal(poster.designPreferences["design-system"], undefined)
  const prototype = toggleDesignCategory(restored, "prototype")
  assert.equal(prototype.designPreferences.style, undefined)
  assert.equal(prototype.designPreferences["design-system"].ref.id, system.ref.id)
  drafts.update(key, { designPreferences: { style: undefined } })
  assert.equal(drafts.read(key).designPreferences, undefined)
  drafts.update(key, { designPreferences: prefs })
  drafts.update(key, { expertId: "writer" })
  assert.equal(composerDrafts().read(key).designPreferences, undefined)
})
