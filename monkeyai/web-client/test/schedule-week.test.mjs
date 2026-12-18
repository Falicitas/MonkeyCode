import test from "node:test"
import assert from "node:assert/strict"
import locales from "../src/i18n/schedule.json" with { type: "json" }
import { checkCalendarWindow, readScheduleCalendar, scheduleOptions, scheduleReader } from "../src/lib/device-schedules.ts"
import { blankSchedule, scheduleTiming } from "../src/lib/schedule-draft.ts"
import { monthGrid } from "../src/lib/schedule-ranges.ts"
import { createdWeekSlot, dayKey, focusGroup, localDay, readScheduleList, scheduleWeek, selectedDay, slotSearch, timelineTop, watchWeekLayout, weekCardLines, weekDate, weekDateTarget, weekGroups, weekPosition, weekVisible } from "../src/lib/schedule-week.ts"
import { scheduleListSearch } from "../src/lib/schedule-removal.ts"

const day = new Date(2026, 10, 24)
const { dates, start, end } = scheduleWeek(day)
const at = (hour, minute = 0) => +new Date(2026, 10, 24, hour, minute)
const plan = { id: "a", name: "每日 AI 简报", prompt: "收集项目更新", rule: "daily", enabled: true }
const interval = { ...plan, rule: "interval:5m" }
const slot = (due, plan = "a", overrides) => ({ plan, due, ...overrides })
const run = { id: "r", plan: "a", name: "简报", status: "completed", session: "s", detail: "", manual: false, due: at(9), started: at(9, 2) }
const group = (plans, slots, query = "") => weekGroups(dates, plans, slots, query, at(18))[1]

test("月历周首随界面语言改变，周历查询仍为本地周一零点到下周一", () => {
  assert.equal(dayKey(dates[0]), "2026-11-23")
  assert.equal(dayKey(dates[6]), "2026-11-29")
  assert.equal(start, +new Date(2026, 10, 23))
  assert.equal(end, +new Date(2026, 10, 30))
  for (const lang of Object.keys(locales)) {
    const grid = monthGrid("2026-11-01", lang)
    assert.equal(grid.length, 42)
    assert.equal(grid[0], lang === "ar" ? "2026-10-31" : ["ko-KR", "ja-JP", "en-US", "zh-TW"].includes(lang) ? "2026-11-01" : "2026-10-26")
  }
  assert.equal(timelineTop(new Date(at(9, 30))), 608)
  assert.equal(dayKey(localDay(new Date(2027, 0, 1), -1)), "2026-12-31")
})

test("夏令时的自然周不固定为 168 小时，本地回拨的两个同名时刻不能相互覆盖", () => {
  const original = process.env.TZ
  try {
    process.env.TZ = "America/New_York"
    const spring = scheduleWeek(selectedDay("2026-03-08")), fall = scheduleWeek(selectedDay("2026-11-01"))
    assert.equal(spring.end - spring.start, 167 * 3600000)
    assert.equal(fall.end - fall.start, 169 * 3600000)
    const early = Date.parse("2026-11-01T01:30:00-04:00"), late = Date.parse("2026-11-01T01:30:00-05:00")
    const groups = weekGroups(fall.dates, [plan], [slot(late), slot(early)], "", late)
    assert.deepEqual(groups[6][0].items.map(item => item.target.due), [early, late])
  } finally {
    if (original === undefined) delete process.env.TZ
    else process.env.TZ = original
  }
})

test("显式布局优先于日期和本地偏好，历史页和旧设备不加载周历，无效日期安全回退", () => {
  const visible = (query, preferred = "cards", supported = true) => weekVisible(new URLSearchParams(query), preferred, supported)
  assert.equal(visible("day=2026-11-24"), true)
  assert.equal(visible("layout=cards&day=2026-11-24", "week"), false)
  assert.equal(visible("", "week"), true)
  assert.equal(visible("tab=runs&layout=week"), false)
  assert.equal(visible("layout=week", "cards", false), false)
  assert.equal(scheduleOptions({ calendar: "true" }).calendar, false)
  for (const invalid of [null, "", "2026-02-29", "2026-11-3", "1969-12-31", "2026-12-05Z"]) assert.equal(+selectedDay(invalid, day), +day)
  assert.equal(dayKey(selectedDay("2028-02-29")), "2028-02-29")
})

