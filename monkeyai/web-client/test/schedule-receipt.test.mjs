import assert from "node:assert/strict"
import test from "node:test"
import { archivedScheduleName, scheduleCreationCalls, scheduleCreationReceipt, scheduleDetailRun } from "../src/lib/schedule-chat.ts"
import { scheduleReceiptSource } from "../src/lib/schedule-draft.ts"
import { readScheduleDetail } from "../src/lib/schedule-history.ts"
import { creationTiming, scheduleReader } from "../src/lib/device-schedules.ts"
import { appendTranscriptChunk, currentHistoryResult, finalReplyIndex, readHistory, transcriptChunk } from "../src/lib/device-workspace.ts"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import labels from "../src/i18n/schedule.json" with { type: "json" }

const id = "ab66f96d-235b-4118-a1ef-47e01b66bfc0"
const plan = { id, name: "早餐提醒", rule: "daily", clock: "08:00", zone: "Asia/Shanghai" }
const output = JSON.stringify(plan)
const name = "mcp__desktop_schedules__CronCreate"
const call = { type: "tool_call", id: "create", name, status: "completed", output }
const calls = (...parts) => scheduleCreationCalls({ role: "assistant", parts })

test("聊天回执弹层先读取无编号的目录，重连后只允许已确认的同一执行设备恢复详情", () => {
  for (const serverId of ["server", ""]) {
    const original = { scopeReady: true, scope: ["site", "user", serverId, "machine"] }
    const next = { ...original, scope: [...original.scope] }
    assert.equal(scheduleReceiptSource(undefined, next, false), next)
    assert.equal(scheduleReceiptSource(original, original, false), original)
    assert.equal(scheduleReceiptSource(original, undefined, true), undefined)
    assert.equal(scheduleReceiptSource(original, next, false), undefined)
    assert.equal(scheduleReceiptSource(original, { ...next, scopeReady: false }, true), undefined)
    assert.equal(scheduleReceiptSource({ ...original, scopeReady: false }, next, true), undefined)
    assert.equal(scheduleReceiptSource(original, next, true), next)
    for (const at of [0, 1, 2, 3]) {
      const other = { ...next, scope: next.scope.with(at, "other") }
      assert.equal(scheduleReceiptSource(original, other, true), undefined)
    }
  }
})

test("仅助手已完成的内置创建工具展示回执，按调用去重，不采信名称后缀或旧状态", () => {
  const second = { ...call, id: "second" }
  assert.deepEqual(calls(call, call, second), [{ id: call.id, output }, { id: second.id, output }])
  assert.deepEqual(scheduleCreationCalls({ role: "user", parts: [call] }), [])
  for (const patch of [{ id: " " }, { name: "CronCreate" }, { name: "mcp__other__CronCreate" },
    { name: "mcp__desktop_schedules__CronUpdate" }, { status: "failed" }, { status: "pending" },
    { status: "in_progress" }, { output: undefined }]) assert.deepEqual(calls({ ...call, ...patch }), [])
  assert.deepEqual(calls(call, { ...call, status: "failed" }), [])
})

test("无效创建回执不产生任务入口；展示快照不接受写入配置、修订号和重复指令", () => {
  for (const value of ["{", "null", "[]", "{}", ...[{ id: "not-a-plan" }, { id: id + "?run=x" }, { name: " " },
    { name: null }, { rule: 1 }].map(patch => JSON.stringify({ ...plan, ...patch }))]) assert.equal(scheduleCreationReceipt(value), undefined)
  const receipt = scheduleCreationReceipt(JSON.stringify({ ...plan, revision: 90, prompt: plan.name, enabled: false, model: "other" }))
  assert.deepEqual(receipt, { ...plan, startDate: "", endDate: "", prompt: "", paused: true })
  const current = scheduleCreationReceipt(JSON.stringify({ ...plan, enabled: "false", prompt: "准备早餐" }))
  assert.equal(current.paused, false)
  assert.equal(current.prompt, "准备早餐")
})

