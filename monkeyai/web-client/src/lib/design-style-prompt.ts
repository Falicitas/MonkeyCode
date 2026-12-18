import type { Message } from "./device-workspace"
import type { PendingInteraction, PendingQuestion } from "./device-interactions"
import type { DesignOption } from "./design-resources"
import type { CanvasItem } from "./device-canvas"

export type StyleTool = { id: string; kind: "wait" | "selection" | "create" }
export type StylePrompt = {
  key: string
  kind: StyleTool["kind"] | "text" | "question"
  ask?: PendingQuestion
  selected?: string[]
}

const topic = /视觉风格|设计风格|\b(?:visual|design)\s+style\b/i
const choose = /请(?:先)?(?:选|挑)|\b(?:please\s+)?(?:choose|select|pick)\b/i

export function styleTool(id: string, name: string, status: string): StyleTool | undefined {
  if (!id || (status !== "pending" && status !== "in_progress")) return
  switch (name.split("__").at(-1)) {
    case "design_await_style_choice": return { id, kind: "wait" }
    case "canvas_get_selection": return { id, kind: "selection" }
    case "canvas_create_html": return { id, kind: "create" }
  }
}

export function stylePrompt(input: {
  messages: Message[]; tools?: StyleTool[]; selected: string[]; running: boolean; submitting: boolean
  card?: PendingInteraction; awaiting?: string
}): StylePrompt | undefined {
  const { messages, tools, card, running, submitting } = input
  if (card || input.awaiting) {
    // 不让风格卡吞掉同一次投递的其它问题、连接器或权限请求。
    if (card?.kind !== "question" || card.connectorAccess || card.questions?.length !== 1) return
    const q = card.questions[0]
    if (q.header === "剧本采用" || q.header === "目标片长") return
    if (!q.multiSelect && topic.test(q.header + " " + q.question))
      return { key: "question:" + card.deliveryKey, kind: "question", ask: card }
    return
  }
  const last = messages.findLastIndex(m => m.role === "user")
  if (running && tools?.length) {
    const wait = tools.find(t => t.kind === "wait")
    if (wait) return { key: "wait:" + wait.id, kind: wait.kind }
    const selection = tools.find(t => t.kind === "selection")
    const selected = messages[last]?.canvasNodeIds ?? input.selected
    if (selection && selected.length) return { key: JSON.stringify(["selection", selection.id, selected]), kind: "selection", selected }
    const create = tools.find(t => t.kind === "create")
    if (create) return { key: "create:" + create.id, kind: create.kind }
  }
  if (submitting || last < 0) return
  const requested = messages.slice(last + 1).some(m => m.role === "assistant" && m.parts.some(p =>
    p.type === "text" && topic.test(p.text) && choose.test(p.text)))
  if (requested) return { key: "text:" + messages[last].id, kind: "text" }
}

export function showStylePrompt(prompt: StylePrompt, state: { decided: boolean; type?: string }, nodes: Pick<CanvasItem, "id" | "type" | "empty">[]) {
  if (state.decided) return false
  if (prompt.kind === "wait" || prompt.kind === "create") return true
  const supports = state.type === "prototype" || state.type === "slide_deck"
  if (prompt.kind === "selection") return (supports || !state.type) && nodes.some(node =>
    node.type === "html" && node.empty && prompt.selected?.includes(node.id))
  return supports && !nodes.some(node => node.type === "html" && !node.empty)
}

export function styleFollowUp(prompt: StylePrompt, deck: boolean, item?: Pick<DesignOption, "name" | "description">) {
  // 等待工具会被保存操作直接唤醒。以用户点击时的工具种类为准，不看保存后的历史。
  if (prompt.kind === "selection" || prompt.kind === "wait") return
  const choice = item && ("「" + item.name + "」" + (item.description ? "：" + item.description : "") + "。")
  if (prompt.kind === "question") {
    const q = prompt.ask?.questions?.[0]
    if (!q) throw new Error("风格问题已失效")
    return { kind: "answer" as const, response: choice ? { answers: [{ header: q.header, question: q.question,
      selected: ["视觉风格" + choice], custom: true }] } : { cancelled: true as const } }
  }
  const text = choice ? "已选择设计风格" + choice + (deck
    ? "后续每一页的色彩、字体、留白和装饰都必须沿用这个风格，不要另起视觉方向。" : "请根据已经确认的需求继续设计。")
    : "暂不选择目录中的设计风格，请根据已经确认的需求和我在文字中描述的风格自行确定视觉方向并继续设计。"
  return { kind: "message" as const, text }
}