test("周历日期焦点按十语周首、RTL 与月末翻页；保留确认、取消和 Tab 的原生行为", () => {
  for (const lang of Object.keys(locales)) {
    const current = "2026-11-01", grid = monthGrid(current, lang)
    assert.equal(weekDateTarget(current, "Home", lang), grid[0])
    assert.equal(weekDateTarget(current, "End", lang), grid[6])
    assert.equal(weekDateTarget(current, "ArrowLeft", lang), lang === "ar" ? "2026-11-02" : "2026-10-31")
    assert.equal(weekDateTarget(current, "ArrowRight", lang), lang === "ar" ? "2026-10-31" : "2026-11-02")
    assert.equal(weekDateTarget("2028-01-31", "PageDown", lang), "2028-02-29")
    assert.equal(weekDateTarget("2028-02-29", "PageUp", lang, true), "2027-02-28")
    assert.equal(weekDateTarget("2026-12-17", "PageDown", lang), "2027-01-17")
    for (const key of ["Escape", "Enter", " ", "Tab"]) assert.equal(weekDateTarget(current, key, lang), undefined)
  }
})

test("周历月历边界不跳回今天；设备支持的首末周只查询有效时间窗", () => {
  for (const [key, direction, page] of [["1970-01-01", "ArrowUp", "PageUp"], ["9999-12-31", "ArrowDown", "PageDown"]]) {
    assert.equal(weekDateTarget(key, direction, "zh-CN"), "")
    assert.equal(weekDateTarget(key, page, "en-US"), "")
    assert.equal(weekDateTarget(key, page, "ar", true), "")
    const { dates, start, end } = scheduleWeek(weekDate(key))
    assert.ok(dates.some(d => dayKey(d) === key))
    checkCalendarWindow({ start, end })
  }
  for (const key of ["1969-12-31", "10000-01-01", "2026-02-29", ""]) assert.equal(weekDate(key), undefined)
})

test("周历时间窗与设备约束一致；越界、错误字段、错误计划或相互矛盾的旧回执拒绝展示", () => {
  checkCalendarWindow({ start, end })
  checkCalendarWindow({ start: 0, end: 8 * 86400000 })
  for (const range of [[0, 0], [-1, 2], [0, 8 * 86400000 + 1], [1.5, 2], [NaN, 3], [253402300799998, 253402300800000]])
    assert.throws(() => checkCalendarWindow({ start: range[0], end: range[1] }), /invalid_schedule_range/)
  const parse = rows => readScheduleCalendar(rows, { start, end })
  assert.deepEqual(parse([slot(start), slot(end - 1)]), [slot(start), slot(end - 1)])
  for (const invalid of [null, {}, [null], [slot(end)], [slot(start - 1)], ...[
    { plan: "" }, { runId: false }, { runStatus: 1 }, { runDetail: {} }, { planOnly: "true" }, { run: {} },
    { run: { ...run, plan: "b" } }, { run, runId: "other" },
  ].map(fields => [slot(at(9), "a", fields)])]) assert.throws(() => parse(invalid))
})

test("周历并发读取目录与时刻，连续改期使整组失效，写回执只交付同一批次的新版", async () => {
  const lists = [], calendars = [], applied = []
  const source = {
    list(signal) {
      const read = Promise.withResolvers()
      lists.push({ ...read, signal })
      return read.promise
    },
    calendar(range, signal) {
      assert.deepEqual(range, { start, end })
      assert.equal(signal, lists.at(-1).signal)
      const read = Promise.withResolvers()
      calendars.push(read)
      return read.promise
    },
  }
  const reader = scheduleReader(signal => readScheduleList(source, signal, { start, end }), value => applied.push(value))
  const first = reader.run()
  assert.equal(lists.length, 1)
  assert.equal(calendars.length, 1)
  lists[0].resolve([plan])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(applied, [])
  const confirmed = reader.refresh()
  assert.equal(reader.refresh(), first)
  assert.equal(lists.length, 1)
  calendars[0].resolve([slot(at(9))])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(applied, [])
  assert.equal(lists.length, 2)
  assert.equal(calendars.length, 2)
  const current = { plans: [{ ...plan, name: "已改期", next: at(11) }], slots: [slot(at(11))] }
  calendars[1].resolve(current.slots)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(applied, [])
  lists[1].resolve(current.plans)
  assert.deepEqual(await confirmed, current)
  assert.deepEqual(applied, [current])
  reader.stop()
})

