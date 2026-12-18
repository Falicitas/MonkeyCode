import assert from "node:assert/strict"
import test from "node:test"
import { directory } from "../src/lib/device-workspace.ts"
import { rollupStatuses, sidebarLabels } from "../src/lib/device-sidebar-status.ts"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import labels from "../src/i18n/schedule.json" with { type: "json" }
import {
  archiveTimeFormatter, archivedScheduleProject, scheduleRowIndexes, sidebarGroups, sidebarOrder,
  sidebarReveal, sidebarShortcutBlocked, sidebarWindowThreshold, toggleSidebarRange, watchSidebarViewport,
} from "../src/pages/client/device-sidebar-groups.ts"

const ids = rows => rows.map(s => s.id)
const projects = [{ id: "p" }, { id: "q" }]
const previous = { scheduledSession: true, previousScheduleSession: true }
const latest = { scheduledSession: true, schedulePlanId: "plan", scheduleRunId: "run" }
const rows = [
  { id: "chat" }, { id: "project", projectId: "p" }, { id: "run", ...latest },
  { id: "project-run", scheduledSession: true, projectId: "p", updatedAt: "2026-11-27" },
  { id: "old", ...previous, updatedAt: "2026-11-30" }, { id: "old-project", previousScheduleSession: true, projectId: "p" },
  { id: "pin", ...previous, pinned: true }, { id: "archived", ...previous, pinned: true, archivedAt: "2026-11-24" },
  { id: "folder-archive", ...previous, projectId: "q", archivedAt: "2026-12-04" },
].map(row => ({ updatedAt: "2026-11-24", status: "idle", ...row }))

test("会话目录只接受真实的任务标记和成对的编号，保留旧运行，不加载子代理和正文", async () => {
  const requests = []
  const { sessions } = await directory({ request(method) {
    requests.push(method)
    if (method === "_monkeyai/projects/list") return []
    return { sessions: [latest, previous, { ...latest, parent: { sessionId: "parent" } },
      { scheduledSession: 1, previousScheduleSession: "true", schedulePlanId: "p" },
      { schedulePlanId: 123, scheduleRunId: "r" }, { schedulePlanId: "p", scheduleRunId: " " },
      { schedulePlanId: "p", scheduleRunId: "r" },
    ].map((_meta, id) => ({ sessionId: String(id), _meta })) }
  } })
  assert.deepEqual(requests, ["_monkeyai/projects/list", "session/list"])
  assert.deepEqual(ids(sessions), ["0", "1", "3", "4", "5", "6"])
  assert.deepEqual(ids(sessions.filter(s => s.scheduledSession)), ["0", "1"])
  assert.deepEqual(ids(sessions.filter(s => s.previousScheduleSession)), ["1"])
  assert.deepEqual(sessions.filter(s => s.schedulePlanId || s.scheduleRunId).map(s => [s.schedulePlanId, s.scheduleRunId]),
    [["plan", "run"], ["p", "r"]])
  assert.deepEqual(ids(sidebarGroups(sessions, [], true).scheduled), ["0"])
})

test("定时会话位于置顶与项目之间，旧运行不重复铺开，置顶归档优先，搜索仍可回访", () => {
  const groups = sidebarGroups(rows, projects, true)
  assert.deepEqual(ids(groups.pinned), ["pin"])
  assert.deepEqual(ids(groups.scheduled), ["project-run", "run"])
  assert.deepEqual(ids(groups.folders.get("p")), ["project"])
  assert.deepEqual(ids([...groups.time.values()].flat()), ["chat"])
  assert.deepEqual(ids(groups.archived), ["folder-archive", "archived"])
  assert.equal(groups.sorted[0].id, "old")
  assert.equal(groups.sorted.length, rows.length)
  assert.equal(rows[0].id, "chat")
  for (const language of SUPPORTED_LANGUAGES) assert.ok(labels[language].noChatsYet.trim())
})

test("仅旧提醒或断开时不隐藏任何运行聊天，重连后使用最新目录归属", () => {
  const offline = sidebarGroups(rows, projects, false)
  assert.deepEqual(offline.scheduled, [])
  assert.deepEqual(ids(offline.folders.get("p")), ["project-run", "project", "old-project"])
  assert.deepEqual(ids([...offline.time.values()].flat()), ["old", "chat", "run"])
  assert.equal(sidebarOrder(offline, () => true, true).selectable.length, rows.length)
  const changed = rows.map(r => r.id === "old" ? { ...r, previousScheduleSession: false }
    : r.id === "run" ? { ...r, ...previous } : r)
  assert.deepEqual(ids(sidebarGroups(changed, projects, true).scheduled), ["old", "project-run"])
})

