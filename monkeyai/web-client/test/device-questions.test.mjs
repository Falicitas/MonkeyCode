import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as settle } from "node:timers/promises"
import { createDeviceInteractions } from "../src/lib/device-interactions.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }

const direct = "_monkeyai/session/question"
const reference = "_monkeyai/session/interaction/request"
const answer = "_monkeyai/session/interaction/answer"
const ref = {
  kind: "question",
  sessionId: "s1",
  requestId: "q1",
  interactionVersion: crypto.randomUUID(),
  deliveryId: crypto.randomUUID(),
}
const question = {
  header: "颜色",
  question: "选什么颜色？",
  multiSelect: false,
  options: [{ label: "蓝色", description: "海洋色" }],
}
const params = {
  sessionId: ref.sessionId,
  requestId: ref.requestId,
  questions: [question],
}
const body = {
  ...ref,
  params: {
    ...params,
    _meta: {
      requestId: ref.requestId,
      interactionVersion: ref.interactionVersion,
      answerMethod: answer,
    },
  },
}
const response = {
  answers: [
    {
      header: question.header,
      question: question.question,
      selected: ["蓝色"],
    },
  ],
}
const abandoned = { _meta: { abandoned: true } }
function inbox(io = {}) {
  const replies = []
  return {
    replies,
    box: createDeviceInteractions({
      request: assert.fail,
      read: assert.fail,
      reply: (id, result) => replies.push([id, result]),
      ...io,
    }),
  }
}

test("重连后订阅回执能单独恢复等待状态，在途列表不能覆盖它", async () => {
  const ack = Promise.withResolvers()
  const { box, replies } = inbox({ request: () => ack.promise })
  const started = box.revision
  const watching = box.watchSession("s1", new AbortController().signal)
  box.applyList([{ id: "s1" }], started)
  ack.resolve({ sessionId: "s1", pendingInteraction: "question" })
  await watching
  box.applyList([{ id: "s1" }], started)
  assert.equal(box.reported("s1"), "question")
  assert.equal(box.current("s1"), undefined)
  assert.deepEqual(replies, [])
})

test("回答或撤回后，较早的列表和订阅回执都不能重新显示等待提示", async () => {
  for (const cancel of [false, true]) {
    const ack = Promise.withResolvers()
    const { box } = inbox({ request: () => ack.promise })
    const rows = [{ id: "s1", pendingInteraction: "question" }]
    box.applyList(rows, box.revision)
    const started = box.revision
    const watching = box.watchSession("s1", new AbortController().signal)
    box.receive(1, direct, params)
    if (cancel) box.cancel(params)
    else await box.current("s1").answer(response)
    box.applyList(rows, started)
    ack.resolve({ sessionId: "s1", pendingInteraction: "question" })
    await watching
    assert.equal(box.current("s1"), undefined)
    assert.equal(box.reported("s1"), undefined)
    box.applyList(rows, box.revision)
    assert.equal(box.reported("s1"), "question", "不能屏蔽同一会话的下一个问题")
  }
})

test("只读会话收到显式清除后立刻收起提示，不清其他会话或发送 RPC", () => {
  const { box, replies } = inbox()
  const rows = ["s1", "s2"].map(id => ({ id, pendingInteraction: "permission" }))
  box.applyList(rows, box.revision)
  const started = box.revision
  box.observeState({ sessionId: "s1", state: { status: "running" } })
  assert.equal(box.reported("s1"), "permission")
  box.observeState({ sessionId: "s1", state: { pendingInteraction: null } })
  box.applyList(rows, started)
  assert.equal(box.reported("s1"), undefined)
  assert.equal(box.reported("s2"), "permission")
  assert.deepEqual(replies, [])
})

