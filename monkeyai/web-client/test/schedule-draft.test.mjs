import assert from "node:assert/strict"
import test from "node:test"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }
import { cronPreset, readSchedulePreview, scheduleClockLabel, scheduleOptions, scheduleRule } from "../src/lib/device-schedules.ts"
import { intervalField } from "../src/lib/schedule-ranges.ts"
import { scheduleMentionSource } from "../src/lib/schedule-mentions.ts"
import { designId, expertDirectory, expertView, orderedExperts } from "../src/lib/device-experts.ts"
import { scheduleExpertMenu } from "../src/lib/schedule-experts.ts"
import {
  blankSchedule, canRepairRun, changeScheduleRule, changeValidity, checkScheduleResult, confirmsSave, editSchedule, hasScheduleInput, instantAt, isInstant, knownNextRun, localMinute,
  pinnedSchedule, planColors, presetCron, scheduleDestination, scheduleDraftChanged, scheduleEditorSource, scheduleExpertChoice, scheduleInput, scheduleOrigin, scheduleProjectView, scheduleTiming,
  timingIssue, validityEnd, validScheduleExpert, validScheduleProject,
} from "../src/lib/schedule-draft.ts"

const now = Date.parse("2026-12-17T20:30:00Z")
const options = scheduleOptions({ timeZone: "Asia/Shanghai", planFields: true, intervals: true })

test("离页保护按打开时的表单识别未保存更改，不受运行时间和附件预览更新影响，撤销后解除", () => {
  const file = { name: "日报", uri: "snapshot:a" }
  const original = editSchedule({ ...blankSchedule(options), rule: "once", at: now, revision: 3,
    attachments: [file], mediaModels: { image: "img" }, resources: "[]" }, true, now)
  assert.equal(original.rule, "daily")
  assert.equal(scheduleDraftChanged(original, original), false)
  assert.equal(scheduleDraftChanged(original, { ...original, next: now + 60000, mediaModels: { image: "img" },
    attachments: [{ ...file, get preview() { assert.fail("不读取预览内容") } }] }), false)
  for (const change of [{ prompt: "核对明细" }, { newChat: !original.newChat }, { clock: "23:00" },
    { mediaModels: { video: "new" } }, { attachments: undefined }, { attachments: [{ ...file, uri: "snapshot:b" }] },
    { resources: undefined }, { expert: "new" }, { enabled: !original.enabled }]) {
    const draft = { ...original, ...change }
    assert.equal(scheduleDraftChanged(original, draft), true)
    assert.equal(scheduleDraftChanged(original, { ...draft, ...Object.fromEntries(Object.keys(change).map(k => [k, original[k]])) }), false)
  }
})

test("失败后仅为可编辑的任务字段提供修复，原聊天锁定模型和项目但不锁附件", () => {
  const plan = { ...blankSchedule(options), revision: 3, project: "workspace", originSession: "original" }
  const pinned = { ...plan, newChat: false }
  for (const reason of ["model_unavailable", "project_unavailable"]) {
    assert.equal(canRepairRun(plan, reason), true)
    assert.equal(canRepairRun({ ...pinned, originSession: undefined }, reason), true)
    assert.equal(canRepairRun(pinned, reason), false)
    assert.equal(canRepairRun({ ...pinned, rule: "adaptive" }, reason), false)
  }
  assert.equal(canRepairRun({ ...plan, project: "" }, "project_unavailable"), false)
  const attachment = "schedule_attachment_unavailable"
  assert.equal(canRepairRun({ ...plan, files: ["report.pdf"] }, attachment), false)
  assert.equal(canRepairRun({ ...pinned, attachments: [{ name: "report.pdf", uri: "schedule-attachment:pdf" }] }, attachment), true)
  for (const reason of [undefined, "unknown", "session_busy", "account_unavailable", "engine_timeout", "upstream_unauthorized"]) {
    assert.equal(canRepairRun(plan, reason), false)
  }
})

test("任务只保存选中专家编号；管理后目录失效时可改用通用助理，不改动模型、资源与排期", () => {
  const initial = { ...blankSchedule(options), model: "writer", resources: "[]" }
  const selected = { ...initial, expert: "a" }
  const view = (id, issue) => expertView(expertDirectory({
    expertSummaries: [{ id, name: "写作" }], expertIssues: { [id]: issue },
  }), id)
  assert.equal(validScheduleExpert(selected, initial, view("a")), true)
  assert.equal(validScheduleExpert(selected, initial, view("b")), false)
  assert.equal(validScheduleExpert(selected, initial, view("a", "expert_skill_unavailable")), false)
  const absent = expertView(undefined, "a")
  assert.equal(validScheduleExpert(selected, initial, absent), false)
  assert.deepEqual(scheduleInput(selected, initial).spec, { ...scheduleInput(initial).spec, expert: "a" })
  assert.deepEqual(scheduleTiming(selected), scheduleTiming(initial))
  const previous = { ...selected, revision: 3 }
  assert.equal(validScheduleExpert({ ...previous, name: "改名" }, previous, absent), true)
  const general = { ...previous, expert: "" }
  assert.equal(validScheduleExpert(general, previous, absent), true)
  assert.equal(scheduleInput(general, previous).spec.expert, "")
})

test("副本、不同任务和换版不能沿用旧专家的保留资格；刷新中及失败的旧目录不能确认新选项", () => {
  const initial = { ...blankSchedule(options), expert: "a", revision: 4 }
  const directory = expertDirectory({ expertSummaries: [{ id: "a", name: "顾问" }] })
  const view = expertView(directory, "a")
  const copy = { ...initial, id: "other", revision: 0 }
  for (const stale of [{ ...view, loading: true }, { ...view, error: "失败" }, expertView(undefined, "a"), { ...view, id: "other" }]) {
    assert.equal(validScheduleExpert(initial, initial, stale), true)
    assert.equal(validScheduleExpert(copy, initial, stale), false)
    assert.equal(validScheduleExpert({ ...initial, id: "other" }, initial, stale), false)
    assert.equal(validScheduleExpert({ ...initial, revision: 5 }, initial, stale), false)
    assert.equal(validScheduleExpert({ ...copy, expert: "" }, initial, stale), true)
  }
  assert.equal(validScheduleExpert(copy, copy, view), true)
})