test("跨分组多选使用真实展示顺序；收起、运行中和已转历史的会话不进入批量操作", () => {
  const groups = sidebarGroups([...rows, { ...latest, id: "busy", status: "running" }], projects, true)
  assert.deepEqual(ids(sidebarOrder(groups, () => false, false).selectable), ["pin", "project-run", "run", "chat"])
  assert.deepEqual(ids(sidebarOrder(groups, () => true, true).selectable),
    ["pin", "project-run", "run", "project", "chat", "folder-archive", "archived"])
  assert.deepEqual(ids(sidebarOrder(groups, (id, archive) => !archive && id === "p", true).selectable),
    ["pin", "project-run", "run", "project", "chat", "archived"])
})

test("定时长列表保留可见区、首尾、选中与键盘焦点相邻项，未挂载行仍可选段", () => {
  const sessions = Array.from({ length: 1000 }, (_, i) => ({ ...latest, id: String(i) }))
  const indexes = scheduleRowIndexes(sessions.length, 500 * 34, 340, 88, 200)
  assert.deepEqual(indexes, [0, 88, 199, 200, 201, ...Array.from({ length: 22 }, (_, i) => i + 494), 999])
  assert.deepEqual(scheduleRowIndexes(0, 0, 0, -1, -1), [])
  assert.deepEqual(scheduleRowIndexes(100, -1000, 100, -1, -1), [0, 99])
  assert.deepEqual(scheduleRowIndexes(100, 5000, 100, 0, 99), [0, 98, 99])
  assert.deepEqual(ids(sidebarOrder(sidebarGroups(sessions, [], true), () => false, false).selectable), ids(sessions))
})

const archivedRun = (id, projectId, day, extra) => ({ ...previous, id, projectId,
  updatedAt: "2026-11-21", archivedAt: "2026-12-" + day, status: "idle", ...extra })

test("归档项目由各组最新归档时间定序，同刻按会话活动时间，删除项目与无项目的运行单列在后", () => {
  const items = [archivedRun("p1", "p", 12), archivedRun("q1", "q", 11), archivedRun("loose", "", 16),
    archivedRun("q2", "q", 12, { updatedAt: "2026-11-22", pinned: true }), archivedRun("lost", "removed", 14)]
  const groups = sidebarGroups(items, [...projects, { id: "empty" }], true)
  assert.deepEqual(ids(groups.archived), ["loose", "lost", "q2", "p1", "q1"])
  assert.deepEqual([...groups.archiveFolders].map(([key, folder]) => [key, folder.project.id, ids(folder.items)]),
    [["q", "q", ["q2", "q1"]], ["p", "p", ["p1"]]])
  assert.deepEqual(ids(groups.archiveLoose), ["loose", "lost"])
  assert.deepEqual(ids(sidebarOrder(groups, () => true, true).visible), ["q2", "q1", "p1", "loose", "lost"])
  assert.deepEqual(ids(sidebarOrder(groups, id => id !== "q", true).selectable), ["p1", "loose", "lost"])
  assert.deepEqual(sidebarOrder(groups, () => true, false).visible, [])
  assert.deepEqual(ids(items), ["p1", "q1", "loose", "q2", "lost"])
})

test("跨定时组和归档文件夹的 Shift 选段按当前可见顺序，可反向、可撤选，折叠或删除的起点不越界", () => {
  const items = [sessionRow("pinned", { pinned: true }), sessionRow("run", latest), sessionRow("chat", {}),
    archivedRun("p1", "p", 11), archivedRun("q1", "q", 12), archivedRun("q2", "q", 10), archivedRun("end", "", 15)]
  function sessionRow(id, fields) { return { id, status: "idle", updatedAt: "2026-11-21", ...fields } }
  const groups = sidebarGroups(items, projects, true)
  const { visible } = sidebarOrder(groups, () => true, true)
  const before = new Set(["pinned", "run"])
  const across = toggleSidebarRange(visible, before, "p1", "run")
  assert.deepEqual([...across], ["pinned", "run", "chat", "q1", "q2", "p1"])
  assert.deepEqual([...before], ["pinned", "run"])
  assert.deepEqual([...toggleSidebarRange(visible, across, "chat", "p1")], ["pinned", "run"])
  assert.deepEqual([...toggleSidebarRange(visible, new Set(), "q2", "end")], ["q2", "p1", "end"])
  const collapsed = sidebarOrder(groups, id => id !== "q", true).visible
  assert.deepEqual([...toggleSidebarRange(collapsed, before, "end", "q2")], ["pinned", "run", "end"])
  assert.equal(toggleSidebarRange(collapsed, before, "q2", "run"), before)
  assert.deepEqual([...toggleSidebarRange(visible, before, "run", "run")], ["pinned"])
  const moved = sidebarGroups([...items, archivedRun("p2", "p", 13)], projects, true)
  const reordered = sidebarOrder(moved, () => true, true).visible
  assert.deepEqual([...toggleSidebarRange(reordered, new Set(), "q1", "run")], ["run", "chat", "p2", "p1", "q1"])
})

