import test from "node:test"
import assert from "node:assert/strict"
import { appendTranscriptChunk, mergeLatest, readHistory } from "../src/lib/device-workspace.ts"
import { designState, designStyleWriter, resolveDesignPreferences, sameDesignResource } from "../src/lib/device-design-style.ts"
import { canvasSnapshot, deleteCanvasItems, duplicateCanvasItems, resizeCanvasItem } from "../src/lib/device-canvas.ts"
import { loadDesignOptions } from "../src/lib/design-resources.ts"
import { showStylePrompt, styleFollowUp, stylePrompt } from "../src/lib/design-style-prompt.ts"
import { createGroup, membershipSelection } from "../src/lib/canvas-groups.ts"
import { transformImage } from "../src/lib/canvas-transform.ts"

const userMessage = { id: "u", role: "user", parts: [] }
const question = { header: "视觉方向", question: "请选择设计风格", options: [{ label: "极简" }] }
const request = (patch = {}) => ({ kind: "question", key: "rpc", deliveryKey: "request", questions: [question], ...patch })
const prompt = (input = {}) => stylePrompt({ running: true, submitting: false, selected: [], messages: [userMessage], ...input })

test("风格单选走原问题，混合问题、多选、连接器和审批保持原卡", () => {
  for (const title of ["选个视觉风格", "请选择设计风格", "Please choose a visual style", "Design style"]) {
    const card = request({ questions: [{ ...question, question: title }] })
    assert.equal(prompt({ card, submitting: true, awaiting: "question" }).ask, card)
  }
  for (const card of [request({ questions: [{ ...question, multiSelect: true }] }), request({ questions: [question, question] }),
    request({ questions: [{ ...question, header: "剧本采用" }] }),
    request({ questions: [{ ...question, question: "请选择文案风格" }] }), request({ connectorAccess: {} }), { kind: "permission" }])
    assert.equal(prompt({ card, tools: [{ id: "t", kind: "wait" }] }), undefined)
})

test("旧正文只识别当前轮助手明确的选择请求，不从引用、思考、历史或排队中推断", () => {
  const ask = (text, type = "text") => [userMessage, { role: "assistant", parts: [{ type, text }] }]
  for (const text of ["请先挑一种视觉风格", "Please select a design style"]) {
    const messages = ask(text)
    assert.equal(prompt({ messages, running: false }).kind, "text")
    assert.equal(prompt({ messages, submitting: true }), undefined)
    assert.equal(prompt({ messages: [...messages, { ...userMessage, id: "next" }] }), undefined)
    assert.equal(prompt({ messages: ask(text, "thought") }), undefined)
  }
  for (const text of ["视觉风格很好", "请选择文案风格", "请选择文件"]) assert.equal(prompt({ messages: ask(text) }), undefined)
})

test("空白页面读取绑定已发送的选区，普通选区读取、错页、非空页面和已跳过风格不触发", async () => {
  const selection = { name: "mcp__monkeyai-canvas__canvas_get_selection", status: "in_progress" }
  const history = await readHistory({ history: async () => ({ session: { id: "s" }, messages: [
    { ...userMessage, parts: [{ type: "canvas_node", id: "page", title: "封面" }] }], toolCalls: { select: selection } }) }, "s")
  assert.equal(history.pendingStyleChoice, false)
  assert.equal(prompt({ tools: history.styleTools }), undefined)
  const candidate = prompt({ messages: history.messages, tools: history.styleTools, selected: ["new"] })
  assert.equal(candidate.kind, "selection")
  const page = { type: "html", id: "page", empty: true }
  assert.ok(showStylePrompt(candidate, { decided: false }, [page]))
  for (const patch of [{ type: "image" }, { id: "new" }, { empty: false }])
    assert.equal(showStylePrompt(candidate, { decided: false }, [{ ...page, ...patch }]), false)
  assert.equal(showStylePrompt(candidate, { decided: true }, [page]), false)
  assert.equal(showStylePrompt(candidate, { decided: false, type: "video" }, [page]), false)
  assert.equal(styleFollowUp(candidate, false), undefined)
  let view = mergeLatest({ messages: [], older: null }, history)
  const update = (id, name, status) => {
    view = appendTranscriptChunk(view, { type: "tool_call", id: "a", part: { type: "tool_call", id, name, status } })
  }
  update("create", "canvas_create_html", "pending")
  update("wait", "design_await_style_choice", "pending")
  update("select", "", "completed")
  assert.equal(prompt({ tools: view.styleTools }).kind, "wait")
  update("wait", "", "completed")
  assert.equal(prompt({ tools: view.styleTools }).kind, "create")
  assert.equal(mergeLatest(view, { messages: [], older: null }).styleTools, undefined)
})

test("普通风格问题限网页和演示文稿，已有作品时不替代原问题", () => {
  const candidate = prompt({ card: request() })
  for (const type of ["prototype", "slide_deck"]) {
    assert.ok(showStylePrompt(candidate, { type, decided: false }, [{ type: "html", empty: true }]))
    assert.equal(showStylePrompt(candidate, { type, decided: false }, [{ type: "html", empty: false }]), false)
    assert.equal(showStylePrompt(candidate, { type, decided: true }, []), false)
  }
  assert.equal(showStylePrompt(candidate, { type: "image", decided: false }, []), false)
})

test("风格等待可先于消息出现，增量结束只清除对应工具，重连以新历史为准", async () => {
  const tool = { name: "mcp__canvas__design_await_style_choice", status: "pending" }
  const page = await readHistory({ history: async () => ({ session: { id: "s", status: "running" }, messages: [], toolCalls: { call: tool } }) }, "s")
  assert.equal(page.pendingStyleChoice, true)
  let history = mergeLatest({ messages: [], older: null }, page)
  assert.equal(history.styleGateId, "call")
  const update = (id, status, name = "") => {
    history = appendTranscriptChunk(history, { type: "tool_call", id: "msg", part: { type: "tool_call", id, name, status } })
  }
  update("call", "in_progress")
  update("other", "completed")
  assert.equal(history.styleGateId, "call")
  update("call", "completed")
  assert.equal(history.styleGateId, undefined)
  update("next", "in_progress", tool.name)
  assert.equal(history.styleGateId, "next")
  assert.equal(mergeLatest(history, { messages: [], older: null }).styleGateId, undefined)
})

