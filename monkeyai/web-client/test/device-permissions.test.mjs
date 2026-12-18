import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as settle } from "node:timers/promises"
import { createDeviceInteractions } from "../src/lib/device-interactions.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }

const direct = "session/request_permission",
  reference = "_monkeyai/session/interaction/request"
const answer = "_monkeyai/session/interaction/answer"
const ref = {
  kind: "permission",
  sessionId: "s",
  requestId: "request",
  interactionVersion: crypto.randomUUID(),
  deliveryId: crypto.randomUUID(),
}
const params = {
  sessionId: "s",
  toolCall: {
    toolCallId: "call",
    name: "Read",
    rawInput: { file_path: "notes.txt" },
  },
  options: [
    { optionId: "once:1", kind: "allow_once", name: "允许一次" },
    { optionId: "trust:2", kind: "allow_always", name: "总是允许" },
    { optionId: "no:3", kind: "reject_once", name: "拒绝" },
  ],
}
const versioned = {
  ...params,
  _meta: {
    requestId: ref.requestId,
    interactionVersion: ref.interactionVersion,
    answerMethod: answer,
  },
}
const body = { ...ref, params: versioned }
const released = {
  outcome: { outcome: "cancelled" },
  _meta: { abandoned: true },
}
const selected = (optionId) => ({ outcome: { outcome: "selected", optionId } })
function setup(io = {}) {
  const replies = []
  const box = createDeviceInteractions({
    read: assert.fail,
    request: assert.fail,
    reply: (...args) => replies.push(args),
    ...io,
  })
  return { box, replies }
}

test("审批和提问按投递顺序展示；只用用户点选的原始 optionId 回包", async () => {
  for (const id of ["once:1", "no:3"]) {
    const { box, replies } = setup()
    box.receive(1, "_monkeyai/session/question", {
      sessionId: "s",
      requestId: "q",
      questions: [{ header: "主题", question: "请说明", options: [] }],
    })
    assert.equal(box.receive(2, direct, params), true)
    assert.equal(box.current("s").kind, "question")
    await box.current("s").answer({ cancelled: true })
    const approval = box.current("s")
    assert.equal(approval.kind, "permission")
    assert.equal(approval.permission.toolCall.name, "Read")
    await assert.rejects(approval.select("made-up"))
    await assert.rejects(approval.select("trust:2"))
    assert.deepEqual(replies, [[1, { cancelled: true }]])
    await approval.select(id)
    assert.deepEqual(replies[1], [2, selected(id)])
    await assert.rejects(approval.select(id))
    assert.equal(replies.length, 2)
    assert.equal(box.current("s"), undefined)
  }
})

test("引用正文身份不符时不能审批；重试和回执与同一次决策绑定", async () => {
  let read = 0
  const calls = [],
    receipt = Promise.withResolvers()
  const { box, replies } = setup({
    read: async (r) => {
      assert.deepEqual(r, ref)
      return ++read === 1 ? { ...body, deliveryId: crypto.randomUUID() } : body
    },
    request: async (m, p) => {
      assert.equal(m, answer)
      calls.push(p)
      if (calls.length === 1)
        return { ...ref, state: "resolved", answerId: "wrong" }
      return receipt.promise
    },
  })
  box.receive("rpc", reference, ref)
  box.current("s").load()
  await settle()
  assert.ok(box.current("s").error)
  await assert.rejects(box.current("s").select("once:1"))
  box.current("s").load()
  await settle()
  const approval = box.current("s")
  assert.equal(approval.permission.toolCall.toolCallId, "call")
  await assert.rejects(approval.select("no:3"), /未确认/)
  await assert.rejects(approval.select("once:1"), /重试原回答/)
  const retry = approval.select("no:3")
  await approval.select("no:3")
  assert.deepEqual(calls[0], calls[1])
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0].response, selected("no:3"))
  assert.equal(calls[0].requestId, "request")
  assert.equal(calls[0].answerId, calls[0]._meta.operationId)
  assert.deepEqual(replies, [])
  assert.equal(box.current("s"), approval)
  receipt.resolve({ ...ref, state: "resolved", answerId: calls[0].answerId })
  await retry
  assert.deepEqual(replies, [["rpc", released]])
  assert.equal(box.current("s"), undefined)
})

