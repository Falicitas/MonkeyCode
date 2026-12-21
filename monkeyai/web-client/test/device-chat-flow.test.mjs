import assert from "node:assert/strict"
import test from "node:test"
import i18n from "i18next"
import schedule from "../src/i18n/schedule.json" with { type: "json" }
import { errorSummary, friendlyError, isModelAuthError } from "../src/lib/device-chat-errors.ts"
import {
  readHistory,
  currentHistoryResult,
  finalReplyIndex,
  readJoinedHistory,
  mergeLatest,
  transcriptChunk,
  transcriptFeed,
  queueOnlyNotice,
  needsHistoryForState,
  dispatchHistoryNotice,
  sessionFieldFeed,
  appendTranscriptChunk,
  replyActivity,
  traceToolState,
  traceToolSummary,
} from "../src/lib/device-workspace.ts"
import { parseUserMarkdown } from "../src/lib/device-user-markdown.ts"

test("工具详情和执行步骤只在原读取上下文内复用；重连时旧内容和失败状态都失效", () => {
  const reader = { channel: {}, session: "s" }
  for (const value of [null, { output: "旧输出" }, [{ type: "text", text: "旧步骤" }]]) {
    const result = { reader, id: "a", value }
    assert.equal(currentHistoryResult(result, reader, "a"), value)
    assert.equal(currentHistoryResult(result, null, "a"), undefined)
    assert.equal(currentHistoryResult(result, { ...reader, channel: {} }, "a"), undefined)
    assert.equal(currentHistoryResult(result, { ...reader, session: "other" }, "a"), undefined)
    assert.equal(currentHistoryResult(result, reader, "b"), undefined)
  }
})

test("同一轮输入、思考、工具、用量和队列通知不回读历史，结束时才核对", () => {
  const feed = transcriptFeed(), fields = sessionFieldFeed()
  fields.snapshot({id:"s", status:"idle", goal:null}, 10)
  feed.snapshot(10)
  let view = {messages:[], older:null}, state, reads = 0
  const notify = (method, params) => {
    if (dispatchHistoryNotice(method, {sessionId:"s", ...params}, "s", feed,
      c => {view = appendTranscriptChunk(view,c)}, p => {state = fields.update(p) ?? state}, false)) reads++
  }
  notify("_monkeyai/session/message", {eventSeq:11, message:{id:"u", role:"user", queueMessageId:"q", parts:[{type:"text", text:"你好"}]}})
  notify("_monkeyai/session/state", {eventSeq:12,state:{status:"running"}})
  for (let i=0;i<10;i++) {
    const _meta = {messageId:"a", eventSeq:20+i*3, updateIndex:0}
    notify("session/update", {_meta,update:{sessionUpdate:"agent_thought_chunk",content:{type:"text",text:"想"}}})
    notify("session/update", {_meta:{..._meta,eventSeq:_meta.eventSeq+1},update:{sessionUpdate:"tool_call_update",toolCallId:"t"+i,status:"completed"}})
    notify("session/update", {_meta:{eventSeq:_meta.eventSeq+2},update:{sessionUpdate:"usage_update",used:100+i,size:1000}})
    notify("_monkeyai/session/tool_summary", {summary:"完成",toolCallIds:["t"+i]})
  }
  notify("_monkeyai/session/state", {eventSeq:60,queueChanged:true,state:{}})
  assert.equal(reads,0)
  assert.equal(view.messages[0].queueMessageId,"q")
  assert.equal(view.messages[1].parts.length,20)
  assert.equal(state.turn.modelState.context.used,109)
  notify("_monkeyai/session/state", {eventSeq:62,finish:true,state:{status:"idle"}})
  assert.equal(reads,1)
  assert.equal(state.status,"idle")
  notify("_monkeyai/session/history_changed",{eventSeq:65})
  assert.equal(reads,2)
})