test("只加载对应的演示文稿风格，不把其他会话的决定用于当前会话", async () => {
  const state = { designSessionId: "s", designType: "slide_deck", revision: 9 }
  assert.throws(() => designState(state, "other"))
  assert.throws(() => designState({ ...state, revision: -1 }, "s"))
  assert.equal(designState(state, "s").decided, false)
  assert.equal(designState({ ...state, styleDecision: "skipped" }, "s").decided, true)
  const calls = []
  await loadDesignOptions(async (...args) => { calls.push(args.slice(0, 2)); return { styles: [] } }, "style", new AbortController().signal, "deck")
  assert.deepEqual(calls, [["design_catalog", { designType: "slide_deck", resource: "style", context: "deck" }]])
})

const style = { name: "极简", ref: { kind: "style", id: "deck-minimal", version: "1", digest: "sha256:" + "a".repeat(64) } }
function setup(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage"), saved = new Map()
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key),
  } })
  t.after(() => { if (previous) Object.defineProperty(globalThis, "localStorage", previous); else delete globalThis.localStorage })
  const controller = new AbortController(), posts = [], reads = []
  const device = { canWrite: true, historyFiles: { serverId: "server" }, design: { supports: () => true, maxBytes: 2048 },
    request: async (name, args) => { reads.push([name, args]); return device.record } }
  const connect = () => designStyleWriter(device, "account", "machine", () => "fixture", controller.signal)
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body)
    posts.push(body)
    assert.equal(url, "/api/v1/endpoints/machine/proxy/cap/monkeyai-design/mcp")
    assert.equal(init.credentials, "omit")
    assert.equal(init.redirect, "error")
    const { sessionId, decision, styleRef, designSystemRef } = body.params.arguments
    device.record = { version: 1, operationId: body.id, sessionId, method: "_monkeyai/capabilities/invoke", state: "completed",
      target: { userId: "account", machineId: "machine", serverId: "server" }, result: {
        sessionId, tool: body.params.name, server: "monkeyai-design",
        value: { value: { designSessionId: sessionId, revision: 5, styleDecision: decision, styleRef, designSystemRef: designSystemRef ?? null } },
      } }
    if (body.params.name === "canvas_apply") {
      device.record.result.value = { canvas: true, revision: device.canvasRevision ?? 6, value: {} }
    }
    if (body.params.name === "canvas_export_pptx") {
      device.record.result.value = { value: { saved: false, workspacePath: "presentation.pptx", slideCount: 1, validationAccepted: true,
        validation: { version: 1, status: "passed", checkedSlides: 1, totalSlides: 1, outputDigest: "a".repeat(64), issues: [] } } }
    }
    if (body.params.name.startsWith("canvas_create_") || body.params.name === "canvas_duplicate" || body.params.name === "canvas_generate_media" || body.params.name === "canvas_media") {
      device.record.result.value = { canvas: true, revision: 6, value: { nodeIds: device.nodeIds ?? ["new-id"] } }
    }
    if (device.lost) throw new Error("断线")
    const operation = device.accepted ? { ...device.record, state: "accepted", result: undefined } : device.record
    return Response.json({ jsonrpc: "2.0", id: body.id, result: { structuredContent: { operation } } })
  })
  return { connect, controller, device, posts, reads, saved }
}
const system = { name: "青瓷", colors: ["#128090"], ref: { ...style.ref, kind: "design-system", id: "celadon" } }
const move = { revision: 5, operation: { type: "node.batch", operations: [{ type: "node.move", nodeId: "art", x: 40, y: -80 }] } }
test("正式风格选择保存后回答原问题；第二段超时只核对原决定并沿用原回答编号", async t => {
  const { connect, posts, device, reads, saved } = setup(t)
  const replies = []
  const ask = request({ answer: async (...args) => {
    replies.push(args)
    if (replies.length === 1) throw new Error("超时")
  } })
  device.interactions = { current: () => ask }
  const active = prompt({ card: ask })
  const start = { revision: 4, deck: false, item: { ...style, description: "留白", previewUrl: "不得保存" } }
  await assert.rejects(connect().answerStyle("s", active, start), /超时/)
  assert.equal(replies[0][0].answers[0].question, question.question)
  assert.deepEqual(replies[0][0].answers[0].selected, ["视觉风格「极简」：留白。"])
  assert.equal(replies[0][0].answers[0].custom, true)
  assert.ok(![...saved.values()].join("").includes("不得保存"))
  await assert.rejects(connect().answerStyle("s", active, start), /待核对/)
  assert.equal(await connect().answerStyle("s", active), "completed")
  assert.deepEqual(replies[0], replies[1])
  assert.equal(posts.length, 1)
  assert.deepEqual(reads, [["_monkeyai/operations/get", { operationId: posts[0].id }]])
  assert.equal(saved.size, 0)
})

test("明确等待和空白页面选区只保存一次；正式问题跳过返回取消，不追加普通消息", async t => {
  const { connect, posts, device, reads } = setup(t)
  const replies = []
  let current
  device.interactions = { current: () => current, reported: () => undefined }
  for (const kind of ["wait", "selection"]) {
    const active = prompt({ tools: [{ id: "call", kind }], selected: ["page"] })
    assert.equal(await connect().answerStyle("s", active, { revision: 4, deck: false, item: style }), "completed")
  }
  current = request({ answer: async response => { replies.push(response) } })
  await connect().answerStyle("s", prompt({ card: current }), { revision: 4, deck: true })
  assert.deepEqual(replies, [{ cancelled: true }])
  assert.equal(posts[2].params.arguments.decision, "skipped")
  assert.equal(reads.length, 0)
})

