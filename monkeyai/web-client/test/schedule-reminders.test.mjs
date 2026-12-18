import assert from "node:assert/strict"
import test from "node:test"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import labels from "../src/i18n/schedule.json" with { type: "json" }
import {
  nextScheduleTime, readSessionReminders, reminderCard, scheduleReader, scheduleRule,
  supportsSchedules, supportsSessionReminders,
} from "../src/lib/device-schedules.ts"

const item = { id: "1234abcd", sessionId: "chat", prompt: " 检查项目进度  \n请整理未合入的变更", rule: "once", next: Date.parse("2026-12-19T08:00Z"), stopped: false }

test("旧提醒协商与任务库相互独立，缺少版本或会话读取预算时不开放入口", () => {
  const sessionReminders = { version: 1 }, sessionReads = { version: 1, maxBytes: 256 * 1024 * 1024 }
  const schedules = { version: 1, httpReads: true }
  assert.ok(supportsSessionReminders({ sessionReminders, sessionReads }))
  assert.ok(!supportsSchedules({ sessionReminders, sessionReads }))
  assert.ok(supportsSchedules({ schedules, sessionReads }))
  assert.ok(!supportsSessionReminders({ schedules, sessionReads }))
  for (const value of [null, {}, { sessionReminders }, { sessionReads }, { sessionReminders: true, sessionReads },
    { sessionReminders: { version: 2 }, sessionReads }, { sessionReminders, sessionReads: { ...sessionReads, version: 2 } },
    ...[0, -1, 1.5, "100", sessionReads.maxBytes + 1].map(maxBytes => ({ sessionReminders, sessionReads: { version: 1, maxBytes } }))])
    assert.equal(supportsSessionReminders(value), false)
})

test("保留设备排序、部分不可读计数和跨会话同号提醒，不在浏览器中过滤已到点的轮次", () => {
  const result = { items: [{ ...item, next: 1 }, { ...item, sessionId: "other", stopped: true, next: 0 }], unreadable: 3 }
  assert.deepEqual(readSessionReminders(result), result)
  assert.deepEqual(readSessionReminders({ items: [], unreadable: 1 }), { items: [], unreadable: 1 })
  for (const value of [null, {}, { items: [] }, { unreadable: 0 }, { items: [null], unreadable: 0 },
    ...[-1, 1.4, "2", NaN].map(unreadable => ({ items: [], unreadable })),
    ...[{ id: "" }, { sessionId: " " }, { prompt: null }, { next: 1.5 }, { next: 8.7e15 }, { stopped: 1 }, { rule: [] }]
      .map(change => ({ items: [{ ...item, ...change }], unreadable: 0 }))]) assert.throws(() => readSessionReminders(value))
})

test("旧提醒直接回来源聊天，标题使用首行，时间按界面语言含时区，cron 表达式原样显示", () => {
  const sessionId = "a/?&schedule=wrong&run=old#123"
  const card = reminderCard({ ...item, sessionId, rule: "cron:5 9 * * 1-5" }, "zh-CN")
  assert.equal(card.name, "检查项目进度")
  assert.equal(card.prompt, item.prompt)
  assert.equal(card.frequency, "5 9 * * 1-5")
  assert.equal(card.nextLabel, "计划时间")
  assert.equal(card.next, new Date(item.next).toLocaleString("zh-CN", { timeZoneName: "short" }))
  assert.equal(card.timeHint, card.next)
  assert.deepEqual([...new URLSearchParams(card.search)], [["session", sessionId]])
  assert.equal(scheduleRule("cron:5 9 * * 1-5"), "周一至周五 · 09:05")
})

test("已停止优先于时间，无下次安排与已停止分开显示，十种语言都有可用词条", () => {
  for (const language of SUPPORTED_LANGUAGES) {
    const text = labels[language]
    const stopped = reminderCard({ ...item, stopped: true, rule: "adaptive" }, language)
    assert.equal(stopped.frequency, text.adaptive)
    assert.equal(stopped.nextLabel, undefined)
    assert.equal(stopped.next, text.reminderStopped)
    const unscheduled = reminderCard({ ...item, next: 0 }, language)
    assert.equal(unscheduled.frequency, text.once)
    assert.equal(unscheduled.next, text.noNext)
    assert.equal(unscheduled.timeHint, "")
    assert.ok(text.sessionRemindersPartial.includes("{{count}}"))
    for (const key of ["legacyReminders", "plannedTime", "reminderStopped", "noNext", "once", "adaptive", "view", "refresh"]) assert.ok(text[key])
    assert.ok(!nextScheduleTime(item.next, "UTC", item.next - 60000, language).includes("{{"))
    assert.ok(!scheduleRule("interval:5m", language).includes("{{"))
  }
})

test("提醒打开和重新获焦的重叠读取共用请求，离开视图中止且不消费旧设备结果", async () => {
  const pending = [], displayed = []
  const reader = scheduleReader(signal => {
    const task = Promise.withResolvers()
    pending.push({ signal, task })
    return task.promise
  }, data => displayed.push(data))
  const initial = reader.run()
  reader.run(); reader.run()
  assert.equal(pending.length, 1)
  const result = { items: [item], unreadable: 1 }
  pending[0].task.resolve(result)
  await initial
  const refresh = reader.run()
  reader.stop()
  assert.ok(pending[1].signal.aborted)
  pending[1].task.resolve({ items: [], unreadable: 0 })
  await refresh
  assert.deepEqual(displayed, [result])
})
