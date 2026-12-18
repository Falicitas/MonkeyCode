import assert from "node:assert/strict"
import test from "node:test"
import locales from "../src/i18n/schedule.json" with { type: "json" }
import { readResultPreview, resultPreviewQueue } from "../src/lib/schedule-result-preview.ts"

const notice = { id: "one", plan: "task", session: "chat", name: "每日摘要", status: "completed" }
const run = { ...notice, anchor: "u-turn-10", detail: "" }
const text = text => ({ type: "text", text })
const input = { id: run.anchor, role: "user", parts: [text("汇总消息")] }
const reply = { id: "a-turn-10", role: "assistant", endedAt: 12, parts: [text("本轮回答")] }
const history = (messages, newerCursor) => ({ session: { id: "chat" }, messages, newerCursor })
const settle = () => new Promise(resolve => setImmediate(resolve))
const read = (messages, target = run) => readResultPreview({ schedules: { runs: async () => [target] },
  history: async () => history(messages) }, { notice }, new AbortController().signal)

test("只在精确的成功运行上预览；旧设备、自动跟进停止、缺失锚点、失配与未确认的运行不读取聊天", async () => {
  for (const patch of [{ plan: undefined }, { session: undefined }, { detail: "adaptive_decision_missing" }, { status: "unknown" },
    { status: "failed" }, { status: "running" }]) {
    assert.equal(await readResultPreview({ schedules: { runs: assert.fail }, history: assert.fail },
      { notice: { ...notice, ...patch } }, new AbortController().signal), "")
  }
  for (const patch of [{ id: "other" }, { plan: "other" }, { session: "other" }, { anchor: " " }, { status: "failed" },
    { status: "running" }, { sessionStatusUnavailable: true }, { notStarted: true }, { detail: "adaptive_decision_missing" }]) {
    assert.equal(await readResultPreview({ schedules: { runs: async () => [{ ...run, ...patch }] }, history: assert.fail },
      { notice }, new AbortController().signal), "")
  }
  for (const [lang, labels] of Object.entries(locales)) {
    for (const key of ["resultReply", "expandResult", "collapseResult", "retryResultPreview"]) assert.ok(labels[key]?.trim(), lang + key)
  }
})

test("同一聊天取锚点对应的最终正文，不取前后轮、工具前说明、思考、文件与错误详情", async () => {
  const parts = [text("先读文件"), { type: "tool_call", toolCallId: "call" }, text("再核对"), { type: "tool_call", toolCallId: "call2" },
    { type: "thought", text: "内部推理" }, { type: "error", rawError: "内部错误" }, { type: "file", name: "私有文件" },
    text("第一段"), { type: "history_notice", text: "通知" }, text("第二段")]
  const other = [{ ...input, id: "u-turn-30" }, { ...reply, id: "a-turn-30", parts: [text("新一轮")] }]
  assert.equal(await read([{ ...reply, id: "a-turn-1" }, input, { ...reply, parts }, ...other]), "第一段 第二段")
  assert.equal(await read([input, { ...reply, parts: parts.slice(0, 4) }, ...other]), "")
  assert.equal(await read([input, ...other]), "")
  assert.equal(await read([input, other[1]]), "")
  assert.equal(await read([{ ...input, turnId: "one" }, { ...reply, turnId: "two" }]), "")
  assert.equal(await read([input, { ...reply, endedAt: undefined }]), "")
  assert.equal(await read([input, { ...reply, deferredSteps: 1 }]), "")
  assert.equal(await read([{ ...input, role: "assistant" }, reply]), "")
})

test("同轮插话跨分页只显示最后的助手回答，游标不推进和旧会话回执不降级为末页", async () => {
  const calls = []
  const steer = { ...input, id: "u-steer-18", origin: { type: "steer", state: "received" } }
  const final = { ...reply, id: "a-steer-18", parts: [text("最终结果")] }
  const channel = { schedules: { runs: async () => [run] }, history: async (session, cursor, { reading, direction, messageId }) => {
    calls.push([session, cursor, reading, direction, messageId])
    return cursor ? history([steer, final]) : history([input, reply], "cursor")
  } }
  const preview = () => readResultPreview(channel, { notice }, new AbortController().signal)
  assert.equal(await preview(), "最终结果")
  assert.deepEqual(calls, [["chat", undefined, "result", undefined, input.id], ["chat", "cursor", "result", "newer", undefined]])
  channel.history = async (_, cursor) => history(cursor ? [reply] : [input], "same")
  await assert.rejects(preview(), /游标/)
  channel.history = async (_, cursor) => history(cursor ? [reply] : [input, reply], cursor ? null : "more")
  await assert.rejects(preview(), /重复/)
  channel.history = async () => ({ session: { id: "other" }, messages: [input, reply] })
  await assert.rejects(preview(), /历史区间/)
})