test("正文与创建尝试在保存后续发，队列回执丢失只读原编号，不重发消息", async t => {
  const { device, connect, posts, saved } = setup(t)
  device.interactions = { current: () => undefined, reported: () => undefined }
  const calls = []
  device.request = async (method, args) => {
    if (method === "_monkeyai/session/queue") {
      calls.push(args)
      if (calls.length === 1) throw new Error("队列断线")
      return { sessionId: "s" }
    }
    assert.equal(method, "_monkeyai/operations/get")
    if (args.operationId === device.record.operationId) return device.record
    assert.equal(args.operationId, calls[0].id)
    return { version: 1, method: "_monkeyai/session/queue", operationId: args.operationId, sessionId: "s", clientMessageId: args.operationId,
      target: { machineId: "machine", userId: "account" }, state: "completed", result: { sessionId: "s", action: "add", clientMessageId: args.operationId } }
  }
  const create = { key: "create:t", kind: "create" }
  device.lost = true
  await assert.rejects(connect().answerStyle("s", create, { revision: 4, item: style, deck: true }), /断线/)
  assert.equal(calls.length, 0)
  device.lost = false
  await assert.rejects(connect().answerStyle("s", create), /队列断线/)
  assert.match(calls[0].text, /每一页/)
  assert.equal(calls[0].id, calls[0]._meta.operationId)
  assert.equal(await connect().answerStyle("s", create), "completed")
  assert.equal(calls.length, 1)
  assert.equal(posts.length, 1)
  await connect().answerStyle("s", { key: "text:u", kind: "text" }, { revision: 4, deck: false })
  assert.match(calls[1].text, /暂不选择/)
  assert.equal(saved.size, 0)
})
test("导出 PPTX 按画布版本提交，断线后只查原操作，不能自动重复生成", async t => {
  const { connect, posts, reads, saved, device } = setup(t)
  const snapshot = canvasSnapshot({ document: { id: "c", revision: 5, nodes: [
    { id: "p", type: "html", slideIndex: 1, entry: "artifacts/p/index.html", width: 1920, height: 1080, x: 0, y: 0 },
  ] } }, "c")
  const writer = connect()
  assert.equal((await writer.exportDeck("s", "c")).status, "idle")
  await assert.rejects(writer.exportDeck("s", "c", { ...snapshot, items: [] }), /未就绪/)
  assert.equal(posts.length, 0)
  device.lost = true
  await assert.rejects(writer.exportDeck("s", "c", snapshot), /断线/)
  await assert.rejects(connect().exportDeck("s", "c", snapshot), /待核对/)
  assert.equal((await connect().exportDeck("other", "c")).status, "idle")
  assert.deepEqual(posts[0].params, { name: "canvas_export_pptx", arguments: { sessionId: "s", reuseExisting: false, language: "zh-CN" },
    _meta: { monkeyaiOperation: { operationId: posts[0].id, expectedRevision: 5 } } })
  const completed = device.record
  device.record = { ...completed, state: "outcome_unknown" }
  assert.equal((await connect().exportDeck("s", "c")).unknown, true)
  device.record = completed
  const result = await connect().exportDeck("s", "c")
  assert.equal(result.status, "completed")
  assert.equal(result.report.status, "passed")
  assert.equal(result.revision, 5)
  assert.equal(saved.size, 0)
  assert.equal(posts.length, 1)
  assert.deepEqual(reads, Array(2).fill(["_monkeyai/operations/get", { operationId: posts[0].id }]))
})
test("视频按容器操作编号补查，不重复生成；错误画布的首帧不能发送", async t => {
  const { connect, posts, reads, device } = setup(t)
  const box = { x: 0, y: 0, width: 160, height: 90 }
  const snapshot = canvasSnapshot({ document: { id: "c", revision: 5, nodes: [
    { ...box, id: "v", type: "video", empty: true },
    { ...box, id: "photo", type: "image", source: "assets/images/cover.png" },
  ] } }, "c")
  const request = { nodeId: "v", kind: "video", model: "test-video", prompt: "", mode: "image_to_video",
    references: [{ role: "first_frame", source_path: snapshot.items[1].source }], parameters: { duration_seconds: 6 } }
  await assert.rejects(connect().generation("s", "other", "v", { request, snapshot }), /素材/)
  assert.equal(posts.length, 0)
  device.nodeIds = ["v"]
  device.lost = true
  await assert.rejects(connect().generation("s", "c", "v", { request, snapshot }), /断线/)
  await assert.rejects(connect().generation("s", "c", "v", { request, snapshot }), /待核对/)
  assert.deepEqual(posts[0].params.arguments, { sessionId: "s", ...request })
  assert.equal(posts[0].params._meta.monkeyaiOperation.expectedRevision, 5)
  assert.deepEqual((await connect().generation("s", "c", "v")).output, { revision: 6, ids: ["v"] })
  assert.equal(posts.length, 1)
  assert.deepEqual(reads, [["_monkeyai/operations/get", { operationId: posts[0].id }]])
})
test("画布生图回执丢失不重提、不持久化描述，重连只查询原操作", async t => {
  const { connect, posts, reads, device, saved } = setup(t)
  const request = { nodeId: "a", kind: "image", prompt: "仅在本次请求中出现", model: "image-model", parameters: { aspect_ratio: "4:3", quality: "1K", count: 1 } }
  const snapshot = canvasSnapshot({ document: { id: "c", revision: 5, nodes: [
    { id: "a", type: "image", empty: true, x: 1, y: 2, width: 400, height: 300 },
  ] } }, "c")
  device.nodeIds = ["a"]
  device.lost = true
  await assert.rejects(connect().generation("s", "c", "a", { request, snapshot }), /断线/)
  const writer = connect()
  assert.equal(writer.hasGeneration("s", "c", "a"), true)
  assert.equal(writer.hasGeneration("s", "c", "b"), false)
  assert.ok(![...saved.values()].join("").includes(request.prompt))
  assert.deepEqual(posts[0].params, { name: "canvas_generate_media", arguments: { sessionId: "s", ...request },
    _meta: { monkeyaiOperation: { operationId: posts[0].id, expectedRevision: 5 } } })
  await assert.rejects(writer.generation("s", "c", "a", { request, snapshot }), /待核对/)
  const completed = device.record
  device.record = { ...completed, state: "outcome_unknown" }
  assert.equal((await writer.generation("s", "c", "a")).unknown, true)
  assert.equal(writer.hasGeneration("s", "c", "a"), true)
  device.record = completed
  assert.deepEqual((await writer.generation("s", "c", "a")).output, { ids: ["a"], revision: 6 })
  assert.equal(writer.hasGeneration("s", "c", "a"), false)
  assert.equal(posts.length, 1)
  assert.deepEqual(reads, Array(2).fill(["_monkeyai/operations/get", { operationId: posts[0].id }]))
})
test("分组提交断线只查原编号，同一连接确认后才可撤销，先移出全部成员再删组", async t => {
  const { connect, device, posts, reads } = setup(t)
  const writer = connect()
  const nodes = ["a", "b"].map((id, i) => ({ id, type: "text", content: id, x: 120 * i, y: 60, width: 100, height: 100, zIndex: i }))
  const before = canvasSnapshot({ document: { id: "c", revision: 5, nodes } }, "c")
  const edit = createGroup(before, ["a", "b"], 1, "g")
  const grouped = canvasSnapshot({ document: { id: "c", revision: 6, nodes: [edit.operation.operations[0].node,
    ...nodes.map(node => ({ ...node, groupId: "g" }))] } }, "c")
  device.lost = true
  await assert.rejects(writer.canvasEdit("s", "c", edit, before), /断线/)
  const done = device.record
  device.record = { ...done, state: "outcome_unknown" }
  assert.equal((await writer.canvasEdit("s", "c")).status, "pending")
  assert.equal(writer.replay("s", "c", grouped, "undo"), undefined)
  await assert.rejects(writer.canvasEdit("s", "c", edit, before), /未确认/)
  assert.equal(posts.length, 1)
  assert.deepEqual(posts[0].params.arguments.operation, edit.operation)
  assert.equal(posts[0].params._meta.monkeyaiOperation.expectedRevision, 5)
  device.record = done
  assert.equal((await writer.canvasEdit("s", "c")).status, "completed")
  assert.deepEqual(reads, Array(2).fill(["_monkeyai/operations/get", { operationId: posts[0].id }]))
  assert.deepEqual(membershipSelection(grouped, edit.operation, ["a", "b"]), [])
  const undo = writer.replay("s", "c", grouped, "undo")
  device.lost = false
  device.canvasRevision = 7
  await writer.canvasEdit("s", "c", undo, grouped, "undo")
  assert.equal(posts.length, 2)
  assert.equal(posts[1].params._meta.monkeyaiOperation.expectedRevision, 6)
  assert.deepEqual(posts[1].params.arguments.operation.operations, [
    { type: "node.update", nodeId: "b", patch: { type: "text", groupId: null } },
    { type: "node.update", nodeId: "a", patch: { type: "text", groupId: null } },
    { type: "node.delete", nodeId: "g" },
  ])
  assert.deepEqual(writer.replay("s", "c", { ...before, revision: 7 }, "redo").operation, edit.operation)
})

