import assert from "node:assert/strict"
import test from "node:test"
import { chatSchedule, readChatRuns, runPickerAction, scheduleBackSearch } from "../src/lib/schedule-chat.ts"
import { scheduleTabSearch } from "../src/lib/schedule-history.ts"
import { scheduleSessionSearch } from "../src/lib/schedule-manual.ts"
import { scheduleListSearch } from "../src/lib/schedule-removal.ts"
import { slotSearch } from "../src/lib/schedule-week.ts"
import { readScheduleRuns, scheduleReader } from "../src/lib/device-schedules.ts"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import labels from "../src/i18n/schedule.json" with { type: "json" }

const summary = { id: "chat", schedulePlanId: "p", scheduleRunId: "latest" }
const selected = query => chatSchedule(new URLSearchParams("session=chat&" + query), "chat", summary)
const row = { id: "r", plan: "p", session: "chat", name: "周一报告", due: 150, started: 160, status: "completed", detail: "", manual: false }
const signal = new AbortController().signal

test("普通侧栏只展示目录归属；显式链接覆盖最近一次，不把不同计划的编号拼在一起", () => {
  assert.deepEqual(selected(""), { plan: "p", selected: "latest" })
  assert.deepEqual(selected("schedule=p"), { plan: "p", selected: "latest" })
  assert.deepEqual(selected("schedule=another"), { plan: "another", selected: undefined })
  assert.deepEqual(selected("schedule=another&run=old"), { plan: "another", selected: "old" })
  assert.deepEqual(selected("run=old"), { plan: "p", selected: "old" })
  assert.equal(chatSchedule(new URLSearchParams("session=chat"), "chat", { ...summary, id: "other" }), undefined)
  assert.equal(chatSchedule(new URLSearchParams("view=schedules&task=p&run=r"), "chat", summary), undefined)
  assert.equal(chatSchedule(new URLSearchParams("session=other&schedule=p&run=r"), "chat", summary), undefined)
})

test("同聊天多轮次、不同聊天和未加载目录的深链均保留完整精确编号", () => {
  for (const item of [row, { ...row, id: "earlier" }, { ...row, id: "&run=2", plan: "p#/?", session: "other/&?" }]) {
    const query = new URLSearchParams(scheduleSessionSearch(item))
    assert.deepEqual(chatSchedule(query, item.session), { plan: item.plan, selected: item.id })
    assert.equal(query.getAll("run").length, 1)
    assert.equal(query.getAll("session").length, 1)
  }
  assert.equal(chatSchedule(new URLSearchParams("session=chat&run=r"), "chat"), undefined)
})

test("反复切换运行后，查看计划详情仍能回到原设备的筛选和日期，清掉旧任务与轮次", () => {
  const path = "/device/target"
  const list = "view=schedules&tab=runs&plan=p&trigger=manual&status=exception&keyword=AI%26B&layout=week&day=2026-12-17&filter=paused&q=abc"
  const back = scheduleBackSearch(path, path + "?" + list + "&task=old&due=120&run=old&schedule=wrong")
  assert.equal(scheduleBackSearch(path, path + "?" + back), list)
  const detail = slotSearch(back, "other&run=1")
  assert.equal(new URLSearchParams(detail).get("task"), "other&run=1")
  assert.equal(scheduleListSearch(detail), list)
  for (const wrong of [undefined, {}, "", path + "b?" + list, path + "?" + list + "&session=wrong", path + "?q=wrong"]) {
    assert.equal(scheduleBackSearch(path, wrong), "view=schedules")
  }
})

