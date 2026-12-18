import assert from "node:assert/strict"
import test from "node:test"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import labels from "../src/i18n/schedule.json" with { type: "json" }
import { steerWaitReason } from "../src/lib/device-steer.ts"
import {
  appendTranscriptChunk, deviceToolAction, readHistory, readSteps, replyActivity, scheduleBatchLabel,
  traceToolState, traceToolSummary, transcriptChunk,
} from "../src/lib/device-workspace.ts"
import { scheduleSubjectFeed, scheduleToolIdentity, scheduleTraceFields } from "../src/lib/schedule-tool-trace.ts"

const part = (name, patch = {}) => ({ type: "tool_call", id: "call", name, title: name + " 11fc968b", status: "completed", ...patch })
const summary = (name, patch, subjects) => traceToolSummary(part(name, patch), "zh-CN", subjects)
const list = jobs => summary("CronList", { output: JSON.stringify(jobs) })
const index = new Map([["cron:11fc968b", "提醒提交周报"], ["cron:loop", "检查工单"], ["unknown", "普通任务"]])
const batch = part("ExecuteCode", { id: "batch", input: { code: "删除 11fc968b" } })

test("旧创建、唤醒与列表按八个码点截取；标题冒号不混淆时间、全角数字或协议", () => {
  for (const [prompt, want] of [
    ["9:30 看盘", "9:30 看盘"], ["9:30 提醒看盘", "9:30 提醒看…"], ["９：３０ 看盘", "９：３０ 看盘"],
    ["https://example.org 更新", "https://…"], ["看盘：9:30 检查行情", "看盘"], ["周报: 发送给同事", "周报"],
    ["\n  提醒\t  写周报  ", "提醒 写周报"], ["🕘1234567：发消息", "🕘1234567"], ["🕘12345678", "🕘1234567…"],
  ]) {
    for (const name of ["CronCreate", "ScheduleWakeup"]) {
      assert.deepEqual(summary(name, { input: { prompt }, schedulePreview: "备用" }), { action: "创建定时任务", target: want })
    }
    assert.equal(list([{ prompt }]).target, want)
  }
})

test("普通步骤和单子操作共享任务摘要，删除不信说明、提示词、工具标题、未经关联的编号或父程序", () => {
  const input = { id: "11fc968b", description: "不可信说明", prompt: "不可信指令" }
  for (const child of [part("CronDelete", { input }), part("CronDelete", { input, parentId: batch.id })]) {
    const { shown } = child.parentId ? traceToolState(batch, [child], true, false) : traceToolState(child, [], true, false)
    assert.deepEqual(traceToolSummary(shown), { action: "删除定时任务", target: "" })
    assert.equal(traceToolSummary(shown, "zh-CN", index).target, "提醒提交周报")
    assert.equal(traceToolSummary({ ...shown, schedulePreview: "每日早晨在09:…" }, "zh-CN", index).target, "每日早晨在09:…")
  }
  assert.equal(summary("CronDelete", { input: { id: "unknown" } }, index).target, "")
  assert.equal(summary("CronCreate", { input: { id: "11fc968b" } }, index).target, "提醒提交周报")
  assert.equal(summary("CronCreate", { title: "定时任务：不可信标题" }, index).target, "")
})

test("唤醒结果只按有效的 loop_id 找标题，不把其他任务编号或节选当作本次循环", () => {
  const output = JSON.stringify({ id: "11fc968b", loop_id: "loop" })
  assert.equal(summary("ScheduleWakeup", { output }, index).target, "检查工单")
  for (const patch of [{ output: "{" }, { output: "{}" }, { output, truncated: true }, { output, status: "failed" }]) {
    assert.equal(summary("ScheduleWakeup", { input: { id: "11fc968b" }, ...patch }, index).target, "")
  }
})