test("慢历史页不覆盖读取期间已推送的执行状态和消息", () => {
  const fields = sessionFieldFeed(), feed = transcriptFeed()
  feed.reading()
  fields.update({state:{status:"running"},eventSeq:14})
  const user = {id:"u", role:"user", parts:[{type:"text",text:"你好"}]}
  feed.message({sessionId:"s",eventSeq:12,message:user},"s",()=>{})
  assert.equal(fields.snapshot({status:"idle"},11).status,"running")
  assert.equal(fields.update({state:{status:"idle"},eventSeq:13}),undefined)
  assert.equal(feed.snapshot(11)[0].message.text,"你好")
})

test("历史请求期间的重复通知不重绘，晚于快照的片段不丢失", () => {
  const feed = transcriptFeed(), rendered = []
  feed.reading()
  for (const [seq, index] of [[1,0], [1,0], [2,0], [2,1]]) {
    assert.equal(feed.update({ _meta: { messageId: "a", eventSeq: seq, updateIndex: index }, update: {sessionUpdate:"agent_message_chunk", content:{type:"text", text:"字"}} }, c => rendered.push(c)), true)
  }
  assert.equal(rendered.length, 3)
  assert.deepEqual(feed.snapshot(1).map(c => [c.seq,c.index]), [[2,0],[2,1]])
  assert.equal(queueOnlyNotice({queueChanged:true, state:{}, finish:false}), true)
  assert.equal(queueOnlyNotice({queueChanged:true, state:{status:"idle"}, finish:true}), false)
  for (const state of [{}, {readAt:"now"}, {tasks:[]}, {plan:[]}]) assert.equal(needsHistoryForState({state, eventSeq:2}), false)
  assert.equal(needsHistoryForState({state:{}, stateDeferred:["tasks"]}), true)
  assert.equal(needsHistoryForState({state:{}, finish:true}), true)
})

test("普通流式文字、思考和工具通知足以更新当前消息，不需要历史页", () => {
  const frame = (update, seq) => transcriptChunk({ update, _meta: { messageId: "a", eventSeq: seq, updateIndex: 0 } })
  const chunk = (kind, text) => ({ sessionUpdate: kind, content: { type: "text", text } })
  const updates = [chunk("agent_thought_chunk", "思考"), chunk("agent_message_chunk", "你"), chunk("agent_message_chunk", "好"),
    {sessionUpdate:"tool_call", toolCallId:"t", name:"Read", status:"pending"},
    {sessionUpdate:"tool_call_update", toolCallId:"t", name:"Read", status:"completed", rawOutput:"结果"}]
  const view = updates.map(frame).reduce(appendTranscriptChunk, { messages: [], older: "旧页" })
  assert.equal(view.older, "旧页")
  assert.equal(view.messages.length, 1)
  const [thought, reply, tool] = view.messages[0].parts
  assert.deepEqual([thought.text, reply.text, tool.status, tool.output], ["思考", "你好", "completed", "结果"])
  assert.equal(view.messages[0].parts.length, 3)
  assert.equal(frame({ ...chunk("agent_message_chunk", "出错"), _meta: { reason: "错误" } }, 9), undefined)
})

test("仅结束的助手答复可折叠过程，工具结束和会话空闲不代表回复结束", async () => {
  const history = async () => ({
    session: { id: "s", status: "idle" },
    toolCalls: { t: { title: "查找", status: "completed", output: "结果" } },
    messages: [
      {
        id: "a",
        role: "assistant",
        parts: [
          { type: "tool_call", toolCallId: "t" },
          { type: "error", reason: "异常" },
          { type: "text", text: "答复" },
        ],
      },
    ],
  })
  const {
    messages: [msg],
  } = await readHistory({ history }, "s")
  assert.deepEqual(
    msg.parts.map((p) => p.type),
    ["tool_call", "error", "text"]
  )
  assert.equal(msg.parts[0].output, "结果")
  assert.equal(finalReplyIndex(msg, false), 0)
  const ended = { ...msg, endedAt: 1000 }
  assert.equal(finalReplyIndex(ended, false), 2)
  assert.equal(finalReplyIndex(ended, true), 0)
  assert.equal(
    finalReplyIndex({ ...ended, parts: [...ended.parts, msg.parts[0]] }, false),
    0
  )
})
test("用户正文保留列表与链接原文，围栏代码不解析标题", () => {
  const blocks = parseUserMarkdown(
    "- [条目](地址)\n## 标题\n~~~js\n# 注释\n~~~"
  )
  assert.equal(blocks[0].lines[0][0].text, "- [条目](地址)")
  assert.equal(blocks[1].type, "heading")
  assert.equal(blocks[2].text, "# 注释")
})