test("上个选段起点开始运行后仍能定位，但运行中的起点、中间项和被点击行都不能成为操作对象", () => {
  const sessions = ["start", "next", "running", "end"].map(id => ({ ...latest, id,
    status: id === "start" || id === "running" ? "running" : "idle" }))
  const { visible, selectable } = sidebarOrder(sidebarGroups(sessions, [], true), () => true, true)
  assert.deepEqual(ids(visible), ["start", "next", "running", "end"])
  assert.deepEqual(ids(selectable), ["next", "end"])
  const picked = toggleSidebarRange(visible, new Set(), "end", "start")
  assert.deepEqual([...picked], ["next", "end"])
  assert.equal(toggleSidebarRange(visible, picked, "running", "end"), picked)
})

test("归档长组跨越未挂载行时，选段完整且收起文件夹后不再纳入操作", () => {
  const group = Array.from({ length: 2000 }, (_, i) => archivedRun(String(i), "q", 12, { status: i === 50 ? "running" : "idle" }))
  const groups = sidebarGroups([archivedRun("tail", "", 13), ...group], projects, true)
  const order = sidebarOrder(groups, () => true, true)
  const picked = toggleSidebarRange(order.visible, new Set(), "tail", "1")
  assert.equal(picked.size, 1999)
  assert.equal(picked.has("50"), false)
  assert.ok(picked.has("1234"))
  assert.deepEqual(ids(sidebarOrder(groups, () => false, true).selectable.filter(s => picked.has(s.id))), ["tail"])
})

test("搜索和取消多选都让出输入法、已处理按键、可见菜单与弹窗，不被隐藏抽屉拦截", t => {
  const saved = globalThis.document
  t.after(() => { if (saved) globalThis.document = saved; else delete globalThis.document })
  const layers = [{ getClientRects: () => [] }]
  globalThis.document = { querySelectorAll: selector => {
    for (const role of ["dialog", "alertdialog", "menu"]) assert.ok(selector.includes('[role="' + role + '"]'))
    return layers
  } }
  assert.equal(sidebarShortcutBlocked({}), false)
  for (const event of [{ defaultPrevented: true }, { isComposing: true }, { keyCode: 229 }])
    assert.equal(sidebarShortcutBlocked(event), true)
  layers.push({ getClientRects: () => [{}] })
  assert.equal(sidebarShortcutBlocked({}), true)
})

test("多个定时和归档长组共用视口，每帧只量一次，释放一个组不能提前停止其他组", t => {
  const saved = new Map(["ResizeObserver", "MutationObserver", "requestAnimationFrame", "cancelAnimationFrame"].map(k => [k, globalThis[k]]))
  t.after(() => { for (const [key, value] of saved) {
    if (value === undefined) delete globalThis[key]
    else globalThis[key] = value
  } })
  const frames = new Map(), observers = [], calls = []
  let sequence = 0
  globalThis.requestAnimationFrame = f => { frames.set(++sequence, f); return sequence }
  globalThis.cancelAnimationFrame = id => frames.delete(id)
  globalThis.ResizeObserver = globalThis.MutationObserver = class {
    constructor(fire) { this.fire = fire; this.nodes = []; observers.push(this) }
    observe(node) { this.nodes.push(node) }
    disconnect() { this.nodes = [] }
  }
  const viewport = { children: [{}], addEventListener(type, fn) { assert.equal(type, "scroll"); this.scroll = fn },
    removeEventListener(type, fn) { assert.equal(fn, this.scroll); delete this.scroll } }
  const run = watchSidebarViewport(viewport, () => calls.push("run"))
  const folder = watchSidebarViewport(viewport, () => calls.push("folder"))
  const loose = watchSidebarViewport(viewport, () => calls.push("loose"))
  assert.equal(observers.length, 2)
  viewport.scroll(); viewport.scroll(); observers[0].fire()
  assert.equal(frames.size, 1)
  frames.get(1)(); frames.clear()
  assert.deepEqual(calls, ["run", "folder", "loose"])
  viewport.children.push({})
  observers[1].fire()
  assert.equal(observers[0].nodes.length, 3)
  folder(); folder(); run()
  frames.get(2)(); frames.clear()
  assert.deepEqual(calls, ["run", "folder", "loose", "loose"])
  viewport.scroll(); loose()
  assert.equal(frames.size, 0)
  assert.equal(viewport.scroll, undefined)
  assert.ok(observers.every(o => !o.nodes.length))
})