test("多选删除只提交一次；回执丢失后补查原编号，再撤销时才提交还原操作", async t => {
  const { connect, posts, reads, device } = setup(t)
  const writer = connect()
  const nodes = ["a", "b"].map(id => ({ id, type: "text", content: id, x: 30, y: 60, width: 100, height: 100 }))
  const before = canvasSnapshot({ document: { id: "c", revision: 5, nodes } }, "c")
  const edit = deleteCanvasItems(before, ["a", "b"])
  device.lost = true
  await assert.rejects(writer.canvasEdit("s", "c", edit, before), /断线/)
  await assert.rejects(writer.canvasEdit("s", "c", edit, before), /未确认/)
  assert.equal((await writer.canvasEdit("s", "c")).status, "completed")
  assert.equal(posts.length, 1)
  assert.deepEqual(reads, [["_monkeyai/operations/get", { operationId: posts[0].id }]])
  assert.deepEqual(posts[0].params.arguments.operation.operations, nodes.map(node => ({ type: "node.delete", nodeId: node.id })))
  assert.equal(posts[0].params._meta.monkeyaiOperation.expectedRevision, 5)
  device.lost = false
  device.canvasRevision = 7
  const after = { items: edit.items, revision: 6 }
  const undo = writer.replay("s", "c", after, "undo")
  await writer.canvasEdit("s", "c", undo, after, "undo")
  assert.equal(posts.length, 2)
  assert.deepEqual(posts[1].params.arguments.operation.operations, nodes.map(node => ({ type: "node.create", node })))
  assert.equal(posts[1].params._meta.monkeyaiOperation.expectedRevision, 6)
})
test("多选创建副本只提交原节点编号，补读确认后可整批撤销、重做独立的网页副本", async t => {
  const { connect, device, posts } = setup(t)
  const writer = connect()
  const box = { x: 2, y: 4, width: 100, height: 150 }
  const originals = [{ ...box, type: "text", id: "note", content: "正文" }, { ...box, type: "html", id: "page", entry: "artifacts/page/index.html" }]
  const before = canvasSnapshot({ document: { id: "c", revision: 5, nodes: originals } }, "c")
  const copies = [{ ...originals[1], id: "page2", entry: "artifacts/page2/index.html" }, { ...originals[0], id: "note2" }]
  device.nodeIds = copies.map(node => node.id)
  const result = await writer.canvasEdit("s", "c", duplicateCanvasItems(before, ["page", "note"]), before)
  assert.deepEqual(result, { status: "completed", revision: 6, copiedIds: ["page2", "note2"] })
  assert.deepEqual(posts[0].params, { name: "canvas_duplicate", arguments: { sessionId: "s", nodeIds: ["page", "note"] },
    _meta: { monkeyaiOperation: { operationId: posts[0].id, expectedRevision: 5 } } })
  const after = canvasSnapshot({ document: { id: "c", revision: 6, nodes: [...originals, ...copies] } }, "c")
  assert.equal(writer.replay("s", "c", after, "undo"), undefined)
  writer.syncAdditions("s", "c", after)
  const undo = writer.replay("s", "c", after, "undo")
  assert.deepEqual(undo.items, before.items)
  assert.deepEqual(undo.operation.operations, [{ type: "node.delete", nodeId: "note2" }, { type: "node.delete", nodeId: "page2" }])
  device.canvasRevision = 7
  await writer.canvasEdit("s", "c", undo, after, "undo")
  const redo = writer.replay("s", "c", { ...before, revision: 7 }, "redo")
  assert.deepEqual(redo.operation.operations, copies.map(node => ({ type: "node.create", node })))
  assert.deepEqual(redo.items, after.items)
})

