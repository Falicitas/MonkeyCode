import { sha256 } from "@noble/hashes/sha2.js"
import { bytesToHex } from "@noble/hashes/utils.js"
import type { DeviceChannel } from "./device-connection"
import type { PendingQuestion, QuestionAnswer } from "./device-interactions"
import { isRecord } from "./device-models.ts"
import { bindProduction, changedConfirmation, productionCommand, productionDocument, verifiedProduction, type ProductionBinding } from "./canvas-production.ts"

type Status = "completed" | "failed" | "pending"
type Receipt = { status: Status; value?: unknown; canvasRevision?: unknown }
type IO = {
  verify(record: unknown, session: string, id: string): Receipt
  start(session: string, slot: string, revision: number, command: ReturnType<typeof productionCommand>,
    attempt: ProductionAttempt, accept: (record: unknown, id: string) => Status): Promise<Status>
}
export type ProductionAttempt = {
  canvas: string; rootId: string; confirmationId: string; revision: number; answerId: string; digest: string
}
const digest = (value: unknown) => bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(value))))
const unverified = () => new Error("制作回答尚未核实")
// 仅在本页内跨连接恢复。持久存储只含请求身份与校验摘要，不保存用户原文。
const outstanding = new Map<string, { answerId: string; answers: QuestionAnswer[] }>()
const busy = new Set<string>()

export function productionQuestions(channel: DeviceChannel, user: string, machine: string, signal: AbortSignal, io: IO) {
  const bindings = new WeakMap<PendingQuestion, string>()
  return function production(session: string, canvas: string, ask: PendingQuestion) {
    const slot = "monkeyai.web.production:" + JSON.stringify([user, machine, session, ask.deliveryKey])
    const requireCurrent = () => {
      signal.throwIfAborted()
      if (!session || !ask.deliveryKey || ask.connectorAccess || !ask.questions?.length ||
        channel.interactions.current(session) !== ask) throw changedConfirmation()
    }
    const read = async (abort: AbortSignal) => {
      requireCurrent()
      if (!channel.readDesign) throw new Error("画布不可用")
      const result = await channel.readDesign("canvas_get", { sessionId: session }, abort)
      abort.throwIfAborted()
      requireCurrent()
      return productionDocument(result, canvas, session)
    }
    const pending = () => {
      const saved = localStorage.getItem(slot)
      if (!saved) return
      const data: unknown = JSON.parse(saved)
      if (!isRecord(data) || data.tool !== "canvas_production" || typeof data.operationId !== "string" || !data.operationId ||
        typeof data.revision !== "number" || !Number.isSafeInteger(data.revision) || data.revision < 0 || !isRecord(data.production)) throw unverified()
      const p = data.production
      if (p.canvas !== canvas || typeof p.rootId !== "string" || typeof p.confirmationId !== "string" ||
        typeof p.revision !== "number" || !Number.isSafeInteger(p.revision) || p.revision < 0 ||
        typeof p.answerId !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(p.answerId) ||
        typeof p.digest !== "string" || !/^[a-f0-9]{64}$/.test(p.digest)) throw unverified()
      return { operationId: data.operationId, revision: data.revision, attempt: p as ProductionAttempt }
    }
    const savedAnswers = () => {
      const cached = outstanding.get(slot)
      if (cached && cached.answerId === pending()?.attempt.answerId) return structuredClone(cached.answers)
    }
    async function prepare(abort: AbortSignal) {
      requireCurrent()
      if (pending()) return { recovering: true, answers: savedAnswers() }
      const doc = await read(abort)
      const binding = bindProduction(doc.nodes, ask.questions!)
      const identity = digest([canvas, binding])
      if (bindings.has(ask) && bindings.get(ask) !== identity) throw changedConfirmation()
      bindings.set(ask, identity)
      if (binding && !channel.design?.supports("canvas_production")) throw new Error("设备不支持制作确认")
      return { recovering: false, binding }
    }
    async function reply(binding: ProductionBinding | undefined, response: Parameters<PendingQuestion["answer"]>[0], language: string) {
      requireCurrent()
      if (busy.has(slot)) throw new Error("回答正在提交")
      busy.add(slot)
      try {
        const saved = pending()
        if ("cancelled" in response) {
          if (saved) throw unverified()
          return await ask.answer(response)
        }
        const answers = structuredClone(response.answers)
        let attempt: ProductionAttempt, revision: number, operationId: string
        let confirmedRevision: number | undefined
        function accept(record: unknown, id: string) {
          const receipt = io.verify(record, session, id)
          if (receipt.status === "completed") {
            const result = receipt.value
            if (typeof receipt.canvasRevision !== "number" || !Number.isSafeInteger(receipt.canvasRevision) || receipt.canvasRevision <= revision ||
              !isRecord(result) || !verifiedProduction(result.root, attempt.rootId, attempt.confirmationId, attempt.revision)) throw unverified()
            confirmedRevision = receipt.canvasRevision
          }
          if (receipt.status === "failed" && pending()?.operationId === id) {
            localStorage.removeItem(slot)
            outstanding.delete(slot)
          }
          return receipt.status
        }
        let status: Status
        if (saved) {
          ;({ attempt, revision, operationId } = saved)
          if (attempt.digest !== digest([attempt.answerId, answers])) throw new Error("与已提交的回答不一致")
          const record = await channel.request("_monkeyai/operations/get", { operationId }, signal)
          status = accept(record, operationId)
        } else {
          const doc = await read(signal)
          const latest = bindProduction(doc.nodes, ask.questions!)
          if (pending() || bindings.get(ask) !== digest([canvas, latest]) || digest([binding]) !== digest([latest])) throw changedConfirmation()
          if (!latest) return await ask.answer({ answers })
          const command = productionCommand(latest, answers, language)
          const answerId = crypto.randomUUID()
          attempt = { canvas, rootId: latest.rootId, confirmationId: latest.confirmationId, revision: latest.revision,
            answerId, digest: digest([answerId, answers]) }
          revision = doc.revision
          if (outstanding.size >= 32) outstanding.delete(outstanding.keys().next().value!)
          outstanding.set(slot, { answerId, answers })
          status = await io.start(session, slot, revision, command, attempt, accept)
          operationId = pending()?.operationId ?? ""
        }
        if (status === "failed") throw new Error("制作回答未保存")
        if (status !== "completed" || confirmedRevision === undefined) throw unverified()
        // 先核对实际制作记录，再释放问答。第二段未确认时只允许原回答、原编号继续。
        const after = await read(signal)
        if (after.revision < confirmedRevision || !verifiedProduction(after.nodes.get(attempt.rootId), attempt.rootId,
          attempt.confirmationId, attempt.revision) || pending()?.operationId !== operationId) throw unverified()
        await ask.answer({ answers }, attempt.answerId)
        signal.throwIfAborted()
        if (pending()?.operationId === operationId) localStorage.removeItem(slot)
      } finally {
        busy.delete(slot)
        if (!localStorage.getItem(slot)) outstanding.delete(slot)
      }
    }
    return { prepare, reply, locked: () => !!pending(), answers: savedAnswers }
  }
}
