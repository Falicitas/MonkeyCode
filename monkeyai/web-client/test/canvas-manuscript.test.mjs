import assert from "node:assert/strict"
import test from "node:test"
import { canvasSnapshot } from "../src/lib/device-canvas.ts"
import { designStyleWriter } from "../src/lib/device-design-style.ts"
import { manuscriptAction, manuscriptCommand, manuscriptPrompt, reviewedShot } from "../src/lib/canvas-manuscript.ts"

const text = (id, extra = {}) => ({ id, type: "text", x: 0, y: 0, width: 320, height: 240, content: "晨光中的港口", ...extra })
const snapshot = (nodes, revision = 5) => canvasSnapshot({ document: { id: "board", nodes, revision } }, "board")
const planJob = { kind: "plan", id: "video-plan-1", storyboardGroupId: "group", nodeId: "output", status: "pending", dependsOn: ["shot1", "shot2"] }
function boards() {
  const shots = [2, 1].map(n => text("board" + n, { textRole: "storyboard", groupId: "group", content: "时长：2 秒\n船驶离港口。" }))
  const timing = { events: [
    { kind: "action", startMs: 0, endMs: 1500, description: "船离岸", basis: "动作" },
    { kind: "reaction", startMs: 1000, endMs: 2000, description: "挥手", basis: "反应" },
  ] }
  const jobs = [
    { kind: "script", id: "script", nodeId: "script", status: "completed", adoptedContent: "已采用剧本" },
    { kind: "assets", id: "assets", nodeId: "style", status: "completed" },
    ...shots.map(shot => ({ id: "shot" + shot.id.at(-1), nodeId: shot.id, kind: "storyboard", status: "completed",
      order: Number(shot.id.at(-1)), durationMs: 2000, timing, timingReview: { passed: true, content: shot.content, durationMs: 2000, timing, notes: "通过" } })),
  ]
  const root = text("root", { production: { id: "root", kind: "storyboard", revision: 7, jobs } })
  const group = { ...text("group"), type: "group", title: "已改名的组" }
  return { root, jobs, shots, group, nodes: [root, group, text("style"), ...shots] }
}

test("按文稿角色提供单一创建操作，不把分镜、已改名的视频方案或内部记录当成普通稿", () => {
  for (const [textRole, label] of [["note", "生成剧本与分镜"], ["script", "生成视觉设定与分镜"], ["assets", "生成分镜"]]) {
    const source = text("note", { textRole }), view = snapshot([source])
    const action = manuscriptAction(view, source.id)
    assert.equal(action.label, label)
    assert.deepEqual(manuscriptCommand(view, action.request, "operation"), { root_id: "note", action: "create_storyboards",
      operation_id: "operation", expected_source_content: source.content })
    assert.equal(source.production, undefined)
    assert.throws(() => manuscriptCommand(snapshot([{ ...source, content: "改稿" }]), action.request, "operation"), /变化/)
  }
  const { nodes, jobs } = boards()
  jobs.push(planJob)
  nodes.push(text("output", { title: "自定义的方案名称" }), text("internal", { sourceNodeId: "a", production: { id: "internal", source: { nodeId: "a" } } }))
  for (const id of ["board1", "output", "internal"]) assert.equal(manuscriptAction(snapshot(nodes), id), undefined)
  for (const patch of [{ locked: true }, { content: " " }, { content: "a".repeat(20001) }])
    assert.equal(manuscriptAction(snapshot([text("a", patch)]), "a").request, undefined)
})

test("视频制作方案必须唯一匹配当前分镜组，剧本、视觉设定、正文和时长复核缺一不可", () => {
  const { nodes } = boards(), before = snapshot(nodes)
  const action = manuscriptAction(before, "group")
  assert.equal(action.label, "生成视频制作方案")
  assert.deepEqual(manuscriptCommand(before, action.request, "root"), { action: "prepare_video_plan", root_id: "root", group_id: "group", expected_revision: 7 })
  for (const change of [f => { f.group.locked = true }, f => { f.root.locked = true }, f => { f.shots[0].hidden = true },
    f => { f.shots[0].content += "修改" }, f => { delete f.jobs[0].adoptedContent }, f => { f.jobs[1].status = "pending" },
    f => { delete f.jobs[2].timingReview }, f => { f.jobs[2].timingReview.passed = false }, f => { f.jobs[2].inputContent = "外部来源" },
    f => { f.nodes.push({ ...f.root, id: "ambiguous" }) }, f => { f.nodes.push(text("unrelated", { groupId: "group" })) }]) {
    const fixture = boards()
    change(fixture)
    assert.equal(manuscriptAction(snapshot(fixture.nodes), "group")?.request, undefined)
  }
})