test("直接投递按会话排队；真实选择和稍后回答用原 RPC ID 返回，不代答审批", async () => {
  const { box, replies } = inbox()
  assert.equal(box.receive(1, "session/request_permission", params), false)
  assert.equal(box.receive(2, reference, { ...ref, kind: "unknown" }), false)
  assert.equal(box.receive(3, direct, { ...params, questions: [] }), false)
  box.receive("first", direct, params)
  box.receive(5, direct, { ...params, requestId: "q2" })
  box.receive(6, direct, { ...params, sessionId: "s2" })
  const first = box.current("s1")
  assert.deepEqual(first.questions, [question])
  assert.notEqual(box.current("s2"), first)
  assert.deepEqual(replies, [])
  await first.answer(response)
  await assert.rejects(first.answer(response))
  await box.current("s1").answer({ cancelled: true })
  assert.deepEqual(replies, [
    ["first", response],
    [5, { cancelled: true }],
  ])
  assert.equal(box.current("s1"), undefined)
  assert.ok(box.current("s2"))
})

test("远程引用只读取匹配投递；设备确认前保留卡片，重试沿用同一答案标识", async () => {
  const calls = []
  let reads = 0
  const { box, replies } = inbox({
    async read(r) {
      assert.deepEqual(r, ref)
      return ++reads === 1 ? { ...body, deliveryId: crypto.randomUUID() } : body
    },
    async request(method, p) {
      assert.equal(method, answer)
      calls.push(p)
      if (calls.length === 1) throw new Error("设备响应超时")
      return { ...ref, answerId: p.answerId, state: "resolved" }
    },
  })
  assert.equal(box.receive("rpc", reference, ref), true)
  box.current("s1").load()
  await settle()
  assert.ok(box.current("s1").error)
  assert.equal(box.current("s1").questions, undefined)
  box.current("s1").load()
  await settle()
  assert.deepEqual(box.current("s1").questions, [question])
  await assert.rejects(box.current("s1").answer(response), /超时/)
  await assert.rejects(
    box.current("s1").answer({ cancelled: true }),
    /重试原回答/
  )
  assert.deepEqual(replies, [])
  await box.current("s1").answer(response)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], calls[1])
  assert.deepEqual(calls[0].response, response)
  assert.equal(calls[0]._meta.operationId, calls[0].answerId)
  assert.deepEqual(replies, [["rpc", abandoned]])
  assert.equal(box.current("s1"), undefined)
})

test("引用问题只在读取失败后允许主动跳过；加载、跳过和重试不能并行", async () => {
  const read = Promise.withResolvers(), receipt = Promise.withResolvers()
  const skipped = { cancelled: true }, calls = []
  let reads = 0
  const { box, replies } = inbox({
    read: async () => { reads++; return read.promise },
    request: async (_, input) => { calls.push(input); return receipt.promise },
  })
  box.receive(1, reference, ref)
  const first = box.current("s1")
  await assert.rejects(first.answer(skipped))
  first.load()
  await assert.rejects(first.answer(skipped))
  read.reject(new Error("interaction_read_failed"))
  await settle()
  const failed = box.current("s1")
  assert.ok(failed.error)
  await assert.rejects(failed.answer(response))
  await assert.rejects(failed.answer({ ...skipped, ...response }))
  assert.equal(calls.length, 0)
  const sending = failed.answer(skipped)
  failed.load()
  assert.equal(box.current("s1").submitting, true)
  assert.equal(reads, 1)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].response, skipped)
  assert.deepEqual(replies, [])
  receipt.resolve({ ...ref, answerId: calls[0].answerId, state: "resolved" })
  await sending
  assert.deepEqual(replies, [[1, abandoned]])
  assert.equal(box.current("s1"), undefined)
})

