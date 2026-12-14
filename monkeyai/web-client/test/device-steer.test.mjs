import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import * as chat from "../src/lib/device-workspace.ts"
import { deferredInput, steerWaitReason } from "../src/lib/device-steer.ts"
import { chatTimeline, readQueueRow } from "../src/pages/client/device-queue-row.ts"

const origin = state => ({ type: "steer", state })
const user = (id, state, extra = {}) => ({
  id, role: "user", at: 100, queueMessageId: "q-" + id, origin: origin(state),
  parts: [{ type: "text", text: "补充说明" }], ...extra,
})
async function history(...messages) {
  return (await chat.readHistory({ history: async () => ({
    session: { id: "s", status: "interrupted" }, messages,
  }) }, "s")).messages
}
const notice = (feed, session, apply) => (method, params) =>
  chat.dispatchHistoryNotice("_monkeyai/session/" + method, { sessionId: session, ...params }, session, feed, apply, () => {}, false)

test("历史只认设备给出的插话状态，暂停不把普通输入或已读取的消息判成未读", async () => {
  const messages = await history(...["received", "applied", "deferred", "unexpected"].map(s => user(s, s)),
    user("plain", "deferred", { origin: undefined }), user("answer", "deferred", { role: "assistant" }))
  assert.deepEqual(messages.map(m => m.steer?.state), ["received", "applied", "deferred", undefined, undefined, undefined])
})

test("已送达的占位由同一气泡接管；空 state 的来源补丁只更新对应消息，并同步上一段结束时间", () => {
  const pending = readQueueRow({ id: "q-a", text: "补充说明", steer: { state: "pending" } }, {})
  const feed = chat.transcriptFeed()
  let view = { messages: [{ id: "reply", role: "assistant", parts: [{ type: "text", text: "正文" }] }], older: null }
  const notify = notice(feed, "s", c => { view = chat.appendTranscriptChunk(view, c) })
  const rows = () => chatTimeline(view.messages, [pending], [], [], new Map()).rows
  const key = rows().at(-1).key
  assert.equal(rows().at(-1).preview.pendingSteer, true)
  notify("message", { eventSeq: 10, message: user("a", "received") })
  assert.equal(rows().length, 2)
  assert.equal(rows().at(-1).key, key)
  assert.equal(rows().at(-1).preview, undefined)
  assert.equal(view.messages[1].steer?.state, "received")
  notify("message", { eventSeq: 11, message: user("b", "received") })
  const originPatch = (seq, id, state) => notify("state", { eventSeq: seq, state: {}, finish: false,
    messageOrigins: [{ id, origin: origin(state) }], messageTimings: [{ id: "reply", startedAt: 90, endedAt: 120 }] })
  assert.equal(originPatch(12, "a", "applied"), false)
  assert.equal(originPatch(15, "b", "deferred"), false)
  originPatch(13, "b", "received")
  originPatch(16, "reply", "deferred")
  originPatch(16, "missing", "applied")
  assert.deepEqual(view.messages.map(m => m.steer?.state), [undefined, "applied", "deferred"])
  assert.equal(view.messages[0].startedAt, 90)
  assert.equal(view.messages[0].endedAt, 120)
  assert.equal(view.messages[2].parts[0].text, "补充说明")
})

test("助手结束时间先到，正文出现时立即补齐用时，不回读历史", () => {
  const feed = chat.transcriptFeed()
  let view = { messages: [], older: null }
  const apply = c => { view = chat.appendTranscriptChunk(view, c) }
  assert.equal(notice(feed, "s", apply)("state", { eventSeq: 5, state: {}, finish: false,
    messageTimings: [{ id: "reply", startedAt: 10, endedAt: 50 }] }), false)
  assert.equal(view.messages.length, 0)
  const chunk = (messageId, eventSeq) => chat.dispatchHistoryNotice("session/update", {
    _meta: { messageId, eventSeq, updateIndex: 0 },
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "正文" } },
  }, "s", feed, apply, assert.fail, false)
  assert.equal(chunk("other", 3), false)
  assert.equal(chunk("reply", 4), false)
  assert.equal(view.messages[0].endedAt, undefined)
  assert.equal(view.messages[1].text, "正文")
  assert.equal(view.messages[1].endedAt, 50)
  assert.equal(view.messages[1].startedAt, 10)
})

