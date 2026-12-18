import test from "node:test"
import assert from "node:assert/strict"
import { readHistory, sessionFieldFeed } from "../src/lib/device-workspace.ts"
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

test("创建和发送交给按钮反馈，附件进度、设备准备及等待交互仍可见", () => {
  const sending = { submission: "submitting" }
  assert.equal(composerActivity({ submission: "creating" }), undefined)
  assert.equal(composerActivity(sending), undefined)
  assert.equal(composerActivity({ dispatch: { preparing: false } }), undefined)
  assert.equal(composerActivity({ submission: "uploading" }), "uploading")
  assert.equal(composerActivity({ ...sending, dispatch: { preparing: true } }), "preparing")
  assert.equal(composerActivity({ ...sending, awaiting: "permission" }), "awaitingApproval")
})

test("只更新会话时间不收起后台栏，也不让旧清单覆盖新摘要或已结束的任务", async () => {
  const tasks = composerTaskFeed(), fields = sessionFieldFeed()
  const process = { id: "p", type: "process", status: "running" }
  const agent = { id: "a", type: "agent", status: "running" }
  const page = await readHistory({ history: async () => ({
    session: { id: "s", status: "idle", tasks: [process] }, eventSeq: 1, messages: [],
  }) }, "s")
  fields.snapshot(page.sessionFields, page.eventSeq)
  tasks.history(page)
  const sidebar = { agentsRunning: false, processesRunning: false }
  function afterInfo(eventSeq) {
    const state = fields.update({ eventSeq, state: { updatedAt: String(eventSeq) } })
    const view = { ...state, ...tasks.current }
    return backgroundActivity(view.runningTasks, view.taskSummary ?? sidebar)?.label
  }
  assert.equal(afterInfo(2), "1 条后台命令运行中")
  tasks.notice("_monkeyai/session/state", { eventSeq: 3, state: {}, taskSummary: { agentsRunning: true, processesRunning: true } })
  assert.equal(afterInfo(4), "后台命令和任务运行中")
  tasks.notice("_monkeyai/session/state", { eventSeq: 5, state: { tasks: [process, agent] } })
  assert.equal(afterInfo(6), "1 条后台命令、1 个后台任务运行中")
  tasks.notice("_monkeyai/session/state", { eventSeq: 7, state: { tasks: [] } })
  tasks.history(page)
  sidebar.processesRunning = true
  assert.equal(afterInfo(8), undefined)
})

test("切换专家或应用设置不新增输入框状态行，不覆盖授权、提问和任务状态", () => {
  const applying = { configuring: true, compacting: false }
  assert.equal(composerActivity(applying), undefined)
  assert.equal(composerActivity({ ...applying, awaiting: "permission" }), "awaitingApproval")
  assert.equal(composerActivity({ ...applying, awaiting: "question" }), "awaitingInput")
  assert.equal(composerActivity({ ...applying, status: "error" }), "error")
  assert.equal(composerActivity({ ...applying, status: "running" }), "running")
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