test("未知跳过不重读或改答，仅当前未撤回的原投递可按同一编号重试", async () => {
  let reads = 0
  const calls = []
  const { box } = inbox({
    read: async () => { reads++; throw new Error("offline") },
    request: async (_, input) => { calls.push(input); throw new Error("timeout") },
  })
  box.receive(2, reference, ref)
  box.current("s1").load()
  await settle()
  await assert.rejects(box.current("s1").answer({ cancelled: true }), /timeout/)
  const ask = box.current("s1")
  assert.equal(ask.submitting, false)
  assert.deepEqual(ask.attemptedAnswer(), { cancelled: true })
  ask.load()
  assert.equal(reads, 1)
  await assert.rejects(ask.answer(response))
  await assert.rejects(ask.answer(ask.attemptedAnswer()), /timeout/)
  assert.deepEqual(calls[0], calls[1])
  box.cancel(ref)
  assert.equal(ask.attemptedAnswer(), undefined)
  await assert.rejects(ask.answer({ cancelled: true }))
  assert.equal(calls.length, 2)
})

test("切回定时会话可恢复原选择与输入，待处理提醒不含答案，迟到的超限错误不能解锁未知答复", async () => {
  const calls = []
  const { box } = inbox({ request: async (_, input) => {
    calls.push(input)
    if (calls.length === 1) throw new Error("timeout")
    if (calls.length === 2) throw Object.assign(new Error("interaction_answer_too_large"), { code: -32602 })
    return { ...ref, answerId: input.answerId, state: "resolved" }
  } })
  const original = { answers: [{ ...response.answers[0], selected: ["__other__", "私有补充"], custom: true }] }
  box.receive(1, direct, body.params)
  const alert = box.alert("s1")
  const pending = box.current("s1").answer(original)
  assert.equal(box.current("s1").submitting, true)
  await assert.rejects(pending, /timeout/)
  const restored = box.current("s1")
  assert.equal(restored.submitting, false)
  assert.equal(box.alert("s1"), alert)
  assert.doesNotMatch(JSON.stringify(alert), /私有补充|__other__|answerId/)
  restored.attemptedAnswer().answers[0].selected.pop()
  assert.deepEqual(restored.attemptedAnswer(), original)
  await assert.rejects(restored.answer(restored.attemptedAnswer()), /too_large/)
  await assert.rejects(restored.answer(response), /重试原回答/)
  await restored.answer(restored.attemptedAnswer())
  assert.deepEqual(calls, [calls[0], calls[0], calls[0]])
  assert.equal(restored.attemptedAnswer(), undefined)
})

test("按设备重新编码后的 64 KiB 界限校验，超限不发、不占用答复号，缩短后可交付", async () => {
  const make = value => ({ answers: [{ ...response.answers[0], custom: true, selected: [value] }] })
  const available = 65536 - Buffer.byteLength(JSON.stringify(make("")))
  for (const [unit, bytes] of [["a", 1], ["答", 3], ["🦋", 4], ["<", 6], [">", 6], ["&", 6], ["\u2028", 6], ["\u2029", 6]]) {
    const exact = unit.repeat(Math.floor(available / bytes)) + "a".repeat(available % bytes)
    const calls = []
    const { box } = inbox({ request: async (_, p) => {
      calls.push(p)
      return { ...ref, answerId: p.answerId, state: "resolved" }
    } })
    box.receive(1, direct, body.params)
    const ask = box.current("s1")
    await assert.rejects(ask.answer(make(exact + "a")), /interaction_answer_too_large/)
    assert.equal(calls.length, 0)
    assert.equal(ask.attemptedAnswer(), undefined)
    await ask.answer(make(exact))
    assert.equal(calls.length, 1)
  }
})

