import { Marked, type Tokens } from "marked"
import { ChatRenderer } from "./device-chat-markdown.ts"
import { documentImageName } from "./knowledge.ts"

const markdown = new Marked({ breaks: true })

class KnowledgeRenderer extends ChatRenderer {
  kb = ""
  images: { path: string; alt: string }[] = []

  image(token: Tokens.Image) {
    const fallback = super.image(token)
    if (!documentImageName(this.kb, token.href)) return fallback
    const index = this.images.push({ path: token.href, alt: token.text.trim() || "正文图片" }) - 1
    // 净化前只生成占位符；原始路径永远不写入 HTML 或 img.src。
    return '<span data-kb-image="' + index + '">' + fallback + '</span>'
  }
}

export function parseKnowledgeMarkdown(text: string, kb: string) {
  const renderer = new KnowledgeRenderer()
  renderer.kb = kb
  const html = markdown.parse(text, { renderer, async: false })
  return { html, blocks: renderer.blocks, images: renderer.images }
}
