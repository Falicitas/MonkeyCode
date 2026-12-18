import test from "node:test"
import assert from "node:assert/strict"
import { canStopTask, stopBackgroundTask, taskOutputs, watchTaskOutput } from "../src/lib/device-background-tasks.ts"
import { backgroundActivity, composerTaskFeed } from "../src/lib/device-composer-state.ts"
import { needsStateDetails, readHistory } from "../src/lib/device-workspace.ts"

const command = { id: "p", type: "process", status: "running", subject: "构建", command: "make", startedAt: 100, ready: true }
const agent = { id: "a", type: "agent", status: "running", sessionId: "child", background: true, subject: "整理" }
const done = { ...command, status: "completed", exitCode: 0, finishedAt: 1000 }
const signal = new AbortController().signal

test("保留已结束任务及退出码，运行提示只统计运行项，旧操作回执不覆盖新通知", async () => {
  const feed = composerTaskFeed()
  const history = async () => ({ session: { id: "parent", tasks: [command, agent, null, { ...command, id: "" }] }, eventSeq: 5, messages: [] })
  const original = feed.history(await readHistory({ history }, "parent")).tasks[0]
  assert.equal(original.command, "make")
  assert.equal(original.ready, true)
  const update = feed.receipt(original, done)
  assert.equal(update.tasks[0].exitCode, 0)
  assert.equal(backgroundActivity(update.runningTasks, update.taskSummary).label, "1 个后台任务运行中")
  const deferred = { eventSeq: 6, state: {}, stateDeferred: ["tasks"], taskSummary: { agentsRunning: false, processesRunning: false, settled: true } }
  assert.equal(needsStateDetails(deferred), true)
  assert.equal(feed.notice("_monkeyai/session/state", deferred).tasks, undefined)
  const current = feed.notice("_monkeyai/session/state", { eventSeq: 6, state: { tasks: [done, { ...agent, status: "stopped" }] } })
  assert.equal(feed.receipt(original, { ...command, status: "stopped" }), undefined)
  assert.equal(feed.history(await readHistory({ history }, "parent")).tasks, current.tasks)
  assert.equal(current.tasks.length, 2)
  assert.equal(backgroundActivity(current.runningTasks, current.taskSummary), undefined)
})

test("只读可查看命令输出，停止只发送给当前会话中的指定进程，失败不重放", async () => {
  const calls = []
  const channel = { canWrite: false, request: async (method, params, readSignal) => {
    calls.push([method, params, readSignal])
    return params.action === "get" ? { task: command, output: "构建中" } : { task: command, stopped: false }
  } }
  const outputs = taskOutputs(channel, "parent")
  assert.equal((await outputs.read(command, signal)).output, "构建中")
  await assert.rejects(stopBackgroundTask(channel, "parent", command, signal), /无法停止/)
  channel.canWrite = true
  await assert.rejects(stopBackgroundTask(channel, "parent", done, signal), /无法停止/)
  await assert.rejects(stopBackgroundTask(channel, "parent", command, signal), /未确认/)
  assert.deepEqual(calls, [
    ["_monkeyai/session/task", { sessionId: "parent", taskId: "p", action: "get" }, signal],
    ["_monkeyai/session/task", { sessionId: "parent", taskId: "p", action: "cancel" }, undefined],
  ])
  channel.request = async () => ({ task: { ...command, status: "stopped" }, stopped: true })
  assert.equal((await stopBackgroundTask(channel, "parent", command, signal)).status, "stopped")
  for (const task of [agent, { ...command, id: "other" }, { ...command, startedAt: 200 }]) {
    channel.request = async () => ({ task, output: "不应展示" })
    await assert.rejects(outputs.read(command, signal), /不符/)
    assert.equal(outputs.get(command), "构建中")
  }
})

