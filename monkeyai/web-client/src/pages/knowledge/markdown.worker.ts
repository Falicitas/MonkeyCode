import { parseKnowledgeMarkdown } from "../../lib/knowledge-markdown.ts"

// 在独立线程整篇解析，保留跨段引用、表格和代码围栏。挂载前仍由主线程净化。
self.onmessage = ({ data }: MessageEvent<{ text: string; kb: string }>) => {
  try {
    self.postMessage(parseKnowledgeMarkdown(data.text, data.kb))
  } catch {
    self.postMessage(null)
  }
}
