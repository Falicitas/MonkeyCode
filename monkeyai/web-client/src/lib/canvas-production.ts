import { canvasSnapshot } from "./device-canvas.ts"
import { isRecord } from "./device-models.ts"
import { durationForProvider } from "./canvas-duration.ts"
import type { DeviceQuestion, QuestionAnswer } from "./device-interactions"

type Row = Record<string, unknown>
type Event = { startMs: number; endMs: number; description: string; basis: string }
type Details = { kind: "script_review"; title: string; content: string; nodeId: string } |
  { kind: "duration"; contentMs: number; recommendedMs: number; notes: string; events: Event[]; nodeId: string; content: string }
export type ProductionBinding = {
  rootId: string; confirmationId: string; revision: number; fingerprint: string
  questions: DeviceQuestion[]; details: Details
}
export const changedConfirmation = () => new Error("制作确认已变化")
const id = (v: unknown): v is string => typeof v === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(v)
const integer = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0
const duration = (v: unknown): v is number => integer(v) && v > 0 && v <= 86_400_000
const nonempty = (v: unknown): v is string => typeof v === "string" && !!v.trim()
export const productionHeader = (q: DeviceQuestion) => q.header === "剧本采用" || q.header === "目标片长"

function sameQuestion(expected: unknown, actual: DeviceQuestion): expected is DeviceQuestion {
  if (!isRecord(expected) || expected.header !== actual.header || expected.question !== actual.question ||
    expected.multiSelect !== false || !!actual.multiSelect || !Array.isArray(expected.options) ||
    expected.options.length < 2 || expected.options.length !== actual.options.length) return false
  const labels = new Set(actual.options.map(o => o.label))
  return labels.size === actual.options.length && expected.options.every(o => isRecord(o) && nonempty(o.label) &&
    (o.description === undefined || typeof o.description === "string") && labels.delete(o.label))
}

// 允许唯一的目标片长元数据行随目标更新；对白与正文不能有任何差异。
function normalizeTarget(content: string, target: unknown) {
  if (!duration(target)) return content
  const line = /^[\t ]*(?:[-*+][\t ]+)?(?:\*\*)?目标(?:时长|片长)(?:\*\*)?[\t ]*[：:][\t ]*(?:\*\*)?\d+(?:\.\d{1,3})?[\t ]*(?:秒|s)(?:\*\*)?[\t ]*\r?$/gim
  return [...content.matchAll(line)].length === 1 ? content.replace(line, "目标时长：" + target / 1000 + " 秒") : content
}

export function validEvent(event: unknown): event is Event {
  return isRecord(event) && ["dialogue", "action", "pause", "reaction"].includes(String(event.kind)) &&
    integer(event.startMs) && duration(event.endMs) && event.endMs > event.startMs &&
    nonempty(event.description) && event.description.length <= 2000 && nonempty(event.basis) && event.basis.length <= 2000
}

function details(nodes: Map<string, Row>, production: Row, confirmation: Row): Details {
  const jobs = Array.isArray(production.jobs) ? production.jobs.filter(isRecord) : []
  const jobId = Array.isArray(confirmation.jobIds) && confirmation.jobIds[0]
  const job = jobs.find(j => j.kind === "script" && j.status === "completed" &&
    (confirmation.kind === "duration" || j.id === jobId))
  const nodeId = job?.nodeId
  const script = id(nodeId) && nodes.get(nodeId)
  if (!job || !script || !id(nodeId) || script.type !== "text") throw new Error("剧本不可用")
  if (confirmation.kind === "script_review") {
    if (!nonempty(script.content) || job.inputContent !== undefined || job.adoptedContent !== undefined) throw new Error("剧本不可用")
    return { kind: "script_review", nodeId, title: nonempty(script.title) ? script.title : "剧本", content: script.content }
  }
  const rec = production.durationRecommendation
  const content = job.inputContent ?? job.adoptedContent ?? script.content
  const target = production.targetDurationMs
  if (!nonempty(content) || !isRecord(rec) || rec.sourceNodeId !== nodeId || !nonempty(rec.sourceContent) ||
    normalizeTarget(content, target) !== normalizeTarget(rec.sourceContent, target) || !duration(rec.recommendedDurationMs) ||
    !nonempty(rec.notes) || rec.notes.length > 2000 || !isRecord(rec.timing) || !Array.isArray(rec.timing.events) ||
    !rec.timing.events.length || rec.timing.events.length > 100 || !rec.timing.events.every(validEvent)) throw new Error("剧本估时不可用或已过期")
  const events = rec.timing.events
  const contentMs = Math.max(...events.map(e => e.endMs))
  if (contentMs > rec.recommendedDurationMs) throw new Error("建议片长与估时不符")
  return { kind: "duration", nodeId, content, contentMs, recommendedMs: rec.recommendedDurationMs, notes: rec.notes, events }
}

