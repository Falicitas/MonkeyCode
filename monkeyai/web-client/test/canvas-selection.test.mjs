import assert from "node:assert/strict"
import test from "node:test"
import { canvasPick, canvasReferences, prepareCanvasInput, refreshCanvasPicks, syncCanvasSelection, toggleCanvasPick } from "../src/lib/canvas-selection.ts"
import { canvasSnapshot } from "../src/lib/device-canvas.ts"
import { sendMessage } from "../src/lib/device-workspace.ts"

const box = { x: 0, y: 0, width: 100, height: 100 }
const nodes = [
  { ...box, id: "a", type: "image", title: "封面", source: "assets/images/a.png" },
  { ...box, id: "b", type: "text", title: "标题", content: "本地预览" },
  { ...box, id: "c", type: "html", title: "首页", empty: true },
]
const result = { document: { id: "board", nodes } }
const items = canvasSnapshot(result, "board").items
const fileRef = { serverId: "server", machineId: "device", userId: "u", sessionId: "s", path: ".monkeyai/design/board/assets/images/a.png" }
const source = { name: "封面", canvasNodeId: "a", fileRef }
function fixture() {
  const calls = []
  const channel = {
    canWrite: true, uploads: {}, fileGrant: true, design: { supports: () => true },
    historyFiles: { serverId: "server", machineId: "device", userId: "u", references: true },
    readDesign: async (name, args) => {
      calls.push([name, args])
      if (name === "canvas_get") return result
      const { sessionId, ...selection } = args
      return { selection }
    },
    styleWriter: { sources: async (session, ids) => { calls.push(["sources", session, ids]); return [source] } },
    request: async (method, params) => { calls.push([method, params]); return { sessionId: "s" } },
  }
  return { calls, channel }
}

test("单选、切换、多选、逐项移除不修改画布，分组及制作记录不成为引用", () => {
  const a = toggleCanvasPick([], items[0], false)
  const both = toggleCanvasPick(a, items[1], true)
  assert.deepEqual(both.map(n => n.id), ["a", "b"])
  assert.deepEqual(toggleCanvasPick(both, items[1], true), a)
  assert.deepEqual(toggleCanvasPick(a, items[0], false), [])
  assert.deepEqual(toggleCanvasPick(a, items[1], false), [canvasPick(items[1])])
  assert.equal(canvasPick({ ...items[0], type: "group" }), undefined)
  const production = { ...nodes[1], production: { id: "b", source: { nodeId: "root" } }, sourceNodeId: "root" }
  assert.equal(canvasSnapshot({ document: { id: "board", nodes: [production] } }, "board").items.length, 0)
  assert.equal(items.length, 3)
})

test("快速切换时选区按顺序同步；最后移除时显式发送空选区", async () => {
  const { channel, calls } = fixture()
  const gate = Promise.withResolvers(), read = channel.readDesign
  channel.readDesign = async (method, args) => { const answer = read(method, args); await gate.promise; return answer }
  const first = syncCanvasSelection(channel, "s", [canvasPick(items[1])])
  const second = syncCanvasSelection(channel, "s", [])
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 1)
  gate.resolve()
  await Promise.all([first, second])
  assert.deepEqual(calls, [
    ["canvas_select", { sessionId: "s", nodeIds: ["b"], focusedNodeId: "b" }],
    ["canvas_select", { sessionId: "s", nodeIds: [] }],
  ])
})

test("同步后按真实队列字段发送节点及同会话图片，正文不拼接元数据", async () => {
  const { channel, calls } = fixture(), picks = items.map(canvasPick)
  const input = await prepareCanvasInput(channel, "s", "board", picks)
  await sendMessage(channel, "s", "调整颜色", [], input.attachments, "message", [], input.canvasNodes)
  assert.deepEqual(calls.map(c => c[0]), ["canvas_get", "canvas_select", "sources", "_monkeyai/session/queue"])
  assert.deepEqual(calls[2], ["sources", "s", ["a"]])
  const params = calls.at(-1)[1]
  assert.deepEqual(params.canvasNodes, canvasReferences(picks))
  assert.deepEqual(params.canvasNodes[1], { id: "b", title: "标题", nodeType: "text" })
  assert.deepEqual(params.attachments, [{ name: "封面", fileRef }])
  assert.equal(params.text, "调整颜色")
})

test("失效节点、错选回执、缺图和跨设备文件都不能进入队列", async () => {
  const { channel, calls } = fixture(), picks = [canvasPick(items[0])]
  await assert.rejects(prepareCanvasInput(channel, "s", "board", [{ ...picks[0], id: "deleted" }]))
  for (const patch of [{ sessionId: "wrong" }, { machineId: "wrong" }, { userId: "wrong" }, { serverId: "wrong" },
    { path: ".monkeyai/design/board/assets/images/b.png" }, { path: ".monkeyai/design/board/../hidden.png" }]) {
    channel.styleWriter.sources = async () => [{ ...source, fileRef: { ...fileRef, ...patch } }]
    await assert.rejects(prepareCanvasInput(channel, "s", "board", picks))
  }
  channel.styleWriter.sources = async () => []
  await assert.rejects(prepareCanvasInput(channel, "s", "board", picks))
  channel.readDesign = async name => name === "canvas_get" ? result : { selection: { nodeIds: ["b"] } }
  await assert.rejects(prepareCanvasInput(channel, "s", "board", picks), /选区/)
  assert.ok(!calls.some(c => c[0] === "_monkeyai/session/queue"))
})

test("分组归属只作本地校验，不在队列中透传；其他端移入分组后不可沿用旧引用", async () => {
  const { channel, calls } = fixture()
  const original = [canvasPick(items[1])]
  const after = { document: { id: "board", nodes: [{ ...box, type: "group", id: "g" }, { ...nodes[1], groupId: "g" }] } }
  const read = channel.readDesign
  channel.readDesign = async (name, args) => name === "canvas_get" ? after : read(name, args)
  const current = canvasSnapshot(after, "board").items
  assert.equal(refreshCanvasPicks(original, current), original)
  await assert.rejects(prepareCanvasInput(channel, "s", "board", original), /已变化/)
  assert.deepEqual(calls, [])
  const picked = canvasPick(current[1])
  assert.equal(picked.groupId, "g")
  const input = await prepareCanvasInput(channel, "s", "board", [picked])
  assert.deepEqual(input.canvasNodes, [{ id: "b", title: "标题", nodeType: "text" }])
})