function sidebarLayout(scale = 1) {
  const viewport = { clientHeight: 340, scrollTop: 0, getBoundingClientRect: () => ({ top: 110 }) }
  const row = top => ({ offsetHeight: 32, getBoundingClientRect: () => ({
    top: 110 + (top - viewport.scrollTop) * scale, bottom: 110 + (top + 32 - viewport.scrollTop) * scale, height: 32 * scale,
  }) })
  return { viewport, row }
}

test("菜单锚点与键盘焦点各自保留，跨窗口正反向 Tab 仍是紧邻会话", () => {
  const count = 5000
  for (const focus of [0, 1, 400, 999, 1000, 4321, 4999]) {
    const indexes = scheduleRowIndexes(count, 100 * 34, 340, 4000, focus, 2000)
    const at = indexes.indexOf(focus)
    assert.ok(indexes.includes(2000) && indexes.includes(4000))
    assert.equal(indexes[at - 1], focus === 0 ? undefined : focus - 1)
    assert.equal(indexes[at + 1], focus === count - 1 ? undefined : focus + 1)
    assert.ok(indexes.length <= 29)
  }
  assert.ok(!scheduleRowIndexes(count, 100 * 34, 340, 4000, 200, -1).includes(2000))
})

test("定时会话行、归档组、状态与多选动作使用本地语言，汇总优先展示需处理项", () => {
  for (const lang of SUPPORTED_LANGUAGES) {
    const text = labels[lang].sidebar
    for (const key of [...Object.keys(sidebarLabels), "completedWithCommands", "actions", "archive", "unarchive", "justNow",
      "archived", "pin", "unpin", "selectAll", "selectNone", "rename", "revealWorkspace", "delete", "selectMore", "deselect"])
      assert.ok(text[key]?.trim(), lang + ": " + key)
    assert.match(text.selectedCount, /[{][{]count[}][}]/)
    assert.deepEqual(rollupStatuses(["error", "awaitingInput", "awaitingInput"], (key, n) => text[key] + n, " · "), {
      status: "awaitingInput", count: 2, summary: text.awaitingInput + "2 · " + text.error + "1",
    })
  }
})

test("仅当前定时会话确认归档后进入新建页，批量中别项失败不影响，有效项目按最新目录继承", () => {
  const op = { kind: "flag", field: "archived", value: true, ids: ["project-run", "run"] }
  const result = { succeeded: ["project-run"], failures: [{ id: "run", reason: "未确认" }] }
  const current = rows.find(s => s.id === "project-run"), latest = { projects, sessions: rows }
  assert.equal(archivedScheduleProject(op, result, current, latest), "p")
  assert.equal(archivedScheduleProject(op, result, current, { projects, sessions: [{ ...current, projectId: "q" }] }), "q")
  for (const projects of [[], [{ id: "p", missing: true }]]) {
    assert.equal(archivedScheduleProject(op, result, current, { ...latest, projects }), "")
  }
  for (const source of [undefined, { ...current, archivedAt: "2026-10-01" }, { ...current, scheduledSession: false },
    rows.find(s => s.id === "run"), rows.find(s => s.id === "chat")]) {
    assert.equal(archivedScheduleProject(op, result, source, latest), undefined)
  }
  for (const other of [{ ...op, value: false }, { ...op, field: "pinned" }, { ...op, kind: "delete" }]) {
    assert.equal(archivedScheduleProject(other, result, current, latest), undefined)
  }
  assert.equal(archivedScheduleProject(op, result, current, undefined), undefined)
  const original = { ...current, scheduledSession: false }
  assert.equal(archivedScheduleProject(op, result, original, latest, original.id), "p")
  assert.equal(archivedScheduleProject(op, result, original, latest, "other"), undefined)
  const groups = sidebarGroups([original], projects, true)
  assert.deepEqual(groups.scheduled, [])
  assert.deepEqual(groups.folders.get("p"), [original])
})