test("列表模式不取排期；空周、周历失败与目录失败含义不同，不能用旧时刻补空", async () => {
  const signal = new AbortController().signal, range = { start, end }
  let count = 0
  const source = { async list() { return [plan] }, async calendar() { count++; return [] } }
  assert.deepEqual(await readScheduleList(source, signal), { plans: [plan], slots: undefined })
  assert.equal(count, 0)
  assert.deepEqual(await readScheduleList(source, signal, range), { plans: [plan], slots: [] })
  assert.equal(count, 1)
  const fail = async () => { throw new Error("offline") }
  assert.deepEqual(await readScheduleList({ ...source, calendar: fail }, signal, range), { plans: [plan], slots: undefined })
  await assert.rejects(readScheduleList({ ...source, list: fail }, signal, range), /offline/)
})

test("切周中止两路读取，晚到的结果不会拼入新周，也不再发起旧请求", async () => {
  const wait = Promise.withResolvers(), controller = new AbortController(), calls = []
  const source = {
    async list(signal) { calls.push(signal); return [plan] },
    async calendar(_, signal) { calls.push(signal); return wait.promise },
  }
  const pending = readScheduleList(source, controller.signal, { start, end })
  controller.abort()
  wait.resolve([slot(at(9))])
  await assert.rejects(pending, { name: "AbortError" })
  await assert.rejects(readScheduleList(source, controller.signal, { start, end }), { name: "AbortError" })
  assert.deepEqual(calls, [controller.signal, controller.signal])
})

test("旧版内嵌运行仅取定时结果，旧占位只显示已启用的过去时刻，不混入已删除计划或手动运行", () => {
  const slots = readScheduleCalendar([
    slot(at(9), "a", { run }), slot(at(10), "a", { run: { ...run, manual: true } }),
    slot(at(12), "a", { planOnly: true }), slot(at(19), "a", { planOnly: true }),
    slot(at(12), "b", { planOnly: true }), slot(at(14), "deleted"),
  ], { start, end })
  assert.deepEqual(slots[0], { plan: "a", due: at(9), runId: "r", runStatus: "completed" })
  const groups = group([plan, { ...plan, id: "b", enabled: false }], slots)
  assert.deepEqual(groups.map(g => +g.items[0].date), [at(9), at(12)])
  assert.equal(groups[0].items[0].status, "idle")
  assert.equal(groups[1].items[0].status, undefined)
  assert.equal(group([plan], slots, "  ai ").length, 2)
  assert.equal(group([plan], slots, "项目").length, 2)
  assert.equal(group([plan], slots, "不存在").length, 0)
})

test("间隔计划按日聚合，以首次排期定位、最近定时回执标状态，选中后不猜具体轮次", () => {
  for (const [status, label] of [["running", "running"], ["completed", "idle"], ["failed", "error"], ["unknown", undefined], ["interrupted", "interrupted"]]) {
    const slots = [slot(at(17)), slot(at(16, 40), "a", { runId: "last", runStatus: status }), slot(at(16, 30), "a", { runId: "older", runStatus: "completed" }), slot(at(24))]
    const days = weekGroups(dates, [interval], slots, "", at(16, 42))
    const item = days[1][0].items[0]
    assert.equal(days[1].length, 1)
    assert.equal(+item.date, at(16, 30))
    assert.equal(item.slots.length, 3)
    assert.equal(item.runId, "last")
    assert.equal(item.status, label)
    assert.equal(item.target, undefined)
    assert.equal(days[2][0].items[0].target, undefined)
    assert.equal(days[2][0].items[0].status, undefined)
    assert.equal(focusGroup(days[1], { id: "a", due: at(17) }), days[1][0])
  }
})