test("账号专家未发布或同步中不能靠旧摘要确认选择；不锁定设备本地专家", () => {
  const initial = blankSchedule(options)
  const draft = { ...initial, expert: "remote" }
  for (const state of ["idle", "syncing", "ok"]) {
    const directory = expertDirectory({
      resourceSyncStatus: { experts: { state } },
      server: { experts: [{ id: "remote", available: true, prepared: true }] },
      expertSummaries: [{ id: "remote", name: "账号专家" }, { id: "local", name: "本地专家" }],
    })
    const view = expertView(directory, "remote")
    assert.equal(validScheduleExpert(draft, initial, view), state === "ok")
    const menu = scheduleExpertMenu(scheduleExpertChoice(draft, initial), view, "en-US")
    assert.equal(!!menu.view.roles[0].issue, state !== "ok")
    assert.equal(view.deleted, false)
    assert.equal(validScheduleExpert({ ...draft, expert: "local" }, initial, expertView(directory, "local")), true)
  }
})

test("原聊天切新聊天按设备的差量语义展示专家，不把旧编号误当成可固定的选项", () => {
  const initial = { ...blankSchedule(options), revision: 5, originSession: "source", newChat: false, expert: "a",
    resources: '[{"kind":"rule","id":"old","enabled":false}]', frozenBuiltinTools: { whitelist: ["calendar"] } }
  const draft = { ...initial, newChat: true }
  const chat = { id: "source", title: "周报", archivedAt: "", projectId: "", expertId: "b" }
  const workspace = { projects: [], loading: false, error: "", originChat: () => chat }
  const project = scheduleProjectView(initial, draft, workspace)
  assert.equal(project.origin, undefined)
  assert.equal(project.originExpert, "b")
  const directory = expertDirectory({ expertSummaries: [{ id: "a", name: "旧专家" }, { id: "b", name: "新专家", avatar_path: "/new" }] })
  const choice = scheduleExpertChoice(draft, initial, project.originExpert)
  assert.deepEqual(choice, { value: "a", inherit: "a", active: "b", originExpert: "b" })
  const menu = scheduleExpertMenu(choice, expertView(directory, choice.active), "zh-CN")
  assert.equal(menu.view.name, "原聊天的专家 · 新专家")
  assert.equal(menu.view.image, "/new")
  const { items } = orderedExperts(menu.view.roles, choice.value, "", menu.order)
  assert.deepEqual(items.map(row => row.id), ["a", "", "b"])
  assert.equal(items[0].description, "新专家")
  assert.equal(orderedExperts(menu.view.roles, choice.value, "旧专家", menu.order).items.length, 0)
  assert.equal(scheduleInput(draft, initial).spec.expert, "a")
  for (const expert of ["b", ""]) {
    const explicit = { ...draft, expert }
    const selected = scheduleExpertChoice(explicit, initial, "c")
    assert.equal(selected.active, expert)
    const { spec } = scheduleInput(explicit, initial)
    assert.equal(spec.expert, expert)
    assert.equal(spec.resources, initial.resources)
    assert.deepEqual(spec.frozenBuiltinTools, initial.frozenBuiltinTools)
    assert.equal(scheduleInput({ ...explicit, newChat: false }, initial).spec.expert, "a")
  }
  assert.equal(scheduleExpertChoice(draft, draft, "b").active, "a")
  assert.equal(scheduleExpertChoice(draft, { ...initial, id: "another" }, "b").inherit, undefined)
})

test("原任务专家为空也是继承值；来源未确认时不显示通用助理或借用旧身份", () => {
  const initial = { ...blankSchedule(options), revision: 1, originSession: "chat", newChat: false }
  const draft = { ...initial, newChat: true }
  const workspace = { projects: [], loading: false, error: "", originChat: () => ({ id: "chat", projectId: "", expertId: "x" }) }
  for (const stale of [{ loading: true }, { error: "失败" }, { originChat: () => ({ id: "other", expertId: "x" }) }]) {
    const project = scheduleProjectView(initial, draft, { ...workspace, ...stale })
    const choice = scheduleExpertChoice(draft, initial, project.originExpert)
    assert.equal(choice.active, undefined)
    const menu = scheduleExpertMenu(choice, expertView(undefined, ""), "zh-CN")
    assert.equal(menu.view.name, "原聊天的专家")
    const rows = orderedExperts(menu.view.roles, choice.value, "", menu.order).items
    assert.deepEqual(rows.map(r => [r.id, r.name]), [["", "原聊天的专家"]])
  }
  assert.equal(scheduleExpertChoice({ ...draft, expert: "" }, initial, "x").active, "x")
  assert.equal(scheduleExpertChoice({ ...draft, expert: "new" }, initial, "x").active, "new")
  assert.equal(scheduleExpertChoice(initial, initial, "").active, "")
})

test("任务专家按当前语言投影名称、描述、状态和置顶项，跨语言检索不改写聊天目录", () => {
  const initial = blankSchedule(options)
  const draft = { ...initial, expert: "a" }
  const directory = expertDirectory({ expertSummaries: [
    { id: "a", name: "Original", description: "Summary", name_i18n: { "zh-CN": "报告", en: "Reports", "en-us": "Weekly", "en-GB": "Brief", fr: "Rapport", ja: "  " },
      description_i18n: { "fr-CA": "Rédaction", "en-US": "Writing" }, missingKnowledgeAccess: true },
    { id: designId, name: "Design" }, { id: "b", name: "Other" },
  ], expertIssues: { b: "expert_skill_unavailable" } })
  const shared = expertView(directory, "a")
  const menu = language => scheduleExpertMenu(scheduleExpertChoice(draft, initial), shared, language)
  assert.equal(menu("en-US").view.name, "Weekly")
  assert.equal(menu("fr-FR").view.name, "Rapport")
  assert.equal(menu("fr-FR").view.roles[0].description, "Rédaction")
  assert.equal(menu("ja-JP").view.name, "Original")
  assert.equal(menu("ja-JP").view.roles[0].description, "Summary")
  for (const lang of SUPPORTED_LANGUAGES) {
    const labels = locales[lang].expertPicker
    for (const key of Object.keys(locales["zh-CN"].expertPicker)) assert.ok(labels[key]?.trim(), lang + ":" + key)
    assert.ok(labels.current.includes("{{name}}"))
    const { view, order } = menu(lang)
    const list = query => orderedExperts(view.roles, "a", query, order).items
    assert.deepEqual(list("").map(role => role.id), ["", designId, "a", "b"])
    assert.equal(list(labels.general)[0].id, "")
    assert.equal(list("Design")[0].issue, labels.desktop)
    assert.equal(list("Other")[0].issue, labels.skill)
    assert.equal(list("报告 Ｗｅｅｋｌｙ")[0].missingKnowledge, true)
  }
  assert.equal(shared.name, "报告")
  assert.equal(shared.roles[2].issue, "关联技能不可用")
  const enabled = scheduleExpertMenu(scheduleExpertChoice(draft, initial), expertView(directory, "a", undefined, false, true), "zh-CN")
  const design = enabled.view.roles.find(role => role.id === designId)
  assert.ok(design && !design.disabled && !design.issue)
})

