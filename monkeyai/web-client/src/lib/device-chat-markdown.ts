import { Marked, Renderer, type Token, type Tokens } from "marked"

import { chatMath } from "./device-chat-math.ts"
import { documentImage } from "./canvas-pages.ts"

const markdown = new Marked({ breaks: true, extensions: chatMath })
const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

export type MarkdownBlock =
  | { type: "table"; text: string; html: string }
  | { type: "code"; text: string; language: string; closed: boolean }

// 让 Marked 处理列表、引用和跨段引用链接。交互块只在原位置留索引，
// 不把源码、按钮或事件写入待净化的 HTML。
export class ChatRenderer extends Renderer {
  blocks: MarkdownBlock[] = []

  private slot(block: MarkdownBlock) {
    const index = this.blocks.push(block) - 1
    return '<div data-block="' + index + '"></div>\n'
  }

  html({ text }: Tokens.HTML | Tokens.Tag) {
    return escape(text)
  }

  image({ text }: Tokens.Image) {
    return escape(text)
  }

  table(token: Tokens.Table) {
    return this.slot({
      type: "table",
      text: token.raw.trimEnd(),
      html: super.table(token),
    })
  }

  tablecell(cell: Tokens.TableCell) {
    // 表格里只把不带属性的 <br> 当作换行，其他原始 HTML 仍显示为文字。
    const tokens = cell.tokens.map((token) =>
      token.type === "html" && /^<br\s*\/?>$/i.test(token.raw)
        ? { type: "br", raw: token.raw }
        : token
    )
    return super.tablecell({ ...cell, tokens })
  }

  code({ raw, text, lang }: Tokens.Code) {
    const lines = raw.trimEnd().split("\n")
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(lines[0])?.[1]
    const close = lines.at(-1)?.trim() || ""
    const closed = !!fence && lines.length > 1 &&
      close.length >= fence.length && [...close].every((c) => c === fence[0])
    return this.slot({ type: "code", text, language: lang?.split(/\s/)[0] || "", closed })
  }
}

export type MarkdownFile = { target: string; line?: number; imageAlt?: string }

// 仅分流显式文件引用。网址、服务端口和未知协议都不交给工作区解析。
function fileReference(raw: string): MarkdownFile | undefined {
  if (!raw || raw.length > 4096 || /[\p{Cc}]/u.test(raw)) return
  const fileUri = /^file:\//i.test(raw)
  let target = raw.split(/[?#]/, 1)[0]
  if (!fileUri) {
    try { target = decodeURIComponent(target) } catch { return }
  }
  if (!target || /[\p{Cc}]/u.test(target) || /^(?:[\\/]{2}|\[[\da-f:]+\]:|(?:\d+\.){3}\d+:)/i.test(target)) return
  // 无协议的 host:port 与裸文件名的行号有歧义，保留给浏览器，裸名可用 #L 行号。
  if (!fileUri && /^[a-z][a-z\d+.-]*:/i.test(target) && !/^[a-z]:[\\/]/i.test(target)) return
  const suffix = /:([1-9]\d*)(?::[1-9]\d*)?$/.exec(target)
  const line = Number(suffix?.[1] ?? /#L([1-9]\d*)(?:C\d+|-L?\d+)?$/i.exec(raw)?.[1])
  if (suffix) target = target.slice(0, suffix.index)
  return target ? { target, ...(Number.isSafeInteger(line) && { line }) } : undefined
}

class MessageRenderer extends ChatRenderer {
  files: MarkdownFile[] = []
  source?: string
  images = 0

  image(token: Tokens.Image) {
    // 只有用户主动打开的文档允许加载同目录图片，消息和历史记录不预读资源。
    const image = this.source && documentImage(this.source, token.href)
    if (!image || this.images >= 32) return super.image(token)
    this.images++
    const index = this.files.push({ target: image.path, imageAlt: token.text }) - 1
    return '<span data-file="' + index + '">' + super.image(token) + '</span>'
  }

  link(token: Tokens.Link) {
    if (/^(?:https?:\/\/|mailto:)/i.test(token.href)) return super.link(token)
    const file = fileReference(token.href)
    const label = this.parser.parseInline(token.tokens)
    if (!file) return label
    // 文件地址不进入 href，也不放宽 DOMPurify 的网页协议白名单。
    return '<span data-file="' + (this.files.push(file) - 1) + '">' + label + '</span>'
  }
}

export function parseChatMarkdown(text: string, source?: string) {
  const renderer = new MessageRenderer()
  renderer.source = source
  const html = markdown.parse(text, { renderer, async: false })
  return { html, blocks: renderer.blocks, ...(renderer.files.length > 0 && { files: renderer.files }) }
}

// 折叠的回答只显示可读文字，不创建链接、加载图片或把链接目标当成摘要。
export function chatPreviewText(text: string) {
  function visible(token: Token): string {
    switch (token.type) {
      case "image": case "def": case "checkbox": return ""
      case "space": case "br": case "hr": return " "
      case "list": return token.items.map(visible).join(" ")
      case "table": {
        const { header, rows } = token as Tokens.Table
        return [header, ...rows].flatMap(row => row.map(cell => cell.tokens.map(visible).join(""))).join(" ")
      }
    }
    if ("tokens" in token && token.tokens) return token.tokens.map(visible).join("")
    return "text" in token && typeof token.text === "string" ? token.text : ""
  }
  const value = markdown.lexer(text).map(visible).join(" ").replace(/\s+/gu, " ").trim()
  // 与设备的简短摘要一样按码点截断，展开时仍使用原始 Markdown。
  const prefix = /^.{240}/u.exec(value)?.[0]
  return prefix && prefix.length < value.length ? prefix + "…" : value
}

export { writeClipboard as writeMarkdownClipboard } from "./clipboard.ts"