test("同一时段并行事件不能掩盖空档，重复或不一致的时长行不放行", () => {
  const { jobs, shots } = boards(), job = jobs[2], content = shots[0].content
  assert.ok(reviewedShot(job, content))
  for (const body of [content + "\n时长：2 秒", "时长：3 秒", "镜头持续 2 秒"]) {
    assert.equal(reviewedShot({ ...job, timingReview: { ...job.timingReview, content: body } }, body), false)
  }
  job.timing.events[1].startMs = 1700
  assert.equal(reviewedShot(job, content), false)
  job.timing.events[1].startMs = 1500
  job.timing.events[1].endMs = 2100
  assert.equal(reviewedShot(job, content), false)
})

test("仅恢复本次方案的真实任务标识，镜序、组或任务不匹配均不发消息", () => {
  const f = boards(), request = manuscriptAction(snapshot(f.nodes), "group").request
  f.jobs.push(structuredClone(planJob))
  f.root.production.revision++
  const read = () => manuscriptPrompt(snapshot(f.nodes, 6), request, "root", 8)
  assert.match(read(), /group_id="group"，job_id="video-plan-1"/)
  assert.ok(read().includes("不创建视频操作、图片/视频任务"))
  f.jobs.at(-1).dependsOn.reverse()
  assert.equal(read(), undefined)
  f.jobs.at(-1).dependsOn.reverse()
  f.jobs.at(-1).storyboardGroupId = "other"
  assert.equal(read(), undefined)
})

function setup(t, plan = false) {
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage"), stored = new Map()
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key),
  } })
  t.after(() => { if (old) Object.defineProperty(globalThis, "localStorage", old); else delete globalThis.localStorage })
  const nodes = plan ? boards().nodes : [text("source")]
  const view = snapshot(nodes), request = manuscriptAction(view, plan ? "group" : "source").request
  const posts = [], reads = [], sends = []
  const state = { allowed: true, lose: false, loseQueue: false, stale: false, document: { id: "board", nodes, revision: 5 } }
  const gate = { allowed: () => state.allowed, send: async (id, message) => {
    sends.push({ id, message })
    if (state.loseQueue) throw new Error("消息断线")
  } }
  const channel = { canWrite: true, design: { supports: () => true, maxBytes: 32768 }, historyFiles: { serverId: "server" },
    interactions: { current: () => state.pending, reported: () => undefined },
    request: async (method, args) => {
      assert.equal(method, "_monkeyai/operations/get")
      reads.push(args.operationId)
      return state.record
    },
    readDesign: async (name, args) => {
      assert.equal(name, "canvas_get")
      assert.equal(args.sessionId, "s")
      state.beforeRead?.()
      if (state.stale) return { document: { ...state.document, revision: 5 } }
      return { document: state.document }
    } }
  const connect = () => designStyleWriter(channel, "user", "machine", () => "test", new AbortController().signal).manuscript
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const body = JSON.parse(init.body), args = body.params.arguments
    posts.push(body)
    const next = structuredClone(nodes), rootId = plan ? "root" : args.operation_id
    if (plan) { next[0].production.revision++; next[0].production.jobs.push(planJob) }
    else next.push(text(rootId, { sourceNodeId: "source", production: { kind: "storyboard", id: rootId, revision: 0,
      source: { nodeId: "source", content: args.expected_source_content }, jobs: [] } }))
    state.document = { id: "board", nodes: next, revision: 6 }
    const production = next.find(n => n.id === rootId).production
    state.record = { version: 1, operationId: body.id, method: "_monkeyai/capabilities/invoke", sessionId: "s", state: "completed",
      target: { userId: "user", machineId: "machine", serverId: "server" }, result: { sessionId: "s", tool: body.params.name, server: "monkeyai-design",
        value: { canvas: true, revision: 6, value: { root_id: rootId, revision: production.revision, production } } } }
    if (state.lose) throw new Error("命令断线")
    return Response.json({ jsonrpc: "2.0", id: body.id, result: { structuredContent: { operation: state.record } } })
  })
  return { connect, posts, reads, sends, gate, state, stored, input: { request, snapshot: view } }
}

for (const plan of [false, true]) test((plan ? "分镜组方案" : "白板分镜") + "按版本提交，成功回读后只发送一条文稿指令，不重复启动", async t => {
  const f = setup(t, plan), flow = f.connect()
  const first = flow.run("s", "board", f.gate, f.input)
  await assert.rejects(flow.run("s", "board", f.gate, f.input), /正在处理/)
  assert.equal(await first, "completed")
  assert.equal(f.posts.length, 1)
  const { name, arguments: args, _meta } = f.posts[0].params
  assert.equal(name, "canvas_production")
  assert.equal(_meta.monkeyaiOperation.expectedRevision, 5)
  assert.equal(args.action, plan ? "prepare_video_plan" : "create_storyboards")
  assert.equal(f.sends.length, 1)
  assert.match(f.sends[0].message, /short-drama-storyboard-workflow/)
  if (plan) assert.match(f.sends[0].message, /job_id="video-plan-1"/)
  else {
    assert.ok(f.sends[0].message.includes(args.operation_id))
    assert.ok(!f.sends[0].message.includes(args.expected_source_content))
    assert.equal(args.root_id, "source")
    assert.notEqual(args.operation_id, args.root_id)
  }
  assert.equal(f.stored.size, 0)
})