test("自动执行去向区分页面复用和回原聊天，自动跟进没有可切换的新聊天选项", () => {
  const plan = { ...blankSchedule(options), notice: "important", prompt: "写周报", model: "writer" }
  assert.equal(scheduleDestination(plan), "new")
  const reuse = { ...plan, newChat: false, project: "reports" }
  assert.equal(scheduleDestination(reuse), "reuse")
  assert.equal(pinnedSchedule(reuse), false)
  const { spec } = scheduleInput(reuse, plan)
  assert.equal(spec.newChat, false)
  assert.equal(spec.notice, "important")
  assert.equal(spec.project, "reports")
  assert.equal(spec.originSession, undefined)
  assert.equal(scheduleDestination(editSchedule({ ...spec, revision: 1 }, true)), "reuse")
  const origin = { ...reuse, originSession: "source", revision: 2 }
  assert.equal(scheduleDestination(origin), "origin")
  assert.equal(pinnedSchedule(origin), true)
  const adaptive = { ...origin, rule: "adaptive", at: now + 60000 }
  assert.equal(scheduleDestination(adaptive), "adaptive")
  assert.equal(pinnedSchedule(adaptive), true)
  assert.equal(isInstant(adaptive), true)
  assert.equal(isInstant({ ...adaptive, newChat: true }), false)
  assert.equal(isInstant({ ...adaptive, originSession: undefined }), false)
  for (const lang of SUPPORTED_LANGUAGES) {
    const text = locales[lang]
    for (const key of ["automaticDestination", "freshChat", "originalChat", "sourceModel", "refreshOrigin"]) assert.ok(text[key]?.trim(), lang + ":" + key)
    assert.notEqual(text.freshChat, text.originalChat)
  }
})

test("只有准确且可用的来源会话能提供项目与专家，未确认时不借用新聊天的项目或同名会话", () => {
  const independent = { ...blankSchedule(options), revision: 3, originSession: "source", project: "new", expert: "writer" }
  const pinned = { ...independent, newChat: false }
  const chat = { id: "source", title: "周报", projectId: "reports", expertId: "reviewer", archivedAt: "" }
  assert.equal(scheduleOrigin(independent, independent, chat), undefined)
  assert.equal(scheduleOrigin(independent, { ...pinned, id: "another-plan" }, chat), undefined)
  assert.equal(scheduleOrigin(independent, { ...pinned, originSession: "other" }, { ...chat, id: "other" }), undefined)
  for (const unavailable of [undefined, { ...chat, id: "another" }, { ...chat, archivedAt: "2026-12-17" }]) {
    assert.equal(scheduleOrigin(independent, pinned, unavailable), undefined)
  }
  assert.equal(scheduleOrigin(independent, pinned, chat), chat)
  assert.equal(scheduleOrigin(pinned, pinned, chat), undefined)
  const original = { ...pinned, project: "reports" }
  assert.equal(scheduleOrigin(original, original, chat), chat)
  const empty = { ...chat, expertId: "", projectId: "" }
  assert.equal(scheduleOrigin(independent, pinned, empty), empty)
  assert.equal(scheduleInput(pinned, independent, empty.projectId).spec.project, "")
  assert.equal(independent.project, "new")
})

test("重连后须先确认任务服务再继续编辑，不能向同名任务的其他服务提交来源资源", () => {
  for (const server of ["", "server"]) {
    const original = { scope: ["site", "user", server, "machine"], scopeReady: true }
    const reconnected = { scope: [...original.scope], scopeReady: true }
    assert.equal(scheduleEditorSource(original, original, false), original)
    assert.equal(scheduleEditorSource(original, undefined, true), undefined)
    assert.equal(scheduleEditorSource(original, reconnected, false), undefined)
    assert.equal(scheduleEditorSource(original, reconnected, true), reconnected)
    for (let i = 0; i < 4; i++) {
      const scope = original.scope.with(i, "other")
      assert.equal(scheduleEditorSource(original, { scope, scopeReady: true }, true), undefined)
    }
  }
})

test("未读到服务身份不等于旧端已确认的空标识，历史入口和重连都不释放旧草稿", () => {
  const legacy = { scope: ["site", "user", "", "machine"], scopeReady: true }
  const pending = { ...legacy, scopeReady: false }
  assert.equal(scheduleEditorSource(pending, pending, true), undefined)
  assert.equal(scheduleEditorSource(pending, legacy, true), undefined)
  assert.equal(scheduleEditorSource(legacy, pending, true), undefined)
  pending.scopeReady = true
  assert.equal(scheduleEditorSource(legacy, pending, false), undefined)
  assert.equal(scheduleEditorSource(legacy, pending, true), pending)
  assert.equal(scheduleEditorSource(pending, pending, false), pending)
})

test("切换去向后核对保存只认实际提交的项目，不受后来来源目录变化影响", () => {
  const independent = { ...blankSchedule(options), name: "周报", prompt: "写周报", revision: 2, originSession: "source", project: "new" }
  const draft = { ...independent, newChat: false }
  const sent = scheduleInput(draft, independent, "original")
  const later = scheduleInput(draft, independent, "changed")
  const current = { ...draft, revision: 3, project: "original" }
  assert.equal(confirmsSave(sent, current, false), true)
  assert.equal(confirmsSave(later, current, false), false)
  assert.equal(confirmsSave(sent, { ...current, project: "changed" }, false), false)
})

test("原聊天锁定专家，往返切换保留独立选择，保存原聊天不写入独立专家", () => {
  const initial = { ...blankSchedule(options), originSession: "chat", revision: 2, newChat: false, expert: "original" }
  const independent = { ...initial, newChat: true, expert: "draft" }
  const pinned = { ...independent, newChat: false }
  assert.equal(validScheduleExpert(pinned, initial, expertView(undefined, "original")), true)
  assert.equal(scheduleInput(pinned, initial).spec.expert, "original")
  assert.equal(Object.hasOwn(scheduleInput(pinned, { ...initial, expert: undefined }).spec, "expert"), false)
  assert.equal(scheduleInput({ ...pinned, newChat: true }, initial).spec.expert, "draft")
  assert.equal(scheduleInput({ ...pinned, originSession: undefined }, initial).spec.expert, "draft")
})

