import test from "node:test"
import assert from "node:assert/strict"
import { bindProduction, productionCommand, productionDocument } from "../src/lib/canvas-production.ts"
import { durationForProvider } from "../src/lib/canvas-duration.ts"
import { designStyleWriter } from "../src/lib/device-design-style.ts"
import { createDeviceInteractions } from "../src/lib/device-interactions.ts"

const review = { header: "剧本采用", question: "采用这版剧本？", multiSelect: false,
  options: [{ label: "采用剧本并继续", description: "只继续文稿创作" }, { label: "需要修改", description: "修改剧本" }] }
const length = { header: "目标片长", question: "是否采用建议时长？", multiSelect: false,
  options: [{ label: "10 秒", description: "" }, { label: "暂不确认", description: "" }] }
const answer = (q = review, input) => ({ answers: [{ header: q.header, question: q.question,
  selected: [input ?? q.options[0].label], ...(input !== undefined && { custom: true }) }] })
function fixture(q = review) {
  const script = { id: "screenplay", type: "text", title: "开场", content: "晨光。" }
  const pending = { id: "confirm", kind: q === review ? "script_review" : "duration", revision: 3,
    fingerprint: "a".repeat(64), questions: [structuredClone(q)], jobIds: ["job"] }
  const production = { kind: "storyboard", revision: 3, confirmation: pending,
    jobs: [{ id: "job", nodeId: script.id, kind: "script", status: "completed" }],
    durationRecommendation: { sourceNodeId: script.id, sourceContent: script.content, recommendedDurationMs: 10000,
      notes: "保留停顿", timing: { events: [
        { kind: "action", startMs: 0, endMs: 8000, description: "日出", basis: "延时" },
        { kind: "dialogue", startMs: 1000, endMs: 6000, description: "旁白", basis: "语速" },
      ] } } }
  const root = { type: "text", id: "root", production }
  const document = { id: "board", revision: 7, nodes: [root, script] }
  const bind = (asked = [q]) => bindProduction(productionDocument({ document }, "board", "s").nodes, asked)
  return { bind, root, script, production, pending, document }
}

test("按唯一题目和选项集合匹配，重排和描述差异只使用设备原题，普通问题不绑定", () => {
  const { bind, document, root } = fixture()
  const reordered = { ...review, options: [...review.options].reverse().map(o => ({ label: o.label })) }
  const binding = bind([reordered])
  assert.deepEqual(binding.questions, [review])
  assert.equal(binding.details.content, "晨光。")
  assert.equal(bind([{ ...review, header: "讨论" }]), undefined)
  for (const change of [{ multiSelect: true }, { question: "其他问题" }, { options: [review.options[0], review.options[0]] }])
    assert.throws(() => bind([{ ...review, ...change }]), /变化/)
  document.nodes.push({ ...root, id: "another" })
  assert.throws(() => bind(), /多个/)
})

test("空剧本、过期问题、跨画布与退役媒体授权不能成为制作确认", () => {
  const { script, bind, pending, document } = fixture()
  script.content = "  "
  assert.throws(() => bind(), /剧本/)
  for (const kind of ["payment", "video_settings", "image_review", "segment_start", "segment_revision"]) {
    pending.kind = kind
    assert.throws(() => bind(), /停用/)
  }
  assert.throws(() => productionDocument({ document }, "other", "s"))
  assert.throws(() => productionDocument({ document, sessionId: "other" }, "board", "s"))
  assert.throws(() => bindProduction(new Map(), [review]), /变化/)
})

test("估时取并行事件的最晚结束，核对剧本来源，不接受过期正文或错误时间线", () => {
  const { bind, script, production } = fixture(length)
  assert.equal(bind().details.contentMs, 8000)
  assert.equal(bind().details.recommendedMs, 10000)
  script.content = "改稿"
  assert.throws(() => bind(), /估时/)
  production.jobs[0].adoptedContent = "晨光。"
  assert.equal(bind().details.contentMs, 8000)
  production.durationRecommendation.timing.events[0].endMs = 0
  assert.throws(() => bind(), /估时/)
})