test("复制回执丢失只查询原操作，回执夹带原件或重复编号不确认", async t => {
  const { connect, device, posts, reads } = setup(t)
  const writer = connect()
  const before = canvasSnapshot({ document: { id: "c", revision: 5, nodes: [{ id: "a", type: "text", x: 0, y: 0, width: 20, height: 20 }] } }, "c")
  const edit = duplicateCanvasItems(before, ["a"])
  device.lost = true
  await assert.rejects(writer.canvasEdit("s", "c", edit, before), /断线/)
  await assert.rejects(writer.canvasEdit("s", "c", edit, before), /未确认/)
  assert.deepEqual(await connect().canvasEdit("s", "c"), { status: "completed", revision: 6, copiedIds: ["new-id"] })
  assert.equal(posts.length, 1)
  assert.deepEqual(reads, [["_monkeyai/operations/get", { operationId: posts[0].id }]])
  device.lost = false
  device.nodeIds = ["a"]
  await assert.rejects(writer.canvasEdit("other", "c", edit, before), /未确认/)
  await assert.rejects(connect().canvasEdit("other", "c"), /副本未确认/)
  device.nodeIds = ["copy", "copy"]
  await assert.rejects(writer.canvasEdit("another", "c", edit, before), /未确认/)
})
test("新建容器使用指定设备工具与画布版本，只有确认唯一节点才返回成功", async t => {
  const { connect, posts, saved, device } = setup(t)
  const writer = connect()
  const args = { x: 10, y: 20, width: 400, height: 400, title: "图片容器" }
  const create = { kind: "image", args }
  assert.deepEqual(await writer.canvasEdit("s", "c", { revision: 5, create }), { status: "completed", revision: 6, createdId: "new-id" })
  assert.deepEqual(posts[0].params, { name: "canvas_create_image", arguments: { ...args, sessionId: "s" },
    _meta: { monkeyaiOperation: { operationId: posts[0].id, expectedRevision: 5 } } })
  assert.equal(saved.size, 0)
  device.nodeIds = []
  await assert.rejects(writer.canvasEdit("s", "c", { revision: 5, create }), /新容器未确认/)
  assert.equal(saved.size, 1)
  await assert.rejects(writer.canvasEdit("s", "c", move), /未确认/)
  assert.equal(posts.length, 2)
})
test("设备创建容器后回执丢失，重连只补查原编号，不重复创建", async t => {
  const { connect, device, posts, reads, saved } = setup(t)
  device.lost = true
  const edit = { revision: 5, create: { kind: "text", args: { x: 0, y: 0, fontSize: 14 } } }
  await assert.rejects(connect().canvasEdit("s", "c", edit), /断线/)
  await assert.rejects(connect().canvasEdit("s", "c", edit), /未确认/)
  assert.deepEqual(await connect().canvasEdit("s", "c"), { status: "completed", revision: 6, createdId: "new-id" })
  assert.equal(posts[0].params.name, "canvas_create_text")
  assert.equal(posts.length, 1)
  assert.deepEqual(reads, [["_monkeyai/operations/get", { operationId: posts[0].id }]])
  assert.equal(saved.size, 0)
})
test("移动携带按下时的画布修订而非设计偏好修订，拒绝未推进的回执", async t => {
  const { connect, device, posts, saved } = setup(t)
  const writer = connect()
  assert.deepEqual(await writer.canvasEdit("s", "c", move), { status: "completed", revision: 6 })
  assert.deepEqual(posts[0].params, { name: "canvas_apply", arguments: { sessionId: "s", operation: move.operation },
    _meta: { monkeyaiOperation: { operationId: posts[0].id, expectedRevision: 5 } } })
  assert.equal(saved.size, 0)
  device.canvasRevision = 5
  await assert.rejects(writer.canvasEdit("s", "c", move), /版本未确认/)
  await assert.rejects(connect().canvasEdit("s", "c"), /版本未确认/)
  assert.equal(saved.size, 1)
})
test("会话重开补查成功后恢复撤销，历史按连接、会话、画布隔离，撤销不重发原修改", async t => {
  const { connect, device, posts, reads } = setup(t)
  const writer = connect()
  const base = canvasSnapshot({ document: { id: "c", revision: 5, nodes: [
    { id: "a", type: "image", width: 100, height: 120, x: 0, y: 0 },
  ] } }, "c")
  const edit = resizeCanvasItem(base, "a", 10, 20)
  device.lost = true
  await assert.rejects(writer.canvasEdit("s", "c", edit, base), /断线/)
  const changed = { revision: 6, items: edit.items }
  assert.equal(writer.replay("s", "c", changed, "undo"), undefined)
  await writer.canvasEdit("s", "c")
  assert.equal(posts.length, 1)
  assert.equal(reads.length, 1)
  assert.equal(writer.replay("other", "c", changed, "undo"), undefined)
  assert.equal(writer.replay("s", "other", changed, "undo"), undefined)
  assert.equal(connect().replay("s", "c", changed, "undo"), undefined)
  const undo = writer.replay("s", "c", changed, "undo")
  device.lost = false
  device.canvasRevision = 7
  await writer.canvasEdit("s", "c", undo, changed, "undo")
  assert.equal(posts.length, 2)
  assert.notEqual(posts[0].id, posts[1].id)
  assert.equal(posts[1].params._meta.monkeyaiOperation.expectedRevision, 6)
  assert.deepEqual(posts[1].params.arguments.operation.operations[0], { type: "node.resize", nodeId: "a", width: 100, height: 120 })
  assert.deepEqual(writer.replay("s", "c", { ...base, revision: 7 }, "redo").items, edit.items)
})