test("重叠任务折入同一文件夹，按折叠高度重算边界，普通卡保留精确排期和运行", () => {
  const first = { ...interval, files: ["/tmp/report.md"] }
  const second = { ...plan, id: "b" }
  const event = slot(at(9, 5), "b", { runId: "r&1", runStatus: "failed", runDetail: "adaptive_decision_missing" })
  const groups = group([first, second], [slot(at(9)), event, slot(at(11), "b"), slot(at(12))])
  assert.deepEqual(groups.map(g => g.items.length), [2, 1])
  assert.equal(groups[0].items[0].attachment.name, "report.md")
  assert.equal(groups[0].items[1].status, "idle")
  assert.equal(focusGroup(groups, { id: "a", due: at(12) }), groups[0])
  assert.equal(focusGroup(groups, { id: "b", due: at(12) }), undefined)
  const params = "view=schedules&layout=week&day=2026-11-24&q=AI&run=old&due=10"
  assert.deepEqual(Object.fromEntries(new URLSearchParams(slotSearch(params, "b", groups[0].items[1].target))),
    { view: "schedules", layout: "week", day: "2026-11-24", q: "AI", task: "b", due: String(event.due), run: "r&1" })
  assert.equal(slotSearch(params, "a", groups[0].items[0].target), "view=schedules&layout=week&day=2026-11-24&q=AI&task=a")
})

test("纯附件间隔任务为频率保留一行，紧邻折叠，空出整行才扩展，末项最多三行", () => {
  const first = { ...interval, prompt: "  ", attachments: [{ name: "data.csv", uri: "data.csv" }] }
  const second = { ...plan, id: "b" }
  const near = minute => group([first, second], [slot(at(9, 5)), slot(at(9)), slot(at(9, minute), "b")])
  assert.deepEqual(near(108).map(g => g.items.length), [2])
  for (const [offset, lines] of [[109, 1], [123, 1], [124, 2], [138, 2], [139, 3]]) {
    const [current, next] = near(offset)
    const item = current.items[0]
    assert.equal(item.minHeight, 116)
    assert.equal(item.attachment.name, "data.csv")
    assert.equal(item.slots.length, 2)
    assert.equal(weekCardLines(item, next.top), lines)
    assert.equal(weekCardLines(next.items[0], Infinity), 3)
  }
})

test("正文和附件独立预留，高度不随翻译或正文长度变化，下一项为文件夹时同样限行", () => {
  for (const [prompt, files, height] of [["", [], 80], ["简报", [], 98], ["简报".repeat(500), ["report.md"], 134]]) {
    const [first, folder] = group([{ ...plan, prompt, files }], [slot(at(9)), slot(at(11, 20)), slot(at(11, 40))])
    const item = first.items[0]
    assert.equal(item.minHeight, height)
    assert.equal(folder.items.length, 2)
    assert.equal(weekCardLines(item, folder.top), height === 134 ? 1 : 3)
    assert.equal(weekCardLines(item, item.top + height + 16), 2)
  }
})

test("周历按工作区实际宽度切换单日，侧栏开合和暂时隐藏不重置滚动，卸载解除观察", t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver")
  let resize, observed, active = true
  class Observer {
    constructor(fn) { resize = fn }
    observe(node) { observed = node }
    disconnect() { active = false }
  }
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: Observer })
  t.after(() => original ? Object.defineProperty(globalThis, "ResizeObserver", original) : delete globalThis.ResizeObserver)
  const attrs = new Set()
  const node = { offsetWidth: 288, scrollTop: 463, toggleAttribute(name, value) {
    if (value) attrs.add(name); else attrs.delete(name)
  } }
  const stop = watchWeekLayout(node)
  assert.equal(observed, node)
  assert.equal(attrs.has("data-single-day"), true)
  for (const [width, single] of [[680, true], [681, false], [0, false], [1024, false], [480, true], [0, true]]) {
    node.offsetWidth = width
    resize()
    assert.equal(attrs.has("data-single-day"), single)
    assert.equal(node.scrollTop, 463)
  }
  stop()
  assert.equal(active, false)
})