test("重连跨过多页：补到已读区间，保留手动上翻的旧页，状态以最新快照为准", async () => {
  const ids = (a, b) =>
    Array.from({ length: b - a + 1 }, (_, i) => String(a + i))
  const calls = []
  const ch = {
    history: async (_id, cursor) => {
      calls.push(cursor)
      const end = cursor ? Number(cursor) : 135
      return {
        session: { id: "s", status: cursor ? "idle" : "running" },
        olderCursor: String(end - 30),
        messages: ids(end - 29, end).map((id) => ({
          id,
          role: "assistant",
          parts: [],
        })),
      }
    },
  }
  const fresh = await readJoinedHistory(
    ch,
    "s",
    new Set(ids(31, 60)),
    new AbortController().signal
  )
  const previous = { messages: ids(11, 60).map((id) => ({ id })), older: "10" }
  const joined = mergeLatest(previous, fresh)
  assert.deepEqual(calls, [undefined, "105", "75"])
  assert.deepEqual(
    joined.messages.map((m) => m.id),
    ids(11, 135)
  )
  assert.equal(joined.older, "10")
  assert.equal(fresh.status, "running")
})
test("补页游标循环不发布残缺时间线，后续刷新可重试", async () => {
  const ch = {
    history: async () => ({
      session: { id: "s" },
      messages: [],
      olderCursor: "same",
    }),
  }
  await assert.rejects(
    readJoinedHistory(ch, "s", new Set(["old"]), new AbortController().signal),
    /游标/
  )
})

test("完成的工具行不重复报状态，有记录才可展开；进行态区分实时、历史和断线", () => {
  const file = { name: "Read", status: "completed" }
  for (const live of [true, false]) {
    const done = traceToolState(file, [], live, false)
    assert.equal(done.status, "completed")
    assert.equal(done.notice, "")
    assert.equal(done.expandable, false)
    assert.equal(traceToolState({ ...file, output: "结果" }, [], live, false).expandable, true)
    assert.equal(traceToolState({ ...file, status: "failed" }, [], live, false).notice, "失败")
  }
  for (const [status, label] of [["pending", "等待执行"], ["in_progress", "执行中"]]) {
    const step = { ...file, status }
    assert.equal(traceToolState(step, [], true, true).notice, label)
    assert.equal(traceToolState(step, [], true, false).notice, "未完成")
    assert.equal(traceToolState(step, [], false, true).notice, "上次同步时：" + label)
  }
})

test("成功批次不重复显示状态，子项失败不被掩盖，父程序失败不误标成功子项", () => {
  const batch = { name: "ExecuteCode", status: "completed" }
  const read = { name: "Read", status: "completed", input: { file_path: "a.txt" } }
  const failed = { name: "Bash", status: "failed" }
  const row = (...children) => traceToolState(batch, children, false, false)
  assert.equal(row(read).shown, read)
  assert.equal(row(read).grouped, false)
  assert.equal(row(read, read).notice, "")
  assert.equal(row(read, read).expandable, true)
  assert.equal(row(failed).notice, "失败")
  assert.equal(row(read, failed).notice, "1 项失败")
  const parent = { ...batch, status: "failed", output: "程序错误" }
  const result = traceToolState(parent, [read], true, false)
  assert.equal(result.shown, parent)
  assert.equal(result.grouped, true)
  assert.equal(result.notice, "失败")
  assert.equal(read.status, "completed")
})