test("图片裁剪回执丢失只核对原编号，回读新增图片后可撤销且不删除原件", async t => {
  const { connect, device, posts, reads, saved } = setup(t)
  const writer = connect()
  const source = { id: "original", type: "image", source: "assets/images/source.png", title: "海报", x: 20, y: 20, width: 400, height: 200 }
  const result = { ...source, id: "out", source: "assets/images/result.png" }
  const before = canvasSnapshot({ document: { id: "c", revision: 5, nodes: [source] } }, "c")
  const after = { document: { id: "c", revision: 6, nodes: [source, result] } }
  const edit = { revision: 5, nodeId: source.id, crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 } }
  let stale = true
  device.readDesign = async (name, args) => {
    assert.equal(name, "canvas_get")
    assert.deepEqual(args, { sessionId: "s" })
    return stale ? { document: { ...after.document, nodes: [source] } } : after
  }
  device.nodeIds = [result.id]
  device.lost = true
  await assert.rejects(writer.canvasEdit("s", "c", edit, before), /断线/)
  assert.deepEqual(posts[0].params, { name: "canvas_media", arguments: { sessionId: "s", nodeId: source.id, action: "crop",
    crop: edit.crop, resultTitle: "海报 · 裁剪" }, _meta: { monkeyaiOperation: { operationId: posts[0].id, expectedRevision: 5 } } })
  assert.ok(![...saved.values()].join("").includes(source.source))
  await assert.rejects(writer.canvasEdit("s", "c", edit, before), /未确认/)
  await assert.rejects(writer.canvasEdit("s", "c"), /裁剪结果未确认/)
  assert.equal(saved.size, 1)
  stale = false
  assert.deepEqual(await writer.canvasEdit("s", "c"), { status: "completed", revision: 6, createdId: "out", cropSource: "original" })
  assert.equal(posts.length, 1)
  assert.deepEqual(reads, Array(2).fill(["_monkeyai/operations/get", { operationId: posts[0].id }]))
  const snapshot = canvasSnapshot(after, "c"), undo = writer.replay("s", "c", snapshot, "undo")
  assert.deepEqual(undo.operation.operations, [{ type: "node.delete", nodeId: "out" }])
  device.lost = false
  device.canvasRevision = 7
  await writer.canvasEdit("s", "c", undo, snapshot, "undo")
  assert.deepEqual(writer.replay("s", "c", { ...before, revision: 7 }, "redo").operation.operations, [{ type: "node.create", node: result }])
  assert.equal(saved.size, 0)
})

test("宫格切图断线只查原编号，回执数量与全部切片均确认后才允许整批撤销", async t => {
  const { connect, device, posts, reads, saved } = setup(t)
  const writer = connect()
  const source = { id: "photo", type: "image", source: "assets/images/photo.png", x: 0, y: 0, width: 400, height: 240 }
  const before = canvasSnapshot({ document: { id: "c", revision: 5, nodes: [source] } }, "c")
  const tiles = Array.from({ length: 6 }, (_, i) => ({ ...source, id: "tile" + i, source: "assets/images/tile" + i + ".png" }))
  const edit = { nodeId: source.id, revision: 5, grid: { columns: [0.25, 0.7], rows: [0.5] } }
  const after = { document: { id: "c", revision: 6, nodes: [source, ...tiles] } }
  device.nodeIds = tiles.map(t => t.id)
  device.readDesign = async () => after
  device.lost = true
  await assert.rejects(writer.canvasEdit("s", "c", edit, before), /断线/)
  assert.deepEqual(posts[0].params.arguments, { sessionId: "s", nodeId: source.id, action: "grid_slice", ...edit.grid })
  assert.equal(posts[0].params._meta.monkeyaiOperation.expectedRevision, 5)
  const completed = structuredClone(device.record)
  for (const ids of [device.nodeIds.slice(1), [source.id, ...device.nodeIds.slice(1)], Array(6).fill("tile1")]) {
    device.record.result.value.value.nodeIds = ids
    await assert.rejects(writer.canvasEdit("s", "c"))
    assert.equal(saved.size, 1)
  }
  device.record = completed
  const last = after.document.nodes.pop()
  await assert.rejects(writer.canvasEdit("s", "c"), /未确认/)
  await assert.rejects(writer.canvasEdit("s", "c", edit, before), /未确认/)
  after.document.nodes.push(last)
  const result = await writer.canvasEdit("s", "c")
  assert.equal(result.createdId, "tile5")
  assert.equal(posts.length, 1)
  assert.deepEqual(reads, Array(5).fill(["_monkeyai/operations/get", { operationId: posts[0].id }]))
  assert.equal(saved.size, 0)
  const current = canvasSnapshot(after, "c"), undo = writer.replay("s", "c", current, "undo")
  assert.deepEqual(undo.items.map(n => n.id), [source.id])
  assert.deepEqual(undo.operation.operations.map(op => op.nodeId), [...device.nodeIds].reverse())
  device.lost = false
  device.canvasRevision = 7
  await writer.canvasEdit("s", "c", undo, current, "undo")
  assert.deepEqual(writer.replay("s", "c", { ...before, revision: 7 }, "redo").operation.operations.map(op => op.node), tiles)
})