test("同周窄屏切日、空白日和刷新不抢回滚动；换周或换搜索条件才重新定位", () => {
  const view = dayKey(dates[0]) + ":"
  const position = weekPosition()
  assert.equal(position(view, 120, 680, ""), 680)
  assert.equal(position(view, 120, 230, ""), undefined)
  assert.equal(position(view, 120, undefined, ""), undefined)
  assert.equal(position(view, 20, 310, ""), undefined)
  assert.equal(position(view + "简报", 100, undefined, ""), 100)
  assert.equal(position(view + "简报", Infinity, undefined, ""), undefined)
  assert.equal(position(view + "简报", 90, 0, ""), 0)
  assert.equal(position("2026-11-30:简报", 80, 230, ""), 230)
  assert.equal(weekPosition()(view, 120, undefined, ""), 120)
})

test("跨周新建等实际排期出现，间隔系列在重叠文件夹内也只定位一次，再次新建可以重新定位", () => {
  const position = weekPosition(), view = dayKey(dates[0]) + ":"
  const groups = group([interval, { ...plan, id: "b" }], [slot(at(8), "b"), slot(at(12), "b"), slot(at(12, 5)), slot(at(17))])
  const focus = { id: "a", due: at(17) }, key = focus.id + ":" + focus.due
  const top = focusGroup(groups, focus).top
  assert.equal(top, timelineTop(new Date(at(12))))
  assert.equal(position(view, 80, 512, key), 512)
  assert.equal(position(view, 80, 512, key, top), top)
  assert.equal(position(view, 80, 512, ""), undefined)
  assert.equal(position(view, 80, 512, key, top), undefined)
  assert.equal(position(view, 0, 0, "c:0", 0), 0)
})

test("周历新建保留所选日历日期，不用浏览器零点换算到设备，也不向旧设备写有效期", () => {
  const options = scheduleOptions({ calendar: true, planFields: true, timeZone: "America/New_York" })
  const draft = blankSchedule(options, undefined, at(12), "2026-12-04")
  assert.equal(draft.startDate, "2026-12-04")
  assert.equal(scheduleTiming(draft).zone, "America/New_York")
  assert.equal(scheduleTiming(draft).startDate, "2026-12-04")
  assert.equal(blankSchedule({ ...options, planFields: false }, undefined, at(12), "2026-12-04").startDate, undefined)
  assert.equal(blankSchedule({ ...options, timeZone: undefined }, undefined, at(12), "2026-12-04"), undefined)
})

test("跨周新建跟随设备返回的实际排期，保留视图并清除遮挡筛选；暂停或无下一轮不跳转", () => {
  const before = "view=schedules&layout=week&day=2026-11-24&filter=paused&q=AI"
  const next = +new Date(2026, 11, 4, 0, 15)
  const created = createdWeekSlot(before, { ...plan, next })
  assert.equal(created.search, "view=schedules&layout=week&day=2026-12-04")
  assert.deepEqual(created.focus, { id: plan.id, due: next })
  assert.equal(createdWeekSlot(before, { ...plan, next: 0 }), undefined)
  assert.equal(createdWeekSlot(before, { ...plan, enabled: false, next }), undefined)
  assert.equal(scheduleListSearch(slotSearch(before, plan.id, slot(at(11), plan.id, { runId: "r" }))), before)
})

test("周历、日期菜单、空状态和运行定位的十种语言词条与插值齐全", () => {
  for (const [lang, text] of Object.entries(locales)) {
    for (const key of ["weekView", "cardsView", "chooseDate", "prevMonth", "nextMonth", "emptyWeek", "emptyDay", "goToTaskDay", "notRun", "deviceZoneUnavailable"])
      assert.ok(text[key], lang + ":" + key)
    for (const [key, variable] of [["dayFrom", "time"], ["groupCount", "count"], ["intervalEvery", "duration"], ["createdNext", "time"]])
      assert.ok(text[key].includes("{{" + variable + "}}"), lang + ":" + key)
  }
})
