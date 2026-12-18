import test from "node:test"
import assert from "node:assert/strict"
import { setImmediate as tick } from "node:timers/promises"
import { queueReceipt } from "../src/lib/device-workspace.ts"
import { queueOperationSupported } from "../src/lib/schedule-reply-destination.ts"
import { readQueueRow } from "../src/pages/client/device-queue-row.ts"
import { scheduleQueueSends } from "../src/pages/client/schedule-queue-send.ts"

const ref = { plan: crypto.randomUUID(), run: crypto.randomUUID() }
const method = "_monkeyai/session/queue", get = "_monkeyai/operations/get", sessionId = "chat"
const message = { id: crypto.randomUUID(), scheduleRun: ref, text: "追问私有正文", attachments: [{ path: "私有路径" }] }
const row = readQueueRow(message, {}), active = () => true
const target = { userId: "user", machineId: "machine", serverId: "server" }
const success = { sessionId, eventSeq: 11, queueChanged: true }
const missing = () => { throw { code: -32002 } }
const receipt = (operationId, state) => ({ version: 1, method, sessionId, target, operationId, state, clientMessageId: row.id,
  result: { sessionId, action: "sendNow", clientMessageId: row.id }, error: { code: -1, message: "错误" } })

function setup(t) {
  const storage = new Map(), original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  const store = { getItem: key => storage.get(key) ?? null, setItem: (key, v) => storage.set(key, v), removeItem: key => storage.delete(key) }
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: store })
  t.after(() => original ? Object.defineProperty(globalThis, "localStorage", original) : delete globalThis.localStorage)
  const confirmed = [], calls = [], controller = new AbortController()
  const scope = ["origin", "user", "server", "machine"]
  const s = { read: missing, write: () => { throw new Error("timeout") }, storage, store, scope, calls, controller, confirmed }
  const channel = {
    canWrite: true, scheduleSendNow: true, connectionSignal: controller.signal,
    schedules: { scopeReady: true, scope, async ensureScope() { calls.push("scope"); this.scopeReady = true } },
    async queue(session, signal, scheduled) {
      assert.equal(session, sessionId)
      assert.equal(scheduled, true)
      assert.equal(signal.aborted, false)
      calls.push("queue")
      return { sessionId, eventSeq: 10, queue: { paused: false, messages: [message] } }
    },
    async request(name, params) {
      calls.push([name, params])
      if (name === get) return s.read(params.operationId)
      return s.write(params)
    },
  }
  function open(session = sessionId) {
    const sends = scheduleQueueSends(channel, session, () => {}, id => confirmed.push(id))
    sends.restore()
    return sends
  }
  return Object.assign(s, { channel, open, sends: open(), writes: () => calls.filter(c => c[0] === method).map(c => c[1]) })
}

test("立即发送单独协商，回执分别核对操作号、原消息号、动作、会话及实例", async () => {
  const features = { version: 1, methods: [method], queueActions: ["sendNow"] }
  assert.equal(queueOperationSupported(features, "sendNow"), true)
  for (const patch of [{ version: 2 }, { methods: ["session/new"] }, { queueActions: ["add"] }, { queueActions: "sendNow" }])
    assert.equal(queueOperationSupported({ ...features, ...patch }, "sendNow"), false)
  const op = crypto.randomUUID(), r = receipt(op, "completed")
  const read = (patch, server = "server") => queueReceipt({ request: async () => ({ ...r, ...patch }) }, sessionId, op, "user", "machine", server, row)
  assert.equal(await read({}), "completed")
  assert.equal(await read({ target: { ...target, serverId: undefined } }, ""), "completed")
  await assert.rejects(read({}, ""))
  for (const patch of [{ sessionId: "other" }, { operationId: row.id }, { clientMessageId: op }, { target: { ...target, serverId: "other" } },
    { result: { ...r.result, action: "add" } }, { result: { ...r.result, clientMessageId: op } }, { result: { ...r.result, sessionId: "other" } }])
    await assert.rejects(read(patch))
  for (const state of ["accepted", "running"]) {
    assert.equal(await read({ state, sessionId: undefined, clientMessageId: undefined }), state)
    await assert.rejects(read({ state, clientMessageId: op }))
  }
  for (const state of ["failed", "outcome_unknown"]) await assert.rejects(read({ state, clientMessageId: undefined }))
})