test("计划只保存设备项目编号，不使用聊天草稿目录，已失效的新选择不能提交", () => {
  const project = { id: "p1", cwd: "/device/reports", name: "周报", missing: false }
  const initial = blankSchedule(options, undefined, now)
  assert.equal(initial.project, "")
  assert.equal(validScheduleProject(initial, initial, []), true)
  const selected = { ...initial, name: "报告", prompt: "汇总", project: project.id }
  assert.equal(validScheduleProject(selected, initial, [project]), true)
  assert.equal(validScheduleProject(selected, initial, []), false)
  assert.equal(validScheduleProject(selected, initial, [{ ...project, missing: true }]), false)
  assert.equal(validScheduleProject({ ...selected, project: project.cwd }, initial, [project]), false)
  const { spec } = scheduleInput(selected, initial)
  assert.equal(spec.project, project.id)
  assert.ok(!Object.hasOwn(spec, "cwd"))
  assert.ok(!Object.hasOwn(scheduleTiming(selected), "project"))
  const old = { ...selected, revision: 4 }
  assert.equal(validScheduleProject({ ...old, name: "新名称" }, old, []), true)
  assert.equal(scheduleInput({ ...old, project: "" }, old).spec.project, "")
})

test("手动刷新或目录失败时不用旧快照确认新项目与文件搜索，重读后只用同编号的最新路径", () => {
  const initial = blankSchedule(options)
  const choice = { ...initial, project: "reports", prompt: "汇总 @weekly" }
  const listed = { id: choice.project, cwd: "/device/weekly", name: "周报", missing: false }
  const directory = { projects: [listed], loading: false, error: "", originChat: () => assert.fail("独立任务不应查询来源") }
  const schedules = {}, device = { schedules }
  for (const stale of [{ loading: true }, { error: "读取失败" }, { loading: true, error: "旧错误" }]) {
    const view = scheduleProjectView(initial, choice, { ...directory, ...stale })
    assert.equal(view.id, choice.project)
    assert.equal(view.valid, false)
    assert.deepEqual(view.projects, [])
    assert.equal(scheduleMentionSource(device, schedules, view.files), undefined)
    assert.equal(scheduleProjectView(initial, { ...choice, project: "" }, { ...directory, ...stale }).valid, true)
  }
  const relocated = { ...listed, cwd: "/new/weekly" }
  const updated = scheduleProjectView(initial, choice, { ...directory, projects: [{ ...listed, id: "other" }, relocated] })
  assert.equal(updated.valid, true)
  assert.equal(scheduleMentionSource(device, schedules, updated.files).cwd, relocated.cwd)
  assert.equal(scheduleInput(choice).spec.prompt, "汇总 @weekly")
})

test("已保存的任务可保留失效关联但不能搜索旧目录；副本和其他任务不能继承保留资格", () => {
  const initial = { ...blankSchedule(options), revision: 2, project: "old", prompt: "周报" }
  const next = { ...initial, name: "汇总", model: "writer" }
  const missing = { id: "old", name: "周报", cwd: "/old", missing: true }
  for (const state of [{ projects: [] }, { projects: [missing] }, { projects: [{ ...missing, missing: false, cwd: "" }] },
    { projects: [{ ...missing, missing: false }], error: "连接已中断" }]) {
    const directory = { loading: false, error: "", originChat: () => undefined, ...state }
    const old = scheduleProjectView(initial, next, directory)
    assert.equal(old.valid, true)
    assert.equal(old.files, undefined)
    assert.equal(scheduleInput(next, initial).spec.project, "old")
    const copy = { ...next, id: "copy", revision: 0 }
    assert.equal(scheduleProjectView(copy, copy, directory).valid, false)
    assert.equal(scheduleProjectView(initial, copy, directory).valid, false)
    const cleared = { ...copy, project: "" }
    assert.equal(scheduleProjectView(copy, cleared, directory).valid, true)
    const { spec } = scheduleInput(cleared, copy)
    assert.deepEqual([spec.project, spec.prompt, spec.name, spec.model], ["", next.prompt, next.name, next.model])
  }
})

test("锁定原聊天的项目由同一份会话与项目清单确认；刷新失败、未关联和目录丢失都不借用临时工作区", () => {
  const initial = { ...blankSchedule(options), revision: 4, originSession: "chat", project: "independent" }
  const pinned = { ...initial, newChat: false }
  const origin = { id: "chat", title: "来源", projectId: "source", archivedAt: "", expertId: "expert" }
  const project = { id: "source", name: "项目", cwd: "/source", missing: false }
  const other = { ...project, id: "independent", cwd: "/draft" }
  const directory = { projects: [other, project], loading: false, error: "", originChat: id => id === origin.id ? origin : undefined }
  const view = scheduleProjectView(initial, pinned, directory)
  assert.equal(view.origin, origin)
  assert.equal(view.files, project)
  assert.equal(scheduleInput(pinned, initial, view.origin.projectId).spec.project, project.id)
  for (const state of [{ loading: true }, { error: "失败" }]) {
    const pending = scheduleProjectView(initial, pinned, { ...directory, ...state, originChat: () => assert.fail("不能使用旧会话") })
    assert.equal(pending.origin, undefined)
    assert.equal(pending.id, "")
    assert.equal(pending.files, undefined)
  }
  for (const state of [{ projects: [other] }, { projects: [other, { ...project, missing: true }] },
    { originChat: () => ({ ...origin, projectId: "" }) }, { originChat: () => ({ ...origin, archivedAt: "2026-12-18" }) }]) {
    const unavailable = scheduleProjectView(initial, pinned, { ...directory, ...state })
    assert.equal(unavailable.files, undefined)
    assert.notEqual(unavailable.id, initial.project)
  }
  assert.equal(scheduleProjectView(initial, initial, directory).files, other)
})

test("项目目录的操作、失效、搜索和部分索引状态覆盖全部语言", () => {
  for (const lang of SUPPORTED_LANGUAGES) {
    const menu = locales[lang].projectMenu
    for (const key of ["select", "none", "projects", "create", "refresh", "loading", "failed", "notListed", "missing", "mention", "files", "searching", "searchFailed", "noMatch"]) {
      assert.ok(menu[key].trim(), lang + ":" + key)
    }
    assert.equal(new Set([menu.failed, menu.notListed, menu.missing]).size, 3)
    assert.ok(menu.partial.includes("{{indexed}}"))
  }
})

