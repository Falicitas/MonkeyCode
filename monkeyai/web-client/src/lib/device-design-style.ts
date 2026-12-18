import type { DeviceChannel } from "./device-connection"
import { readDesignReply } from "./device-design-read.ts"
import { designId } from "./device-experts.ts"
import { canvasSnapshot, designCanvasId, type CanvasBatch, type CanvasDuplicate, type CanvasSnapshot } from "./device-canvas.ts"
import { canvasHistory, type HistoryDirection } from "./canvas-history.ts"
import { containers, type CanvasCreation } from "./canvas-create.ts"
import { cropRequest, cropResult, type CropEdit } from "./canvas-crop.ts"
import { gridCount } from "./canvas-grid.ts"
import { canGenerateImage, type ImageRequest } from "./canvas-image.ts"
import { canGenerateVideo, videoSource, type VideoRequest } from "./canvas-video.ts"
import { deckReport, slideDeck, type DeckReport } from "./canvas-pptx.ts"
import { productionQuestions, type ProductionAttempt } from "./canvas-production-flow.ts"
import { manuscriptFlow, type LaunchRecord } from "./canvas-manuscript-flow.ts"
import { isRecord } from "./device-models.ts"
import { designResource, loadDesignOptions, type DesignResource, type DesignPreferences, type ResourceKind } from "./design-resources.ts"
import { styleFollowUp, type StylePrompt } from "./design-style-prompt.ts"
import { queueReceipt, sendMessage } from "./device-workspace.ts"

export const preferenceTools = { style: "design_style_decision", "design-system": "design_system_set" } as const

function fromRef(ref: unknown, kind: ResourceKind) {
  if (ref == null) return
  const item = designResource({ ref, name: isRecord(ref) ? ref.id : undefined }, kind)
  if (!item) throw new Error("设计偏好引用无效")
  return item
}

export function sameDesignResource(item?: DesignResource, other?: DesignResource) {
  if (!item || !other) return item === other
  const a = item.ref, b = other.ref
  return a.kind === b.kind && a.id === b.id && a.digest === b.digest && a.version === b.version && a.publisherId === b.publisherId
}

export function designState(value: unknown, session: string) {
  if (!isRecord(value) || !session || value.designSessionId !== session) throw new Error("设计会话不匹配")
  const revision = value.revision ?? 0
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) throw new Error("设计版本无效")
  return {
    revision,
    canvasId: designCanvasId(value),
    type: typeof value.designType === "string" ? value.designType : undefined,
    preferences: {
      style: fromRef(value.styleRef, "style"),
      "design-system": fromRef(value.designSystemRef, "design-system"),
    } satisfies DesignPreferences,
    decided: !!value.styleRef || value.styleDecision === "selected" || value.styleDecision === "skipped",
  }
}

export function sessionStyleContext(type?: string) {
  if (type === "slide_deck") return "deck"
  if (type === "prototype" || type === "image" || type === "video") return type
}

// 设备快照只含引用。目录只用于显示名称、色板和封面，不以相同 ID 的新版本替换当前选择。
export async function resolveDesignPreferences(read: NonNullable<DeviceChannel["readDesign"]>, state: ReturnType<typeof designState>, signal: AbortSignal) {
  const preferences: DesignPreferences = { ...state.preferences }
  await Promise.all((["style", "design-system"] as const).map(async kind => {
    const current = preferences[kind]
    if (!current) return
    const context = kind === "style" ? sessionStyleContext(state.type) : undefined
    const { items } = await loadDesignOptions(read, kind, signal, context)
    const match = items.find(item => sameDesignResource(item, current))
    if (match) preferences[kind] = match
  }))
  signal.throwIfAborted()
  return preferences
}