test("执行行优先展示文件名和脚本名，保留完整路径供核对", () => {
  const path = "/workspace/" + "long-folder/".repeat(20) + "季度 报表.py"
  assert.deepEqual(traceToolSummary({ name: "Read", title: "Read " + path }), {
    action: "读取文件", target: "季度 报表.py", fullTarget: path,
  })
  const windows = "C:\\项目\\报告.txt"
  assert.deepEqual(traceToolSummary({ name: "Edit", title: "Edit", input: { file_path: windows } }), {
    action: "修改文件", target: "报告.txt", fullTarget: windows,
  })
  const command = "python3 '" + path + "' --preview"
  const call = { name: "Bash", title: "Bash " + command }
  assert.deepEqual(traceToolSummary(call), { action: "执行命令", target: "季度 报表.py", fullTarget: path })
  assert.deepEqual(traceToolSummary({ ...call, input: { command, description: "检查报表" } }), {
    action: "检查报表", target: "季度 报表.py", fullTarget: path,
  })
})

test("执行行不把普通文件参数当作脚本，也不覆盖自定义标题或技能目标", () => {
  for (const command of ["cat /foo.py", "python -c 'print(1)' /foo.py", "python a.py && node b.js"]) {
    assert.deepEqual(traceToolSummary({ name: "Bash", title: "Bash " + command }), {
      action: "执行命令", target: command,
    })
  }
  assert.deepEqual(traceToolSummary({ name: "Custom", title: "同步日历", input: { description: "其他" } }), {
    action: "同步日历", target: "",
  })
  assert.deepEqual(traceToolSummary({ name: "Skill", title: "Skill", input: { skill: "design" } }), {
    action: "使用技能", target: "design",
  })
})

test("模型鉴权错误复用已有状态，保留原始详情，不把连接器或日志中的 401 当成模型错误", async () => {
  const zh = schedule["zh-CN"]
  await i18n.init({ lng: "zh-CN", resources: { "zh-CN": { schedule: zh } } })
  for (const reason of ["upstream_unauthorized", "CodedError: upstream_unauthorized: forbidden",
    "API error 401: Unauthorized", "API error 403: Forbidden",
    "模型服务拒绝了这次请求（鉴权失败），请检查模型配置里的密钥。"]) {
    assert.equal(isModelAuthError(reason), true)
    assert.equal(friendlyError(reason), zh.upstream_unauthorized)
    assert.equal(errorSummary(reason), zh.upstream_unauthorized)
  }
  for (const reason of ["mcp_upstream_unauthorized", "unauthorized", "日志: API error 401", "API error 429", "upstream_unauthorized_other"]) {
    assert.equal(isModelAuthError(reason), false)
    assert.equal(friendlyError(reason), reason)
  }
  const rawError = 'API error 403: {"error":{"message":"Forbidden"}}'
  const page = await readHistory({ history: async () => ({
    session: { id: "s", status: "error", lastError: "upstream_unauthorized", lastErrorInTranscript: true },
    messages: [{ id: "m", role: "assistant", parts: [{ type: "error", reason: "upstream_unauthorized", rawError }] }],
  }) }, "s")
  assert.equal(page.sessionError, "")
  assert.equal(page.messages[0].parts[0].raw, rawError)
})

test("运行提示只使用末条未结束的助手消息；快照标记正文已有错误时不重复展示", async () => {
  const tool = {
      type: "tool_call",
      name: "Read",
      status: "in_progress",
      title: "读取文件",
    },
    last = { role: "assistant", parts: [tool, { type: "text" }] }
  assert.equal(replyActivity("running", last), "正在读取文件…")
  assert.equal(
    replyActivity("running", { ...last, parts: [{ type: "thought" }] }),
    "正在思考…"
  )
  assert.equal(
    replyActivity("running", { ...last, parts: [{ type: "text" }] }),
    "正在回复…"
  )
  assert.equal(
    replyActivity("running", { ...last, endedAt: 100 }),
    "正在调用模型…"
  )
  assert.equal(replyActivity("idle", last), "")
  for (const inBody of [false, true]) {
    const ch = {
      history: async () => ({
        session: {
          id: "s",
          status: "error",
          lastError: "读取失败",
          lastErrorInTranscript: inBody,
        },
        messages: [],
      }),
    }
    assert.equal(
      (await readHistory(ch, "s")).sessionError,
      inBody ? "" : "读取失败"
    )
  }
})
