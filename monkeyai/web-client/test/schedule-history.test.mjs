import test from "node:test"
import assert from "node:assert/strict"
import { readScheduleRuns, scheduleReader } from "../src/lib/device-schedules.ts"
import { canReview, createdScheduleView, historyGroup, historyNames, historySelection, readScheduleHistory, runAction, scheduleTabSearch } from "../src/lib/schedule-history.ts"
import { blankSchedule, confirmsSave, scheduleInput } from "../src/lib/schedule-draft.ts"
import { weekVisible } from "../src/lib/schedule-week.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }

const row = { plan: "a", id: "r", name: "AI 周报", manual: true, status: "completed", session: "s", detail: "", due: 10, started: 11, removable: true }
const unknown = { ...row, status: "unknown", removable: false }
const select = query => historySelection(new URLSearchParams(query))

test("全部记录仅查询历史，设备时区已知时不轮询任务配置；指定任务才取标题和计划时区", async () => {
  const calls = [], signal = new AbortController().signal
  const plans = [{ id: row.plan, name: "任务新标题", zone: "Asia/Tokyo" }]
  const source = {
    options: { timeZone: "Asia/Shanghai" },
    async list(s) { assert.equal(s, signal); calls.push("list"); return plans },
    async runs(params, s) { assert.equal(s, signal); calls.push(params); return [row] },
  }
  const all = await readScheduleHistory(source, signal, "")
  assert.deepEqual(calls, [{ historyOnly: true }])
  assert.equal(all.plans, undefined)
  assert.equal(historyNames(all.plans ?? [], all.runs, "", "").get(row.plan), row.name)
  const filtered = await readScheduleHistory(source, signal, row.plan)
  assert.deepEqual(calls.slice(1), ["list", { id: row.plan, historyOnly: true }])
  assert.equal(filtered.plans[0].zone, plans[0].zone)
  assert.equal(historyNames(filtered.plans, filtered.runs, row.plan, "").get(row.plan), plans[0].name)
})

test("旧端缺时区按需取目录，不可读仍显示全部历史；定向查询和核对保存不能拿失败当空目录", async () => {
  const signal = new AbortController().signal, options = {}, displayZone = "America/New_York"
  const source = { options, async list() { return [{ id: row.plan, displayZone }] }, async runs() { return [row] } }
  const history = await readScheduleHistory(source, signal, "")
  assert.equal(blankSchedule(options, history.plans[0].displayZone).zone, displayZone)
  const offline = { ...source, async list() { throw new Error("offline") } }
  assert.deepEqual(await readScheduleHistory(offline, signal, ""), { plans: undefined, runs: [row] })
  assert.equal(blankSchedule(options), undefined)
  await assert.rejects(readScheduleHistory(offline, signal, row.plan), /offline/)
  await assert.rejects(readScheduleHistory(offline, signal, "", true), /offline/)
})

test("全部历史中新建后恢复目录核验，运行记录读取失败也不重发已提交的任务", async () => {
  const options = { timeZone: "Asia/Shanghai", planFields: true }
  const draft = blankSchedule(options), input = scheduleInput({ ...draft, prompt: "查最新进度" })
  const current = { ...input.spec, id: input.id, revision: 1, enabled: true, next: +new Date(2027, 1, 1) }
  const source = { options, async list() { return [current] }, async runs() { throw new Error("offline") } }
  const history = await readScheduleHistory(source, new AbortController().signal, "", true)
  assert.equal(history.runs, undefined)
  assert.equal(confirmsSave(input, history.plans[0], false), true)
})

test("慢历史等同一批次的目录结束，刷新不重复占用读取名额，切页后拒收迟到回执", async () => {
  const pending = [], seen = []
  const source = {
    options: {}, async list() { throw new Error("offline") },
    runs() { const read = Promise.withResolvers(); pending.push(read); return read.promise },
  }
  const reader = scheduleReader(signal => readScheduleHistory(source, signal, ""), value => seen.push(value))
  const old = reader.run()
  reader.run()
  reader.refresh()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(pending.length, 1)
  pending[0].resolve([row])
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(pending.length, 2)
  assert.deepEqual(seen, [])
  reader.stop()
  pending[1].resolve([unknown])
  assert.equal(await old, undefined)
  assert.deepEqual(seen, [])
})

