import type { DeviceChannel } from "./device-connection"
import { canvasSnapshot, designCanvasId, type CanvasSnapshot } from "./device-canvas.ts"
import { isRecord } from "./device-models.ts"
import { queueReceipt } from "./device-workspace.ts"
import { manuscriptCommand, manuscriptPrompt, productionId, type ManuscriptRequest } from "./canvas-manuscript.ts"

type Status = "completed" | "pending" | "failed"
export type LaunchRecord = { request: ManuscriptRequest; rootId: string; messageId: string; sent?: boolean }
type IO = {
  submit(session: string, slot: string, revision: number, command: ReturnType<typeof manuscriptCommand>, launch: LaunchRecord,
    accept: (record: unknown, id: string) => Status): Promise<Status>
  verify(record: unknown, session: string, id: string): { status: Status; value?: unknown; canvasRevision?: unknown }
}
export type LaunchInput = { snapshot: CanvasSnapshot; request: ManuscriptRequest }
export type LaunchGate = { allowed(): boolean; send(id: string, text: string): Promise<void> }
const unknown = () => new Error("制作记录尚未核实")
const version = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0

export function manuscriptFlow(ch: DeviceChannel, user: string, machine: string, signal: AbortSignal, io: IO) {
  const busy = new Set<string>()
  const key = (session: string, canvas: string) => "monkeyai.web.manuscript:" + JSON.stringify([user, machine, session, canvas])
  function stored(slot: string) {
    const raw = localStorage.getItem(slot)
    if (!raw) return
    const data: unknown = JSON.parse(raw)
    if (!isRecord(data) || data.tool !== "canvas_production" || !version(data.revision) || !productionId(data.operationId) ||
      !isRecord(data.launch) || !isRecord(data.launch.request) || !productionId(data.launch.rootId) || !productionId(data.launch.messageId)) throw unknown()
    const request = data.launch.request
    if ((request.action !== "create_storyboards" && request.action !== "prepare_video_plan") || !productionId(request.sourceId) ||
      !productionId(request.rootId) || !version(request.revision) || typeof request.fingerprint !== "string" ||
      !/^[a-f0-9]{64}$/.test(request.fingerprint)) throw unknown()
    return { revision: data.revision, operationId: data.operationId, launch: data.launch as LaunchRecord }
  }
  function pending(session: string, canvas: string) {
    const saved = stored(key(session, canvas))
    return saved && (saved.launch.sent ? "message" : "record")
  }
  async function run(session: string, canvas: string, gate: LaunchGate, start?: LaunchInput) {
    signal.throwIfAborted()
    if (!session || designCanvasId({ canvasId: canvas }) !== canvas) throw unknown()
    const slot = key(session, canvas)
    if (busy.has(slot)) throw new Error("制作请求正在处理")
    busy.add(slot)
    const requireReady = () => {
      signal.throwIfAborted()
      if (!gate.allowed() || !ch.canWrite || !ch.design?.supports("canvas_production") || !ch.readDesign ||
        ch.interactions.current(session) || ch.interactions.reported(session)) throw new Error("当前会话无法开始制作")
    }
    try {
      const prior = stored(slot)
      if (start && prior) throw unknown()
      if (!prior && !start) return "idle" as const
      if (prior?.launch.sent) {
        // 消息已尝试投递，即使设备未知也只核对原消息，不重新发起制作。
        const state = await queueReceipt(ch, session, prior.launch.messageId, user, machine)
        signal.throwIfAborted()
        if (stored(slot)?.operationId !== prior.operationId) throw unknown()
        if (state === "completed") { localStorage.removeItem(slot); return "completed" as const }
        if (state === "failed") {
          localStorage.setItem(slot, JSON.stringify({ ...prior, tool: "canvas_production",
            launch: { ...prior.launch, messageId: crypto.randomUUID(), sent: false } }))
          throw new Error("制作消息未送达")
        }
        return "pending" as const
      }
      requireReady()
      const request = prior?.launch.request ?? start!.request
      const revision = prior?.revision ?? start!.snapshot.revision
      const launch = prior?.launch ?? { request, rootId: request.action === "create_storyboards" ? crypto.randomUUID() : request.rootId,
        messageId: crypto.randomUUID() }
      let saved: { id: string; canvasRevision: number; revision: number } | undefined
      function accept(record: unknown, id: string) {
        const receipt = io.verify(record, session, id)
        if (receipt.status === "completed") {
          const result = receipt.value
          if (!version(receipt.canvasRevision) || receipt.canvasRevision <= revision || !isRecord(result) ||
            result.root_id !== launch.rootId || !version(result.revision) || !isRecord(result.production) ||
            result.production.kind !== "storyboard" || result.production.revision !== result.revision) throw unknown()
          if (request.action === "create_storyboards" && (result.production.id !== launch.rootId ||
            !isRecord(result.production.source) || result.production.source.nodeId !== request.sourceId)) throw unknown()
          if (request.action === "prepare_video_plan" && (result.revision <= request.revision ||
            !Array.isArray(result.production.jobs) || !result.production.jobs.some(job => isRecord(job) && job.kind === "plan" &&
              job.storyboardGroupId === request.sourceId && job.status === "pending"))) throw unknown()
          saved = { id, canvasRevision: receipt.canvasRevision, revision: result.revision }
        }
        if (receipt.status === "failed" && stored(slot)?.operationId === id) localStorage.removeItem(slot)
        return receipt.status
      }
      const status = prior
        ? accept(await ch.request("_monkeyai/operations/get", { operationId: prior.operationId }, signal), prior.operationId)
        : await io.submit(session, slot, revision, manuscriptCommand(start!.snapshot, request, launch.rootId), launch, accept)
      if (status !== "completed") return status
      if (!saved) throw unknown()
      requireReady()
      const result = await ch.readDesign!("canvas_get", { sessionId: session }, signal)
      requireReady()
      const after = canvasSnapshot(result, canvas)
      const root = after.rawNodes?.get(launch.rootId)
      if (after.revision < saved.canvasRevision || (result.sessionId !== undefined && result.sessionId !== session) ||
        !isRecord(result.document) || (result.document.sessionId !== undefined && result.document.sessionId !== session) ||
        !Array.isArray(result.document.nodes) || after.rawNodes?.size !== result.document.nodes.length ||
        !root || root.type !== "text" || !isRecord(root.production) || root.production.kind !== "storyboard" ||
        !version(root.production.revision) || root.production.revision < saved.revision) throw unknown()
      const prompt = manuscriptPrompt(after, request, launch.rootId, saved.revision)
      if (!prompt) {
        // 已回读到来源的新版本时终止本次操作；结构不完整的回执不能解锁再次创建。
        if (root.production.revision === saved.revision && after.revision === saved.canvasRevision) throw unknown()
        if (stored(slot)?.operationId === saved.id) localStorage.removeItem(slot)
        throw new Error("制作来源已变化，未发送消息")
      }
      const current = stored(slot)
      if (current?.operationId !== saved.id || current.launch.sent || current.launch.messageId !== launch.messageId) throw unknown()
      localStorage.setItem(slot, JSON.stringify({ ...current, tool: "canvas_production", launch: { ...launch, sent: true } }))
      await gate.send(launch.messageId, prompt)
      signal.throwIfAborted()
      if (stored(slot)?.operationId === saved.id) localStorage.removeItem(slot)
      return "completed" as const
    } finally { busy.delete(slot) }
  }
  return { pending, run }
}