test("无结果聊天不提供空打开按钮，待核查时只进入该计划记录，不沿用旧关键词和聊天选择", () => {
  for (const status of ["failed", "completed", "unknown", "reviewed", "missed"]) {
    assert.equal(runPickerAction({ ...row, status }), "open")
    assert.equal(runPickerAction({ ...row, status }, () => false), status === "unknown" ? "taskRecords" : undefined)
    assert.equal(runPickerAction({ ...row, status, session: "" }), status === "unknown" ? "taskRecords" : undefined)
  }
  assert.equal(runPickerAction({ ...row, status: "unknown", session: "", sessionStatus: "idle" }), undefined)
  const back = scheduleBackSearch("/d", "/d?view=schedules&tab=runs&keyword=old&plan=last&status=running&trigger=manual&run=x&day=2026-12-18")
  assert.deepEqual(Object.fromEntries(scheduleTabSearch(back, true, row.plan)), {
    view: "schedules", tab: "runs", day: "2026-12-18", plan: row.plan,
  })
})

test("菜单按本计划请求最近历史加精确旧轮次，按应运行、实际启动时间排序，不修改设备结果", async () => {
  const runs = readScheduleRuns([row, { ...row, id: "old", due: 1, started: 300, anchor: "message" },
    { ...row, id: "latest", status: "failed", started: 200 }], "p")
  const result = await readChatRuns({
    async list(s) { assert.equal(s, signal); return [{ id: "other", zone: "UTC" }, { id: "p", zone: "Asia/Shanghai" }] },
    async runs(query, s) {
      assert.equal(s, signal)
      assert.deepEqual(query, { id: "p", historyOnly: true, run: "old" })
      return runs
    },
  }, "p", "old", signal)
  assert.equal(result.zone, "Asia/Shanghai")
  assert.equal(result.badge, "error")
  assert.deepEqual(result.runs.map(r => r.id), ["latest", "r", "old"])
  assert.equal(result.runs[2].anchor, "message")
  assert.deepEqual(runs.map(r => r.id), ["r", "old", "latest"])
})

test("仅最近一条可信的异常或中断显示角标，不把未知、未启动或更早的失败标为本轮失败", async () => {
  for (const [fields, expected] of [
    [{ status: "interrupted" }, "interrupted"], [{ sessionStatus: "error" }, "error"],
    [{ status: "failed", sessionStatusUnavailable: true }, undefined], [{ status: "failed", notStarted: true }, undefined],
    [{ status: "failed", detail: "adaptive_decision_missing" }, undefined], [{ status: "unknown" }, undefined],
    [{ status: "failed", sessionStatus: "idle" }, undefined], [{ status: "completed" }, undefined],
  ]) {
    const data = await readChatRuns({ list: async () => [], runs: async params => {
      assert.deepEqual(params, { id: "p", historyOnly: true })
      return [{ ...row, ...fields }, { ...row, id: "prior", due: 1, status: "failed" }]
    } }, "p", undefined, signal)
    assert.equal(data.badge, expected)
    assert.equal(data.zone, undefined)
  }
  for (const lang of SUPPORTED_LANGUAGES) for (const key of ["history", "planDetail", "recentRuns", "recent", "open", "historyEmpty", "noSession"]) {
    assert.ok(labels[lang][key].trim(), lang + " " + key)
  }
})

test("两路读取全部回收后才刷新；失败可恢复，切换设备时不落入旧结果", async () => {
  let count = 0, finish
  const applied = []
  const reader = scheduleReader(s => readChatRuns({
    async list() {
      if (++count === 1) throw new Error("拒绝")
      return []
    },
    async runs() { return count === 1 ? new Promise(resolve => { finish = resolve }) : [row] },
  }, "p", undefined, s), result => applied.push(result))
  const first = reader.run()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(applied, [])
  finish([])
  await first
  assert.deepEqual(applied, [undefined])
  await reader.refresh()
  assert.deepEqual(applied[1].runs, [row])
  const late = reader.refresh()
  reader.stop()
  await late
  assert.equal(applied.length, 2)
  await assert.rejects(readChatRuns({ list: async () => [], runs: async () => { throw new Error("历史失败") } }, "p", "r", signal), /历史失败/)
})