test("普通页签往返保留周历、卡片和历史各自的筛选，切换时不带回详情定位", () => {
  const list = { view: "schedules", layout: "week", day: "2026-12-18", filter: "paused", q: "草稿 & AI" }
  const history = { plan: "a", trigger: "manual", status: "completed", keyword: "AI 周报" }
  const search = new URLSearchParams({ ...list, ...history, tab: "runs", task: "a", run: "r", due: "10" })
  const back = scheduleTabSearch(search.toString(), false)
  assert.deepEqual(Object.fromEntries(back), { ...list, ...history })
  assert.equal(weekVisible(back, "cards", true), true)
  back.set("day", "2026-12-25")
  const runs = scheduleTabSearch(back.toString(), true)
  assert.deepEqual(Object.fromEntries(runs), { ...list, day: "2026-12-25", ...history, tab: "runs" })
  assert.equal(weekVisible(runs, "cards", true), false)
  assert.equal(historySelection(runs).matches(row), true)
  assert.equal(historySelection(runs).matches({ ...row, plan: "other" }), false)
})

test("定向查看某个任务的记录清除旧历史条件和重复参数，不让旧搜索遮住目标", () => {
  const before = "view=schedules&tab=runs&plan=old&plan=duplicate&status=exception&trigger=scheduled&keyword=old&q=keep&filter=active"
  const runs = scheduleTabSearch(before, true, "a&status=failed")
  assert.deepEqual(runs.getAll("plan"), ["a&status=failed"])
  assert.deepEqual(Object.fromEntries(runs), { view: "schedules", tab: "runs", q: "keep", filter: "active", plan: "a&status=failed" })
  assert.equal(historySelection(runs).matches({ ...row, plan: "a&status=failed" }), true)
})

test("从筛选后的运行记录新建独立任务，确认前不改历史或继承来源，确认后清除遮挡条件", () => {
  const list = "view=schedules&layout=cards&day=2026-12-18&filter=paused&q=old&lang=en-US"
  const history = scheduleTabSearch(list + "&task=old&due=1&run=old-run", true, "old")
  history.set("trigger", "manual")
  history.set("keyword", "old")
  history.set("status", "exception")
  const before = history.toString()
  const draft = blankSchedule({ timeZone: "Asia/Shanghai", planFields: true }, undefined, Date.now(), history.get("day"))
  assert.equal(draft.startDate, "2026-12-18")
  assert.equal(draft.newChat, true)
  assert.equal(draft.originSession, undefined)
  assert.notEqual(draft.id, "old")
  const input = scheduleInput({ ...draft, prompt: "查最新进度" })
  const current = { ...input.spec, id: input.id, revision: 1, enabled: true, next: +new Date(2026, 11, 24, 9) }
  assert.equal(confirmsSave(input, { ...current, id: "old" }, false), false)
  assert.equal(history.toString(), before)
  assert.equal(scheduleTabSearch(before, false).toString(), list + "&plan=old&trigger=manual&keyword=old&status=exception")
  assert.equal(confirmsSave(input, current, false), true)
  const result = createdScheduleView(before, current, "week", true)
  assert.equal(result.search, "view=schedules&layout=cards&day=2026-12-18&lang=en-US")
  assert.equal(result.focus, undefined)
  assert.equal(history.toString(), before)
})

test("历史新建返回周历按设备实际首次排期跨周定位，不把历史页自身当成卡片偏好", () => {
  const created = { id: "created", next: +new Date(2027, 0, 4, 0, 5), enabled: true }
  for (const [layout, preferred] of [["&layout=week", "cards"], ["&day=2026-12-31", "cards"], ["", "week"]]) {
    const search = "view=schedules&tab=runs&plan=old&plan=another&keyword=test&run=r&filter=paused&q=test" + layout
    assert.equal(weekVisible(new URLSearchParams(search), preferred, true), false)
    const result = createdScheduleView(search, created, preferred, true)
    const params = new URLSearchParams(result.search)
    assert.equal(weekVisible(params, preferred, true), true)
    assert.equal(params.get("day"), "2027-01-04")
    assert.equal(params.get("layout"), layout === "&layout=week" ? "week" : null)
    assert.deepEqual(result.focus, { id: created.id, due: created.next })
    for (const key of ["tab", "plan", "keyword", "run", "filter", "q"]) assert.equal(params.has(key), false)
    for (const [task, supported] of [[created, false], [{ ...created, enabled: false }, true], [{ ...created, next: 0 }, true]]) {
      const plain = createdScheduleView(search, task, preferred, supported)
      assert.equal(plain.search, "view=schedules" + layout)
      assert.equal(plain.focus, undefined)
    }
  }
})