test("切回原聊天时使用该聊天项目；原聊天未关联项目时不能回退到新聊天所选项目", () => {
  const initial = { ...blankSchedule(options), revision: 7, originSession: "chat", project: "original", newChat: false }
  const selected = { ...initial, project: "fresh", newChat: true }
  const pinned = { ...selected, newChat: false }
  assert.equal(scheduleInput(selected, initial, "original").spec.project, "fresh")
  assert.equal(scheduleInput(pinned, initial).spec.project, "original")
  assert.equal(scheduleInput(pinned, selected, "chat-project").spec.project, "chat-project")
  assert.equal(scheduleInput(pinned, selected, "").spec.project, "")
  assert.equal(validScheduleProject(pinned, initial, []), true)
  assert.equal(pinned.project, "fresh")
  assert.equal(scheduleInput({ ...pinned, originSession: undefined }, initial).spec.project, "fresh")
})

test("新任务默认每次新开聊天，以排期时区的今天为起点，缺少有效时区不猜测", () => {
  const draft = blankSchedule(options, undefined, now)
  assert.equal(draft.startDate, "2026-12-18")
  assert.equal(draft.newChat, true)
  assert.equal(draft.enabled, true)
  assert.equal(draft.revision, 0)
  assert.equal(draft.clock, "09:00")
  assert.equal(draft.rule, "daily")
  assert.ok(planColors.has(draft.color))
  assert.equal(blankSchedule(options, "America/New_York", now).startDate, "2026-12-17")
  assert.equal(blankSchedule(scheduleOptions({ timeZone: "not-a-zone" })), undefined)
  assert.equal(blankSchedule(scheduleOptions({ timeZone: "+08:00" })), undefined)
  const legacy = blankSchedule(scheduleOptions({ timeZone: "UTC" }))
  assert.equal(legacy.startDate, undefined)
  assert.equal(legacy.color, undefined)
  assert.equal(timingIssue(legacy, scheduleOptions({ timeZone: "UTC" })), "")
})

test("独立设备固定创建时区，普通设备跟随设备时区，预览只携带排期字段", () => {
  const fixed = blankSchedule({ ...options, fixedTimeZone: true }, "America/New_York", now)
  assert.equal(fixed.zone, Intl.DateTimeFormat().resolvedOptions().timeZone)
  assert.equal(fixed.zoneMode, "fixed")
  assert.equal(scheduleTiming(fixed).followDeviceZone, undefined)
  const draft = { ...blankSchedule(options, undefined, now), name: "周报", prompt: "内容", resources: "[]", endDate: "2026-12-18" }
  assert.deepEqual(scheduleTiming(draft), { startDate: "2026-12-18", endDate: "2026-12-18", zone: "Asia/Shanghai",
    clock: "09:00", rule: "daily", followDeviceZone: true })
  assert.equal(timingIssue(draft, options), "")
  assert.equal(scheduleTiming({ ...draft, originSession: "chat" }).followDeviceZone, undefined)
})

test("非法时间、日期倒置、无效间隔与设备能力不符时阻止创建", () => {
  const draft = blankSchedule(options, undefined, now)
  for (const change of [{ clock: "24:00" }, { startDate: "" }, { endDate: "2026-12-17" }, { rule: "interval:0m" },
    { rule: "interval:10000h" }, { rule: "interval:1d" }, { rule: "7" }, { zoneMode: "fixed" }]) {
    assert.ok(timingIssue({ ...draft, ...change }, options))
  }
  const interval = { ...draft, rule: "interval:9999h" }
  assert.equal(timingIssue(interval, options), "")
  assert.ok(timingIssue(interval, { ...options, intervals: false }))
  for (const value of [null, "123", now - 1, now, -1, 8.65e15]) assert.throws(() => readSchedulePreview(value, now))
  assert.equal(readSchedulePreview(0, now), 0)
  assert.equal(readSchedulePreview(now + 1, now), now + 1)
})

test("坏规则与缺失绝对时刻需主动重选；修复后不遗留旧时刻，表达式不从非法钟面拼接", () => {
  const day = "2026-12-18"
  for (const rule of ["bad-rule", "once", "adaptive", "interval"]) {
    for (const enabled of [true, false]) {
      const original = { ...blankSchedule(options, undefined, now), revision: 2, rule, enabled, at: 0, prompt: "检查", endDate: day }
      const draft = editSchedule(original, true, now)
      assert.equal(timingIssue(draft, options), "chooseRule")
      const fixed = { ...draft, ...changeScheduleRule(draft, "daily", "09:00", day, day, true) }
      assert.equal(timingIssue(fixed, options), "")
      const { spec } = scheduleInput(fixed, original)
      assert.deepEqual([spec.rule, spec.at, spec.startDate, spec.endDate, spec.clock], ["daily", undefined, day, day, "09:00"])
      assert.equal(original.rule, rule)
      assert.equal(original.at, 0)
    }
  }
  const cron = { ...blankSchedule(options, undefined, now), rule: "cron:*/5 * * * *", clock: "99:00" }
  const fixedRule = { ...cron, ...changeScheduleRule(cron, "weekdays", cron.clock, day, day, true) }
  assert.equal(fixedRule.rule, "weekdays")
  assert.equal(timingIssue(fixedRule, options), "startTimeRequired")
  assert.equal(changeScheduleRule(cron, "weekdays", "08:30", day, day, true).rule, "cron:30 8 * * 1-5")
})

test("间隔缺起算日可以直接确认设备今天；旧日历规则不擅自补日，调整截止日仍保留精度", () => {
  const plan = { ...blankSchedule(options, undefined, now), revision: 5, startDate: undefined, expiresAt: now + 86400000 }
  const interval = { ...plan, rule: "interval:2h" }
  const today = "2026-12-18", end = validityEnd(interval)
  assert.equal(timingIssue(interval, options), "startDateRequired")
  const selected = { ...interval, ...changeValidity(interval, today, today, end) }
  assert.equal(timingIssue(selected, options), "")
  assert.equal(scheduleTiming(selected).startDate, today)
  assert.equal(scheduleInput(selected, interval).spec.startDate, today)
  assert.equal(selected.expiresAt, plan.expiresAt)
  assert.equal(changeValidity(plan, today, today, end).startDate, undefined)
  assert.equal(changeScheduleRule(plan, "interval", "12:00", today, today, true).startDate, today)
})

