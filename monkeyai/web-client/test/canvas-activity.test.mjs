import assert from "node:assert/strict"
import test from "node:test"
import { canvasActivity, canvasRevealTarget, canvasRevealTracker, matchesCanvas } from "../src/lib/canvas-activity.ts"
import { appendTranscriptChunk, readHistory, transcriptChunk } from "../src/lib/device-workspace.ts"

const user = { id: "u", role: "user", parts: [] }
const nodes = [{ id: "page", type: "html" }, { id: "hero", type: "image" }]
const activity = (name, input, status = "in_progress", cwd = "/work") => canvasActivity([
  user, { id: "a", role: "assistant", parts: [{ type: "tool_call", id: "t", name, input, status }] },
], "exec", cwd, "board")

test("只识别已经开始或快速完成的画布写入；读取、等待授权、失败和导出不触发展开", () => {
  const name = "mcp__monkeyai-canvas__canvas_create_image"
  for (const status of ["in_progress", "completed"]) assert.ok(activity(name, {}, status).direct)
  for (const status of ["pending", "failed", "cancelled"]) assert.equal(activity(name, {}, status).direct, false)
  for (const read of ["canvas_get_document", "canvas_get_selection", "design_await_style_choice", "canvas_export_pptx", "Read", "ExecuteCode"])
    assert.equal(matchesCanvas(activity(read), nodes), false)
  assert.equal(activity("canvas_production", { action: "read" }).direct, false)
  assert.equal(activity("canvas_production", { action: "create_storyboards" }).direct, true)
  assert.equal(activity("canvas_capture_preview", { include_node_ids: [] }).direct, false)
  assert.equal(activity("canvas_capture_preview", { include_node_ids: ["hero"] }).direct, true)
})

test("生成媒体须锚定当前画布，写入文件须属于工作区内已有页面", () => {
  for (const name of ["media_edit_image", "media_generate_image", "media_generate_video"]) {
    assert.equal(matchesCanvas(activity(name), nodes), false)
    assert.equal(matchesCanvas(activity(name, { anchor_node_id: "missing" }), nodes), false)
    assert.ok(matchesCanvas(activity(name, { anchor_node_id: "hero" }), nodes))
  }
  const file = ".monkeyai/design/board/artifacts/page/style.css"
  for (const path of [file, "./" + file, "/work/" + file, "file:///work/" + file]) {
    const current = activity("Edit", { file_path: path })
    assert.ok(matchesCanvas(current, nodes))
    assert.deepEqual(current.editing, ["page"])
  }
  assert.ok(matchesCanvas(activity("Write", { file_path: "C:\\Work\\" + file }, "in_progress", "c:\\work"), nodes))
  for (const path of ["/other/" + file, "../" + file, file.replace("board", "other"), file.replace("page", "hero"), file.replace("page", "page2")])
    assert.equal(matchesCanvas(activity("Write", { file_path: path }), nodes), false)
  const patch = activity("apply_patch", { patch: "*** Begin Patch\n*** Update File: " + file + "\n*** End Patch" }, "completed")
  assert.ok(matchesCanvas(patch, nodes))
  assert.deepEqual(patch.editing, [])
})

test("会话历史只取最新用户轮次，包含挂在该轮工具下的子调用", async () => {
  const page = await readHistory({ history: async () => ({ session: { id: "s" },
    messages: [user, { id: "a", role: "assistant", parts: [{ type: "tool_call", toolCallId: "parent" }] }],
    toolCalls: { parent: { name: "Agent", status: "in_progress" },
      child: { parentToolCallId: "parent", name: "canvas_create_text", status: "completed" } },
  }) }, "s")
  assert.ok(canvasActivity(page.messages, "exec", "/work", "board").direct)
  const next = canvasActivity([...page.messages, { ...user, id: "next" }], "exec", "/work", "board")
  assert.equal(next.turn, "next")
  assert.equal(next.direct, false)
  assert.equal(canvasActivity([], undefined, "/work", "board"), undefined)
})

test("流式工具回执只更新状态时仍可识别原始目标，结束后解除占用", () => {
  const updates = [
    { sessionUpdate: "tool_call", status: "pending", name: "Edit", rawInput: { file_path: ".monkeyai/design/board/artifacts/page/index.html" } },
    { sessionUpdate: "tool_call_update", status: "in_progress" },
    { sessionUpdate: "tool_call_update", status: "completed" },
  ]
  let view = { messages: [user], older: null }
  const states = updates.map((update, index) => {
    const chunk = transcriptChunk({ _meta: { messageId: "a", eventSeq: index + 1, updateIndex: 0 }, update: { ...update, toolCallId: "call" } })
    view = appendTranscriptChunk(view, chunk)
    return canvasActivity(view.messages, "exec", "/work", "board")
  })
  assert.deepEqual(states.map(s => matchesCanvas(s, nodes)), [false, true, true])
  assert.deepEqual(states.map(s => s.editing), [[], ["page"], []])
  assert.notEqual(states[1].signature, states[2].signature)
})

test("宽屏并排打开，窄屏或文件面板打开时只标记入口，已开的画布保持不变", () => {
  assert.equal(canvasRevealTarget(false, false, false), "panel")
  assert.equal(canvasRevealTarget(false, true, false), "notice")
  assert.equal(canvasRevealTarget(false, false, true), "notice")
  assert.equal(canvasRevealTarget(true, false, true), "keep")
})

test("每轮只自动展开一次，手动收起后暂停恢复也不抢回；旧轮迟到结果不影响新轮", () => {
  const tracker = canvasRevealTracker()
  assert.equal(tracker.observe("board", "old", false), false)
  assert.ok(tracker.observe("board", "u", true))
  assert.ok(tracker.observe("board", "u", false))
  assert.ok(tracker.consume("board", "u"))
  assert.equal(tracker.observe("board", "u", true), false)
  assert.ok(tracker.observe("board", "next", true))
  assert.equal(tracker.consume("board", "u"), false)
  assert.ok(tracker.consume("board"))
  assert.equal(tracker.consume("board", "next"), false)
  assert.ok(tracker.observe("other", "next", true))
})