test("创建时排期使用原本地日期和钟面时刻；同日间隔不降为一次性，Cron 不重复显示时间", () => {
  const day = { ...plan, startDate: "2026-12-02", endDate: "2026-12-02", clock: "09:00" }
  assert.match(creationTiming(plan, "zh-CN"), /^每天 · 0?8:00 · Asia\/Shanghai$/)
  assert.match(creationTiming(day, "zh-CN"), /^一次性 · 2026年12月2日\s*0?9:00 · Asia\/Shanghai$/)
  const repeated = creationTiming({ ...day, rule: "interval:30m" }, "zh-CN")
  assert.match(repeated, /^每\s*30\s*分钟 · 2026年12月2日\s*0?9:00 起 · Asia\/Shanghai$/)
  assert.match(creationTiming({ ...plan, rule: "cron:15 11 * * *" }, "zh-CN"), /^每天 · 11:15 · Asia\/Shanghai$/)
  assert.match(creationTiming({ ...day, clock: "00:30", zone: "America/New_York" }, "en-US"), /December 2, 2026.*12:30.*AM · America\/New_York$/)
})

test("轻量历史保留的完整创建输出不额外补读，折叠执行过程后仍能提取；isError 优先于 completed", async () => {
  const steps = [{ type: "tool_call", toolCallId: call.id }, { type: "text", text: "完成" }]
  const page = async patch => readHistory({ history: async () => ({ session: { id: "s", status: "idle" },
    messages: [{ id: "a", role: "assistant", deferredSteps: 1, endedAt: 123, parts: steps }],
    toolCalls: { [call.id]: { ...call, deferredDetail: true, ...patch } } }) }, "s")
  const [message] = (await page({})).messages
  assert.equal(finalReplyIndex(message, false), 1)
  assert.deepEqual(scheduleCreationCalls(message), [{ id: call.id, output }])
  assert.deepEqual(scheduleCreationCalls((await page({ isError: true })).messages[0]), [])
  for (const patch of [{ outputTruncated: true }, { output: undefined }, { output: "" }]) {
    assert.deepEqual(scheduleCreationCalls((await page(patch)).messages[0]), [{ id: call.id, output: undefined }])
  }
})

test("定时创建增量保留同一消息的工具身份、父调用与原始参数，支持结构化回执和文本内容", () => {
  const start = { messages: [{ id: "m", role: "assistant", parts: [
    { ...call, title: "创建任务", parentId: "batch", input: { prompt: "早餐" }, output: undefined, status: "in_progress" },
  ] }] }
  const event = (patch, messageId = "m", meta = {}) => transcriptChunk({
    _meta: { messageId, eventSeq: 2, updateIndex: 0, ...meta },
    update: { sessionUpdate: "tool_call_update", toolCallId: call.id, status: "completed", ...patch },
  })
  for (const patch of [{ rawOutput: output }, { rawOutput: plan }, { content: [
    { type: "content", content: { type: "text", text: output.slice(0, 5) } },
    { type: "content", content: { type: "text", text: output.slice(5) } },
  ] }]) {
    const done = appendTranscriptChunk(start, event(patch))
    const tool = done.messages[0].parts[0]
    assert.deepEqual([tool.name, tool.title, tool.parentId, tool.input], [name, "创建任务", "batch", { prompt: "早餐" }])
    assert.deepEqual(scheduleCreationCalls(done.messages[0]), [{ id: call.id, output }])
    const next = appendTranscriptChunk(done, event({}))
    assert.deepEqual(scheduleCreationCalls(next.messages[0]), [{ id: call.id, output }])
  }
  const truncated = appendTranscriptChunk(start, event({ rawOutput: output }, "m", { outputTruncated: true }))
  assert.deepEqual(scheduleCreationCalls(appendTranscriptChunk(truncated, event({})).messages[0]), [{ id: call.id, output: undefined }])
  assert.deepEqual(scheduleCreationCalls(appendTranscriptChunk(start, event({ rawOutput: output }, "other")).messages[1]), [])
  for (const patch of [{ name: "mcp__other__CronCreate" }, { name, isError: true }, { status: "failed" }, { sessionUpdate: "tool_call" }]) {
    assert.deepEqual(scheduleCreationCalls(appendTranscriptChunk(start, event({ ...patch, rawOutput: output })).messages[0]), [])
  }
  assert.equal(start.messages[0].parts[0].status, "in_progress")
})

