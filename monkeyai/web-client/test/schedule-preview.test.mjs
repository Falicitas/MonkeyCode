import assert from "node:assert/strict"
import test from "node:test"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }
import { scheduleOptions, scheduleSaveRejection } from "../src/lib/device-schedules.ts"
import { blankSchedule, editSchedule, scheduleDay, scheduleInput, scheduleTiming } from "../src/lib/schedule-draft.ts"
import { previewTime, schedulePreview, updatePreview, watchPreviewTime } from "../src/lib/schedule-preview.ts"
import { pickDay, validityFocus } from "../src/lib/schedule-ranges.ts"

const now = Date.parse("2026-12-17T15:59:31.123Z")
const source = { options: scheduleOptions({ timeZone: "Asia/Shanghai", planFields: true }) }
const plan = { ...blankSchedule(source.options, undefined, now), revision: 3, endDate: "2026-12-18", prompt: "整理周报" }

test("最后一期保存被明确拒绝后，不再使用过期预览、在途重查或自动重试的结果", () => {
  const first = schedulePreview(source, plan)
  const offered = updatePreview(first, first, now + 1)
  assert.equal(previewTime(plan, plan, offered, now), now + 1)
  const refreshing = updatePreview(offered, offered, "retry")
  assert.equal(previewTime(plan, plan, refreshing, now + 1), undefined)
  const refreshed = updatePreview(refreshing, refreshing, now + 5000)
  const reason = scheduleSaveRejection(Object.assign(new Error("schedule_no_future_run"), { code: -32602 }))
  assert.equal(reason, "noFuture")
  for (const current of [offered, refreshing, refreshed]) {
    const rejected = updatePreview(current, offered, reason)
    assert.equal(previewTime(plan, plan, rejected, now), 0)
    for (const value of [now + 9000, "error", "retry"]) {
      assert.equal(updatePreview(rejected, refreshing, value), rejected)
      assert.equal(updatePreview(rejected, rejected, value), rejected)
    }
  }
  for (const code of [-32603, -32000, undefined]) {
    const err = new Error("schedule_no_future_run")
    if (code) err.code = code
    assert.equal(scheduleSaveRejection(err), undefined)
  }
})

test("同一排期改名、改正文、调色和更换资源不改变拒绝状态，预览不包含执行配置", () => {
  const request = schedulePreview(source, plan)
  const rejected = updatePreview(request, request, "noFuture")
  const changed = { ...plan, name: "日报", prompt: "替换正文", color: "pink", project: "work", expert: "a",
    model: "writer", resources: "[]", attachments: [{ uri: "file:test", name: "a.txt" }] }
  assert.equal(schedulePreview(source, changed, rejected), rejected)
  assert.equal(previewTime(plan, changed, rejected, now), 0)
  assert.deepEqual(request.timing.params, scheduleTiming(plan))
  assert.deepEqual(Object.keys(request.timing.params).sort(), ["clock", "endDate", "followDeviceZone", "rule", "startDate", "zone"])
  assert.equal(scheduleInput(changed, plan).spec.prompt, changed.prompt)
})

test("改排期再切回、断连和同设备重连都不能接收旧预览或拒绝，重试只接受最新请求", () => {
  const original = { ...plan, originSession: "chat", endClock: "12:00" }
  const request = schedulePreview(source, original)
  const failed = updatePreview(request, request, "error")
  const retry = updatePreview(failed, failed, "retry")
  assert.equal(previewTime(original, original, failed, now), "error")
  assert.equal(updatePreview(retry, request, now + 5), retry)
  assert.equal(previewTime(original, original, updatePreview(retry, retry, now + 10), now), now + 10)
  for (const patch of [{ clock: "10:00" }, { zone: "Europe/Berlin" }, { rule: "weekdays" }, { startDate: "2026-12-18" },
    { endDate: "2026-12-19" }, { endClock: "13:00" }, { at: now }, { expiresAt: now }, { enabled: false }, { followDeviceZone: true }]) {
    const changed = schedulePreview(source, { ...original, ...patch }, failed)
    assert.notEqual(changed.timing, request.timing)
    assert.equal(changed.next, undefined)
    const restored = schedulePreview(source, original, changed)
    assert.notEqual(restored.timing, request.timing)
    for (const next of [changed, restored]) {
      assert.equal(updatePreview(next, request, "noFuture"), next)
      assert.equal(updatePreview(next, request, now + 1), next)
    }
  }
  for (const replacement of [undefined, { ...source }]) {
    const changed = schedulePreview(replacement, original, failed)
    assert.notEqual(changed.timing, request.timing)
    assert.equal(updatePreview(changed, request, "noFuture"), changed)
  }
})

