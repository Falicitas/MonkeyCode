import test from "node:test"
import assert from "node:assert/strict"
import { sidebarActivity } from "../src/lib/device-sidebar-activity.ts"
import { sidebarStatus } from "../src/lib/device-sidebar-status.ts"

const end = "2026-11-01T11:00:00Z",
  before = "2026-11-01T10:59:59Z"
function fixture() {
  const tracker = sidebarActivity()
  const event = (seq, extra = {}, status = "idle") =>
    tracker.observe("s", {
      eventSeq: seq,
      state: { status, updatedAt: end },
      finish: true,
      ...extra,
    })
  const visible = (extra = {}, version = tracker.version) => {
    const s = { id: "s", status: "idle", updatedAt: end, ...extra }
    tracker.list([s], version)
    const activity = tracker.get(s)
    return sidebarStatus(activity, s.pendingInteraction, activity.result) === "success"
  }
  return { tracker, event, visible }
}
test("真实轮次成功后才提醒，旧快照、旧回执、历史空闲都不是新完成", () => {
  const { tracker, event, visible } = fixture()
  assert.equal(visible(), false)
  event(1, { finish: false })
  assert.equal(visible(), false)
  event(2)
  assert.equal(visible({ status: "running", readAt: end }, 1), true) // 在途的旧列表不能抹掉刚到的真实完成。
  assert.equal(visible(), true)
  tracker.read("s", before)
  assert.equal(visible(), true)
  tracker.read("s", end)
  assert.equal(visible(), false)
  event(2)
  assert.equal(visible(), false)
  event(5, {}, "running")
  event(4)
  assert.equal(visible(), false)
  event(6)
  assert.equal(visible({ readAt: end }), false)
})
test("等待子代理与交互收尾，不把连续队列、定时收尾、错误或中断当成成功", () => {
  const { event, visible } = fixture()
  event(1)
  assert.equal(visible({ agentsRunning: true }), false)
  assert.equal(visible({ pendingInteraction: "permission" }), false)
  assert.equal(visible({ pendingInteraction: "question" }), false)
  assert.equal(visible(), true)
  event(2, { queueContinues: true })
  assert.equal(visible(), false)
  event(3, { scheduleFinished: true })
  assert.equal(visible(), false)
  event(4, {}, "error")
  assert.equal(visible(), false)
  event(5, {}, "interrupted")
  assert.equal(visible(), false)
})
test("执行中入口跟随真实状态而非标题和刷新次数；合批的结束再开始也要换身份", () => {
  const { tracker, event, visible } = fixture()
  visible({ status: "running", scheduledSession: true, scheduleRunId: "previous" })
  const original = tracker.running("s")
  assert.deepEqual(Object.keys(original).sort(), ["serial", "session"])
  assert.equal(original.session, "s")
  event(2, { finish: false }, "running")
  const started = tracker.version
  event(3, { finish: false }, "running")
  visible({ status: "idle" }, started)
  assert.equal(tracker.running("s"), original)
  tracker.history("s", { eventSeq: 1, turn: { status: "idle" } }, before)
  assert.equal(tracker.running("s"), original)
  event(4, { scheduleFinished: true })
  event(5, { finish: false }, "running")
  const next = tracker.running("s")
  assert.ok(next)
  assert.notEqual(next, original)
  assert.equal(tracker.get({ id: "s", status: "idle", updatedAt: before }).updatedAt, end)
  tracker.history("s", { eventSeq: 6, turn: { status: "interrupted" } }, end)
  assert.equal(tracker.running("s"), undefined)
  event(7, { finish: false }, "running")
  tracker.list([], tracker.version)
  assert.equal(tracker.running("s"), undefined)
})

test("手动试跑就绪只补本轮提醒归属，旧通知和在途目录不能带走新的请求", () => {
  const { tracker, event } = fixture()
  const chat = { id: "s", status: "running", updatedAt: end }
  const ready = { session: "s", id: "run", plan: "plan" }
  const start = tracker.version
  tracker.scheduleReady(ready)
  tracker.list([], start)
  assert.equal(tracker.get(chat).requestPlan, undefined, "就绪不等于已执行")
  tracker.list([chat], start)
  assert.equal(tracker.get(chat).requestPlan, "plan")
  assert.equal(tracker.get({ ...chat, previousScheduleSession: true }).requestPlan, undefined)
  for (const patch of [{ session: "other" }, { plan: "other" }, { id: "old" }, { plan: undefined }]) {
    assert.equal(tracker.scheduleEnded({ ...ready, ...patch }), false)
    assert.equal(tracker.get(chat).requestPlan, "plan")
  }
  assert.equal(tracker.scheduleEnded(ready), true)
  assert.equal(tracker.get(chat).requestPlan, undefined)
  tracker.scheduleReady({ ...ready, id: "next" })
  event(4, { scheduleFinished: true })
  event(5, { finish: false }, "running")
  assert.equal(tracker.get(chat).requestPlan, undefined, "未收到结束通知也不能给后续普通聊天贴标签")
  assert.equal(chat.scheduledSession, undefined)
})

test("已确认的目录覆盖手动试跑归属，计划移除或换连接后不复用上次名称", () => {
  const { tracker } = fixture()
  const chat = { id: "s", status: "running", updatedAt: end }
  tracker.scheduleReady({ session: "s", id: "manual", plan: "earlier" })
  const current = { ...chat, schedulePlanId: "actual", scheduleRunId: "r", scheduledSession: true }
  tracker.list([current], tracker.version)
  assert.equal(tracker.get(current).requestPlan, "actual")
  tracker.list([chat], tracker.version)
  assert.equal(tracker.get(chat).requestPlan, undefined)
  tracker.scheduleReady({ session: "s", id: "next", plan: "new" })
  assert.equal(tracker.get(chat).requestPlan, "new")
  assert.equal(sidebarActivity().get(chat).requestPlan, undefined)
  tracker.list([], tracker.version)
  assert.equal(tracker.get(chat).requestPlan, undefined)
})

test("目标暂停不报完成，后续普通轮次可正常提醒", () => {
  const { event, visible } = fixture()
  event(
    1,
    { finish: false, goalSummary: { status: "active", is_current: true } },
    "running"
  )
  event(2)
  assert.equal(visible({ goalStatus: "active" }), false)
  assert.equal(visible({ goalStatus: "paused" }), false)
  event(3, { finish: false }, "running")
  event(4)
  assert.equal(visible(), true)
})