test("历史回读和通知交错，慢快照或迟到的送达回显不能抹掉未读终态", async () => {
  const feed = chat.transcriptFeed()
  const page = { messages: await history(user("a", "received")), older: "old" }
  let view = page
  const notify = notice(feed, "s", c => { view = chat.appendTranscriptChunk(view, c) })
  feed.reading()
  notify("state", { eventSeq: 4, state: {}, messageOrigins: [{ id: "a", origin: origin("deferred") }] })
  notify("message", { eventSeq: 3, message: user("a", "received") })
  assert.equal(view.messages[0].steer?.state, "deferred")
  view = feed.snapshot(2).reduce(chat.appendTranscriptChunk, page)
  assert.equal(view.messages[0].steer?.state, "deferred")
  assert.equal(view.older, "old")
  assert.deepEqual(feed.snapshot(5), [])
  notify("state", { eventSeq: 4, state: {}, messageOrigins: [{ id: "a", origin: origin("applied") }] })
  assert.equal(view.messages[0].steer?.state, "deferred")
})

const target = { serverId: "server", userId: "me", machineId: "device" }
const fileRef = { ...target, sessionId: "s", path: ".monkeyai/uploads/attachment-1/image.png" }
const file = { type: "file", name: "image.png", fileRef, uri: "/work/" + fileRef.path }
const quote = { sessionId: "s", messageId: "answer", role: "assistant", text: "正文", at: 10 }
const channel = { canWrite: true, quoteLimit: 16, fileGrant: true, uploads: {},
  historyFiles: { ...target, references: true, selections: true, annotations: true, quoteAttachments: true } }

test("作为新消息发送：一次 add，保留原始正文、图片与引用顺序，不复用原队列编号", async () => {
  const quotes = [{ ...quote, selection: { start: 5, end: 7 } },
    { ...quote, messageId: "another", attachments: [{ index: 0, name: "资料.pdf" }] }]
  const [original] = await history(user("a", "deferred", { quotes, parts: [file,
    { type: "text", text: "第一段" }, { type: "text", text: "第二段" }] }))
  const before = structuredClone(original)
  const input = deferredInput(channel, "s", original)
  const requests = []
  const ch = { ...channel, request: async (method, params) => {
    requests.push({ method, params })
    return { sessionId: "s", eventSeq: 42 }
  } }
  const seq = await chat.sendMessage(ch, "s", input.text, input.quotes, input.attachments, undefined, input.fileSelections)
  assert.equal(seq, 42)
  assert.equal(requests.length, 1)
  const [{ method, params }] = requests
  assert.equal(method, "_monkeyai/session/queue")
  assert.notEqual(params.id, original.queueMessageId)
  assert.deepEqual(params, { id: params.id, _meta: { operationId: params.id }, action: "add", sessionId: "s",
    sendIfIdle: true, text: "第一段\n\n第二段", quotes, attachments: [{ name: "image.png", fileRef }] })
  assert.deepEqual(original, before)
})

test("原图、文件选区、单条引用分别保留，结果未知不自动重试", async () => {
  const fileSelection = { path: "a.ts", startLine: 1, startColumn: 1, endLine: 1, endColumn: 2, text: "a" }
  const [image, selected] = await history(user("image", "deferred", { parts: [file] }),
    user("selected", "deferred", { quote, parts: [{ type: "text", text: "/goal 保持原文" }, { ...file, fileSelection }] }))
  assert.equal(deferredInput(channel, "s", image).text, "")
  const input = deferredInput(channel, "s", selected)
  const requests = []
  const ch = { ...channel, request: async (_, params) => { requests.push(params); throw new Error("未确认") } }
  await assert.rejects(chat.sendMessage(ch, "s", input.text, input.quotes, input.attachments, undefined, input.fileSelections), /未确认/)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].text, "/goal 保持原文")
  assert.deepEqual(requests[0].quote, quote)
  assert.deepEqual(requests[0].fileSelections, [fileSelection])
  assert.equal(requests[0].attachments, undefined)
  assert.equal(selected.steer.state, "deferred")
})

