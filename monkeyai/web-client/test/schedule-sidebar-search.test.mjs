import assert from "node:assert/strict"
import test from "node:test"
import i18next from "i18next"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import labels from "../src/i18n/schedule.json" with { type: "json" }
import { directory } from "../src/lib/device-workspace.ts"
import { sidebarGroups } from "../src/pages/client/device-sidebar-groups.ts"
import { searchCursor, searchRange, searchText, sidebarSearch } from "../src/pages/client/device-sidebar-search-model.ts"

const now = new Date(2026, 10, 18, 12)
const at = days => new Date(2026, 10, 18 - days, 12).toISOString()
const session = (id, extra) => ({ id, title: "日报", cwd: "/repo", updatedAt: at(0), ...extra })
const keys = items => items.map(item => item.key)

test("旧运行与归档聊天按原名和路径回访；无搜索词不列归档和项目，默认工作区路径不泄漏", () => {
  const projects = [{ id: "daily", cwd: "/repo/daily", name: "日报", missing: true }]
  const rows = [
    session("old", { previousScheduleSession: true, projectId: "daily", updatedAt: at(1) }),
    session("archive", { previousScheduleSession: true, archivedAt: at(0), updatedAt: at(4), cwd: "C:\\team\\daily\\" }),
    session("daily", { scheduledSession: true, isDefaultWorkspace: true, cwd: "/hidden-private/daily" }),
    session("invalid", { updatedAt: "not-a-time" }),
  ]
  const { sorted, scheduled } = sidebarGroups(rows, projects, true)
  assert.deepEqual(scheduled.map(s => s.id), ["daily"])
  const recent = sidebarSearch(sorted, projects, "  ", now)
  assert.deepEqual([...recent.sections.keys()], ["today", "yesterday", "older"])
  assert.deepEqual(keys(recent.selectable), ["s:daily", "s:old", "s:invalid"])
  assert.equal(recent.selectable[0].path, "")
  assert.equal(recent.selectable[1].detail, "日报")
  const found = sidebarSearch(sorted, projects, " 日报 ", now)
  assert.deepEqual([...found.sections.keys()], ["projects", "today", "yesterday", "week", "older"])
  assert.deepEqual(keys(found.selectable), ["p:daily", "s:daily", "s:old", "s:archive", "s:invalid"])
  assert.equal(found.selectable[0].missing, true)
  assert.equal(found.selectable[3].archived, true)
  assert.equal(sidebarSearch(sorted, projects, "hidden-private").sections.size, 0)
  const path = sidebarSearch(sorted, projects, "DAILY", now)
  assert.deepEqual(keys(path.selectable), ["p:daily", "s:archive"])
  assert.equal(path.selectable[1].detail, "daily")
})

test("目录保留默认工作区未命名标识，不把用户的同名标题翻译掉；排除子会话和默认目录名", async () => {
  const sessions = [
    { sessionId: "untitled", cwd: "/secret", _meta: { isDefaultWorkspace: true } },
    { sessionId: "named", title: "新建会话", _meta: { isDefaultWorkspace: true } },
    { sessionId: "unix", cwd: "/group/reports/" },
    { sessionId: "windows", cwd: "D:\\group\\reports\\" },
    { sessionId: "child", title: "reports", _meta: { parent: { sessionId: "windows" } } },
  ]
  const result = await directory({ request: method => method === "session/list" ? { sessions } : [] })
  assert.deepEqual(result.sessions.filter(s => s.untitled).map(s => s.id), ["untitled"])
  assert.deepEqual(result.sessions.slice(1).map(s => s.title), ["新建会话", "reports", "reports"])
  assert.equal(sidebarSearch(result.sessions, [], "secret").selectable.length, 0)
})