test("历史按任务、触发方式、会话状态与名称组合筛选，状态不可用时不推断成功", () => {
  const { matches, filtered } = select("plan=a&trigger=manual&status=idle&keyword=+ai+")
  assert.ok(filtered && matches(row))
  for (const diff of [{ name: "周报" }, { manual: false }, { plan: "b" }, { status: "unknown" },
    { sessionStatusUnavailable: true }, { sessionStatus: "error" }, { notStarted: true }]) assert.ok(!matches({ ...row, ...diff }))
  assert.ok(matches({ ...row, status: "failed", detail: "adaptive_decision_missing" }))
  assert.ok(select("trigger=scheduled&status=exception").matches({ ...row, manual: false, sessionStatus: "interrupted" }))
  assert.ok(select("status=running").matches({ ...row, status: "waiting" }))
  for (const key of ["failed", "error", "interrupted", "runInterrupted"]) assert.equal(historyGroup(key), "exception")
  assert.ok(!select("status=bad&keyword=++&trigger=bad").filtered)
})

test("任务选项保留历史任务名，优先当前名称，不丢失已删除的过滤对象", () => {
  const rows = [row, { ...row, name: "旧标题" }, { ...row, plan: "b", name: "另一项" }]
  assert.equal(historyNames([], rows, "", "").get("a"), row.name)
  assert.deepEqual([...historyNames([{ id: "a", name: "新标题" }], rows, "c", "已删除")], [["a", "新标题"], ["b", "另一项"], ["c", "已删除"]])
})

test("同前缀长标题和完全同名的历史选项不截掉原文，筛选始终按任务编号", () => {
  const prefix = "تقرير · " + "项目进展周报".repeat(6)
  const rows = ["甲", "乙", "乙"].map((end, i) => ({ ...row, plan: "p" + i, id: "r" + i, name: prefix + end }))
  const names = historyNames([{ id: "p0", name: prefix + "更新" }], rows, "p1", "已删除")
  assert.deepEqual([...names.values()], [prefix + "更新", prefix + "乙", prefix + "乙"])
  for (const plan of names.keys()) {
    const { matches } = select(new URLSearchParams({ plan, keyword: "项目进展" }))
    assert.deepEqual(rows.filter(matches).map(r => r.plan), [plan])
  }
})

test("回执行缺少有效编号、状态、会话格式或运行号重复时拒绝作为核对依据", () => {
  for (const rows of [[row, row], ...[{ id: "" }, { plan: " " }, { status: "" }, { session: "  " }].map(diff => [{ ...row, ...diff }])])
    assert.throws(() => readScheduleRuns(rows))
})

test("仅未知且没有可信会话状态的运行能复核，复核不会误删", async () => {
  assert.ok(canReview(unknown))
  assert.ok(canReview({ ...unknown, sessionStatusUnavailable: true }))
  assert.ok(!canReview({ ...unknown, sessionStatus: "running" }))
  assert.ok(!canReview({ ...unknown, status: "reviewed" }))
  const calls = []
  const action = runAction({ async review(id) { calls.push(id) } }, unknown, "reviewRun")
  assert.ok(!action.matches([{ ...unknown, sessionStatus: "idle" }]))
  assert.ok(await action.confirm([unknown], new AbortController().signal))
  assert.deepEqual(calls, ["r"])
})

test("确认框中记录已失效或不可删除时阻止写入，不能用相同名字的其他轮次代替", async () => {
  const writes = []
  const api = { async removeRun(v) { writes.push(v) } }
  for (const rows of [undefined, [], [unknown], ...[{ id: "other" }, { plan: "b" }, { name: "新标题" }, { due: 99 }, { removable: false }].map(change => [{ ...row, ...change }])]) {
    const action = runAction(api, row, "removeRun")
    assert.equal(await action.confirm(rows, new AbortController().signal), false)
  }
  assert.deepEqual(writes, [])
})