test("未就绪及待确认会话不启动，回执丢失、过期或串设备时不续发或重建", async t => {
  const f = setup(t), run = input => f.connect().run("s", "board", f.gate, input)
  f.state.pending = { kind: "question" }
  await assert.rejects(run(f.input), /无法开始/)
  f.state.pending = undefined
  f.state.allowed = false
  await assert.rejects(run(f.input), /无法开始/)
  assert.equal(f.posts.length, 0)
  f.state.allowed = true
  f.state.lose = true
  await assert.rejects(run(f.input), /命令断线/)
  assert.ok(![...f.stored.values()].join("").includes("晨光中的港口"))
  const saved = f.state.record
  await assert.rejects(run(f.input), /核实/)
  f.state.record = { ...saved, state: "outcome_unknown" }
  assert.equal(await run(), "pending")
  f.state.record = { ...saved, target: { ...saved.target, machineId: "another" } }
  await assert.rejects(run(), /不匹配/)
  f.state.record = saved
  f.state.stale = true
  await assert.rejects(run(), /核实/)
  assert.equal(f.sends.length, 0)
  f.state.stale = false
  assert.equal(await run(), "completed")
  assert.deepEqual(f.reads, Array(4).fill(saved.operationId))
  assert.equal(f.posts.length, 1)
  assert.equal(f.sends.length, 1)
})

test("回读时切换会话不会续发；回到原会话显式核对只使用已保存的根编号", async t => {
  const f = setup(t), flow = f.connect()
  f.state.beforeRead = () => { f.state.allowed = false }
  await assert.rejects(flow.run("s", "board", f.gate, f.input), /无法开始/)
  assert.equal(f.sends.length, 0)
  assert.equal(flow.pending("s", "board"), "record")
  assert.equal(flow.pending("other", "board"), undefined)
  assert.equal(flow.pending("s", "other"), undefined)
  f.state.beforeRead = undefined
  f.state.allowed = true
  assert.equal(await flow.run("s", "board", f.gate), "completed")
  assert.equal(f.posts.length, 1)
  assert.ok(f.sends[0].message.includes(f.posts[0].params.arguments.operation_id))
})

test("回读前文稿已被另一端改写，旧请求结束但不发送过期指令", async t => {
  const f = setup(t), flow = f.connect()
  f.state.beforeRead = () => {
    f.state.document.nodes[0].content = "另一版剧本"
    f.state.document.revision++
  }
  await assert.rejects(flow.run("s", "board", f.gate, f.input), /来源已变化/)
  assert.equal(f.posts.length, 1)
  assert.equal(f.sends.length, 0)
  assert.equal(flow.pending("s", "board"), undefined)
})

test("视频方案回执若来自别组，不能因当前画布已有同名方案而放行", async t => {
  const f = setup(t, true), flow = f.connect()
  f.state.lose = true
  await assert.rejects(flow.run("s", "board", f.gate, f.input), /命令断线/)
  f.state.record = structuredClone(f.state.record)
  f.state.record.result.value.value.production.jobs.at(-1).storyboardGroupId = "other"
  await assert.rejects(flow.run("s", "board", f.gate), /未核实/)
  assert.equal(f.posts.length, 1)
  assert.equal(f.sends.length, 0)
  assert.equal(flow.pending("s", "board"), "record")
})

test("制作消息投递超时只查原队列操作，刷新或重连不再保存记录也不再发消息", async t => {
  const f = setup(t)
  f.state.loseQueue = true
  await assert.rejects(f.connect().run("s", "board", f.gate, f.input), /消息断线/)
  assert.equal(f.connect().pending("s", "board"), "message")
  const id = f.sends[0].id
  f.state.record = { ...f.state.record, operationId: id, method: "_monkeyai/session/queue", clientMessageId: id,
    result: { clientMessageId: id, sessionId: "s", action: "add" } }
  assert.equal(await f.connect().run("s", "board", f.gate), "completed")
  assert.deepEqual(f.reads, [id])
  assert.equal(f.posts.length, 1)
  assert.equal(f.sends.length, 1)
  assert.equal(f.stored.size, 0)
})