test("列表使用当时的前两项和总数，完成且确认为空才显示暂无任务", () => {
  assert.deepEqual(list([]), { action: "查看定时任务（暂无任务）", target: "" })
  assert.deepEqual(list([{ prompt: "看盘：关注收盘价" }, { prompt: "周报" }, { prompt: "工单" }]),
    { action: "查看定时任务", target: "看盘、周报（等 3 个任务）" })
  assert.equal(list([{ prompt: "周报" }, {}, { prompt: "工单" }]).target, "周报（等 3 个任务）")
  assert.equal(list([{}, {}]).target, "共 2 个任务")
  assert.equal(summary("CronList", { scheduleEmpty: true }).action, "查看定时任务（暂无任务）")
  assert.equal(summary("CronList", { schedulePreview: "仅旧摘要" }).target, "仅旧摘要")
  for (const patch of [{}, { output: "{" }, { output: "null" }, { output: "[]", truncated: true },
    { status: "in_progress", scheduleEmpty: true }, { status: "failed", output: "[]", scheduleList: { total: 0, titles: [] } }]) {
    assert.deepEqual(summary("CronList", patch), { action: "查看定时任务", target: "" })
  }
})

test("轻量历史和展开步骤保留相同的短标题与列表投影，无需主动读取工具详情或现有计划", async () => {
  const calls = []
  const history = async (session, cursor, options) => {
    calls.push(options.messageId ?? options.reading)
    const toolCalls = {
      a: part("CronDelete", { deferredDetail: true, schedulePreview: "每日早晨在09:…" }),
      b: part("CronList", { deferredDetail: true, scheduleEmpty: true, scheduleList: { titles: ["周报", "读报"], total: 4 } }),
      c: part("CronList", { deferredDetail: true, scheduleList: { total: 0, titles: [] }, isError: true }),
    }
    return { session: { id: session }, toolCalls, messages: [{ id: "m", role: "assistant",
      parts: Object.keys(toolCalls).map(toolCallId => ({ type: "tool_call", toolCallId })) }] }
  }
  const [message] = (await readHistory({ history }, "s")).messages
  const steps = await readSteps({ history }, "s", "m", new AbortController().signal)
  assert.deepEqual(message.parts, steps)
  assert.equal(traceToolSummary(steps[0]).target, "每日早晨在09:…")
  assert.equal(traceToolSummary(steps[1]).target, "周报、读报（等 4 个任务）")
  assert.deepEqual(traceToolSummary(steps[2]), { action: "查看定时任务", target: "" })
  assert.deepEqual(calls, ["tail", "m"])
})

test("畸形投影不生成总数或空态，其他服务的同名调用不接收定时摘要", () => {
  for (const scheduleList of [[], { total: 0, titles: ["矛盾"] }, { total: -1, titles: [] }, { total: 0.5, titles: [] },
    { total: 3, titles: ["一", "二", "三"] }, { total: 1, titles: [{}] }, { total: "2", titles: [] }]) {
    assert.deepEqual(scheduleTraceFields({ name: "CronList", scheduleList, scheduleEmpty: true }), {})
  }
  assert.deepEqual(scheduleTraceFields({ name: "mcp__third__CronDelete", schedulePreview: "错误归属" }), {})
  assert.equal(scheduleToolIdentity("mcp__third__CronCreate"), undefined)
  assert.equal(scheduleToolIdentity("mcp__desktop_schedules__CronListExtra"), undefined)
})

test("标题快照按版本和会话隔离，晚到的旧历史或补读不能覆盖新名称，显式空表可清除", () => {
  const seen = []
  const feed = scheduleSubjectFeed(subjects => seen.push([...subjects]), assert.fail)
  feed.update({ taskSubjects: { "cron:job": " 新标题 ", job: "普通任务", "cron:": "空键", "cron:bad": 3, "cron:m": " " } }, 8)
  feed.update({ taskSubjects: { "cron:job": "旧标题" } }, 7)
  feed.update({ taskSubjects: { "cron:job": "新标题", task: "另一个普通任务" } }, 9)
  feed.update({ taskSubjects: [] }, 10)
  assert.deepEqual(seen, [[["cron:job", "新标题"]]])
  const other = scheduleSubjectFeed(subjects => seen.push([...subjects]), assert.fail)
  other.update({ taskSubjects: { "cron:job": "另一会话" } }, 1)
  feed.update({ taskSubjects: {} }, 11)
  assert.deepEqual(seen.slice(1), [[["cron:job", "另一会话"]], []])
})