test("隐藏的开始时刻只能用明确的绝对时刻或单时刻表达式补足，暂停也要校验结束时间", () => {
  const original = { ...blankSchedule(options, undefined, now), clock: "", rule: "once", revision: 2,
    displayZone: "America/New_York", at: Date.parse("2099-12-04T03:30:17.123Z"), prompt: "继续" }
  for (const fields of [true, false]) {
    const draft = editSchedule(original, fields, now)
    assert.equal(draft.clock, "22:30")
    assert.equal(timingIssue(draft, options), "")
    const { spec } = scheduleInput(draft, original)
    assert.deepEqual([spec.clock, spec.at, spec.rule, spec.zone], ["22:30", original.at, "once", original.zone])
  }
  assert.equal(original.clock, "")
  const cron = { ...original, rule: "cron:15 8 * * 1-5", at: undefined }
  assert.equal(editSchedule(cron, true, now).clock, "08:15")
  assert.equal(editSchedule({ ...cron, rule: "cron:*/5 * * * *" }, true, now).clock, "")
  assert.equal(editSchedule({ ...cron, clock: "06:00" }, true, now).clock, "06:00")
  for (const endClock of ["25:00", "12:60", "noon", "9:00"]) {
    assert.equal(timingIssue({ ...original, rule: "daily", clock: "08:00", originSession: "s", enabled: false, endClock }, options), "invalidTimeRange")
  }
})

test("间隔输入校验与预览和保存一致，切换单位保留设备起算日、时刻和时区", () => {
  const plan = { ...blankSchedule(options, undefined, now), rule: "interval:2h", prompt: "汇总", clock: "00:05", revision: 2 }
  const edit = intervalField(plan.rule, "zh-CN").edit
  for (const raw of ["0", "１００００", "١٫٥", "1e2", "", "０９"]) {
    for (const enabled of [true, false]) {
      assert.equal(timingIssue({ ...plan, rule: edit(raw), enabled }, options), "intervalInvalid")
    }
  }
  const draft = { ...plan, rule: intervalField(edit("١۵"), "ar").changeUnit("m") }
  assert.equal(timingIssue(draft, options), "")
  assert.equal(timingIssue(draft, { ...options, intervals: false }), "intervalUnsupported")
  assert.equal(timingIssue(draft, { ...options, planFields: false }), "intervalUnsupported")
  assert.equal(timingIssue({ ...draft, startDate: undefined }, options), "startDateRequired")
  const timing = scheduleTiming(draft)
  assert.deepEqual(timing, { rule: "interval:15m", zone: "Asia/Shanghai", clock: "00:05", startDate: "2026-12-18", followDeviceZone: true })
  const { spec } = scheduleInput(draft, plan)
  assert.deepEqual(scheduleTiming(spec), timing)
  assert.equal(plan.rule, "interval:2h")
  for (const lang of SUPPORTED_LANGUAGES) {
    const expected = new Intl.DateTimeFormat(lang, { timeZone: plan.zone, dateStyle: "long", timeStyle: "short" })
      .format(Date.parse("2026-12-17T16:05:00Z"))
    assert.equal(scheduleClockLabel(draft.clock, lang, draft.startDate), expected)
    assert.equal(scheduleRule("interval", lang), locales[lang].interval)
  }
})

test("重复规则、间隔输入与排期校验使用十语词条，错误不影响草稿", () => {
  const plan = blankSchedule(options, undefined, now)
  const cases = [
    [{ rule: "invalid" }, "chooseRule"], [{ rule: "cron:0 *" }, "invalidCron"],
    [{ rule: "interval:00m" }, "intervalInvalid"], [{ clock: "" }, "startTimeRequired"],
    [{ originSession: "chat", endClock: "08:59" }, "invalidTimeRange"], [{ startDate: "" }, "startDateRequired"],
    [{ endDate: "2026-12-17" }, "invalidDateRange"], [{ zoneMode: "fixed" }, "fixedZoneUnsupported"],
  ]
  for (const [patch, key] of cases) assert.equal(timingIssue({ ...plan, ...patch }, options), key)
  for (const lang of SUPPORTED_LANGUAGES) {
    const labels = locales[lang]
    for (const key of ["intervalLabel", "intervalUnit", "intervalUnsupported", "hours", "minutes", "timeZone", "rule", "startTime",
      "endTime", "cronRule", "missingLocalTime", ...cases.map(([, key]) => key)]) assert.ok(labels[key]?.trim(), lang + ":" + key)
    assert.ok(labels.intervalFrom.includes("{{start}}"))
    assert.notEqual(labels.minutes, labels.hours)
  }
  assert.equal(timingIssue(plan, options), "")
})

test("提交保留草稿编号、去向和正文；未填名称时按首行取 48 个 Unicode 字符", () => {
  const draft = { ...blankSchedule(options), prompt: "  " + "𠮷".repeat(50) + "\n第二行  ", newChat: false }
  const input = scheduleInput(draft)
  assert.equal(input.spec.name, "𠮷".repeat(48))
  assert.equal(input.spec.prompt, draft.prompt.trim())
  assert.equal(input.spec.newChat, false)
  assert.equal(input.spec.next, undefined)
  assert.equal(input.id, draft.id)
  assert.equal(input.revision, 0)
  assert.equal(scheduleInput({ ...draft, name: "  项目周报 " }).spec.name, "项目周报")
})

test("仅附件的计划按保留顺序提交引用，移除最后一项后必须有正文，恢复不丢原快照", () => {
  const a = { name: "报告.md", uri: "schedule-attachment:1" }
  const b = { name: "报告.md", uri: "schedule-attachment:2" }
  const original = { ...blankSchedule(options), revision: 3, prompt: "  ",
    attachments: [{ ...a, preview: { text: "第一份报告" } }, b] }
  const draft = { ...original, attachments: [b] }
  assert.equal(hasScheduleInput(draft), true)
  const input = scheduleInput(draft, original)
  assert.equal(input.spec.name, b.name)
  assert.deepEqual(input.spec.attachments, [b])
  const empty = { ...draft, attachments: undefined }
  assert.equal(hasScheduleInput(empty), false)
  assert.equal(hasScheduleInput({ ...empty, files: ["/old/report.md"], attachments: [] }), false)
  const withText = { ...empty, prompt: "整理资料" }
  assert.equal(hasScheduleInput(withText), true)
  assert.equal(Object.hasOwn(scheduleInput(withText, original).spec, "attachments"), false)
  const restored = { ...withText, attachments: original.attachments }
  const saved = scheduleInput(restored, original)
  assert.deepEqual(saved.spec.attachments, [a, b])
  assert.equal(saved.spec.prompt, "整理资料")
  assert.equal(original.attachments[0].preview.text, "第一份报告")
})