test("实时工具完成时更新原调用；截断标志优先于可解析的预览，补读结果不跨连接、会话或调用复用", () => {
  const event = (seq, status, truncated) => transcriptChunk({
    _meta: { messageId: "m", eventSeq: seq, updateIndex: 0, outputTruncated: truncated },
    update: { sessionUpdate: seq === 1 ? "tool_call" : "tool_call_update", status, name, toolCallId: call.id, rawOutput: output },
  })
  const start = appendTranscriptChunk({ messages: [] }, event(1, "in_progress", false))
  assert.deepEqual(scheduleCreationCalls(start.messages[0]), [])
  const done = appendTranscriptChunk(start, event(2, "completed", true))
  assert.equal(done.messages[0].parts.length, 1)
  assert.deepEqual(scheduleCreationCalls(done.messages[0]), [{ id: call.id, output: undefined }])
  const full = appendTranscriptChunk(done, event(3, "completed", false))
  assert.deepEqual(scheduleCreationCalls(full.messages[0]), [{ id: call.id, output }])
  const reader = { session: "s", channel: {} }
  const result = { reader, id: call.id, value: scheduleCreationReceipt(output) }
  assert.equal(currentHistoryResult(result, reader, call.id).id, id)
  assert.equal(currentHistoryResult(result, reader, "another"), undefined)
  for (const other of [null, { ...reader, session: "other" }, { ...reader, channel: {} }]) {
    assert.equal(currentHistoryResult(result, other, call.id), undefined)
  }
})

test("原地查看只读取目标计划的运行，绝不混用当前聊天或其他计划的运行编号", () => {
  const run = search => scheduleDetailRun(new URLSearchParams(search), id)
  assert.equal(run("view=schedules&task=" + id + "&run=r"), "r")
  assert.equal(run("session=s&schedule=" + id + "&run=r"), "r")
  for (const search of ["session=s&run=r", "session=s&schedule=other&run=r", "session=s&task=" + id + "&run=r",
    "session=s&schedule=" + id + "&run=r&run=other", "session=s&schedule=" + id + "&schedule=other&run=r"]) {
    assert.equal(run(search), undefined)
  }
})

test("任务缺失时只展示同计划同轮次的名称，不借用最近记录、链接标题或错误会话", () => {
  const exact = { id: "r", plan: id, session: "s", name: "当时的标题", prompt: "不展示", revision: 11 }
  const latest = { ...exact, id: "latest", name: "更新的轮次" }
  let rows = [latest, exact]
  const read = search => archivedScheduleName(rows, id, new URLSearchParams(search))
  const detail = "view=schedules&task=" + id + "&run=r&name=untrusted"
  const chat = "session=s&schedule=" + id + "&run=r"
  for (const query of [detail + "&task=other", detail + "&run=x", "task=" + id + "&run=%20", chat + "&session=other",
    "session=&schedule=" + id + "&run=r", "session=s&schedule=other&run=r", "task=" + id]) assert.equal(read(query), null)
  assert.equal(read(detail), exact.name)
  assert.equal(read(chat), exact.name)
  for (const patch of [{ plan: "other" }, { session: "other" }, { session: "" }, { name: " " }]) {
    rows = [latest, { ...exact, ...patch }]
    assert.equal(read(chat), null)
  }
  rows = [latest]
  assert.equal(read(detail), null)
})