export function productionDocument(result: unknown, canvas: string, session: string) {
  const snapshot = canvasSnapshot(result, canvas)
  if (!isRecord(result) || !isRecord(result.document) || !Array.isArray(result.document.nodes) ||
    (result.sessionId !== undefined && result.sessionId !== session) ||
    (result.document.sessionId !== undefined && result.document.sessionId !== session) ||
    !snapshot.rawNodes || snapshot.rawNodes.size !== result.document.nodes.length) throw changedConfirmation()
  return { nodes: snapshot.rawNodes, revision: snapshot.revision }
}

export function bindProduction(nodes: Map<string, Row>, asked: DeviceQuestion[]): ProductionBinding | undefined {
  let binding: ProductionBinding | undefined
  let related = asked.some(productionHeader)
  for (const [rootId, node] of nodes) {
    if (node.type !== "text" || !isRecord(node.production)) continue
    const production = node.production, pending = production.confirmation
    if (!isRecord(pending) || !Array.isArray(pending.questions)) continue
    const expected = pending.questions
    if (expected.some(q => isRecord(q) && asked.some(a => a.header === q.header))) related = true
    if (!asked.length || expected.length !== asked.length) continue
    const matches = asked.map(q => expected.filter((e): e is DeviceQuestion => sameQuestion(e, q)))
    if (matches.some(group => group.length !== 1) || new Set(matches.flat()).size !== asked.length) continue
    if (binding) throw new Error("存在多个相同的制作确认")
    if (production.kind !== "storyboard" || (pending.kind !== "duration" && pending.kind !== "script_review"))
      throw new Error("此制作确认已停用")
    if (!id(rootId) || !id(pending.id) || !integer(pending.revision) || production.revision !== pending.revision ||
      typeof pending.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(pending.fingerprint)) throw changedConfirmation()
    binding = { rootId, confirmationId: pending.id, revision: pending.revision, fingerprint: pending.fingerprint,
      questions: structuredClone(matches.flat()), details: details(nodes, production, pending) }
  }
  if (!binding && related) throw changedConfirmation()
  return binding
}

export function productionCommand(binding: ProductionBinding, answers: QuestionAnswer[], language: string) {
  if (answers.length !== binding.questions.length) throw changedConfirmation()
  const values = binding.questions.map((q, i) => {
    const answer = answers[i]
    if (answer.header !== q.header || answer.question !== q.question || answer.selected.length !== 1 || !nonempty(answer.selected[0]) ||
      (!answer.custom && !q.options.some(o => o.label === answer.selected[0]))) throw changedConfirmation()
    const value = answer.selected[0]
    return { header: q.header, question: q.question, ...(answer.custom && { custom: true }),
      selected: [answer.custom && binding.details.kind === "duration" ? durationForProvider(value, language) : value] }
  })
  return { action: "answer_confirmation", root_id: binding.rootId, confirmation_id: binding.confirmationId,
    expected_revision: binding.revision, answers: values }
}

export function verifiedProduction(root: unknown, rootId: string, confirmationId: string, revision: number) {
  if (!isRecord(root) || root.id !== rootId || root.type !== "text" || !isRecord(root.production)) return false
  const p = root.production
  return p.kind === "storyboard" && integer(p.revision) && p.revision > revision &&
    (p.confirmation == null || (isRecord(p.confirmation) && id(p.confirmation.id) && p.confirmation.id !== confirmationId))
}
