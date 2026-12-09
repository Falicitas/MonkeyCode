import test from "node:test"
import assert from "node:assert/strict"
import { readHistory } from "../src/lib/device-workspace.ts"
import { backgroundActivity, composerActivity, composerTaskFeed } from "../src/lib/device-composer-state.ts"

test("只读快照按设备顺序恢复计划，更新和移除不会沿用上一次的步骤", async () => {
  const session = { id: "active", status: "running" }
  const messages = [
    {
      id: "m",
      role: "assistant",
      parts: [{ type: "text", text: "1. 不从消息猜计划" }],
    },
  ]
  const ch = { canWrite: false, history: async () => ({ session, messages }) }
  const steps = [
    { content: "已核对", status: "completed" },
    { content: "正在核对", status: "in_progress" },
    { content: "等候", status: "pending" },
  ]
  session.plan = steps.map((step) => ({ ...step, priority: "medium" }))
  assert.deepEqual((await readHistory(ch, "active")).plan, steps)
  session.plan[1].status = "completed"
  assert.equal((await readHistory(ch, "active")).plan[1].status, "completed")
  for (const plan of [
    [],
    null,
    [steps[0], { content: "无效状态", status: "other" }],
  ]) {
    session.plan = plan
    const page = await readHistory(ch, "active")
    assert.deepEqual(page.plan, [])
    assert.equal(page.messages[0].text, messages[0].parts[0].text)
  }
  delete session.plan
  assert.deepEqual((await readHistory(ch, "active")).plan, [])
  await assert.rejects(readHistory(ch, "other"), /会话消息无效/)
})

test("技能执行的真实计划即时推进，旧消息页不会倒退步骤或提前清空当前计划", () => {
  const feed = composerTaskFeed(), step = status => [{ content: "核对本周记录", status }]
  const notice = (seq, steps) => feed.notice("session/update", { _meta: { eventSeq: seq }, update: { sessionUpdate: "plan", entries: steps } })
  feed.history({ eventSeq: 4, status: "idle", plan: [] })
  assert.equal(feed.notice("_monkeyai/config/changed", {}), undefined)
  assert.equal(feed.notice("_monkeyai/session/resources/changed", { configurationRevision: 5 }), undefined)
  assert.equal(feed.notice("_monkeyai/session/state", { eventSeq: 5, state: { status: "running" } }).taskStatus, "running")
  assert.deepEqual(notice(6, step("in_progress")).plan, step("in_progress"))
  const oldPage = feed.history({ eventSeq: 4, status: "idle", plan: [] })
  assert.deepEqual(oldPage.plan, step("in_progress")); assert.equal(oldPage.taskStatus, "running")
  assert.deepEqual(notice(7, step("completed")).plan, step("completed"))
  assert.equal(notice(6, step("pending")), undefined); assert.equal(notice(8, step("unknown")), undefined)
  assert.equal(feed.notice("_monkeyai/session/state", { eventSeq: 9, state: { plan: [], status: "idle" } }).plan.length, 0)
})

test("后台任务详情未到只报类型，到齐才显示数量；队列准备和用户等待优先于运行提示", () => {
  const feed = composerTaskFeed()
  const update = (eventSeq, state, taskSummary) => feed.notice("_monkeyai/session/state", { eventSeq, state, taskSummary })
  const deferred = update(3, {}, { agentsRunning: true, processesRunning: true })
  assert.deepEqual(backgroundActivity(deferred.runningTasks, deferred.taskSummary), { label: "后台命令和任务运行中" })
  const old = feed.history({ eventSeq: 2, runningTasks: [], plan: [] })
  assert.equal(old.runningTasks, undefined); assert.equal(old.taskSummary.agentsRunning, true)
  const full = update(4, { tasks: [{ id: "a", type: "agent", status: "running", subject: "汇总" }, { id: "p", type: "process", status: "completed" }] })
  assert.equal(backgroundActivity(full.runningTasks, full.taskSummary).label, "1 个后台任务运行中")
  const cleared = update(5, { tasks: [] }); assert.equal(backgroundActivity(cleared.runningTasks, cleared.taskSummary), undefined)
  const running = { status: "running", compacting: false, configuring: false, dispatch: { preparing: true } }
  assert.equal(composerActivity(running), "preparing"); assert.equal(composerActivity({ ...running, awaiting: "permission" }), "awaitingApproval")
  assert.equal(composerActivity({ ...running, awaiting: "question" }), "awaitingInput")
})
