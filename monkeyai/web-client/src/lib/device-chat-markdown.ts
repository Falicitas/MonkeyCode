import { Marked, Renderer, type Token, type Tokens } from "marked"

import { chatMath } from "./device-chat-math.ts"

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

export function parseChatMarkdown(text: string) {
  const renderer = new ChatRenderer()
  const html = markdown.parse(text, { renderer, async: false })
  return { html, blocks: renderer.blocks }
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

export async function writeMarkdownClipboard(text: string, html?: string) {
  if (html && typeof ClipboardItem === "function" && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([text], { type: "text/plain" }),
      })])
      return
    } catch {
      // 有的浏览器提供 ClipboardItem，但拒绝写入 HTML，仍可复制 Markdown。
    }
  }
  await navigator.clipboard.writeText(text)
}