test("只停止归属明确的后台子代理，绑定子会话执行 ID，切换后不再发送取消", async () => {
  const executionId = crypto.randomUUID()
  const session = { id: "child", parent: { sessionId: "parent", toolCallId: agent.id }, status: "running", executionId, goal: null }
  const calls = []
  const channel = { canWrite: true, history: async id => {
    assert.equal(id, "child")
    return { session, messages: [] }
  }, request: async (method, params) => {
    calls.push([method, params])
    return { sessionId: "child", matched: true, stopped: true, executionId }
  } }
  for (const change of [{ sessionId: "parent" }, { sessionId: "" }, { background: false }, { status: "completed" }]) {
    assert.equal(canStopTask(channel, "parent", { ...agent, ...change }), false)
  }
  await stopBackgroundTask(channel, "parent", agent, signal)
  const operationId = calls[0][1]._meta.operationId
  assert.ok(operationId)
  assert.deepEqual(calls, [["session/cancel", { sessionId: "child", _meta: { executionId, operationId } }]])
  for (const change of [{ executionId: undefined }, { parent: { sessionId: "other" } }, { parent: { sessionId: "parent", toolCallId: "other" } }]) {
    channel.history = async () => ({ session: { ...session, ...change }, messages: [] })
    await assert.rejects(stopBackgroundTask(channel, "parent", agent, signal))
  }
  const controller = new AbortController()
  channel.history = async () => { controller.abort(); return { session, messages: [] } }
  await assert.rejects(stopBackgroundTask(channel, "parent", agent, controller.signal), { name: "AbortError" })
  assert.equal(calls.length, 1)
})

test("输出请求串行，收起立即取消在途读取，终态只补读一次", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const advance = async ms => { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)) }
  let finish
  const reads = []
  const close = watchTaskOutput(true, signal => new Promise(resolve => { reads.push(signal); finish = resolve }), assert.fail)
  await advance(5000)
  assert.equal(reads.length, 1)
  finish()
  await advance(0)
  await advance(2000)
  assert.equal(reads.length, 2)
  close()
  assert.equal(reads[1].aborted, true)
  finish()
  const end = watchTaskOutput(false, async signal => { reads.push(signal) }, assert.fail)
  await advance(0)
  await advance(5000)
  assert.equal(reads.length, 3)
  end()
})

test("重复展开先显示已有输出，沿用上次读取的刷新时间；结束后只补读一次最终文本", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 })
  const advance = async ms => { t.mock.timers.tick(ms); await new Promise(resolve => setImmediate(resolve)) }
  let calls = 0
  const outputs = taskOutputs({ request: async () => ({ task: ++calls < 3 ? command : done, output: "进度" + calls }) }, "parent")
  const open = task => outputs.watch(task, signal => outputs.read(task, signal), assert.fail)
  assert.equal(outputs.get(command), undefined)
  const close = open(command)
  await advance(0)
  close()
  await advance(800)
  assert.equal(outputs.get({ ...command }), "进度1")
  const closeAgain = open({ ...command })
  await advance(1199)
  assert.equal(calls, 1)
  await advance(1)
  assert.equal(outputs.get(command), "进度2")
  closeAgain()
  assert.equal(outputs.get(done), "进度2")
  const closeDone = open(done)
  await advance(0)
  closeDone()
  assert.equal(outputs.get(done), "进度3")
  assert.equal(open(done), undefined)
  await advance(5000)
  assert.equal(calls, 3)
})

test("空输出也能复用，重新执行、换会话或重连不共用；中止后迟到的结果不能污染缓存", async () => {
  let respond
  const channel = { request: async () => ({ task: command, output: "" }) }
  const outputs = taskOutputs(channel, "parent")
  await outputs.read(command, signal)
  assert.equal(outputs.get(command), "")
  assert.equal(outputs.get({ ...command, startedAt: 200 }), undefined)
  assert.equal(outputs.get({ ...command, id: "other" }), undefined)
  assert.equal(taskOutputs(channel, "other").get(command), undefined)
  assert.equal(taskOutputs({ ...channel }, "parent").get(command), undefined)
  const controller = new AbortController()
  channel.request = () => new Promise(resolve => { respond = resolve })
  const late = outputs.read(command, controller.signal)
  controller.abort()
  channel.request = async () => ({ task: command, output: "新输出" })
  await outputs.read(command, signal)
  respond({ task: command, output: "旧输出" })
  await assert.rejects(late, { name: "AbortError" })
  channel.request = async () => ({ task: done })
  assert.equal((await outputs.read(done, signal)).output, "新输出")
  let requests = 0
  const close = outputs.watch(done, async () => { requests++ }, assert.fail)
  assert.equal(requests, 1)
  close()
  assert.equal(outputs.get(done), "新输出")
})