test("拒绝优先于换区首期和一次性计划的原始毫秒；到点后单次归零，周期重新预览", () => {
  const at = now + 60000
  const base = { ...plan, next: at, displayZone: "America/New_York" }
  for (const original of [base, { ...base, at, rule: "once" }, { ...base, at, rule: "adaptive", newChat: false, originSession: "chat" }]) {
    for (const fields of [false, true]) {
      const draft = editSchedule(original, fields, now)
      const request = schedulePreview(source, draft)
      assert.equal(previewTime(original, draft, request, now), at)
      assert.equal(previewTime(original, draft, request, at), original.at ? 0 : undefined)
      assert.equal(previewTime(original, draft, updatePreview(request, request, "noFuture"), now), 0)
      if (original.at) assert.equal(scheduleInput(draft, original).spec.at, at)
    }
  }
})

test("最后一期等于精确截止毫秒仍有效，超出一毫秒或设备返回零才无下期；暂停时不要求有下期", () => {
  const draft = { ...plan, expiresAt: now + 2000 }
  const request = schedulePreview(source, draft)
  for (const time of [0, draft.expiresAt - 1, draft.expiresAt, draft.expiresAt + 1]) {
    const returned = updatePreview(request, request, time)
    assert.equal(previewTime(draft, draft, returned, now), time > draft.expiresAt ? 0 : time)
  }
  const paused = { ...draft, enabled: false }
  assert.equal(previewTime(draft, paused, schedulePreview(source, paused, request), now), undefined)
})

test("过期修正按执行时区定位今天，不替用户改值；单日整体平移，跨日调整结束日", () => {
  const midnight = now + 30000
  const today = scheduleDay(midnight, plan.zone)
  assert.equal(today, "2026-12-18")
  assert.equal(scheduleDay(midnight, "America/New_York"), "2026-12-17")
  const original = "2026-11-30", end = "2026-12-02"
  const range = validityFocus(original, end, false, today)
  assert.deepEqual(range, { range: { start: original, end, editing: "end" }, cursor: today })
  assert.deepEqual(pickDay(range.range, today, original), { start: original, end: today, editing: "end" })
  const single = validityFocus(original, original, false, today)
  assert.equal(single.range.editing, "start")
  assert.deepEqual(pickDay(single.range, today, original), { start: today, end: today, editing: "end" })
  assert.deepEqual(validityFocus(original, "", true, today), { range: { start: original, end: "", editing: "start" }, cursor: today })
  assert.equal(validityFocus(original, end, false).cursor, original)
  assert.equal(validityFocus(original, "2027-02-01", false, today).cursor, "2027-02-01")
  for (const lang of SUPPORTED_LANGUAGES) {
    for (const key of ["noFuture", "noFutureInstant", "adjustDate", "adjustValidity", "adjustTime", "adjustRule"]) {
      assert.ok(locales[lang][key]?.trim(), lang + ":" + key)
    }
  }
})

test("长定时分段；过期、切回窗口和页面可见只刷新一次，移除监听后不再刷新", t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now })
  for (const key of ["window", "document"]) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value: new EventTarget() })
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key])
  }
  const wake = () => {
    window.dispatchEvent(new Event("focus"))
    document.dispatchEvent(new Event("visibilitychange"))
  }
  let count = 0
  const delay = 2_147_483_647
  const clean = watchPreviewTime(now + delay + 20, () => count++)
  t.mock.timers.tick(delay)
  wake()
  t.mock.timers.tick(19)
  assert.equal(count, 0)
  t.mock.timers.tick(1)
  wake()
  assert.equal(count, 1)
  clean()
  const stop = watchPreviewTime(Date.now() + 60000, () => count++)
  t.mock.timers.setTime(Date.now() + 60000)
  wake()
  assert.equal(count, 2)
  stop()
  watchPreviewTime(Date.now() + 10, () => count++)()
  t.mock.timers.tick(10000)
  wake()
  assert.equal(count, 2)
})