test("先存后发，不持久化正文和附件；立即发送只带原条目和独立操作号", async t => {
  const s = setup(t)
  let saved
  s.write = () => { saved = s.storage.get(s.sends.key); return success }
  await s.sends.send(row, active)
  const [slot] = JSON.parse(saved)
  assert.deepEqual(slot, { id: row.id, operation: slot.operation, server: "server", ref })
  assert.notEqual(slot.operation, row.id)
  assert.deepEqual(s.calls, ["queue", [method, { sessionId, action: "sendNow", id: row.id, _meta: { operationId: slot.operation } }]])
  assert.deepEqual(s.confirmed, [row.id])
  assert.equal(s.storage.size, 0)
  assert.equal(s.sends.entries.length, 0)
})

test("中断只查回执，重开与检查不发送；手动再次核对仍未找到才复用整份请求", async t => {
  const s = setup(t)
  await s.sends.send(row, active)
  const op = s.writes()[0]._meta.operationId
  assert.deepEqual(s.calls.at(-1), [get, { operationId: op }])
  assert.equal(s.sends.entries[0].state, "not_found")
  assert.equal(s.sends.access(row).blockChange, true)
  s.sends.stop()
  const sends = s.open()
  await tick()
  await sends.check(sends.entries[0])
  assert.equal(s.writes().length, 1)
  assert.equal(sends.access(row).retry, true)
  s.write = () => success
  await Promise.all([sends.send(row, active), sends.send(row, active)])
  assert.deepEqual(s.calls.slice(-3), [[get, { operationId: op }], "queue", [method, s.writes()[0]]])
  assert.equal(s.writes().length, 2)
  assert.equal(s.storage.size, 0)
})

test("迟到完成直接确认，不再发送；明确失败只有再次点击才新建操作", async t => {
  const s = setup(t)
  await s.sends.send(row, active)
  s.read = id => receipt(id, "completed")
  await s.sends.send(row, active)
  assert.equal(s.sends.entries[0].state, "completed")
  assert.deepEqual(s.confirmed, [row.id])
  assert.equal(s.sends.access(row).blockSend, true)
  assert.equal(s.writes().length, 1)
  s.sends.forget(s.sends.entries[0])
  s.read = id => receipt(id, "failed")
  await s.sends.send(row, active)
  assert.equal(s.sends.entries[0].state, "failed")
  assert.equal(s.writes().length, 2)
  s.write = () => success
  await s.sends.send(row, active)
  assert.equal(new Set(s.writes().map(p => p._meta.operationId)).size, 3)
})

test("受理中不可移除、编辑或重发，未知结果不盲重投，检查异常不解锁", async t => {
  const s = setup(t)
  s.write = () => ({ sessionId })
  s.read = id => receipt(id, "accepted")
  await s.sends.send(row, active)
  const [entry] = s.sends.entries
  for (const state of ["accepted", "running", "outcome_unknown"]) {
    s.read = id => receipt(id, state)
    await s.sends.check(entry)
    assert.equal(entry.state, state)
    assert.equal(s.sends.canForget(entry), state === "outcome_unknown")
    assert.equal(s.sends.access(row).blockChange, true)
    await s.sends.send(row, active)
  }
  s.read = () => ({})
  await s.sends.check(entry)
  assert.equal(entry.failedCheck, true)
  assert.equal(s.sends.access(row).blockSend, true)
  assert.equal(s.writes().length, 1)
})