test("大状态延迟通知先于或晚于调用，均只在需要标题时请求补读，已带摘要和无关工具不读", () => {
  const reads = [], seen = []
  const feed = scheduleSubjectFeed(subjects => seen.push(subjects), revision => reads.push(revision))
  feed.update({}, 8, ["files", "taskSubjects"])
  feed.update({}, 9, ["taskSubjects"])
  feed.observe(part("Read", { input: { id: "job" } }))
  feed.observe(part("CronDelete", { input: { id: "job" }, schedulePreview: "已有摘要" }))
  feed.observe(part("CronCreate", { input: { id: "job", prompt: "已有正文" } }))
  assert.deepEqual(reads, [])
  const child = part("CronDelete", { input: { id: "job" } })
  feed.observe(child)
  feed.observe(child)
  feed.update({}, 9, ["taskSubjects"])
  feed.update({}, 10, ["taskSubjects"])
  feed.update({ taskSubjects: { "cron:job": "旧名称" } }, 9)
  feed.update({ taskSubjects: { "cron:job": "新名称" } }, 10)
  assert.deepEqual(reads, [9, 10])
  assert.equal(seen.length, 1)
  assert.equal(traceToolSummary(child, "zh-CN", seen[0]).target, "新名称")
})

test("实时子调用、插话等待和批量标题按真实调用更新，不把程序描述或同名标题重复显示", () => {
  const event = status => transcriptChunk({ _meta: { messageId: "m", eventSeq: 3, updateIndex: 0 }, update: {
    sessionUpdate: "tool_call_update", toolCallId: "c", _meta: { parentToolCallId: batch.id }, status,
    name: "CronDelete", title: "CronDelete 11fc968b", rawInput: { id: "11fc968b", description: "猜测标题" },
  } })
  const start = { messages: [{ id: "m", role: "assistant", parts: [{ ...batch, status: "in_progress" }] }] }
  const live = appendTranscriptChunk(start, event("in_progress"))
  assert.equal(replyActivity("running", live.messages[0]), "正在删除定时任务…")
  assert.deepEqual(steerWaitReason(live.messages, undefined, false, "zh-CN", index), { key: "waitTool", tool: "删除定时任务 提醒提交周报" })
  const done = appendTranscriptChunk(live, event("completed"))
  const child = done.messages[0].parts[1]
  assert.equal(scheduleBatchLabel([child, child, part("CronList", { output: "[]" })], "zh-CN", index),
    "删除定时任务 提醒提交周报 / 查看定时任务（暂无任务）")
  assert.equal(scheduleBatchLabel([part("Read"), part("Edit")], "zh-CN"), undefined)
  assert.equal(traceToolState({ ...batch, status: "failed" }, [child], true, false).shown.name, "ExecuteCode")
})

test("设备 MCP 标识、进度与等待展示真实工具，不把任意入参当作动作说明", () => {
  for (const tool of ["CronCurrentTime", "CronCreate", "CronList", "CronUpdate", "CronDelete", "ScheduleWakeup"]) {
    const name = "mcp__desktop_schedules__" + tool
    const call = part(name, { status: "pending", input: { description: "不可信内容", id: "11fc968b" } })
    assert.deepEqual(traceToolSummary(call, "zh-CN", index), { action: "工具调用", target: tool, fullTarget: name })
    const message = { role: "assistant", parts: [call] }
    assert.equal(replyActivity("running", message), "正在调用工具…")
    assert.equal(steerWaitReason([message]).tool, "调用工具 " + tool)
  }
})

test("十种语言的动作、列表计数和活动行共用同一套工具译名", () => {
  for (const language of SUPPORTED_LANGUAGES) {
    const text = labels[language].tool
    assert.deepEqual(Object.keys(text), Object.keys(labels["zh-CN"].tool))
    assert.ok(Object.values(text).every(value => value.length))
    for (const [name, action] of [["CronCreate", text.create], ["ScheduleWakeup", text.create], ["CronList", text.list], ["CronDelete", text.remove]]) {
      const tool = part(name, { status: "pending" })
      assert.equal(deviceToolAction(name, undefined, language), action)
      assert.equal(traceToolSummary(tool, language).action, action)
      assert.equal(replyActivity("running", { role: "assistant", parts: [tool] }, language), text.progress.replace("{{action}}", action))
    }
    const { target } = traceToolSummary(part("CronList", { scheduleList: { titles: ["周报", "日报"], total: 4 } }), language)
    assert.match(target, /周报.*日报/)
    assert.match(target, /4/)
    assert.doesNotMatch(target, /\{\{|undefined/)
  }
})
