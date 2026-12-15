import type { TokenizerAndRendererExtension, Tokens } from "marked"
import { renderToString } from "katex"

const closes: Record<string, string> = { "\\(": "\\)", "\\[": "\\]", "$": "$", "$$": "$$" }

function readMath(src: string, block: boolean) {
  const open = (block ? /^ {0,3}(\\\[|\$\$)/ : /^(\\\(|\\\[|\$\$?)/).exec(src)
  if (!open) return
  const delimiter = open[1], close = closes[delimiter], start = open[0].length
  const display = delimiter === "\\[" || delimiter === "$$"
  if (delimiter === "$" && /\s/.test(src[start] ?? "")) return

  for (let i = start; i < src.length; i++) {
    // 金额开头的美元符号不能跨入 Markdown 行内代码寻找结束符。
    if (delimiter === "$" && src[i] === "`") return
    if (src.startsWith(close, i)) {
      const text = src.slice(start, i)
      let end = i + close.length
      if (!text.trim()) return
      // 不把「$5 到 $10」或 shell 变量当作公式。
      if (delimiter === "$" && (/\s/.test(src[i - 1]) || /[\w$]/.test(src[end] ?? ""))) return
      if (block) {
        const eol = /^[ \t]*(?:\n|$)/.exec(src.slice(end))
        if (!eol) return
        end += eol[0].length
      }
      return { type: block ? "chatMathBlock" : "chatMathInline", raw: src.slice(0, end), text, display }
    }
    if (!display && src[i] === "\n") return
    if (src[i] === "\\") i++ // 跳过转义字符，特别是公式中的 \\$ 和 \\\\。
  }
}

function placeholder({ text, display }: Tokens.Generic) {
  const escaped = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  return '<span class="' + (display ? "dc-math-block" : "dc-math-inline") + '">' + escaped + "</span>"
}

export const chatMath: TokenizerAndRendererExtension[] = [
  {
    name: "chatMathBlock", level: "block",
    start(src) {
      const newline = src.search(/\n {0,3}(?:\\\[|\$\$)/)
      return newline < 0 ? undefined : newline + 1
    },
    tokenizer: src => readMath(src, true), renderer: placeholder,
  },
  {
    name: "chatMathInline", level: "inline",
    start: src => src.match(/\\[[(]|\$/)?.index,
    tokenizer: src => readMath(src, false), renderer: placeholder,
  },
]

// 正文先按原有白名单净化；只有解析出的公式文本会交给 KaTeX，不放宽 HTML 白名单。
export function typesetChatMath(span: Element) {
  return renderToString(span.textContent ?? "", {
    displayMode: span.classList.contains("dc-math-block"),
    trust: false, strict: "ignore", throwOnError: false,
  })
}