test("实例未核实只读身份，不把旧号交给别的实例；其他会话和账号无恢复记录", async t => {
  const s = setup(t)
  await s.sends.send(row, active)
  s.sends.stop()
  s.calls.length = 0
  assert.equal(s.open("other").entries.length, 0)
  s.scope[1] = "other"
  assert.equal(s.open().entries.length, 0)
  s.scope[1] = "user"
  s.scope[2] = ""
  s.channel.schedules.scopeReady = false
  const next = s.open()
  await tick()
  await next.send(row, active)
  next.forget(next.entries[0])
  assert.deepEqual(s.calls, ["scope"])
  assert.equal(s.storage.size, 1)
  assert.equal(next.access(row).blockSend, true)
})

test("查证中实例切换、断开或离开会话，迟到未找到均不能再次写入", async t => {
  const s = setup(t)
  await s.sends.send(row, active)
  for (const change of [() => { s.scope[2] = "other" }, () => s.sends.stop(), () => s.controller.abort()]) {
    s.read = () => { change(); return missing() }
    await s.sends.send(row, active)
    assert.equal(s.writes().length, 1)
    s.scope[2] = "server"
    s.read = missing
    s.sends = s.open()
    await tick()
  }
  assert.equal(s.storage.size, 1)
})

test("发送前读取当前队列，已出队、换轮、修改、编辑中、过期快照和运行中均不发", async t => {
  const s = setup(t)
  for (const patch of [{ messages: [] }, { submittingId: "other" }, { editingIds: [row.id] },
    ...[{ text: "其他" }, { scheduleRun: undefined }, { scheduleRun: { ...ref, run: crypto.randomUUID() } },
      { manualRetry: "unsent" }, { attachments: [] }].map(fields => ({ messages: [{ ...message, ...fields }] }))]) {
    s.channel.queue = async () => ({ sessionId, queue: { paused: false, messages: [message], ...patch } })
    await s.sends.send(row, active)
  }
  let running = false
  s.channel.queue = async () => { running = true; return { sessionId, eventSeq: 1, queue: { paused: false, messages: [message] } } }
  await s.sends.send(row, () => !running)
  await s.sends.send(row, seq => seq === undefined || seq >= 2)
  s.channel.scheduleSendNow = false
  await s.sends.send(row, active)
  assert.equal(s.sends.access(row).unsupported, true)
  assert.equal(s.sends.access(readQueueRow({ ...message, scheduleRun: undefined }, {})).blockSend, false)
  assert.equal(s.storage.size, 0)
  assert.deepEqual(s.writes(), [])
})

test("存储损坏、写入被拒或别页已换号时禁止越过受理检查", async t => {
  const s = setup(t)
  s.storage.set(s.sends.key, JSON.stringify([{ id: row.id, operation: "bad", ref, server: "server" }]))
  const bad = s.open()
  assert.equal(bad.storageError, true)
  await bad.send(row, active)
  s.storage.clear()
  const refused = s.open()
  const write = s.store.setItem
  s.store.setItem = () => { throw new Error("quota") }
  await refused.send(row, active)
  assert.equal(refused.storageError, true)
  s.store.setItem = write
  s.storage.set(s.sends.key, "[]")
  await s.sends.send(row, active)
  assert.equal(s.sends.storageError, true)
  assert.equal(s.storage.get(s.sends.key), "[]")
  assert.deepEqual(s.writes(), [])
})

test("旧页面成功回包不覆盖另一个页面新的操作记录", async t => {
  const s = setup(t), operation = crypto.randomUUID()
  s.write = () => {
    s.storage.set(s.sends.key, JSON.stringify([{ id: row.id, operation, server: "server", ref }]))
    return success
  }
  await s.sends.send(row, active)
  assert.equal(s.writes().length, 1)
  assert.equal(JSON.parse(s.storage.get(s.sends.key))[0].operation, operation)
  assert.equal(s.sends.storageError, true)
})