test("只读详情的失败和迟到响应不能冒充任务不存在或覆盖切换后的标题", async () => {
  const controller = new AbortController()
  const read = runs => readScheduleDetail({ list: async () => [], runs }, controller.signal, id, "r")
  assert.deepEqual(await read(async () => { throw new Error("offline") }), { plans: [], runs: undefined })
  assert.deepEqual(await read(async () => []), { plans: [], runs: [] })
  await assert.rejects(read(async () => {
    controller.abort()
    return [{ plan: id, id: "r", name: "迟到标题" }]
  }), { name: "AbortError" })
})

test("详情将目录和精确运行合并刷新，两路结束前不重读，迟到的旧批次不发布", async () => {
  const calls = [], delivered = []
  function wait(query, signal) {
    const gate = Promise.withResolvers()
    calls.push({ ...gate, query, signal })
    return gate.promise
  }
  const source = { list: signal => wait("list", signal), runs: wait, calendar: assert.fail }
  const reader = scheduleReader(signal => readScheduleDetail(source, signal, id, "r"), value => delivered.push(value))
  const initial = reader.run()
  assert.deepEqual(calls.map(c => c.query), ["list", { id, run: "r" }])
  assert.equal(calls[0].signal, calls[1].signal)
  assert.equal(reader.run(), initial)
  assert.equal(reader.refresh(), initial)
  calls[0].reject(new Error("offline"))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 2)
  reader.refresh()
  calls[1].resolve([{ name: "旧轮次" }])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls.map(c => c.query), ["list", { id, run: "r" }, "list", { id, run: "r" }])
  assert.deepEqual(delivered, [])
  const runs = [{ plan: id, id: "r", notStarted: true }]
  calls[3].resolve(runs)
  calls[2].resolve([plan])
  assert.deepEqual(await initial, { plans: [plan], runs })
  assert.deepEqual(delivered, [{ plans: [plan], runs }])
  const leaving = reader.run()
  reader.stop()
  for (const call of calls.slice(-2)) { assert.ok(call.signal.aborted); call.resolve([]) }
  assert.equal(await leaving, undefined)
  assert.equal(delivered.length, 1)
})

test("重连的回执详情先核实无编号目录，目录不可读、换实例或中止均不提交原任务编号", async () => {
  for (const mode of ["same", "other", "failed", "aborted"]) {
    const origin = { scope: ["site", "user", "", "device"], scopeReady: true }
    const gate = Promise.withResolvers(), controller = new AbortController(), calls = []
    const source = { ...origin, scopeReady: false, list: () => gate.promise,
      async runs(query) { calls.push(query); return [] } }
    const loading = readScheduleDetail(source, controller.signal, id, undefined, origin)
    assert.deepEqual(calls, [])
    if (mode === "aborted") controller.abort()
    if (mode === "other") source.scope = origin.scope.with(2, "another")
    source.scopeReady = true
    if (mode === "failed") gate.reject(new Error("offline"))
    else gate.resolve([plan])
    if (mode === "failed" || mode === "aborted") await assert.rejects(loading)
    else await loading
    assert.deepEqual(calls, mode === "same" ? [{ id }] : [])
  }
})

test("所有网页语言都有回执动作、读取错误和暂停状态，对应排期不残留占位符", () => {
  for (const language of SUPPORTED_LANGUAGES) {
    for (const key of ["title", "viewReceipt", "pausedAtCreation", "retryReceipt", "unsupported", "close", "loading", "refresh", "missingPlan", "readOnlyRun", "runReadFailed", "failedRead", "planDetail"]) {
      assert.ok(labels[language][key]?.trim(), language + ": " + key)
    }
    assert.doesNotMatch(creationTiming({ ...plan, rule: "interval:30m" }, language), /\{\{|undefined/)
  }
})