test("未写入的过期弹窗不能靠空历史报告删除，查证前后都要核对取消状态和原始轮次", async () => {
  let reads = 0
  let writes = 0
  const stale = runAction({ async removeRun() { writes++ }, async runs() { reads++; return [] } }, row, "removeRun")
  const signal = new AbortController().signal
  assert.equal(await stale.confirm([], signal), false)
  assert.equal(await stale.confirm([], signal), false)
  assert.equal(stale.stale, true)
  assert.equal(await stale.confirm([row], signal), false)
  assert.equal(writes, 0)
  assert.equal(reads, 0)
  for (const review of [true, false]) {
    const controller = new AbortController(), pending = Promise.withResolvers()
    const item = review ? unknown : row
    const write = async () => { throw new Error("schedule_unconfirmed") }
    const action = runAction({ review: write, removeRun: write, runs: () => pending.promise,
      results: { forgetRun: assert.fail } }, item, review ? "reviewRun" : "removeRun")
    const result = action.confirm([item], controller.signal)
    await Promise.resolve()
    controller.abort()
    pending.resolve(review ? [{ ...item, status: "reviewed" }] : [])
    assert.equal(await result, false)
  }
})

test("复核回执异常后只接受原计划、原时刻、原名称的精确已核查记录", async () => {
  let writes = 0, current
  const target = runAction({ review: async () => { writes++; throw new Error("schedule_unconfirmed") },
    runs: async () => [current] }, unknown, "reviewRun")
  const signal = new AbortController().signal
  for (const diff of [{ name: "另一任务" }, { due: 100 }, { plan: "foreign" }, { id: "recent" }, {}]) {
    current = { ...unknown, status: "reviewed", ...diff }
    assert.equal(await target.confirm([unknown], signal), !Object.keys(diff).length)
  }
  assert.equal(writes, 1)
})

test("写入回执丢失后只精确查询；删除和复核用不同的确认条件，检查可取消", async () => {
  for (const review of [true, false]) {
    const calls = [], reads = [], controller = new AbortController()
    const item = review ? unknown : row
    const results = [null, [item], review ? [{ ...item, status: "reviewed" }] : []]
    const write = async input => { calls.push(input); throw new Error("offline") }
    const source = { review: write, removeRun: write, async runs(input, signal) {
      reads.push(input); assert.equal(signal, controller.signal)
      const result = results.shift()
      if (!result) throw new Error("offline")
      return result
    } }
    const action = runAction(source, item, review ? "reviewRun" : "removeRun")
    for (const expected of [false, false, true]) assert.equal(await action.confirm([item], controller.signal), expected)
    controller.abort()
    assert.equal(await action.confirm([item], controller.signal), false)
    assert.deepEqual(calls, [review ? "r" : { plan: "a", id: "r" }])
    assert.deepEqual(reads, Array(3).fill({ id: "a", run: "r" }))
  }
})

test("立即运行、历史状态和确认操作在十种语言中都有文案，名称和时间占位符完整", () => {
  assert.equal(Object.keys(locales).length, 10)
  for (const [language, strings] of Object.entries(locales)) {
    for (const key of ["run", "submitting", "queued", "starting", "checkRun", "checkingReceipt", "runUnconfirmed", "runStatusUnavailable",
      "runConfirmed", "reviewRequired", "history", "status_success", "status_running", "status_created", "status_error", "status_interrupted",
      "allStatuses", "allTypes", "allTasks", "reviewRun", "removeRun", "new", "createPlan", "editPlan", "shortName", "nameHint",
      "create", "save", "created", "saved", "checkCreate", "checkSave", "createUnconfirmed", "saveUnconfirmed"]) assert.ok(strings[key], language + ":" + key)
    assert.notEqual(strings.checkCreate, strings.create)
    assert.notEqual(strings.checkSave, strings.save)
    for (const key of ["confirmReview", "confirmRemoveRun"]) for (const token of ["{{time}}", "{{name}}"]) assert.ok(strings[key].includes(token), language + ":" + key)
    assert.ok(strings.matchingRunCount.includes("{{count}}"), language)
  }
})