test("回执丢失时允许设备重建首个附件预览，不接受同名替换、改名、乱序或移除未生效", () => {
  const a = { name: "报告.md", uri: "schedule-attachment:1" }
  const b = { name: "报告.md", uri: "schedule-attachment:2" }
  const draft = { ...blankSchedule(options), revision: 7, name: "日报", prompt: "整理", attachments: [a, b] }
  const input = scheduleInput(draft)
  const current = { ...draft, revision: 8, attachments: [{ ...a, preview: { text: "设备生成的片段" } }, b] }
  assert.equal(confirmsSave(input, current, false), true)
  for (const attachments of [[a], [b, a], [a, { ...b, name: "备份.md" }], [a, { ...b, uri: "schedule-attachment:3" }]]) {
    assert.equal(confirmsSave(input, { ...current, attachments }, false), false)
  }
  const removed = scheduleInput({ ...draft, attachments: undefined })
  assert.equal(confirmsSave(removed, current, false), false)
  assert.equal(confirmsSave(removed, { ...current, attachments: [] }, false), true)
})

test("暂停中的对话计划改名保留原版本、来源、通知、快照和精确期限，无需补开始日", () => {
  const original = {
    ...blankSchedule(options), revision: 7, name: "提醒", prompt: "", enabled: false, startDate: undefined,
    originSession: "chat", runMode: "auto", newChat: false, notice: "important", expiresAt: now + 3600123,
    model: "v1", effort: "low", resources: "[]", attachments: [{ uri: "schedule-attachment:file", name: "周报.pdf" }],
    rule: "cron:0 9 * * 1-5", displayZone: "Asia/Shanghai",
  }
  const draft = { ...editSchedule(original, true), name: "工作日提醒" }
  assert.equal(timingIssue(draft, options), "")
  assert.equal(knownNextRun(original, draft, now), undefined)
  const { id, revision, enabled, next, displayZone, ...spec } = original
  assert.deepEqual(scheduleInput(draft, original), { id, revision, enabled, spec: { ...spec, name: draft.name } })
  assert.equal(scheduleInput({ ...draft, name: "" }).spec.name, "周报.pdf")
  assert.deepEqual(cronPreset(draft.rule), { clock: "09:00", preset: "weekdays" })
  assert.equal(presetCron("weekdays", "10:05"), "cron:5 10 * * 1-5")
  const custom = { ...draft, rule: "cron:*/15 9-17 * * 1-5" }
  assert.equal(cronPreset(custom.rule), undefined)
  assert.equal(scheduleInput(custom, original).spec.rule, custom.rule)
  assert.ok(timingIssue({ ...draft, rule: "cron:0 *" }, options))
})

test("有效期取较早的期限，只移动起始日不动精确截止时刻，延长或改长期才清除旧期限", () => {
  const draft = { ...blankSchedule(options, undefined, now), revision: 2, endDate: "2026-12-31", expiresAt: now + 3600123 }
  assert.equal(validityEnd(draft), "2026-12-18")
  const start = { ...draft, ...changeValidity(draft, draft.startDate, "2026-12-17", "2026-12-18") }
  assert.equal(start.startDate, "2026-12-17")
  assert.equal(start.expiresAt, draft.expiresAt)
  assert.equal(start.endDate, draft.endDate)
  for (const end of ["", "2027-01-01"]) {
    const plan = { ...draft, startDate: undefined }
    const edited = { ...plan, ...changeValidity(plan, draft.startDate, draft.startDate, end) }
    assert.equal(edited.startDate, undefined)
    assert.equal(edited.endDate, end || undefined)
    assert.equal(edited.expiresAt, undefined)
    assert.equal(validityEnd(edited), end)
  }
})

test("提前截止日或设为长期时预览与保存一致，仅来源聊天保留非空的结束时刻", () => {
  const original = { ...blankSchedule(options, undefined, now), revision: 2, name: "汇报", prompt: "整理",
    displayZone: "Europe/Berlin", next: now + 3600000, endDate: "2026-12-31", endClock: "17:00" }
  assert.equal(knownNextRun(original, original, now), undefined)
  for (const end of ["2026-12-25", ""]) {
    for (const extra of [{}, { originSession: "chat" }, { originSession: "chat", endClock: "" }]) {
      const plan = { ...original, ...extra }
      const draft = { ...plan, ...changeValidity(plan, plan.startDate, plan.startDate, end) }
      const preview = scheduleTiming(draft)
      const { spec } = scheduleInput(draft, plan)
      assert.equal(preview.endDate, end || undefined)
      assert.equal(spec.endDate, preview.endDate)
      assert.equal(preview.endClock, plan.originSession && plan.endClock || undefined)
      assert.equal(Object.hasOwn(spec, "endClock"), !!preview.endClock)
      assert.equal(spec.endClock, preview.endClock)
      assert.equal(knownNextRun(plan, draft, now), undefined)
    }
  }
  assert.equal(original.endClock, "17:00")
  assert.equal(original.endDate, "2026-12-31")
})

test("设备换区后的首期改名不重排，改排期或到点后才交给设备预览", () => {
  const original = { ...blankSchedule(options), revision: 2, originSession: "chat", displayZone: "Europe/Berlin",
    next: now + 3600000, endClock: "10:15" }
  assert.equal(knownNextRun(original, { ...original, name: "周报" }, now), original.next)
  assert.equal(knownNextRun(original, original, original.next), undefined)
  for (const patch of [{ clock: "08:30" }, { endClock: "10:30" }, { expiresAt: now }, { rule: "2" }]) {
    assert.equal(knownNextRun(original, { ...original, ...patch }, now), undefined)
  }
  assert.equal(scheduleTiming(original).endClock, original.endClock)
  assert.ok(timingIssue({ ...original, endClock: "08:15" }, options))
  assert.ok(timingIssue({ ...original, rule: "interval:5m", startDate: undefined }, options))
})