test("完整数值才换算，附加剪辑要求及自定义同名选项保留原值与自定义标志", () => {
  for (const [lang, input, expected] of [["zh-CN", "１分３０秒", "90 s"], ["en-US", "1 minute and 30 seconds", "90 s"],
    ["de-DE", "1.500 s", "1500 s"], ["fr-FR", "1,5 minute", "90 s"], ["ar", "٩٠ ثانية", "90 s"]])
    assert.equal(durationForProvider(input, lang), expected)
  const feedback = "  180 秒改到 60 秒，保留结尾。  "
  assert.deepEqual(productionCommand(fixture(length).bind(), answer(length, feedback).answers, "zh-CN").answers, answer(length, feedback).answers)
  const custom = answer(review, review.options[0].label)
  assert.deepEqual(productionCommand(fixture().bind(), custom.answers, "zh-CN").answers, custom.answers)
})

function setup(t, q = review) {
  const data = fixture(q), stored = new Map(), posts = [], checks = [], replies = [], responses = []
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: k => stored.get(k),
    setItem: (k, v) => stored.set(k, v), removeItem: k => stored.delete(k) } })
  t.after(() => { if (old) Object.defineProperty(globalThis, "localStorage", old); else delete globalThis.localStorage })
  const state = { document: data.document, lost: false, failReply: false, stale: false }
  const version = crypto.randomUUID()
  const connect = (rpcId = 1) => {
    const interactions = createDeviceInteractions({ read: assert.fail, reply: (...args) => replies.push(args),
      request: async (method, args) => {
        assert.equal(method, "_monkeyai/session/interaction/answer")
        responses.push(args)
        if (state.failReply) throw new Error("回答断线")
        return { ...args, state: "resolved" }
      } })
    interactions.receive(rpcId, "_monkeyai/session/question", { sessionId: "s", requestId: "req", questions: [q],
      _meta: { requestId: "req", interactionVersion: version, answerMethod: "_monkeyai/session/interaction/answer" } })
    const controller = new AbortController()
    const channel = { canWrite: true, interactions, historyFiles: { serverId: "server" }, design: { supports: () => true, maxBytes: 4096 },
      readDesign: async (name, args) => {
        assert.equal(name, "canvas_get")
        assert.deepEqual(args, { sessionId: "s" })
        return { document: structuredClone(state.document) }
      },
      request: async (method, args) => { checks.push([method, args]); return state.record } }
    const writer = designStyleWriter(channel, "u", "m", () => "fixture", controller.signal)
    const flow = writer.production("s", "board", interactions.current("s"))
    return { flow, controller, prepare: () => flow.prepare(controller.signal) }
  }
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const body = JSON.parse(init.body)
    posts.push(body)
    const next = structuredClone(state.document)
    next.revision++
    const root = next.nodes[0]
    delete root.production.confirmation
    root.production.revision++
    if (!state.stale) state.document = next
    state.record = { version: 1, operationId: body.id, target: { userId: "u", machineId: "m", serverId: "server" },
      method: "_monkeyai/capabilities/invoke", sessionId: "s", state: "completed", result: { tool: body.params.name,
        sessionId: "s", server: "monkeyai-design", value: { canvas: true, revision: next.revision, value: { root, production: root.production } } } }
    if (state.lost) throw new Error("命令断线")
    return Response.json({ jsonrpc: "2.0", id: body.id, result: { structuredContent: { operation: state.record } } })
  })
  return { ...data, connect, state, posts, checks, replies, responses, stored }
}

test("先复核剧本与最新画布版本，保存制作答案后原问答仍提交用户原值", async t => {
  const { connect, posts, responses, stored, document } = setup(t, length)
  const { prepare, flow } = connect(), { binding } = await prepare()
  document.revision++
  await flow.reply(binding, answer(length, "１分３０秒"), "zh-CN")
  assert.equal(posts.length, 1)
  assert.deepEqual(posts[0].params, { name: "canvas_production", arguments: { sessionId: "s", action: "answer_confirmation",
    root_id: "root", confirmation_id: "confirm", expected_revision: 3, answers: answer(length, "90 s").answers },
    _meta: { monkeyaiOperation: { operationId: posts[0].id, expectedRevision: 8 } } })
  assert.deepEqual(responses[0].response, answer(length, "１分３０秒"))
  assert.equal(stored.size, 0)
})

test("跳过不写制作答案，确认切换、改稿或绑定过期不能提交", async t => {
  const { connect, pending, script, posts, responses } = setup(t)
  const { prepare, flow } = connect(), { binding } = await prepare()
  pending.id = "other"
  await assert.rejects(flow.reply(binding, answer(), "zh-CN"), /变化/)
  await assert.rejects(prepare(), /变化/)
  pending.id = "confirm"
  script.content = "另一版"
  await assert.rejects(flow.reply(binding, answer(), "zh-CN"), /变化/)
  assert.equal(responses.length, 0)
  await flow.reply(binding, { cancelled: true }, "zh-CN")
  assert.deepEqual(responses[0].response, { cancelled: true })
  assert.equal(posts.length, 0)
})