test("设备首次明确拒绝超限可以改答，其他错误保持锁定；题数只允许 1 至 64", async () => {
  const calls = []
  const { box } = inbox({ request: async (_, p) => {
    calls.push(p)
    if (calls.length === 1) throw Object.assign(new Error("interaction_answer_too_large"), { code: -32602 })
    return { ...ref, answerId: p.answerId, state: "resolved" }
  } })
  assert.equal(box.receive(1, direct, { ...params, questions: Array(65).fill(question) }), false)
  assert.equal(box.receive(2, direct, body.params), true)
  const ask = box.current("s1")
  await assert.rejects(ask.answer({ answers: [] }))
  await assert.rejects(ask.answer({ answers: Array(65).fill(response.answers[0]) }))
  assert.equal(calls.length, 0)
  await assert.rejects(ask.answer(response), /too_large/)
  assert.equal(ask.attemptedAnswer(), undefined)
  await ask.answer({ answers: [{ ...response.answers[0], selected: ["蓝"], custom: true }] })
  assert.equal(calls.length, 2)
  assert.notEqual(calls[1].answerId, calls[0].answerId)
  assert.equal(box.current("s1"), undefined)
})

test("问题卡保留十语前后题、进度、超限和原回答重试的独立语义", () => {
  for (const [lang, { question: q }] of Object.entries(locales)) {
    for (const key of ["title", "otherPlaceholder", "previous", "next", "submit", "skip", "tooLarge", "retryAnswer", "retrySkip", "readFailed"])
      assert.ok(q[key]?.trim(), lang + ":" + key)
    assert.ok(q.progress.includes("{{current}}") && q.progress.includes("{{total}}"))
    assert.equal(new Set([q.submit, q.skip, q.retryAnswer, q.retrySkip]).size, 4)
  }
})

test("撤回或断线取消正文读取；迟到结果不能让已失效的问题重新出现", async () => {
  for (const disconnect of [false, true]) {
    const read = Promise.withResolvers()
    let signal
    const { box, replies } = inbox({
      read: (_, s) => {
        signal = s
        return read.promise
      },
    })
    box.receive(3, reference, ref)
    box.current("s1").load()
    box.cancel({ ...ref, interactionVersion: crypto.randomUUID() })
    assert.ok(box.current("s1"))
    if (disconnect) box.clear()
    else box.cancel(ref)
    assert.equal(signal.aborted, true)
    read.resolve(body)
    await settle()
    assert.equal(box.current("s1"), undefined)
    assert.deepEqual(replies, disconnect ? [] : [[3, abandoned]])
  }
})

test("删除时原子撤下所有题卡，终止在途读取，不因断线或迟到订阅恢复提醒", async () => {
  const read = Promise.withResolvers(), sub = Promise.withResolvers()
  const attempts = []
  let signal
  const { box } = inbox({
    request: () => sub.promise,
    read: (_, abort) => { signal = abort; return read.promise },
    reply: id => { attempts.push(id); throw new Error("offline") },
  })
  const watching = box.watchSession("s1", new AbortController().signal)
  box.receive(1, reference, ref)
  box.receive(2, direct, { ...params, requestId: "other" })
  box.current("s1").load()
  const seen = []
  box.subscribe(() => seen.push(box.current("s1")))
  box.forgetSessions(["s1", "s1"])
  box.forgetSessions(["s1"])
  sub.resolve({ sessionId: "s1", pendingInteraction: "question" })
  read.resolve(body)
  await watching
  await settle()
  assert.ok(signal.aborted)
  assert.deepEqual(attempts, [1, 2])
  assert.deepEqual(seen, [undefined])
  assert.equal(box.alert("s1"), undefined)
  assert.equal(box.deleted("s1"), true)
  assert.equal(box.deleted("other"), false)
})

test("另一端先回答不重复提交；旧回执不能收起下一张卡片", async () => {
  const sent = Promise.withResolvers()
  let calls = 0
  const { box, replies } = inbox({
    request() {
      calls++
      return sent.promise
    },
  })
  box.receive(1, direct, body.params)
  box.receive(2, direct, { ...params, requestId: "q2" })
  const first = box.current("s1")
  const submitting = first.answer(response)
  await first.answer(response)
  assert.equal(calls, 1)
  box.cancel(ref)
  const second = box.current("s1")
  assert.notEqual(second, first)
  sent.resolve({})
  await submitting
  assert.equal(box.current("s1"), second)
  assert.deepEqual(replies, [[1, abandoned]])
})
