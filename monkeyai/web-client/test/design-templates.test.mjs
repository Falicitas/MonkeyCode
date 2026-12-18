import assert from "node:assert/strict"
import test from "node:test"
import { templatePage, templateDetail, templateDraft } from "../src/lib/design-templates.ts"
import { designId } from "../src/lib/device-experts.ts"
import { createSession } from "../src/lib/device-workspace.ts"
import { chooseDesignTemplate, composerDrafts, draftKey, toggleDesignCategory } from "../src/pages/client/composer-drafts.ts"

const entry = id => ({
  ref: { kind: "template", id, digest: "sha256:" + "b".repeat(64), version: "v1", publisherId: "a" },
  name: id, description: "示例描述", examplePrompt: "示例内容：" + id,
})
const { signal } = new AbortController()

test("设计案例使用客户端六类查询，分页去重，重复页和短页结束翻页", async () => {
  for (const [category, designType, mode, slug] of [
    ["poster", "image", "image", "posters-typography"], ["logo", "image", "image", "logo"],
    ["image", "image", "image", "products-ecommerce"], ["prototype", "prototype", "prototype"],
    ["pptx", "slide_deck", "deck"], ["video", "video", "video"],
  ]) {
    const source = async (tool, args) => {
      assert.equal(tool, "design_catalog")
      assert.deepEqual(args, { designType, mode, ...(slug && { category: slug }), resource: "template", query: "", pageSize: 5, page: 1 })
      return { templates: ["A", "B", "C", "D", "E"].map(entry) }
    }
    const page = await templatePage(source, category, 1, [], signal)
    assert.equal(page.done, false)
    assert.equal((await templatePage(async () => ({ templates: page.items }), category, 2, page.items, signal)).done, true)
    const next = await templatePage(async () => ({ templates: [entry("A"), entry("F")] }), category, 2, page.items, signal)
    assert.equal(next.done, true)
    assert.deepEqual(next.items.map(item => item.name), ["A", "B", "C", "D", "E", "F"])
  }
})

test("详情归一化示例正文，拒绝串版、取消和错误回执，不激活斜杠命令", async () => {
  const item = entry("A")
  const result = await templateDetail(async (tool, params) => {
    assert.equal(tool, "design_catalog_detail")
    assert.deepEqual(params, { id: "A" })
    return { ...item, examplePrompt: JSON.stringify([{ data: { image_prompt: "水彩荷花" } }]) }
  }, item, signal)
  assert.equal(templateDraft("image", result), "水彩荷花")
  assert.match(templateDraft("prototype", result), /网页原型/)
  assert.match(templateDraft("pptx", result), /PPTX/)
  assert.doesNotMatch(templateDraft("image", { ...result, examplePrompt: "/goal x" }), /^\//)
  await assert.rejects(templateDetail(async () => entry("B"), item, signal))
  await assert.rejects(templateDetail(async () => ({}), item, signal))
  await assert.rejects(templateDetail(async () => ({ ...item, ref: { ...item.ref, digest: "sha256:" + "a".repeat(64) } }), item, signal))
  await assert.rejects(templateDetail(async () => item, item, AbortSignal.abort()), { name: "AbortError" })
})

test("自动填写可撤销，手写内容在换选、刷新、移除和切换分类时保留；创建设计任务只带引用", async t => {
  let saved
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: () => saved, setItem: (_, text) => { saved = text }, removeItem: () => { saved = undefined },
  } })
  t.after(() => { if (storage) Object.defineProperty(globalThis, "localStorage", storage); else delete globalThis.localStorage })
  const key = draftKey("u", "d", "", "p"), drafts = composerDrafts()
  const draft = () => drafts.read(key)
  const choose = item => drafts.update(key, chooseDesignTemplate(draft(), item))
  drafts.update(key, toggleDesignCategory(draft(), "poster"))
  choose(entry("A"))
  assert.equal(draft().text, "示例内容：A")
  choose(entry("B"))
  assert.equal(draft().text, "示例内容：B")
  choose()
  assert.equal(draft().text, "")
  choose(entry("A"))
  drafts.update(key, { text: "我的修改" })
  const chosen = { ...entry("B"), previewUrl: "临时链接" }
  choose(chosen)
  assert.doesNotMatch(saved, /临时链接|示例内容/)
  const restored = composerDrafts().read(key)
  assert.equal(restored.text, "我的修改")
  assert.equal(chooseDesignTemplate(restored).text, "我的修改")
  const ch = { canWrite: true, design: { mode: () => "full" }, request: async (_, params) => {
    assert.deepEqual(params._meta.capabilities.design.templateRef, chosen.ref)
    return { sessionId: "s" }
  } }
  await createSession(ch, undefined, { mode: "auto", expertId: designId, designCategory: "poster", designTemplate: restored.designShortcut.template })
  drafts.update(key, toggleDesignCategory(draft(), "video"))
  assert.equal(draft().text, "我的修改")
  assert.equal(draft().designShortcut.template, undefined)
})