// 仅持久化本次操作的身份。重新进入、超时或回执不完整时只能查询原操作。
export function designStyleWriter(ch: DeviceChannel, user: string, machine: string, ticket: () => string, signal: AbortSignal) {
  const key = (session: string, kind: ResourceKind) =>
    (kind === "style" ? "monkeyai.web.design-style:" : "monkeyai.web.design-system:") + JSON.stringify([user, machine, session])
  function operation(record: unknown, session: string, operationId: string, tool: string) {
    signal.throwIfAborted()
    const server = ch.historyFiles?.serverId
    if (!isRecord(record) || record.version !== 1 || record.operationId !== operationId ||
      record.method !== "_monkeyai/capabilities/invoke" || !isRecord(record.target) ||
      record.target.userId !== user || record.target.machineId !== machine || (server && record.target.serverId !== server) ||
      (record.sessionId !== undefined && record.sessionId !== session)) throw new Error("设计操作回执不匹配")
    if (record.state === "accepted" || record.state === "running" || record.state === "outcome_unknown") return { status: "pending" as const }
    if (record.state === "completed") {
      const result = record.result
      if (!isRecord(result) || result.tool !== tool || result.sessionId !== session || result.server !== designId ||
        !isRecord(result.value) || !Object.hasOwn(result.value, "value")) throw new Error("设计操作未确认")
      return { status: "completed" as const, value: result.value.value,
        canvasRevision: result.value.canvas === true ? result.value.revision : undefined }
    }
    if (record.state !== "failed" || !isRecord(record.error) || typeof record.error.code !== "number") throw new Error("设计操作状态无效")
    return { status: "failed" as const }
  }
  function verify(record: unknown, session: string, operationId: string, kind: ResourceKind, expected?: { revision: number; item?: DesignResource }) {
    const receipt = operation(record, session, operationId, preferenceTools[kind])
    if (receipt.status === "pending") return receipt.status
    if (receipt.status === "completed") {
      const value = receipt.value
      if (!isRecord(value)) throw new Error("设计偏好未确认")
      const state = designState(value, session)
      if (kind === "style" && value.styleDecision !== (state.preferences.style ? "selected" : "skipped"))
        throw new Error("风格选择未确认")
      if (kind === "design-system" && !Object.hasOwn(value, "designSystemRef")) throw new Error("设计系统未确认")
      if (expected && (state.revision <= expected.revision || !sameDesignResource(state.preferences[kind], expected.item)))
        throw new Error("设计偏好未确认")
    }
    if (localStorage.getItem(key(session, kind)) === operationId) localStorage.removeItem(key(session, kind))
    return receipt.status
  }

  async function check(session: string, kind: ResourceKind = "style") {
    const operationId = localStorage.getItem(key(session, kind))
    if (!operationId) return "idle"
    const result = await ch.request("_monkeyai/operations/get", { operationId }, signal)
    return verify(result, session, operationId, kind)
  }
  async function set(session: string, revision: number, kind: ResourceKind, item?: DesignResource, prepared?: (id: string) => void) {
    signal.throwIfAborted()
    const tool = preferenceTools[kind]
    if (!session || !ch.canWrite || !ch.design?.supports(tool) || !Number.isSafeInteger(revision) || revision < 0)
      throw new Error("当前无法更改设计风格")
    if (localStorage.getItem(key(session, kind))) {
      if (prepared) throw new Error("另有风格选择待核对")
      return check(session, kind)
    }
    const chosen = designResource(item, kind)
    if (item && !chosen) throw new Error("设计偏好引用无效")
    const change = kind === "design-system"
      ? (chosen ? { designSystemRef: chosen.ref } : {})
      : (chosen ? { decision: "selected", styleRef: chosen.ref } : { decision: "skipped" })
    return submit(session, tool, change, key(session, kind), (record, id) =>
      verify(record, session, id, kind, { revision, item: chosen }), revision, prepared)
  }

  const promptSlot = (session: string, prompt: StylePrompt) =>
    "monkeyai.web.style-prompt:" + JSON.stringify([user, machine, session, prompt.key])
  const pendingPrompt = (session: string, prompt: StylePrompt) => !!localStorage.getItem(promptSlot(session, prompt))
  const answering = new Set<string>()
  // 正式提问和旧版正文都要先确认偏好写入，再完成原问题或单独续发一条消息。
  async function answerStyle(session: string, prompt: StylePrompt, start?: {
    revision: number; deck: boolean; item?: DesignResource & { description?: string }
  }) {
    const slot = promptSlot(session, prompt)
    const current = () => {
      signal.throwIfAborted()
      if (!ch.canWrite || !ch.design?.supports("design_style_decision") || (prompt.kind === "question") !== !!prompt.ask ||
        ch.interactions.current(session) !== prompt.ask ||
        (!prompt.ask && ch.interactions.reported(session))) throw new Error("风格请求已变化")
    }
    current()
    if (answering.has(slot)) throw new Error("正在确认风格")
    answering.add(slot)
    try {
      const saved = localStorage.getItem(slot)
      if (start && saved) throw new Error("风格选择待核对")
      if (!saved && !start) return "idle"
      if (start && (prompt.kind === "wait" || prompt.kind === "selection")) {
        // 等待工具无需第二段投递，沿用已有偏好操作的核对，不留额外的恢复记录。
        if (localStorage.getItem(key(session, "style"))) return "pending"
        return await set(session, start.revision, "style", start.item)
      }
      let status: "completed" | "pending" | "failed" | "idle"
      let answerId: string, deck: boolean, revision: number, sent = false
      let item: (DesignResource<"style"> & { description: string }) | undefined
      if (start) {
        deck = start.deck
        revision = start.revision
        answerId = crypto.randomUUID()
        const style = designResource(start.item, "style")
        if (start.item && !style) throw new Error("风格引用无效")
        item = style && { ...style, description: start.item?.description ?? "" }
        status = await set(session, revision, "style", item, operationId => {
          localStorage.setItem(slot, JSON.stringify({ operationId, revision, answerId, deck, item }))
        })
      } else {
        const data: unknown = JSON.parse(saved!)
        if (!isRecord(data) || typeof data.operationId !== "string" || typeof data.answerId !== "string" ||
          typeof data.revision !== "number" || !Number.isSafeInteger(data.revision) || data.revision < 0 ||
          typeof data.deck !== "boolean") throw new Error("风格记录无效")
        answerId = data.answerId
        deck = data.deck
        revision = data.revision
        sent = data.sent === true
        if (data.item !== undefined) {
          const style = designResource(data.item, "style")
          if (!style || !isRecord(data.item) || typeof data.item.description !== "string") throw new Error("风格引用无效")
          item = { ...style, description: data.item.description }
        }
        const result = await ch.request("_monkeyai/operations/get", { operationId: data.operationId }, signal)
        status = verify(result, session, data.operationId, "style", { revision, item })
      }
      if (status === "pending" || status === "idle") return status
      if (status === "failed") { localStorage.removeItem(slot); return status }
      const follow = styleFollowUp(prompt, deck, item)
      if (follow) {
        current()
        if (follow.kind === "answer") await prompt.ask!.answer(follow.response, answerId)
        else if (sent) {
          const state = await queueReceipt(ch, session, answerId, user, machine)
          if (state === "failed") {
            const record = JSON.parse(localStorage.getItem(slot) ?? "null")
            if (record?.answerId !== answerId) throw new Error("风格请求已变化")
            localStorage.setItem(slot, JSON.stringify({ ...record, sent: false, answerId: crypto.randomUUID() }))
            throw new Error("续发消息失败")
          }
          if (state !== "completed") return "pending"
        } else {
          // 发送前留存编号。断线后只查询该编号，不能用新的队列消息代替。
          const data = JSON.parse(localStorage.getItem(slot) ?? "null")
          if (data?.answerId !== answerId) throw new Error("风格请求已变化")
          localStorage.setItem(slot, JSON.stringify({ ...data, sent: true }))
          await sendMessage(ch, session, follow.text, [], [], answerId)
        }
      }
      signal.throwIfAborted()
      localStorage.removeItem(slot)
      return "completed"
    } finally { answering.delete(slot) }
  }

  async function sources(session: string, nodeIds: string[]) {
    const tool = "canvas_selected_sources"
    const slot = "monkeyai.web.canvas-sources:" + JSON.stringify([user, machine, session, nodeIds])
    const pending = localStorage.getItem(slot)
    let value: unknown
    function accept(record: unknown, id: string) {
      const receipt = operation(record, session, id, tool)
      if (receipt.status !== "pending" && localStorage.getItem(slot) === id) localStorage.removeItem(slot)
      if (receipt.status === "completed") value = receipt.value
      return receipt.status
    }
    const status = pending ? accept(await ch.request("_monkeyai/operations/get", { operationId: pending }, signal), pending)
      : await submit(session, tool, { nodeIds }, slot, accept)
    if (status !== "completed") throw new Error("画布图片来源未确认，消息未发送。")
    return value
  }

  const canvasSlot = (session: string, canvas: string) => "monkeyai.web.canvas-apply:" + JSON.stringify([user, machine, session, canvas])
  const histories = new Map<string, ReturnType<typeof canvasHistory>>()
  const additions = new Map<string, { base: number; revision: number; ids: string[] }>()
  const cropStarts = new Map<string, Set<string>>()
  function syncAdditions(session: string, canvas: string, snapshot: CanvasSnapshot) {
    const slot = canvasSlot(session, canvas)
    const pending = additions.get(slot)
    if (!pending || snapshot.revision < pending.revision) return
    additions.delete(slot)
    if (pending.revision !== snapshot.revision) return
    const history = histories.get(slot) ?? canvasHistory()
    history.added(pending.base, snapshot, pending.ids)
    histories.set(slot, history)
  }
  function replay(session: string, canvas: string, snapshot: CanvasSnapshot, direction: HistoryDirection) {
    return histories.get(canvasSlot(session, canvas))?.peek(snapshot, direction)
  }
  async function canvasEdit(session: string, canvas: string, edit?: { revision: number; operation: CanvasBatch } | { revision: number; create: CanvasCreation } | CanvasDuplicate | CropEdit,
    before?: CanvasSnapshot, direction?: HistoryDirection) {
    signal.throwIfAborted()
    const slot = canvasSlot(session, canvas)
    const saved = localStorage.getItem(slot)
    const pending: unknown = saved && JSON.parse(saved)
    if (!pending && !edit) return { status: "idle" as const }
    if (pending && edit) throw new Error("上次画布操作未确认")
    const expected = edit?.revision ?? (isRecord(pending) && typeof pending.revision === "number" ? pending.revision : -1)
    if (!Number.isSafeInteger(expected) || expected < 0 || !designCanvasId({ canvasId: canvas }))
      throw new Error("画布版本无效")
    const create = edit && "create" in edit ? edit.create : undefined
    const cutout = edit && "nodeId" in edit ? edit : undefined
    const tool = cutout ? "canvas_media" : create ? containers[create.kind].tool : edit && "duplicate" in edit ? "canvas_duplicate"
      : isRecord(pending) && pending.tool !== undefined ? pending.tool : "canvas_apply"
    if (tool !== "canvas_apply" && tool !== "canvas_duplicate" && tool !== "canvas_media" && !Object.values(containers).some(item => item.tool === tool)) throw new Error("画布操作类型无效")
    const command = String(tool)
    const source = cutout?.nodeId ?? (isRecord(pending) ? pending.cropSource : undefined)
    const count = cutout && "grid" in cutout ? gridCount(cutout.grid) : isRecord(pending) ? pending.cropCount ?? 1 : 1
    let outputs: string[] = []
    if (command === "canvas_media" && (typeof source !== "string" || !source)) throw new Error("裁剪来源无效")
    const originals = edit && "duplicate" in edit ? edit.duplicate : isRecord(pending) ? pending.nodeIds : undefined
    if (command === "canvas_duplicate" && (!Array.isArray(originals) || !originals.length || originals.length > 128 ||
      originals.some(id => typeof id !== "string" || !id) || new Set(originals).size !== originals.length)) throw new Error("画布选区无效")
    let revision: number | undefined
    let created: { createdId?: string; copiedIds?: string[]; cropSource?: string } = {}
    function accept(record: unknown, id: string) {
      const receipt = operation(record, session, id, command)
      if (receipt.status === "completed") {
        const version = receipt.canvasRevision
        if (typeof version !== "number" || !Number.isSafeInteger(version) || version <= expected)
          throw new Error("画布版本未确认")
        revision = version
        if (command !== "canvas_apply") {
          const ids = isRecord(receipt.value) && receipt.value.nodeIds
          if (!Array.isArray(ids) || !ids.length || ids.length > 1024 || new Set(ids).size !== ids.length ||
            ids.some(nodeId => typeof nodeId !== "string" || !nodeId || before?.rawNodes?.has(nodeId) || before?.items.some(item => item.id === nodeId)))
            throw new Error("新容器未确认")
          if (command === "canvas_media") {
            if (typeof count !== "number" || ![1, 4, 6, 8, 9, 12, 16].includes(count) || ids.length !== count ||
              ids.some(nodeId => nodeId === source || cropStarts.get(id)?.has(nodeId))) throw new Error("图片结果数量或来源不符")
            outputs = ids
            created = { createdId: ids.at(-1) }
            return receipt.status
          }
          if (command === "canvas_duplicate") {
            if (!Array.isArray(originals) || ids.length < originals.length || ids.some(id => originals.includes(id))) throw new Error("副本未确认")
            created = { copiedIds: ids }
          } else {
            if (ids.length !== 1) throw new Error("新容器未确认")
            created = { createdId: ids[0] }
          }
          if (before) additions.set(slot, { base: expected, revision: version, ids })
        }
      }
      if (receipt.status !== "pending") {
        cropStarts.delete(id)
        histories.get(slot)?.finish(id, revision)
        const stored = localStorage.getItem(slot)
        if (stored && JSON.parse(stored)?.operationId === id) localStorage.removeItem(slot)
      }
      return receipt.status
    }
    // 裁剪生成独立图片。先核对回读的类型、归属和源文件，防止把原件记作可撤销的新增节点。
    const confirmCrop = async (id: string) => {
      if (!ch.readDesign || !created.createdId || typeof source !== "string" || revision === undefined) throw new Error("裁剪结果未确认")
      const result = await ch.readDesign("canvas_get", { sessionId: session }, signal)
      signal.throwIfAborted()
      const after = canvasSnapshot(result, canvas)
      if ((result.sessionId !== undefined && result.sessionId !== session) || after.revision < revision || !outputs.length ||
        outputs.some(resultId => !cropResult(after, source, resultId)) ||
        JSON.parse(localStorage.getItem(slot) || "null")?.operationId !== id) throw new Error("裁剪结果未确认")
      if (cropStarts.has(id) && after.revision === revision) {
        additions.set(slot, { base: expected, revision, ids: outputs })
        syncAdditions(session, canvas, after)
      }
      created.cropSource = source
      cropStarts.delete(id)
      localStorage.removeItem(slot)
    }
    if (!edit) {
      if (!isRecord(pending) || typeof pending.operationId !== "string" || !pending.operationId) throw new Error("画布操作编号无效")
      const record = await ch.request("_monkeyai/operations/get", { operationId: pending.operationId }, signal)
      const status = accept(record, pending.operationId)
      if (command === "canvas_media" && status === "completed") await confirmCrop(pending.operationId)
      return { status, revision, ...created }
    }
    if (before && before.revision !== edit.revision) throw new Error("画布版本已变化")
    if ("nodeId" in edit) {
      const request = before && cropRequest(before, edit)
      if (!request || !before?.rawNodes || !ch.readDesign) throw new Error("图片不可裁剪")
      const existing = new Set(before.rawNodes.keys())
      let operationId = ""
      const status = await submit(session, command, request, slot, accept, expected, id => {
        operationId = id
        cropStarts.set(id, existing)
      }, { cropSource: request.nodeId, cropCount: request.action === "grid_slice" ? gridCount(request) : 1 })
      if (status === "completed") await confirmCrop(operationId)
      return { status, revision, ...created }
    }
    if ("create" in edit || "duplicate" in edit) {
      const args = "duplicate" in edit ? { nodeIds: edit.duplicate } : edit.create.args
      const status = await submit(session, command, args, slot, accept, edit.revision)
      return { status, revision, ...created }
    }
    const history = histories.get(slot) ?? canvasHistory()
    histories.set(slot, history)
    const prepared = before ? history.prepare(before, edit.operation, direction) : undefined
    const status = await submit(session, command, { operation: edit.operation }, slot, accept, edit.revision, prepared)
    return { status, revision }
  }

  // 媒体生成按容器隔离。只存受理编号与版本，不落盘描述或凭据，不占用其他容器的编辑槽。
  const mediaSlot = (session: string, canvas: string, node: string) =>
    "monkeyai.web.canvas-generation:" + JSON.stringify([user, machine, session, canvas, node])
  function hasGeneration(session: string, canvas: string, node: string) {
    return !!localStorage.getItem(mediaSlot(session, canvas, node))
  }
  async function generation(session: string, canvas: string, nodeId: string, start?: { request: ImageRequest | VideoRequest; snapshot: CanvasSnapshot }) {
    signal.throwIfAborted()
    const tool = "canvas_generate_media"
    const slot = mediaSlot(session, canvas, nodeId)
    const saved = localStorage.getItem(slot)
    if (saved && start) throw new Error("已有生成操作待核对")
    if (!start && !saved) return { status: "idle" as const }
    const prior: unknown = saved && JSON.parse(saved)
    const expected = start?.snapshot.revision ?? (isRecord(prior) && typeof prior.revision === "number" ? prior.revision : -1)
    if (!session || !nodeId || !designCanvasId({ canvasId: canvas }) || !Number.isSafeInteger(expected) || expected < 0)
      throw new Error("生成目标无效")
    let output: { revision: number; ids: string[] } | undefined
    let unknown = false
    function accept(record: unknown, id: string) {
      const receipt = operation(record, session, id, tool)
      unknown = isRecord(record) && record.state === "outcome_unknown"
      if (receipt.status === "completed") {
        const ids = isRecord(receipt.value) && receipt.value.nodeIds
        const revision = receipt.canvasRevision
        if (!Array.isArray(ids) || ids.length !== 1 || typeof ids[0] !== "string" || !ids[0] ||
          (start && ids[0] !== nodeId && start.snapshot.rawNodes?.has(ids[0])) ||
          typeof revision !== "number" || !Number.isSafeInteger(revision) || revision <= expected) throw new Error("生成结果未确认")
        output = { revision, ids }
      }
      if (receipt.status !== "pending") {
        const stored = localStorage.getItem(slot)
        if (stored && JSON.parse(stored)?.operationId === id) localStorage.removeItem(slot)
      }
      return receipt.status
    }
    if (start) {
      const node = start.snapshot.items.find(item => item.id === nodeId)
      const request = start.request
      if (!node || request.nodeId !== nodeId || (request.kind === "image" ? !canGenerateImage(start.snapshot, node) : !canGenerateVideo(start.snapshot, node)))
        throw new Error("媒体容器不可用")
      if (request.kind === "video" && (!request.model || !request.mode || request.references.some(ref =>
        !ref.source_path.startsWith(".monkeyai/design/" + canvas + "/") ||
        !start.snapshot.items.some(item => videoSource(item, ref.role, nodeId) === ref.source_path))))
        throw new Error("视频参考素材已变化")
      const status = await submit(session, tool, start.request, slot, accept, expected)
      return { status, output, unknown }
    }
    if (!isRecord(prior) || typeof prior.operationId !== "string" || !prior.operationId || prior.tool !== tool)
      throw new Error("生成操作编号无效")
    const record = await ch.request("_monkeyai/operations/get", { operationId: prior.operationId }, signal)
    const status = accept(record, prior.operationId)
    return { status, output, unknown }
  }

  async function exportDeck(session: string, canvas: string, start?: CanvasSnapshot) {
    signal.throwIfAborted()
    const tool = "canvas_export_pptx"
    const slot = "monkeyai.web.canvas-pptx:" + JSON.stringify([user, machine, session, canvas])
    const saved = localStorage.getItem(slot)
    if (saved && start) throw new Error("已有导出待核对")
    if (!saved && !start) return { status: "idle" as const }
    const prior: unknown = saved && JSON.parse(saved)
    const deck = start && slideDeck(start)
    const revision = deck?.revision ?? (isRecord(prior) ? prior.revision : undefined)
    const count = deck?.count ?? (isRecord(prior) ? prior.slideCount : undefined)
    if (!session || !designCanvasId({ canvasId: canvas }) || (deck && !deck.ready) ||
      typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0 ||
      typeof count !== "number" || !Number.isSafeInteger(count) || count < 1) throw new Error("演示文稿未就绪")
    let report: DeckReport | undefined
    let unknown = false
    function accept(record: unknown, id: string) {
      const receipt = operation(record, session, id, tool)
      unknown = isRecord(record) && record.state === "outcome_unknown"
      if (receipt.status === "completed") report = deckReport(receipt.value, Number(count))
      if (receipt.status !== "pending") {
        const stored = localStorage.getItem(slot)
        if (stored && JSON.parse(stored)?.operationId === id) localStorage.removeItem(slot)
      }
      return receipt.status
    }
    if (start) {
      const status = await submit(session, tool, { reuseExisting: false, language: "zh-CN" }, slot, accept, revision, undefined, { slideCount: count })
      return { status, revision, report, unknown }
    }
    if (!isRecord(prior) || prior.tool !== tool || typeof prior.operationId !== "string" || !prior.operationId)
      throw new Error("导出操作编号无效")
    const record = await ch.request("_monkeyai/operations/get", { operationId: prior.operationId }, signal)
    const status = accept(record, prior.operationId)
    return { status, revision, report, unknown }
  }

  async function submit(session: string, tool: string, change: Record<string, unknown>, slot: string,
    accept: (record: unknown, id: string) => "completed" | "failed" | "pending", revision?: number, prepared?: (id: string) => void,
    recovery?: { slideCount?: number; production?: ProductionAttempt; launch?: LaunchRecord; cropSource?: string; cropCount?: number }) {
    signal.throwIfAborted()
    if (!session || !ch.canWrite || !ch.design?.supports(tool)) throw new Error("设计操作不可用")
    const operationId = crypto.randomUUID()
    const canvas = tool === "canvas_apply" || tool === "canvas_duplicate" || tool === "canvas_generate_media" || tool === "canvas_export_pptx" || tool === "canvas_production" || tool === "canvas_media" || tool.startsWith("canvas_create_")
    const body = JSON.stringify({ jsonrpc: "2.0", id: operationId, method: "tools/call", params: {
      name: tool,
      arguments: { sessionId: session, ...change },
      _meta: { monkeyaiOperation: { operationId, ...(canvas ? { expectedRevision: revision } : { expectedStateRevision: revision }) } },
    } })
    if (new TextEncoder().encode(body).length > ch.design.maxBytes) throw new Error("设计操作超过设备限制")
    localStorage.setItem(slot, canvas ? JSON.stringify({ operationId, revision, tool, ...recovery,
      ...(tool === "canvas_duplicate" && { nodeIds: change.nodeIds }),
    }) : operationId)
    try { prepared?.(operationId) } catch (error) {
      if (localStorage.getItem(slot) === operationId) localStorage.removeItem(slot)
      throw error
    }
    const controller = new AbortController()
    const abort = () => controller.abort()
    const timer = setTimeout(abort, 25000)
    signal.addEventListener("abort", abort)
    try {
      const response = await fetch("/api/v1/endpoints/" + machine + "/proxy/cap/" + designId + "/mcp", {
        method: "POST", signal: controller.signal, credentials: "omit", redirect: "error", cache: "no-store",
        headers: { Authorization: "Bearer " + ticket(), "Content-Type": "application/json" }, body,
      })
      if (!response.ok) throw new Error("设计操作未确认")
      const result = await readDesignReply(response, operationId, 64 * 1024)
      if (!isRecord(result.structuredContent)) throw new Error("缺少设计操作回执")
      let record = result.structuredContent.operation
      let status = accept(record, operationId)
      // 已受理并不等于保存成功。只读取原操作，未确认时保留编号供手动核对。
      for (const delay of [150, 350, 750, 1500, 3000]) {
        if (status !== "pending" || !isRecord(record) || record.state === "outcome_unknown") break
        await new Promise(resolve => setTimeout(resolve, delay))
        controller.signal.throwIfAborted()
        record = await ch.request("_monkeyai/operations/get", { operationId }, controller.signal)
        status = accept(record, operationId)
      }
      return status
    } finally {
      clearTimeout(timer)
      signal.removeEventListener("abort", abort)
    }
  }
  const production = productionQuestions(ch, user, machine, signal, {
    verify: (record, session, id) => operation(record, session, id, "canvas_production"),
    start: (session, slot, revision, command, attempt, accept) =>
      submit(session, "canvas_production", command, slot, accept, revision, undefined, { production: attempt }),
  })
  const manuscript = manuscriptFlow(ch, user, machine, signal, {
    verify: (record, session, id) => operation(record, session, id, "canvas_production"),
    submit: (session, slot, revision, command, launch, accept) =>
      submit(session, "canvas_production", command, slot, accept, revision, undefined, { launch }),
  })
  return { check, set, sources, canvasEdit, replay, syncAdditions, generation, hasGeneration, exportDeck, production, manuscript, answerStyle, pendingPrompt,
    decide: (session: string, revision: number, style?: DesignResource<"style">) => set(session, revision, "style", style) }
}
