import { sha256 } from "@noble/hashes/sha2.js"
import { bytesToHex } from "@noble/hashes/utils.js"
import { validEvent } from "./canvas-production.ts"
import { isRecord } from "./device-models.ts"
import type { CanvasSnapshot } from "./device-canvas"

type Row = Record<string, unknown>
type Action = "create_storyboards" | "prepare_video_plan"
export type ManuscriptRequest = { action: Action; sourceId: string; rootId: string; revision: number; fingerprint: string }
export type ManuscriptAction = { label: string; request?: ManuscriptRequest }
export const productionId = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)
const hasText = (value: unknown): value is string => typeof value === "string" && !!value.trim() && value.length <= 20000
const version = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0
const hash = (value: unknown) => bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(value))))
const jobs = (p: Row) => Array.isArray(p.jobs) ? p.jobs.filter(isRecord) : []

// 镜长只能取唯一的元数据行；并行事件按时间区间的并集计算，不能用总和掩盖空档。
export function reviewedShot(job: Row, content: unknown) {
  const review = job.timingReview
  if (!hasText(content) || job.status !== "completed" || !isRecord(review) || review.passed !== true ||
    review.content !== content || review.durationMs !== job.durationMs || !isRecord(job.timing) ||
    JSON.stringify(review.timing) !== JSON.stringify(job.timing)) return false
  const lines = content.replace(/\*\*/g, "").split(/\r?\n/).map(line => line.replace(/^\s*[-*+]\s+/, "").trim()).filter(line => /^时长\s*[：:]/.test(line))
  const match = lines.length === 1 && /^时长\s*[：:]\s*(\d+(?:\.\d{1,3})?)\s*(?:秒|s)$/i.exec(lines[0])
  if (!match || Math.round(Number(match[1]) * 1000) !== job.durationMs) return false
  const events = job.timing.events
  if (!Array.isArray(events) || !events.length || events.length > 100 || !events.every(validEvent)) return false
  let end = 0
  for (const event of [...events].sort((a, b) => a.startMs - b.startMs)) {
    if (event.startMs > end) return false
    end = Math.max(end, event.endMs)
  }
  return end === job.durationMs
}

function planSource(snapshot: CanvasSnapshot, groupId: string, members: Row[]) {
  const nodes = snapshot.rawNodes!
  const roots = [...nodes.values()].filter(node => {
    if (node.type !== "text" || !isRecord(node.production) || node.production.kind !== "storyboard") return false
    const owned = new Set(jobs(node.production).filter(j => j.kind === "storyboard" && j.inputContent === undefined).map(j => j.nodeId))
    return members.every(n => owned.has(n.id))
  })
  const root = roots[0], p = root?.production
  if (roots.length !== 1 || !productionId(root.id) || root.locked || !isRecord(p) || !version(p.revision) || p.confirmation) return
  const tasks = jobs(p)
  const script = tasks.find(j => j.kind === "script")
  const adopted = script?.inputContent ?? script?.adoptedContent
  if (!hasText(adopted)) return
  const visual: unknown[] = []
  for (const job of tasks) {
    if (job.kind !== "assets") continue
    const output = productionId(job.nodeId) && nodes.get(job.nodeId)
    if (!output || job.status !== "completed" || output.type !== "text" || !hasText(output.content)) return
    visual.push([job.nodeId, output.content])
  }
  const byId = new Map(members.map(n => [n.id, n]))
  const shots = tasks.filter(j => j.kind === "storyboard" && byId.has(j.nodeId)).sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0))
  if (shots.length !== members.length || shots.some(j => !productionId(j.id) || !productionId(j.nodeId) ||
    j.inputContent !== undefined || !reviewedShot(j, byId.get(j.nodeId)?.content))) return
  const plans = tasks.filter(j => j.kind === "plan" && j.storyboardGroupId === groupId)
  const plan = plans[0]
  if (plans.length > 1 || (plan && (!productionId(plan.nodeId) || nodes.get(plan.nodeId)?.locked ||
    snapshot.items.some(n => n.id === plan.nodeId && (n.busy || n.locked))))) return
  const fingerprint = hash([groupId, root.id, adopted, visual, shots.map(j => [j.id, j.nodeId, j.timingReview])])
  return { rootId: root.id, revision: p.revision, fingerprint, plan, shotIds: shots.map(j => j.id) }
}

function storyboardMembers(snapshot: CanvasSnapshot, groupId: string) {
  const members = [...snapshot.rawNodes!.values()].filter(n => n.groupId === groupId)
  if (!members.length || members.some(n => n.type !== "text" || n.textRole !== "storyboard")) return
  return members
}

export function manuscriptAction(snapshot: CanvasSnapshot, sourceId: string): ManuscriptAction | undefined {
  const nodes = snapshot.rawNodes, item = snapshot.items.find(node => node.id === sourceId)
  if (!nodes || !item || !productionId(sourceId)) return
  const raw = nodes.get(sourceId)
  if (!raw || raw.type !== item.type) return
  const enabled = !item.busy && !item.locked
  if (item.type === "group") {
    const members = storyboardMembers(snapshot, sourceId)
    if (!members) return
    const label = "生成视频制作方案"
    const source = enabled && !members.some(n => n.hidden || n.locked) && planSource(snapshot, sourceId, members)
    if (!source) return { label }
    return { label, request: { action: "prepare_video_plan", sourceId, rootId: source.rootId,
      revision: source.revision, fingerprint: source.fingerprint } }
  }
  if (item.type !== "text" || raw.textRole === "storyboard") return
  for (const node of nodes.values()) {
    if (node.type === "text" && isRecord(node.production) && jobs(node.production).some(j =>
      j.kind === "plan" && j.storyboardGroupId && j.nodeId === sourceId)) return
  }
  const label = raw.textRole === "script" ? "生成视觉设定与分镜" : raw.textRole === "assets" ? "生成分镜" : "生成剧本与分镜"
  if (!enabled || !hasText(raw.content) || item.content !== raw.content) return { label }
  return { label, request: { action: "create_storyboards", rootId: sourceId, sourceId, revision: snapshot.revision,
    fingerprint: hash([sourceId, raw.textRole, raw.content, raw.groupId]) } }
}