test("只读、断线、状态不符、设备或来源不符时不重发，也不把附件或引用静默丢掉", async () => {
  const withFile = part => user("file", "deferred", { parts: [{ type: "text", text: "文字" }, part] })
  const [m, ...invalid] = await history(withFile(file), user("r", "received"), user("ok", "applied"),
    user("normal", "deferred", { origin: undefined }), user("other", "deferred", { quote: { ...quote, sessionId: "other" } }),
    user("bad", "deferred", { quote: { ...quote, selection: { start: 4, end: 3 } } }),
    withFile({ ...file, fileRef: undefined }), withFile({ type: "canvas_node", title: "节点" }),
    ...["serverId", "userId", "machineId", "sessionId", "path"].map(key =>
      withFile({ ...file, fileRef: { ...fileRef, [key]: key === "path" ? "../file" : "other" } })))
  for (const message of invalid) assert.equal(deferredInput(channel, "s", message), undefined)
  for (const options of [{ canWrite: false }, { connectionSignal: AbortSignal.abort() }, { fileGrant: false },
    { uploads: undefined }, { historyFiles: undefined }, { historyFiles: { ...target, references: false } }])
    assert.equal(deferredInput({ ...channel, ...options }, "s", m), undefined)
  assert.equal(deferredInput(channel, "other", m), undefined)
})

test("等待原因优先使用真实交互和压缩，其次是活动子调用、子代理或模型", () => {
  const call = { type: "tool_call", id: "p", name: "ExecuteCode", title: "批量执行", status: "in_progress" }
  const child = { ...call, id: "c", parentId: "p", name: "Read", title: "Read", input: { file_path: "/repo/file.ts" } }
  const messages = [{ role: "assistant", parts: [call, child] }]
  assert.equal(steerWaitReason(messages, "permission", true).key, "waitApproval")
  assert.equal(steerWaitReason(messages, "question").key, "waitQuestion")
  assert.equal(steerWaitReason(messages, undefined, true).key, "waitCompact")
  assert.deepEqual(steerWaitReason(messages), { key: "waitTool", tool: "读取文件 file.ts" })
  child.status = "completed"
  assert.deepEqual(steerWaitReason(messages), { key: "waitTool", tool: "运行程序" })
  messages.push({ role: "assistant", parts: [{ ...call, name: "Agent", input: { description: "整理清单" } }] })
  assert.deepEqual(steerWaitReason(messages), { key: "waitAgent", task: "整理清单" })
  messages.at(-1).endedAt = 90
  assert.equal(steerWaitReason(messages).key, "waitModel")
})

test("状态、说明、重发和跳转文案覆盖 Web 全部语言", () => {
  const load = name => JSON.parse(readFileSync(new URL("../src/i18n/" + name + ".json", import.meta.url), "utf8"))
  const resources = load("steer"), cn = resources["zh-CN"]
  assert.deepEqual(Object.keys(resources).sort(), Object.keys(load("goal")).sort())
  for (const locale of Object.values(resources)) {
    assert.deepEqual(Object.keys(locale).sort(), Object.keys(cn).sort())
    assert.ok(Object.values(locale).every(text => text.trim()))
    assert.ok(locale.waitTool.includes("{{tool}}") && locale.waitAgent.includes("{{task}}"))
  }
  assert.deepEqual([cn.received, cn.applied, cn.deferred, cn.sendAsNew],
    ["已送达，等待读取", "已作为补充指令读取", "本轮结束时仍未读取", "作为新消息发送"])
})
