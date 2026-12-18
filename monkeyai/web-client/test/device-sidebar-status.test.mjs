import test from "node:test"
import assert from "node:assert/strict"
import { sidebarActivity } from "../src/lib/device-sidebar-activity.ts"
import { chatHeaderStatus, sidebarStatus, rollupStatuses } from "../src/lib/device-sidebar-status.ts"
import { createDeviceInteractions } from "../src/lib/device-interactions.ts"
import { readHistory } from "../src/lib/device-workspace.ts"

const start = "2026-10-03T12:00:00Z", end = "2026-10-03T12:01:00Z"
const s = { id: "s", updatedAt: start, status: "running" }
const mark = (store, request) => { const a = store.get(s); return sidebarStatus(a, request ?? (a.styleChoice ? "question" : undefined), a.result) }
const event = (store, eventSeq, state, extra = {}) => store.observe(s.id, { eventSeq, state, ...extra })

test("页头保留设备错误，运行时显示请求，未读完成和中断独立于侧栏", () => {
  for (const kind of ["awaitingApproval", "awaitingInput"]) {
    assert.equal(chatHeaderStatus("running", kind), kind)
    assert.equal(chatHeaderStatus("error", kind), "error")
  }
  assert.equal(chatHeaderStatus("running", "success"), "running")
  assert.equal(chatHeaderStatus("idle", "success"), "success")
  assert.equal(chatHeaderStatus("idle", "error"), "error")
  assert.equal(chatHeaderStatus("interrupted", "success"), "interrupted")
  assert.equal(chatHeaderStatus("idle", "backgroundAgents"), undefined)
  assert.equal(chatHeaderStatus("idle"), undefined)
})

test("同一行的交互、执行、未读结果与三种后台工作按参考客户端优先级显示", () => {
  for (const status of ["created", "idle", "interrupted", "error"]) assert.equal(sidebarStatus({ status }), undefined)
  const mixed = { status: "running", agentsRunning: true, processesRunning: true }
  assert.equal(sidebarStatus(mixed, "permission", "error"), "awaitingApproval")
  assert.equal(sidebarStatus(mixed, "question", "error"), "awaitingInput")
  assert.equal(sidebarStatus(mixed, undefined, "error"), "running")
  const idle = { ...mixed, status: "idle" }
  assert.equal(sidebarStatus(idle, undefined, "error"), "error")
  assert.equal(sidebarStatus(idle, undefined, "success"), "backgroundMixed")
  assert.equal(sidebarStatus({ ...idle, processesRunning: false }, undefined, "success"), "backgroundAgents")
  assert.equal(sidebarStatus({ ...idle, agentsRunning: false }, undefined, "success"), "success")
  assert.equal(sidebarStatus({ ...idle, agentsRunning: false }), "backgroundCommands")
})

test("点击已完成只消费可见的这一次结果，重播不点亮、新结果不被旧点击清除", () => {
  const st = sidebarActivity()
  const finish = { status: "idle", updatedAt: end, tasks: [{ type: "process", status: "running" }] }
  event(st, 1, finish, { finish: true })
  const shown = st.version
  assert.equal(st.consumeSuccess(s.id, shown), true)
  assert.equal(st.consumeSuccess(s.id, shown), false)
  event(st, 1, finish, { finish: true })
  assert.equal(mark(st), "backgroundCommands")
  event(st, 2, { ...finish, updatedAt: "2026-10-03T12:02:00Z" }, { finish: true })
  assert.equal(st.consumeSuccess(s.id, shown), false)
  assert.equal(mark(st), "success")
  assert.equal(st.consumeSuccess(s.id, st.version), true)
  event(st, 3, { status: "error", updatedAt: "2026-10-03T12:03:00Z" }, { finish: true })
  assert.equal(st.consumeSuccess(s.id, st.version), false)
  assert.equal(mark(st), "error")
})

