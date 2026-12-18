// 仅用于展示。旧聊天任务中的引文、括号和待发送原文不能当成独立步骤。
export function instructionSteps(prompt: string, fromChat: boolean): { lead?: string; items: string[] } | null {
  const lines = prompt.trim().split(/\r?\n/)
  if (lines.length > 1) {
    if (!lines.every((line, index) => line.startsWith(index + 1 + ". "))) return null
    return { items: lines.map((line, index) => line.slice(String(index + 1).length + 2)) }
  }
  if (!fromChat || /[\x60\r\n]/.test(prompt)) return null
  const start = /^(?:([^：:“”「」『』"。；]*[：:])\s*)?先/.exec(prompt)
  if (!start || /(?:原文|内容|正文|以下文字)[为是：:]?$/.test(start[1] ?? "")) return null
  const body = prompt.slice(start[0].length - 1)
  const pairs: Record<string, string> = { "“": "”", "‘": "’", "「": "」", "『": "』", '"': '"', "（": "）", "(": ")" }
  const closers: string[] = []
  const items: string[] = []
  let offset = 0
  for (const token of body.matchAll(/[“”‘’「」『』"()（）]|[；;。，,]\s*(?=再|然后|随后|最后|接着|发送后|完成后)/g)) {
    const mark = token[0]
    if (mark === closers.at(-1)) closers.pop()
    else if (pairs[mark]) closers.push(pairs[mark])
    else if (/[”’」』）)]/.test(mark)) return null
    else if (!closers.length) {
      const end = token.index + mark.length
      items.push(body.slice(offset, end).trimEnd())
      offset = end
    }
  }
  if (closers.length || !items.length) return null
  items.push(body.slice(offset))
  return { lead: start[1], items }
}