test("断线、未知回执和重连只能核对同一编号，不能改答、取消或重复写入", async t => {
  const { connect, state, posts, checks, responses, stored } = setup(t)
  const { prepare, flow } = connect(), { binding } = await prepare()
  state.lost = true
  const input = answer(review, "保留最后一句")
  const first = flow.reply(binding, input, "zh-CN")
  await assert.rejects(flow.reply(binding, input, "zh-CN"), /正在提交/)
  await assert.rejects(first, /命令断线/)
  assert.ok(![...stored.values()].join("").includes("保留最后一句"))
  const again = connect(2)
  assert.deepEqual(await again.prepare(), { recovering: true, answers: input.answers })
  await assert.rejects(again.flow.reply(undefined, answer(), "zh-CN"), /不一致/)
  await assert.rejects(again.flow.reply(undefined, { cancelled: true }, "zh-CN"), /核实/)
  const record = state.record
  state.record = { ...record, state: "outcome_unknown" }
  await assert.rejects(again.flow.reply(undefined, input, "zh-CN"), /核实/)
  assert.equal(responses.length, 0)
  state.record = record
  await again.flow.reply(undefined, input, "zh-CN")
  assert.deepEqual(checks, Array(2).fill(["_monkeyai/operations/get", { operationId: posts[0].id }]))
  assert.equal(responses.length, 1)
  assert.equal(posts.length, 1)
})

test("普通问题沿用会话答复，不写画布；连接切换后旧的制作问题不再可提交", async t => {
  const { connect, document, posts, responses } = setup(t, { ...review, header: "风格讨论" })
  delete document.nodes[0].production
  const { prepare, flow } = connect()
  assert.equal((await prepare()).binding, undefined)
  const ordinary = answer({ ...review, header: "风格讨论" }, "保留蓝色")
  await flow.reply(undefined, ordinary, "zh-CN")
  assert.deepEqual(responses[0].response, ordinary)
  const old = connect(2)
  await old.prepare()
  old.controller.abort()
  await assert.rejects(old.flow.reply(undefined, ordinary, "zh-CN"), { name: "AbortError" })
  assert.equal(posts.length, 0)
  assert.equal(responses.length, 1)
})

test("即使回执成功也须回读确认已清除；第二段失败沿用原答案编号，不重写制作记录", async t => {
  const { connect, state, posts, responses } = setup(t)
  const { prepare, flow } = connect(), { binding } = await prepare()
  state.stale = true
  await assert.rejects(flow.reply(binding, answer(), "zh-CN"), /核实/)
  assert.equal(responses.length, 0)
  state.document.nodes[0] = state.record.result.value.value.root
  state.document.revision++
  state.failReply = true
  await assert.rejects(flow.reply(binding, answer(), "zh-CN"), /回答断线/)
  assert.deepEqual(flow.answers(), answer().answers)
  state.failReply = false
  await connect(2).flow.reply(undefined, answer(), "zh-CN")
  assert.deepEqual(responses[1], responses[0])
  assert.equal(posts.length, 1)
})

test("拒绝串设备、串根节点、画布版本未推进和仍带旧确认的回执", async t => {
  const { connect, state, posts, responses } = setup(t)
  const { prepare, flow } = connect(), { binding } = await prepare()
  state.lost = true
  await assert.rejects(flow.reply(binding, answer(), "zh-CN"), /断线/)
  const completed = state.record
  for (const mutate of [record => { record.target.machineId = "wrong" },
    record => { record.result.value.value.root.id = "other" },
    record => { record.result.value.revision = 7 },
    record => { record.result.value.value.root.production.confirmation = { id: "confirm" } }]) {
    state.record = structuredClone(completed)
    mutate(state.record)
    await assert.rejects(flow.reply(binding, answer(), "zh-CN"))
    assert.equal(flow.locked(), true)
  }
  assert.equal(responses.length, 0)
  assert.equal(posts.length, 1)
  state.record = completed
  await flow.reply(binding, answer(), "zh-CN")
  assert.equal(responses.length, 1)
})