test("钢笔抠图仅提交一次，断线不重发路径，回读后撤销只移除新图", async t => {
  const { connect, device, posts, reads, saved } = setup(t)
  const writer = connect()
  const photo = { id: "a", type: "image", source: "assets/images/a.png", title: "封面", x: 0, y: 0, width: 200, height: 120 }
  const before = canvasSnapshot({ document: { id: "c", revision: 5, nodes: [photo] } }, "c")
  const after = { document: { id: "c", revision: 6, nodes: [photo, { ...photo, id: "b", source: "assets/images/b.png" }] } }
  device.readDesign = async () => after
  device.nodeIds = ["b"]
  device.lost = true
  const anchors = [{ point: { x: 0, y: 0 }, handleOut: { x: 0.6, y: -0.3 } }, { point: { x: 1, y: 0 } }, { point: { x: 1, y: 1 } }]
  const edit = { nodeId: "a", revision: 5, pen: { anchors, closed: true } }
  await assert.rejects(writer.canvasEdit("s", "c", edit, before), /断线/)
  assert.deepEqual(posts[0].params, { name: "canvas_media", arguments: { sessionId: "s", nodeId: "a", action: "pen_cutout", path: anchors,
    resultTitle: "封面 · 钢笔抠图" }, _meta: { monkeyaiOperation: { operationId: posts[0].id, expectedRevision: 5 } } })
  assert.ok(![...saved.values()].join("").includes("handleOut"))
  await assert.rejects(writer.canvasEdit("s", "c", edit, before), /未确认/)
  assert.equal((await writer.canvasEdit("s", "c")).createdId, "b")
  assert.equal(posts.length, 1)
  assert.deepEqual(reads, [["_monkeyai/operations/get", { operationId: posts[0].id }]])
  assert.deepEqual(writer.replay("s", "c", canvasSnapshot(after, "c"), "undo").operation.operations, [{ type: "node.delete", nodeId: "b" }])
})

test("图片变换只写当前图层，结果未知时只核对原操作，确认后才能单步撤销", async t => {
  const { connect, posts, reads, device, saved } = setup(t)
  const writer = connect()
  const photo = { type: "image", id: "flower", x: 0, y: 0, width: 400, height: 320, opacity: 0.45,
    source: "assets/images/cover.png", layerGroupId: "layer-1", rotation: 12, flipX: true }
  const board = canvasSnapshot({ document: { id: "c", revision: 5, nodes: [photo] } }, "c")
  const edit = transformImage(board, board.items[0], { rotation: 75, flipX: false, opacity: 0 })
  const after = { revision: 6, items: edit.items }
  device.lost = true
  await assert.rejects(writer.canvasEdit("s", "c", edit, board), /断线/)
  assert.deepEqual(posts[0].params.arguments, { sessionId: "s", operation: { type: "node.batch", operations: [
    { type: "node.update", nodeId: "flower", patch: { type: "image", rotation: 75, flipX: false, opacity: 0 } },
  ] } })
  assert.equal(posts[0].params._meta.monkeyaiOperation.expectedRevision, 5)
  const done = device.record
  device.record = { ...done, state: "outcome_unknown" }
  assert.equal((await writer.canvasEdit("s", "c")).status, "pending")
  await assert.rejects(writer.canvasEdit("s", "c", edit, board), /未确认/)
  assert.equal(writer.replay("s", "c", after, "undo"), undefined)
  device.record = done
  assert.equal((await writer.canvasEdit("s", "c")).status, "completed")
  assert.equal(posts.length, 1)
  assert.deepEqual(reads, Array(2).fill(["_monkeyai/operations/get", { operationId: posts[0].id }]))
  assert.equal(saved.size, 0)
  const undo = writer.replay("s", "c", after, "undo")
  assert.deepEqual(undo.items, board.items)
  assert.deepEqual(undo.operation.operations[0].patch, { type: "image", rotation: 12, flipX: true, opacity: 0.45 })
})