test("一次性计划按显示时区编辑：改名保留原毫秒，改日期改为新时区的单日安排", () => {
  const at = Date.parse("2099-12-04T03:30:17.123Z")
  const plan = { ...blankSchedule(options), revision: 4, rule: "once", displayZone: "America/New_York", at, expiresAt: at + 1000 }
  const draft = editSchedule(plan, true)
  assert.deepEqual([draft.rule, draft.clock, draft.startDate, draft.endDate], ["daily", "22:30", "2099-12-03", "2099-12-03"])
  assert.equal(knownNextRun(plan, draft, now), at)
  assert.equal(knownNextRun(plan, draft, at), 0)
  assert.deepEqual(scheduleInput({ ...draft, name: "重命名" }, plan), scheduleInput({ ...plan, name: "重命名" }))
  const updated = scheduleInput({ ...draft, ...changeValidity(draft, "2099-12-01", "2099-12-04", "2099-12-04") }, plan).spec
  assert.deepEqual([updated.startDate, updated.endDate, updated.zone, updated.rule, updated.at, updated.expiresAt],
    ["2099-12-04", "2099-12-04", plan.displayZone, "daily", undefined, undefined])
  assert.ok(isInstant(editSchedule(plan, false)))
  assert.ok(timingIssue({ ...plan, at: 0 }, options))
})

test("自动跟进限原聊天，跳过的夏令时不可保存，回拨的同一个钟点沿用原偏移", () => {
  const zone = "America/New_York"
  const first = Date.parse("2026-11-01T05:30Z"), second = Date.parse("2026-11-01T06:30Z")
  const plan = { ...blankSchedule(options), revision: 1, originSession: "chat", rule: "adaptive", at: first, newChat: false }
  assert.equal(timingIssue(plan, options), "")
  assert.ok(timingIssue({ ...plan, newChat: true }, options))
  assert.equal(instantAt("2026-03-08T02:30", zone, first), undefined)
  for (const at of [first, second]) {
    assert.equal(localMinute(at, zone), "2026-11-01T01:30")
    assert.equal(instantAt("2026-11-01T01:40", zone, at), at + 600000)
  }
})

test("新建丢失回执只接受设备可归一化的配置，保留空名单语义与媒体用途", () => {
  const draft = { ...blankSchedule(options), name: "周报", prompt: "整理", followDeviceZone: false, at: 0, expiresAt: 0,
    mediaModels: { video: "v", image: "i" }, frozenBuiltinTools: { whitelist: [], blacklist: ["Read", "Edit"] } }
  const input = scheduleInput(draft)
  const saved = { ...draft, revision: 1, next: now, at: undefined, expiresAt: undefined, followDeviceZone: undefined,
    mediaModels: { image: "i", video: "v" }, frozenBuiltinTools: { blacklist: ["Read", "Edit"], whitelist: [] } }
  assert.equal(confirmsSave(input, saved, false), true)
  for (const change of [{ frozenBuiltinTools: { blacklist: ["Read", "Edit"] } }, { frozenBuiltinTools: { blacklist: ["Edit", "Read"], whitelist: [] } },
    { mediaModels: { video: "i", image: "v" } }, { followDeviceZone: true }, { attachments: [{ name: "新文件", uri: "schedule-attachment:a" }] }])
    assert.equal(confirmsSave(input, { ...saved, ...change }, false), false)
})

test("只有随设备的重复日历任务能接受设备校正的时区，固定时区、单日、间隔和绝对时刻不可改", () => {
  for (const [patch, valid] of [[{}, true], [{ originSession: "chat" }, false], [{ originSession: "chat", followDeviceZone: true }, true],
    [{ zoneMode: "fixed" }, false], [{ startDate: "2026-12-18", endDate: "2026-12-18" }, false], [{ rule: "interval:15m" }, false],
    [{ rule: "once", at: now }, false], [{ rule: "adaptive", at: now, originSession: "chat", newChat: false }, false]]) {
    const draft = { ...blankSchedule(options), name: "周报", prompt: "整理", revision: 1, ...patch }
    const input = scheduleInput(draft)
    const saved = { ...draft, revision: 2, zone: "Europe/Berlin", displayZone: "Europe/Berlin" }
    assert.equal(confirmsSave(input, saved, false), valid)
    assert.equal(confirmsSave(input, { ...saved, displayZone: "Asia/Tokyo" }, false), false)
  }
})

test("核对入口只读已发出的原始配置；新建、编辑遇到后续版本只提供主动载入，不自动覆盖或再写", async () => {
  for (const revision of [0, 4]) {
    const draft = { ...blankSchedule(options), name: "周报", prompt: "整理", revision }
    const input = scheduleInput(draft)
    const check = { input, acknowledged: false }
    const current = { ...draft, revision: revision + 1 }
    const other = { ...current, id: "同名任务" }
    let reads = 0, active = true
    const inspect = plans => checkScheduleResult(check, async () => { reads++; return plans }, () => active)
    assert.equal(await inspect([draft, other]), undefined)
    assert.equal(await inspect(undefined), undefined)
    assert.equal(await checkScheduleResult(check, async () => { throw new Error("读取失败") }, () => true), undefined)
    for (const plan of [{ ...current, revision: revision + 2 }, { ...current, enabled: false }, { ...current, prompt: "其他窗口修改" }]) {
      assert.deepEqual(await inspect([other, plan]), { plan, confirmed: false })
    }
    assert.deepEqual(await inspect([other, current]), { plan: current, confirmed: true })
    check.acknowledged = true
    assert.equal((await inspect([{ ...current, revision: revision + 2 }])).confirmed, false)
    assert.equal((await inspect([{ ...current, enabled: false }])).confirmed, false)
    const pending = inspect([current])
    active = false
    assert.equal(await pending, undefined)
    assert.equal(await inspect([current]), undefined)
    assert.equal(reads, 9)
    assert.deepEqual(input, scheduleInput(draft))
  }
})

test("修改丢失回执不能将旧快照或另一窗口保存的不同内容当成成功", () => {
  const plan = { ...blankSchedule(options), revision: 7, name: "旧版", prompt: "任务" }
  const input = scheduleInput({ ...plan, name: "本次修改", color: "" })
  const reloaded = { ...plan, color: undefined, revision: 8, name: "本次修改", next: now, displayZone: plan.zone }
  for (const ack of [false, true]) {
    assert.equal(confirmsSave(input, plan, ack), false)
    assert.equal(confirmsSave(input, { ...reloaded, id: "其他编号" }, ack), false)
    assert.equal(confirmsSave(input, reloaded, ack), true)
  }
  for (const patch of [{ revision: 9 }, { name: "其他人修改" }, { enabled: false }, { endDate: "2099-01-01" }]) {
    assert.equal(confirmsSave(input, { ...reloaded, ...patch }, false), false)
  }
})