test("撤回、断线和其他端先处理不会误授权，迟到正文不能恢复旧卡", async () => {
  for (const disconnect of [true, false]) {
    const bodyRead = Promise.withResolvers()
    let signal
    const { box, replies } = setup({
      read: (_r, s) => {
        signal = s
        return bodyRead.promise
      },
    })
    box.receive(1, reference, ref)
    box.current("s").load()
    box.cancel({ ...ref, sessionId: "other" })
    assert.equal(signal.aborted, false)
    if (disconnect) box.clear()
    else box.cancel(ref)
    bodyRead.resolve(body)
    await settle()
    assert.equal(signal.aborted, true)
    assert.equal(box.current("s"), undefined)
    assert.deepEqual(replies, disconnect ? [] : [[1, released]])
    if (!disconnect) {
      box.receive(2, reference, ref)
      assert.equal(box.current("s"), undefined)
      assert.deepEqual(replies[1], [2, released])
    }
  }
  const { box, replies } = setup({
    request: async () => {
      throw new Error("already_resolved")
    },
  })
  box.receive(4, direct, versioned)
  await box.current("s").select("once:1")
  assert.equal(box.current("s"), undefined)
  assert.deepEqual(replies, [[4, released]])
  box.receive(5, direct, params)
  box.cancel({ sessionId: "s", requestId: "request", toolCallId: "call" })
  assert.deepEqual(replies[1], [5, released])
  assert.equal(box.current("s"), undefined)
})

test("定时工具审批绑定当前投递，等待正文、撤销、换请求和断线均不能切换整段对话信任", async () => {
  const { box, replies } = setup({ read: async () => ({ ...body, params: { ...versioned,
    toolCall: { ...params.toolCall, name: "mcp__desktop_schedules__CronCreate", rawInput: { prompt: "设备内容" } } } }) })
  box.receive(1, reference, ref)
  const first = box.current("s")
  assert.equal(first.canTrust(), false)
  first.load()
  assert.equal(first.canTrust(), false)
  await settle()
  const loaded = box.current("s")
  assert.equal(loaded.canTrust(), true)
  assert.equal(loaded.attemptedOption(), undefined)
  box.receive(2, direct, { ...params, toolCall: { toolCallId: "second", name: "CronDelete" } })
  box.cancel(ref)
  assert.equal(loaded.canTrust(), false)
  const second = box.current("s")
  assert.equal(second.canTrust(), true)
  box.clear()
  assert.equal(second.canTrust(), false)
  assert.deepEqual(replies, [[1, released]])
})

test("定时审批结果未知时锁定原选项，不允许通过完全信任改变原拒绝，切回后仍复用原答复号", async () => {
  const calls = [], pending = Promise.withResolvers()
  const { box } = setup({ request: async (_, input) => {
    calls.push(input)
    if (calls.length === 1) return pending.promise
    return { ...ref, answerId: input.answerId, state: "resolved" }
  } })
  box.receive(3, direct, { ...versioned, toolCall: { ...params.toolCall, name: "mcp__desktop_schedules__CronDelete" } })
  const ask = box.current("s")
  assert.equal(ask.canTrust(), true)
  const decision = ask.select("no:3")
  assert.equal(ask.canTrust(), false)
  assert.equal(ask.attemptedOption(), "no:3")
  pending.reject(new Error("timeout"))
  await assert.rejects(decision, /timeout/)
  const restored = box.current("s")
  assert.equal(restored.canTrust(), false)
  assert.equal(restored.attemptedOption(), "no:3")
  await assert.rejects(restored.select("once:1"), /重试原回答/)
  assert.equal(calls.length, 1)
  await restored.select("no:3")
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1], calls[0])
  assert.equal(box.current("s"), undefined)
})

test("审批卡十语分开表达单次允许、拒绝、整段信任和原决定重试", () => {
  for (const [lang, { approval }] of Object.entries(locales)) {
    for (const key of ["permissionTitle", "permissionDetails", "permissionSubmitting", "allow", "reject", "executionTool",
      "trustConversation", "trustConversationHint", "retryDecision", "parameters", "noParameters", "copyParameters", "copyName", "showAll", "emptyContent"])
      assert.ok(approval[key]?.trim(), lang + ":" + key)
    assert.equal(new Set([approval.allow, approval.reject, approval.trustConversation, approval.retryDecision]).size, 4)
  }
  assert.match(locales["zh-CN"].approval.trustConversationHint, /等待确认.*一并获准/)
})

test("未知或歧义审批格式不入队、不回传授权", () => {
  const { box, replies } = setup()
  for (const bad of [
    { options: [{ ...params.options[0], kind: "unknown" }] },
    { options: [params.options[0], params.options[0]] },
    { toolCall: {} },
    { _meta: { answerMethod: answer } },
  ]) {
    assert.equal(box.receive(1, direct, { ...params, ...bad }), false)
  }
  assert.equal(box.current("s"), undefined)
  assert.deepEqual(replies, [])
})
