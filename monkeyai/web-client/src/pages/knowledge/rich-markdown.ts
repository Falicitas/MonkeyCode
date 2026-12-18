import { decodeHtmlEntities, type Editor } from "@tiptap/core"
import Image from "@tiptap/extension-image"
import { TaskItem, TaskList } from "@tiptap/extension-list"
import { TableKit } from "@tiptap/extension-table"
import { Markdown } from "@tiptap/markdown"
import type { Node } from "@tiptap/pm/model"
import StarterKit from "@tiptap/starter-kit"

export function validAddress(value: string, image = false) {
  if (!value || /[\s<>"\\\u0000-\u001f]/.test(value)) return false
  if (!image && /^mailto:[^?@]+@[^?@]+$/i.test(value)) return true
  if (!/^https?:\/\//i.test(value)) return false
  try {
    const url = new URL(value)
    return Boolean(url.hostname && !url.username && !url.password)
  } catch {
    return false
  }
}

// 地址保存在 Markdown，不把来自文档的 src 交给浏览器加载。
const ImageReference = Image.extend({
  renderHTML({ node }) {
    const label = String(node.attrs.alt || "图片")
    return ["span", { class: "kb-image-reference", role: "img", "aria-label": label }, "图片 · " + label]
  },
})

export function richExtensions() {
  return [
    StarterKit.configure({
      underline: false,
      trailingNode: false,
      link: { openOnClick: false, autolink: false, linkOnPaste: false, isAllowedUri: value => validAddress(value) },
    }),
    Markdown,
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: false } }),
    ImageReference.configure({ inline: true }),
  ]
}

// 对比原文与重新生成的 Markdown，而不是比较两次导入后的编辑器节点。
// 后者无法发现首次导入就丢失的内容。
function semantic(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items: unknown[] = []
    for (const token of value) {
      if (token?.type === "space") continue
      const item = semantic(token) as { type?: string; text?: string } | null
      const last = items.at(-1) as typeof item
      if (item?.type === "text" && last?.type === "text" && typeof item.text === "string" && typeof last.text === "string")
        last.text += item.text
      else items.push(item)
    }
    return items
  }
  if (!value || typeof value !== "object") return value
  const token = value as Record<string, unknown>
  if (token.type === "html" || token.type === "def") throw new Error("需要保留源码")
  if (token.type === "link" && (typeof token.href !== "string" || !validAddress(token.href)))
    throw new Error("此链接仅支持在源码中编辑")
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(token).sort()) {
    const field = token[key]
    if (field == null || field === "" || key === "raw" || key === "loose" || key === "escaped") continue
    if (key === "text" && Array.isArray(token.tokens)) continue
    if (key === "type" && field === "escape") result[key] = "text"
    else if (key === "text" && token.type === "text") result[key] = decodeHtmlEntities(String(field))
    else result[key] = semantic(field)
  }
  return result
}

export type RichBaseline = { source: string; doc: Node }

export function prepareRich(editor: Editor, source: string): RichBaseline | null {
  const manager = editor.markdown
  if (!manager || /\$[^$\n]+\$|\\[([]|^\s*\$\$|\[\^[^\]]+\]|^---\r?\n[\s\S]*?\n---(?:\r?\n|$)/m.test(source)) return null
  try {
    const input = manager.instance.lexer(source)
    if (Object.keys(input.links).length) return null
    const original = JSON.stringify(semantic(input))
    const json = manager.parse(source)
    // 解析器把独占一行的图片提升至文档根节点；编辑区使用的是行内图片。
    json.content = json.content?.map(node => node.type === "image" ? { type: "paragraph", content: [node] } : node)
    const doc = source.trim() ? editor.schema.nodeFromJSON(json) : editor.schema.topNodeType.createAndFill()
    if (!doc) return null
    doc.check()
    const output = manager.instance.lexer(manager.serialize(doc.toJSON()))
    if (JSON.stringify(semantic(output)) !== original) return null
    return { source, doc }
  } catch {
    return null
  }
}

export function richSource(editor: Editor, baseline: RichBaseline) {
  return editor.state.doc.eq(baseline.doc) ? baseline.source : editor.getMarkdown()
}