test("归档时间依查看者语言分为刚刚、分钟、小时、月日与跨年日期，错时不显示假日期", () => {
  const now = new Date(2026, 9, 30, 16, 50).getTime()
  for (const language of SUPPORTED_LANGUAGES) {
    const just = labels[language].sidebar.justNow, format = archiveTimeFormatter(language, just)
    const relative = new Intl.RelativeTimeFormat(language, { style: "narrow" })
    for (const value of ["", "invalid"]) assert.equal(format(value, now), undefined)
    for (const age of [-60_000, 0, 59_999]) assert.equal(format(new Date(now - age).toISOString(), now), just)
    for (const minutes of [1, 2, 5, 11, 22, 59]) {
      assert.equal(format(new Date(now - minutes * 60_000).toISOString(), now), relative.format(-minutes, "minute"))
    }
    for (const hours of [1, 23]) {
      assert.equal(format(new Date(now - hours * 3_600_000).toISOString(), now), relative.format(-hours, "hour"))
    }
    for (const date of [new Date(now - 86_400_000), new Date(2025, 11, 31, 23, 45)]) {
      assert.equal(format(date.toISOString(), now), date.toLocaleDateString(language, {
        month: "short", day: "numeric", ...(date.getFullYear() !== 2026 && { year: "numeric" }),
      }))
    }
  }
})

test("打开深处定时会话只定位一次，目录晚到、缩放、上下渐隐与往返新导航", () => {
  for (const scale of [0.75, 1, 1.5, 2]) {
    const reveal = sidebarReveal(), { viewport, row } = sidebarLayout(scale)
    const top = 4000 * 34
    reveal("run", null, row(top), true)
    reveal("run", viewport, null, true)
    assert.equal(viewport.scrollTop, 0)
    reveal("run", viewport, row(top), true)
    assert.equal(viewport.scrollTop, top + 32 - 340 + 16)
    viewport.scrollTop = 1200
    for (const position of [20, 4500 * 34, top]) reveal("run", viewport, row(position), true)
    reveal("run", null, null, true)
    reveal("run", viewport, row(top), true)
    assert.equal(viewport.scrollTop, 1200, "移组、刷新和重新打开侧栏不追滚")
    reveal("other", viewport, row(1205), true)
    assert.equal(viewport.scrollTop, 1195)
    reveal("run", viewport, row(top), true)
    assert.equal(viewport.scrollTop, top + 32 - 340 + 16)
  }
})

test("短组和已在视口的会话都消费本次定位，归档及撤销归档不追到长组", () => {
  assert.equal(sidebarWindowThreshold, 40)
  const reveal = sidebarReveal(), { viewport, row } = sidebarLayout()
  viewport.scrollTop = 900
  reveal("run", viewport, row(30), false)
  reveal("run", viewport, row(5000), true)
  assert.equal(viewport.scrollTop, 900)
  reveal("chat", viewport, row(910), true)
  reveal("chat", viewport, row(70), true)
  assert.equal(viewport.scrollTop, 900)
  reveal("", viewport, null, false)
  reveal("chat", viewport, row(70), true)
  assert.equal(viewport.scrollTop, 60)
})

test("抽屉有尺寸后再定位，关闭或切换会话后晚到的尺寸通知不滚动", t => {
  const original = globalThis.ResizeObserver, observers = []
  t.after(() => {
    if (original) globalThis.ResizeObserver = original
    else delete globalThis.ResizeObserver
  })
  globalThis.ResizeObserver = class {
    constructor(callback) { this.fire = callback; observers.push(this) }
    observe() {}
    disconnect() { this.closed = true }
  }
  const reveal = sidebarReveal(), { viewport, row } = sidebarLayout()
  viewport.clientHeight = 0
  const close = reveal("run", viewport, row(600), true)
  close()
  reveal("run", viewport, row(800), true)
  viewport.clientHeight = 340
  observers[0].fire()
  assert.equal(viewport.scrollTop, 0)
  observers[1].fire()
  assert.equal(viewport.scrollTop, 508)
  assert.ok(observers.every(observer => observer.closed))
  viewport.scrollTop = 0
  observers[1].fire()
  assert.equal(viewport.scrollTop, 0)
})