test("未打开会话的实时摘要优先于旧列表；代理收尾后已完成，读后仍显示后台命令", () => {
  const st = sidebarActivity(); st.list([s], 0)
  event(st, 2, { status: "idle", updatedAt: end }, { finish: true, taskSummary: { agentsRunning: true, processesRunning: true } })
  assert.equal(mark(st), "backgroundMixed")
  st.list([s], 0); assert.equal(mark(st), "backgroundMixed")
  event(st, 3, {}, { taskSummary: { agentsRunning: false, processesRunning: true } })
  assert.equal(mark(st), "success")
  assert.equal(st.canMarkRead("s", start), false)
  assert.equal(st.canMarkRead("s", end), true)
  event(st, 4, { readAt: start }); assert.equal(mark(st), "success")
  event(st, 4, { readAt: end }); assert.equal(mark(st), "backgroundCommands")
  event(st, 3, { status: "running" }); assert.equal(mark(st), "backgroundCommands")
})

test("区分未读错误、历史错误、中断和计划任务；同修订重播不会重新点亮", () => {
  const st = sidebarActivity(); st.list([{ ...s, status: "error" }], 0)
  assert.equal(mark(st), undefined)
  event(st, 1, { status: "running", updatedAt: start })
  event(st, 2, { status: "error", updatedAt: end }, { finish: true }); assert.equal(mark(st), "error")
  st.read("s", start); assert.equal(mark(st), "error")
  st.read("s", end); event(st, 2, { status: "error", updatedAt: end }, { finish: true }); assert.equal(mark(st), undefined)
  event(st, 3, { status: "interrupted" }, { finish: true }); assert.equal(mark(st), undefined)
  event(st, 4, { status: "error" }, { finish: true, scheduleFinished: true }); assert.equal(mark(st), undefined)
})

test("实际问答卡和目录摘要共同驱动侧栏；授权优先，回答或撤销后不过期回显", async () => {
  const box = createDeviceInteractions({ reply() {}, request() {}, read() {} }); const before = box.change
  box.receive(1, "_monkeyai/session/question", { sessionId: "s", requestId: "q", questions: [{ header: "标题", question: "问题", options: [] }] })
  assert.ok(box.change > before); assert.equal(box.pendingKind("s"), "question")
  box.observeState({ sessionId: "s", state: { pendingInteraction: "permission" } }); assert.equal(box.pendingKind("s"), "permission")
  box.observeState({ sessionId: "s", state: { pendingInteraction: "question" } }); const rev = box.revision
  await box.current("s").answer({ cancelled: true }); box.applyList([{ id: "s", pendingInteraction: "question" }], rev)
  assert.equal(box.pendingKind("s"), undefined)
  box.applyList([{ id: "other", pendingInteraction: "permission" }], box.revision); assert.equal(box.pendingKind("other"), "permission")
  box.observeState({ sessionId: "other", state: { pendingInteraction: null } }); assert.equal(box.pendingKind("other"), undefined)
})

test("设计选择从真实历史工具状态恢复；旧设备后台类型只在摘要缺省时用有效清单补齐", async () => {
  const st = sidebarActivity(); st.list([s], 0)
  const history = async () => ({ eventSeq: 5, session: { id: "s", status: "running", updatedAt: start, tasks: [{ id: "t", status: "running", type: "process" }] }, messages: [], toolCalls: { a: { name: "mcp__canvas_create_html", status: "pending" } } })
  const page = await readHistory({ history }, "s"); st.history("s", page, page.updatedAt)
  assert.equal(mark(st), "awaitingInput"); assert.equal(mark(st, "permission"), "awaitingApproval")
  event(st, 7, { status: "idle", updatedAt: end }); st.history("s", page, page.updatedAt)
  assert.equal(mark(st), "backgroundCommands")
  event(st, 8, {}, { taskSummary: { agentsRunning: false, processesRunning: false } }); assert.equal(mark(st), undefined)
})

test("折叠组只显示最高优先级的数量，完整说明含每一类；空组不显示", () => {
  assert.equal(rollupStatuses([undefined]), undefined)
  assert.deepEqual(rollupStatuses(["running", "error", "awaitingApproval", "awaitingApproval", "backgroundCommands", "success", "awaitingInput"]), {
    status: "awaitingApproval", count: 2, summary: "2 个待确认、1 个待回复、1 个出错、1 个执行中、1 个已完成、1 个后台命令运行中",
  })
})