const activity = { operation: "queued", session: "chat", anchor: input.id, answer: reply.id, phase: "status_success" }
const sent = { ...input, queueMessageId: activity.operation }

test("追问回答只认本次操作和最终消息对，不查计划、不显示下一轮或工具调用前的内容", async () => {
  const channel = { schedules: { runs: assert.fail }, history: async (session, cursor, options) => {
    assert.deepEqual([session, cursor, options.messageId, options.reading], ["chat", undefined, sent.id, "result"])
    return history([sent, { ...reply, parts: [text("前文"), { type: "tool_call", toolCallId: "a" }, text("最终答案")] },
      { ...input, id: "u-turn-12" }, { ...reply, id: "a-turn-12" }])
  } }
  const preview = patch => readResultPreview(channel, { ...activity, ...patch }, new AbortController().signal)
  assert.equal(await preview({}), "最终答案")
  for (const patch of [{ operation: "wrong" }, { answer: "a-turn-12" }]) assert.equal(await preview(patch), "")
  channel.history = assert.fail
  for (const patch of [{ session: "" }, { operation: "" }, { anchor: "" }, { answer: undefined },
    { phase: "status_error" }, { phase: "status_running" }, { phase: "status_interrupted" }]) assert.equal(await preview(patch), "")
})

test("追问同轮插话跨页仅显示进度已确认的最后回答，不用未完成或已变更的回答替换", async () => {
  const after = { ...input, origin: { type: "steer" }, id: "u-steer-15" }
  const last = { ...reply, id: "a-steer-15", parts: [text("补充后的终稿")] }
  const channel = { history: async (_, cursor) => cursor ? history([after, last]) : history([sent, reply], "newer") }
  const preview = answer => readResultPreview(channel, { ...activity, answer }, new AbortController().signal)
  assert.equal(await preview(last.id), "补充后的终稿")
  assert.equal(await preview(reply.id), "")
  delete last.endedAt
  assert.equal(await preview(last.id), "")
})

test("原运行和追问共用两个可见预览名额，移除追问、滚出或替换后不显示迟到结果", async () => {
  const original = { notice }, rows = [activity, { ...activity, operation: "next" }]
  const pending = [], shown = []
  const queue = resultPreviewQueue({ schedules: { results: { snapshot: () => [original] }, runs: async () => [run] },
    history: async (_, _cursor, { signal }) => new Promise(resolve => pending.push({ signal, resolve })) }, () => rows)
  const show = value => shown.push(value)
  const cancel = queue(activity, show)
  queue(original, show)
  queue(rows[1], show)
  await settle()
  assert.equal(pending.length, 2)
  cancel()
  assert.equal(pending[0].signal.aborted, true)
  for (const item of pending) item.resolve(history([sent, reply]))
  await settle()
  assert.equal(pending.length, 3)
  rows.splice(1, 1)
  pending[2].resolve(history([{ ...sent, queueMessageId: "next" }, reply]))
  await settle()
  assert.deepEqual(shown, ["本轮回答"])
})

test("预览队列最多并发两项；滚出、移除、更新和断线取消或丢弃旧回执，失败手动重读", async () => {
  const pending = [], shown = [], reads = []
  const rows = Array.from({ length: 6 }, (_, i) => ({ notice: { ...notice, id: String(i) } }))
  const connection = new AbortController()
  const queue = resultPreviewQueue({ connectionSignal: connection.signal, schedules: {
    results: { snapshot: () => rows }, runs: async ({ run: id }, signal) => new Promise((resolve, reject) => {
      pending.push({ id, signal, finish: () => resolve([{ ...run, id }]), reject })
    }),
  }, history: async () => { reads.push(1); return history([input, reply]) } })
  const request = row => queue(row, value => shown.push([row.notice.id, value]))
  const cancel = rows.map(request)
  cancel[2]()
  await settle()
  assert.deepEqual(pending.map(p => p.id), ["0", "1"])
  cancel[0]()
  assert.equal(pending[0].signal.aborted, true)
  pending[0].finish(); pending[1].reject(new Error())
  await settle()
  assert.deepEqual(reads, [])
  assert.deepEqual(shown, [["1", null]])
  assert.deepEqual(pending.map(p => p.id), ["0", "1", "3", "4"])
  rows[3] = { ...rows[3] }
  rows.pop()
  request(rows[1])
  pending[2].finish(); pending[3].finish()
  await settle()
  assert.deepEqual(shown, [["1", null], ["4", "本轮回答"]])
  assert.equal(pending[4].id, "1")
  pending[4].finish(); await settle()
  assert.deepEqual(shown.at(-1), ["1", "本轮回答"])
  request(rows[3]); await settle()
  connection.abort(); pending[5].finish(); await settle()
  assert.equal(shown.length, 3)
})