test("手动调整尺寸按画布版本提交，回执丢失只读取原操作，不重复写入", async t => {
  const { connect, device, posts, reads } = setup(t)
  const edit = { revision: 5, operation: { type: "node.batch", operations: [
    { type: "node.resize", nodeId: "art", width: 92, height: 72, userInitiated: true },
  ] } }
  device.lost = true
  await assert.rejects(connect().canvasEdit("s", "c", edit), /断线/)
  assert.deepEqual(posts[0].params, { name: "canvas_apply", arguments: { sessionId: "s", operation: edit.operation },
    _meta: { monkeyaiOperation: { operationId: posts[0].id, expectedRevision: 5 } } })
  assert.deepEqual(await connect().canvasEdit("s", "c"), { status: "completed", revision: 6 })
  assert.equal(posts.length, 1)
  assert.deepEqual(reads, [["_monkeyai/operations/get", { operationId: posts[0].id }]])
})
test("移动回执丢失后，重开画布只核对原操作；其他会话和画布不受影响", async t => {
  const { connect, device, posts, reads, saved } = setup(t)
  device.lost = true
  await assert.rejects(connect().canvasEdit("s", "c", move), /断线/)
  const writer = connect()
  await assert.rejects(writer.canvasEdit("s", "c", move), /未确认/)
  assert.equal((await writer.canvasEdit("other", "c")).status, "idle")
  assert.equal((await writer.canvasEdit("s", "other")).status, "idle")
  const result = device.record
  device.record = { ...result, state: "running" }
  assert.equal((await writer.canvasEdit("s", "c")).status, "pending")
  assert.equal(saved.size, 1)
  device.record = result
  assert.deepEqual(await writer.canvasEdit("s", "c"), { status: "completed", revision: 6 })
  assert.equal(saved.size, 0)
  assert.equal(posts.length, 1)
  assert.deepEqual(reads, Array(2).fill(["_monkeyai/operations/get", { operationId: posts[0].id }]))
})
test("会话按版本恢复风格和设计系统，不以同名新版替换既有引用", async () => {
  const state = designState({ designSessionId: "s", designType: "slide_deck", revision: 3,
    styleRef: style.ref, designSystemRef: system.ref }, "s")
  const requests = []
  const options = await resolveDesignPreferences(async (tool, args) => {
    requests.push(args)
    return { styles: [style], designSystems: [system] }
  }, state, new AbortController().signal)
  assert.deepEqual(requests, [{ resource: "style", designType: "slide_deck", context: "deck" }, { resource: "design-system" }])
  assert.equal(options.style.name, "极简")
  assert.deepEqual(options["design-system"].colors, ["#128090"])
  const newer = { ...system, ref: { ...system.ref, version: "2" } }
  assert.equal(sameDesignResource(system, newer), false)
  const fallback = await resolveDesignPreferences(async () => ({ styles: [], designSystems: [newer] }), state, new AbortController().signal)
  assert.deepEqual(fallback["design-system"].ref, system.ref)
  assert.equal(fallback["design-system"].colors, undefined)
  assert.equal(fallback.style.name, style.ref.id)
  await assert.rejects(resolveDesignPreferences(async () => ({}), state, AbortSignal.abort()), { name: "AbortError" })
})
test("设计系统变更和移除使用独立工具和设计修订，不写入风格字段", async t => {
  const { connect, posts, saved } = setup(t)
  const writer = connect()
  assert.equal(await writer.set("s", 4, "design-system", system), "completed")
  assert.equal(posts[0].params.name, "design_system_set")
  assert.deepEqual(posts[0].params.arguments, { sessionId: "s", designSystemRef: system.ref })
  assert.equal(posts[0].params._meta.monkeyaiOperation.expectedStateRevision, 4)
  assert.equal(await writer.set("s2", 4, "design-system"), "completed")
  assert.deepEqual(posts[1].params.arguments, { sessionId: "s2" })
  await assert.rejects(writer.set("s", 4, "style", system))
  assert.equal(posts.length, 2)
  assert.equal(saved.size, 0)
})
test("画布图片来源操作不携带偏好修订，回执丢失后只补查同一操作", async t => {
  const { connect, device, posts, reads, saved } = setup(t)
  device.lost = true
  await assert.rejects(connect().sources("s", ["a"]), /断线/)
  const { params, id } = posts[0]
  assert.deepEqual(params, { name: "canvas_selected_sources", arguments: { sessionId: "s", nodeIds: ["a"] },
    _meta: { monkeyaiOperation: { operationId: id } } })
  const sources = [{ name: "图片", canvasNodeId: "a", fileRef: { sessionId: "s" } }]
  device.record.result.value.value = sources
  assert.deepEqual(await connect().sources("s", ["a"]), sources)
  assert.deepEqual(reads, [["_monkeyai/operations/get", { operationId: id }]])
  assert.equal(posts.length, 1)
  assert.equal(saved.size, 0)
})
test("首次回执仅受理时查询原操作，完成后才解除设计偏好锁定", async t => {
  const { connect, device, posts, reads, saved } = setup(t)
  device.accepted = true
  assert.equal(await connect().set("s", 4, "design-system", system), "completed")
  assert.equal(posts.length, 1)
  assert.deepEqual(reads, [["_monkeyai/operations/get", { operationId: posts[0].id }]])
  assert.equal(saved.size, 0)
})
test("设计系统写入断线只核对原操作，不串用其他会话或风格的回执", async t => {
  const { connect, device, posts, reads } = setup(t)
  device.lost = true
  await assert.rejects(connect().set("s", 4, "design-system", system), /断线/)
  const writer = connect()
  assert.equal(await writer.check("s", "style"), "idle")
  assert.equal(await writer.check("other", "design-system"), "idle")
  assert.equal(await writer.check("s", "design-system"), "completed")
  assert.deepEqual(reads, [["_monkeyai/operations/get", { operationId: posts[0].id }]])
  assert.equal(posts.length, 1)
})
test("选择与跳过都按设计状态版本提交，跳过不携带风格，不追加普通消息", async t => {
  const { connect, posts, saved, reads, controller } = setup(t)
  const writer = connect()
  assert.equal(await writer.decide("s", 4, style), "completed")
  assert.equal(posts[0].params.name, "design_style_decision")
  assert.deepEqual(posts[0].params._meta.monkeyaiOperation, { operationId: posts[0].id, expectedStateRevision: 4 })
  assert.deepEqual(posts[0].params.arguments, { sessionId: "s", decision: "selected", styleRef: style.ref })
  assert.equal(await writer.decide("s2", 4), "completed")
  assert.deepEqual(posts[1].params.arguments, { sessionId: "s2", decision: "skipped" })
  assert.equal(saved.size, 0)
  assert.equal(reads.length, 0)
  controller.abort()
  await assert.rejects(writer.decide("s", 4))
  assert.equal(posts.length, 2)
})
test("回执丢失后只核对原操作，拒绝串设备和串会话，直到确认才解除锁定", async t => {
  const { connect, device, posts, reads, saved } = setup(t)
  device.lost = true
  await assert.rejects(connect().decide("s", 4, style), /断线/)
  const original = device.record
  assert.deepEqual([...saved.values()], [posts[0].id])
  const writer = connect()
  device.record = { ...original, state: "running" }
  assert.equal(await writer.decide("s", 4), "pending")
  device.record = { ...original, target: { ...original.target, machineId: "other" } }
  await assert.rejects(writer.check("s"), /不匹配/)
  device.record = { ...original, result: { ...original.result, sessionId: "other" } }
  await assert.rejects(writer.check("s"), /未确认/)
  assert.equal(saved.size, 1)
  device.record = original
  assert.equal(await writer.check("s"), "completed")
  assert.equal(saved.size, 0)
  assert.equal(posts.length, 1)
  assert.deepEqual(reads, Array(4).fill(["_monkeyai/operations/get", { operationId: posts[0].id }]))
})