export function manuscriptCommand(snapshot: CanvasSnapshot, request: ManuscriptRequest, operationId: string) {
  const current = manuscriptAction(snapshot, request.sourceId)?.request
  if (!current || current.action !== request.action || current.rootId !== request.rootId || current.revision !== request.revision ||
    current.fingerprint !== request.fingerprint || !productionId(operationId)) throw new Error("制作来源已变化")
  if (request.action === "prepare_video_plan") return { action: request.action, root_id: request.rootId,
    group_id: request.sourceId, expected_revision: request.revision }
  if (snapshot.rawNodes?.has(operationId)) throw new Error("制作编号已占用")
  return { action: request.action, root_id: request.sourceId, operation_id: operationId,
    expected_source_content: snapshot.rawNodes!.get(request.sourceId)!.content }
}

// 只使用经回读核实的记录编号，文稿正文和用户草稿不拼入执行指令。
export function manuscriptPrompt(snapshot: CanvasSnapshot, request: ManuscriptRequest, rootId: string, savedRevision: number) {
  const nodes = snapshot.rawNodes, root = nodes?.get(rootId), p = root?.production
  if (!nodes || !productionId(rootId) || root?.type !== "text" || !isRecord(p) || p.kind !== "storyboard" ||
    !version(savedRevision) || p.revision !== savedRevision) return
  if (request.action === "create_storyboards") {
    const source = nodes.get(request.sourceId)
    if (!source || rootId === request.sourceId || root.sourceNodeId !== request.sourceId || p.id !== rootId ||
      !isRecord(p.source) || p.source.nodeId !== request.sourceId || p.source.content !== source.content ||
      manuscriptAction(snapshot, request.sourceId)?.request?.fingerprint !== request.fingerprint) return
    return '用户点击“生成分镜”。使用 short-drama-storyboard-workflow 的 storyboard route，通过 Skill/Workflow 管理本次执行，先用 Workflow(status) 核对；旧步骤已完成不代表新请求已完成，必要时从 inspect 重入。可信界面已创建独立操作 root_id=' + JSON.stringify(rootId) +
      '，先读取真实画布及制作记录，不再 initialize/advance 或另建重复操作。来源正文只在 source/inputContent 中读取；想法/方案先用 short-drama-write 创作独立完整剧本，经原生 script_review 采用后自动继续视觉设定和可编辑的逐镜分镜组；不创建视频制作方案。用户可按目标时长删、改、合并、重排分镜，必须同步账本与时长；已有来源剧本直接复用，不强制重写；来源后续变化只提示差异，不覆盖下游或自动生成视频。内部工序不逐项让用户批准；本次只生成到分镜为止，不进入视频制作。用户已明确的不重复问。真实用户选择经原生 AskUserQuestion 保存；授权绑定实际输入、参数和范围，已有请求只恢复原任务，unknown 不当失败重提。未经用户确认不删除或覆盖旧成果，不用推进面板。'
  }
  const members = storyboardMembers(snapshot, request.sourceId)
  const scope = members && planSource(snapshot, request.sourceId, members)
  const plan = scope?.plan
  if (!scope || scope.rootId !== rootId || request.rootId !== rootId || scope.fingerprint !== request.fingerprint ||
    scope.revision <= request.revision || !plan || !productionId(plan.id) || plan.status !== "pending" ||
    JSON.stringify(plan.dependsOn) !== JSON.stringify(scope.shotIds) || !manuscriptAction(snapshot, request.sourceId)?.request) return
  return '用户点击分镜组“生成视频制作方案”，只委托方案文稿，不是制作视频。root_id=' + JSON.stringify(rootId) +
    '，group_id=' + JSON.stringify(request.sourceId) + '，job_id=' + JSON.stringify(plan.id) +
    '。可信界面已prepare_video_plan，使用 short-drama-storyboard-workflow 的 storyboard route，通过Skill/Workflow恢复inspect，先canvas_production(read,root_id,job_id)，每次read均保留本次job_id，不切换到其他待生成方案；按recovery.video_plan与next_action进入video_plan步骤。只采用该组当前分镜、镜序、镜长和已采用剧本/视觉设定，不扩大到其他组、不改写分镜。完整生成可执行的视频制作方案，包含分段与逐镜秒段、核心镜长和生成时长建议、逐端余量、首尾画面与参考要求、镜头衔接、声音和完整执行提示词；已知模型能力才用真实合法档位，未知参数标为待确认，不伪造已确认设置。用canvas_production(write)按最新expected_revision保存，expected_source_content用已采用script快照，已有正文必须带expected_content，不覆盖并发修改。方案放该分镜组右侧，保存并read核对真实文稿后结束Workflow及本轮执行。不恢复已删除的制作视频入口，不创建视频操作、图片/视频任务、空片段组或工程，不签发视频参数、首尾帧或生成授权问答。'
}