test("同名项目和会话分开定位；新一轮插入或移组后回车仍选原会话，失效回首项，上下循环", () => {
  const projects = [{ id: "B", name: "日报", cwd: "/reports" }]
  const list = rows => sidebarSearch(rows, projects, "日报", now).selectable
  const before = list([session("A"), session("B", { updatedAt: at(6) })])
  const after = list([session("new"), session("A"), session("B", { archivedAt: at(0) })])
  assert.equal(searchCursor(before)?.key, "p:B")
  const last = searchCursor(before, undefined, -1)
  assert.equal(last.key, "s:B")
  assert.equal(searchCursor(before, last.key, 1).key, "p:B")
  assert.equal(searchCursor(before, "s:A", 1).key, last.key)
  assert.equal(searchCursor(after, last.key).key, last.key)
  assert.equal(searchCursor(after, last.key).archived, true)
  assert.equal(searchCursor(after.slice(0, 3), last.key).key, "p:B")
  assert.equal(searchCursor([], last.key, -1), undefined)
})

test("NFC 和变长大小写只用于比较，命中范围保留原始字素、韩文组合和完整表情", () => {
  const decomposed = "Cafe\u0301", jamo = "\u1112\u1161\u11ab"
  for (const [value, query, expected] of [
    ["İ " + decomposed + " file", "CAFÉ", decomposed], ["/work/" + jamo + "-1", "한", jamo],
    ["a👩🏽‍💻b", "💻", "👩🏽‍💻"], ["İzmir", "i", "İ"], ["Status", "TAT", "tat"],
  ]) assert.equal(value.slice(...searchRange(value, searchText(query))), expected)
  assert.equal(searchRange("ab", ""), undefined)
  assert.equal(searchRange("ab", "c"), undefined)
  const row = session("run", { title: decomposed, cwd: "/work/" + jamo })
  assert.equal(sidebarSearch([row], [], " CAFÉ ").selectable[0].title, decomposed)
  assert.equal(sidebarSearch([row], [], "한").selectable[0].detail, jamo)
})

test("长目录先匹配后截取最近 50 个会话，项目不挤占会话名额，旧运行可单独搜到", () => {
  const rows = Array.from({ length: 1500 }, (_, i) => session(String(i), { previousScheduleSession: i > 0 }))
  rows.at(-1).title = "日报 独有归档"
  rows.at(-1).archivedAt = at(0)
  const projects = [{ id: "old", name: "日报", cwd: "/work" }]
  assert.equal(sidebarSearch(rows, projects, "").more, 1449)
  const found = sidebarSearch(rows, projects, "日报")
  assert.equal(found.more, 1450)
  assert.equal(found.selectable.length, 51)
  assert.equal(found.selectable.at(-1).key, "s:49")
  assert.deepEqual(keys(sidebarSearch(rows, projects, "独有归档").selectable), ["s:1499"])
})

test("搜索空态、分组和键盘操作十语齐备，未展示数量使用对应语言的数字与复数形式", async () => {
  const i18n = i18next.createInstance()
  await i18n.init({ resources: Object.fromEntries(SUPPORTED_LANGUAGES.map(lang => [lang, { schedule: labels[lang] }])),
    lng: "en-US", fallbackLng: false, load: "currentOnly", defaultNS: "schedule" })
  for (const lang of SUPPORTED_LANGUAGES) {
    const t = i18n.getFixedT(lang, "schedule", "sidebar")
    for (const key of ["projects", "today", "yesterday", "week", "older", "search.title", "search.move", "search.open", "search.close"])
      assert.ok(t(key).trim() && !t(key).startsWith("sidebar."), lang + " " + key)
    assert.notEqual(t("search.noRecent"), t("search.noMatch"))
    for (const count of [1, 2, 5, 11, 21, 102, 1200]) {
      const more = t("search.more", { count })
      assert.ok(more.includes(count.toLocaleString(lang)), lang + ": " + more)
      if (lang === "ar" && count === 2) assert.match(more, /جلستان/)
      if (lang === "ru-RU" && count === 1) assert.match(more, /1 сеанс /)
      if (lang === "ru-RU" && count === 2) assert.match(more, /2 сеанса /)
      if (lang === "ru-RU" && count === 5) assert.match(more, /5 сеансов /)
    }
  }
})
