import assert from "node:assert/strict"
import test from "node:test"
import labels from "../src/i18n/schedule.json" with { type: "json" }
import { activityText, builtinAction, messageWork, replyClock, replyDuration, workLabel } from "../src/lib/device-reply-activity.ts"
import { appendTranscriptChunk, replyActivity, transcriptChunk } from "../src/lib/device-workspace.ts"

const part = id => ({ type: "tool_call", toolCallId: id })
const live = { id: "a-turn-1", role: "assistant", startedAt: 1000, at: 3100 }
const project = (parts, tools) => messageWork({ ...live, parts }, tools)

test("菜单只保留阶段和设备计时，最后运行中的工具优先于文字、思考和已完成的工具", () => {
  const parts = [part("a"), part("b"), part("c"), { type: "thought", text: "私有内容" }]
  const calls = {
    a: { name: "Read", status: "in_progress", input: { file_path: "私有路径" } },
    b: { name: "CronList", status: "pending", output: "私有输出" },
    c: { name: "Write", status: "completed" },
  }
  assert.deepEqual(project(parts, calls), { kind: "tool", action: "list", at: 3100, startedAt: 1000 })
  calls.b.isError = true
  assert.equal(workLabel(project(parts, calls), "zh-CN"), "正在读取文件…")
  calls.a.status = "completed"
  assert.deepEqual(project(parts, calls), { kind: "thinking", at: 3100, startedAt: 1000 })
  assert.equal(project([...parts, { type: "text", text: "私有正文" }], calls).kind, "replying")
  assert.equal(project([part("c")], calls).kind, "working")
  assert.deepEqual(messageWork({ ...live, parts, endedAt: 4000 }, calls), { kind: "working" })
  assert.deepEqual(messageWork({ ...live, parts, role: "user" }, calls), { kind: "working" })
  assert.doesNotMatch(JSON.stringify(project(parts, calls)), /私有/)
})

test("工具动作只走白名单，区分后台命令和委派，不暴露任意工具标题、参数或私有名称", () => {
  assert.equal(builtinAction("Bash", { run_in_background: true }), "commandBackground")
  assert.equal(builtinAction("Agent", { run_in_background: true }), "agentBackground")
  assert.equal(builtinAction("Bash", { run_in_background: "true" }), "command")
  for (const name of ["unknown.Private", "__proto__", "constructor", "mcp__third__CronCreate", "mcp__desktop_schedules__CronList"]) {
    const row = project([part("x")], { x: { name, title: "私有标题", input: { description: "私有参数" }, status: "pending" } })
    assert.equal(row.action, "use")
    assert.equal(workLabel(row, "zh-CN"), "正在调用工具…")
    assert.doesNotMatch(JSON.stringify(row), /私有|unknown|Cron/)
  }
  assert.equal(project([part("x")], Object.create({ x: { name: "CronList", status: "pending" } })).kind, "working")
})

test("设备和本机分别计时，运行最少显示一秒，停顿满二十秒才切换等待，工具、授权、提问和输入阶段除外", () => {
  const start = 1700000000000
  const clock = (now, busy = false, stage, attention) => replyClock(now, 100, 600, busy, stage, attention, start + 1300, start)
  assert.deepEqual(clock(20599), { elapsed: 21799, stalled: false })
  assert.deepEqual(clock(20600), { elapsed: 21800, stalled: true })
  assert.equal(clock(50000, true).stalled, false)
  for (const request of ["permission", "question"]) assert.equal(clock(50000, false, undefined, request).stalled, false)
  for (const stage of ["session", "skill", "files", "resources"]) assert.deepEqual(clock(50000, false, stage), { elapsed: undefined, stalled: false })
  assert.equal(replyClock(10, 100, 200, false, undefined, undefined, 10, 500).elapsed, 1000)
  assert.equal(replyClock(30, 1, 1, false).elapsed, undefined)
  assert.equal(replyDuration(30, "zh-CN"), "1秒")
  assert.equal(replyDuration(59500, "zh-CN"), "1分钟")
  assert.equal(replyDuration(171000, "zh-CN"), "2分钟51秒")
  assert.equal(replyDuration(3601000, "en-US"), "1h")
  assert.equal(replyDuration(3662000, "en-US"), "1h 1m")
})

test("流式助手片段推进活动时间；没有合法新时间时，不丢失先前时间", () => {
  const chunk = (seq, at) => transcriptChunk({ _meta: { messageId: live.id, eventSeq: seq, updateIndex: 0, messageAt: at },
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "字" } } })
  let view = { messages: [{ ...live, parts: [], text: "" }] }
  for (const [i, at] of [5000, undefined, Infinity].entries()) view = appendTranscriptChunk(view, chunk(i + 1, at))
  assert.equal(view.messages[0].at, 5000)
  assert.equal(view.messages[0].startedAt, 1000)
  assert.equal(view.messages[0].text, "字字字")
})

test("十语任务菜单和聊天活动行使用同一组动作与时长单位，不泄露技能参数", () => {
  for (const [language, { activity, tool }] of Object.entries(labels)) {
    assert.equal(activityText(language), activity)
    assert.equal(replyActivity("running", { ...live, parts: [{ type: "thought" }] }, language), activity.thinking)
    assert.equal(replyActivity("running", { ...live, parts: [{ type: "text" }] }, language), activity.replying)
    for (const [name, action] of [["CronList", tool.list], ["CronCreate", tool.create], ["ScheduleWakeup", tool.create],
      ["CronDelete", tool.remove], ["Read", activity.actions.read], ["mcp__desktop_schedules__CronUpdate", tool.use]]) {
      const call = { name, status: "pending" }
      const work = project([part("x")], { x: call })
      assert.equal(workLabel(work, language), tool.progress.replace("{{action}}", action))
      assert.equal(replyActivity("running", { ...live, parts: [{ type: "tool_call", ...call }] }, language), workLabel(work, language))
    }
    const skill = { name: "Skill", input: { skill: "Private.Skill" }, status: "in_progress" }
    assert.equal(workLabel(project([part("s")], { s: skill }), language), tool.progress.replace("{{action}}", activity.actions.skill))
    assert.equal(replyDuration(1000, language), activity.seconds.replace("{{count}}", "1"))
    assert.equal(Object.keys(activity.actions).length, 41)
    assert.deepEqual(Object.keys(activity.stage), ["session", "skill", "files", "resources"])
    for (const key of ["working", "thinking", "replying", "waiting", "awaitingApproval", "awaitingInput"]) assert.ok(activity[key]?.trim())
  }
})
