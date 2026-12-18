import assert from "node:assert/strict"
import test from "node:test"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }
import { deviceSkillLibrary } from "../src/lib/device-skill-library.ts"
import { orderSkillChoices, projectSkills, slashQuery } from "../src/lib/device-skills.ts"
import {
  beginScheduleCommand, completeScheduleCommand, prepareScheduleCommand, removeScheduleCommand, scheduleCommandRange,
  scheduleLineBreak, schedulePrompt, schedulePromptBytes, schedulePromptKey, schedulePromptLimit,
} from "../src/lib/schedule-commands.ts"
import { scheduleInput } from "../src/lib/schedule-draft.ts"
import { completeScheduleMention, scheduleMentionQuery } from "../src/lib/schedule-mentions.ts"
import { scheduleResources } from "../src/lib/schedule-resources.ts"

test("正文原生输入限 8000 个 UTF-16 单位，回车换行按输入框坐标，不改变未编辑旧任务的换行符", () => {
  assert.equal(schedulePromptLimit, 8000)
  const raw = "📅\r\n" + "字".repeat(7995) + "\rZ"
  const field = schedulePrompt(raw)
  assert.equal(field.value.length, 8000)
  assert.equal(field.value, raw.replace(/\r\n?/g, "\n"))
  assert.equal(field.maxLength, 8000)
  assert.equal(field.tooLong, false)
  const plan = { id: "p", name: "长文", revision: 4, enabled: true, prompt: raw }
  assert.equal(scheduleInput({ ...plan, name: "改名" }, plan).spec.prompt, raw)
  assert.equal(scheduleLineBreak({ ...field, selectionStart: 2, selectionEnd: 2 }), undefined)
  assert.deepEqual(scheduleLineBreak({ ...field, selectionStart: 0, selectionEnd: 2 }), {
    text: "\n" + field.value.slice(2), caret: 1,
  })
  const small = schedulePrompt("第一段📅\n第二段")
  assert.deepEqual(scheduleLineBreak({ ...small, selectionStart: 5, selectionEnd: 5 }), { text: "第一段📅\n\n第二段", caret: 6 })
})

test("长任务原文与程序补全不被截断，逐步删减不开放额外空间，设备上限独立按提交的 UTF-8 字节计算", () => {
  assert.equal(schedulePromptBytes, 32000)
  for (const raw of ["a".repeat(32000), "🧭".repeat(8000), "任".repeat(10666) + "OK"]) {
    const draft = schedulePrompt(raw)
    assert.equal(draft.maxLength, raw.length)
    assert.equal(draft.value, raw)
    assert.equal(draft.tooLong, false)
    assert.equal(schedulePrompt(" \t" + raw + "\r\n").tooLong, false)
    assert.equal(schedulePrompt(raw + "!").tooLong, true)
    assert.equal(scheduleLineBreak({ ...draft, selectionStart: 0, selectionEnd: 0 }), undefined)
    assert.equal(schedulePrompt(raw.slice(2)).maxLength, raw.length - 2)
    assert.equal(schedulePrompt(raw.slice(0, 7998)).maxLength, 8000)
  }
  const suffix = "\n" + "a".repeat(7994) + "📅"
  const command = completeScheduleCommand("/we" + suffix, "we", "weekly")
  assert.equal(schedulePrompt(command.text).value, "/weekly" + suffix)
  assert.equal(schedulePrompt(command.text).tooLong, false)
  const text = schedulePrompt("@周\r\n" + suffix.slice(1)).value
  const mention = completeScheduleMention(text, scheduleMentionQuery(text, 2), { path: "周报/上周 汇总.md", kind: "file" })
  const field = schedulePrompt(mention.text)
  assert.equal(field.value, '@"周报/上周 汇总.md"' + suffix)
  assert.equal(field.value.slice(mention.caret), suffix.slice(1))
  assert.equal(field.maxLength, field.value.length)
})

test("展开正文的 Escape 先关闭候选再收起，重复键、输入法和已处理事件不穿透到编辑器", () => {
  const expanded = { expanded: true }, escape = { key: "Escape" }
  for (const menu of [{ waiting: true }, { waiting: false, managing: true }, { waiting: false, handle: assert.fail }]) {
    assert.equal(schedulePromptKey(escape, menu, expanded), "dismiss")
    assert.equal(schedulePromptKey({ ...escape, repeat: true }, menu, expanded), "consume")
  }
  assert.equal(schedulePromptKey(escape, undefined, expanded), "collapse")
  assert.equal(schedulePromptKey(escape), undefined)
  assert.equal(schedulePromptKey({ ...escape, repeat: true }), "consume")
  for (const extra of [{ isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }]) {
    assert.equal(schedulePromptKey({ ...escape, ...extra }, undefined, expanded), undefined)
  }
  for (const lang of SUPPORTED_LANGUAGES) {
    const { expandInput, collapseInput, instructionLimit } = locales[lang]
    assert.ok(expandInput?.trim() && collapseInput?.trim() && expandInput !== collapseInput, lang)
    assert.ok(instructionLimit.includes("{{limit}}"), lang)
  }
})

test("Windows Ctrl+Enter 先于候选换行，不触发保存；其他平台和普通回车仍沿用原键位", () => {
  const key = { key: "Enter", ctrlKey: true }, menu = { waiting: false, handle: assert.fail }
  for (const expanded of [true, false]) {
    const context = { expanded, windows: true }
    assert.equal(schedulePromptKey(key, menu, context), "newline")
    assert.equal(schedulePromptKey({ ...key, isComposing: true }, menu, context), undefined)
    assert.equal(schedulePromptKey({ ...key, keyCode: 229 }, menu, context), undefined)
    assert.equal(schedulePromptKey({ key: "Enter", shiftKey: true }, menu, context), undefined)
    assert.equal(schedulePromptKey(key, undefined, { expanded }), "submit")
    assert.equal(schedulePromptKey({ key: "Enter" }, undefined, context), "submit")
    for (const extra of [{ altKey: true }, { metaKey: true }]) {
      assert.equal(schedulePromptKey({ ...key, ...extra }, { waiting: true }, context), "consume")
    }
  }
})

test("候选优先接收方向键、Tab 与回车，未挂载、加载、长按时都不误提交", () => {
  const calls = []
  const menu = { waiting: false, handle: key => { calls.push(key); return true } }
  const keys = ["ArrowDown", "ArrowUp", "Tab", "Enter"]
  for (const key of keys) assert.equal(schedulePromptKey({ key }, menu), "consume")
  assert.equal(schedulePromptKey({ key: "Escape" }, menu), "dismiss")
  assert.equal(schedulePromptKey({ key: "Escape", repeat: true }), "consume")
  assert.equal(schedulePromptKey({ key: "Enter", repeat: true }, menu), "consume")
  for (const key of ["Tab", "Enter"]) {
    assert.equal(schedulePromptKey({ key }, { ...menu, waiting: true }), "consume")
    assert.equal(schedulePromptKey({ key }, { waiting: false }), "consume")
  }
  assert.deepEqual(calls, keys)
  assert.equal(schedulePromptKey({ key: "Enter" }, { waiting: false, handle: () => false }), "submit")
  assert.equal(schedulePromptKey({ key: "Enter" }), "submit")
})

test("输入法确认、Shift 换行和已处理的回车不选候选也不保存", () => {
  for (const event of [{ isComposing: true }, { keyCode: 229 }, { shiftKey: true }, { defaultPrevented: true }]) {
    assert.equal(schedulePromptKey({ ...event, key: "Enter" }, { waiting: false, handle: assert.fail }), undefined)
  }
})

test("技能管理弹层打开时回车不保存，Tab 仍能进入管理操作", () => {
  const menu = { managing: true, waiting: false, handle: assert.fail }
  assert.equal(schedulePromptKey({ key: "Enter" }, menu), "consume")
  assert.equal(schedulePromptKey({ key: "Tab" }, menu), undefined)
  assert.equal(schedulePromptKey({ key: "Escape" }, menu), "dismiss")
})

test("使用技能从正文前开始，已输入的命令只移动光标，不改参数", () => {
  assert.deepEqual(beginScheduleCommand(""), { text: "/", caret: 1 })
  const text = " \n /we  生成周报\n列出风险"
  assert.deepEqual(beginScheduleCommand(text), { text, caret: 6 })
  assert.equal(slashQuery(text, 6, 6), "we")
  for (const range of [[4, 6], [5, 5], [7, 7]]) assert.equal(slashQuery(text, ...range), null)
  for (const body of ["读 /we", "/tmp/file", "/a\\b", "/goal", "/Compact 继续"]) {
    const { text, caret } = beginScheduleCommand(body)
    assert.equal(text, "/ " + body)
    assert.equal(slashQuery(text, caret, caret), "")
    assert.deepEqual(completeScheduleCommand(text, "", "weekly"), { text: "/weekly " + body, caret: 8 })
  }
})

test("命令补全只替换开头匹配的词，保留缩进、空白和分行", () => {
  assert.deepEqual(completeScheduleCommand("/", "", "周报"), { text: "/周报 ", caret: 4 })
  assert.deepEqual(completeScheduleCommand(" \t/we\n\t正文  ", "we", "weekly"), { text: " \t/weekly\n\t正文  ", caret: 10 })
  for (const text of ["", "内容 /we", "/we/sub", "/week"]) assert.equal(completeScheduleCommand(text, "we", "weekly"), undefined)
  for (const command of ["", "a b", "a/b", "a\\b"]) assert.equal(completeScheduleCommand("/we", "we", command), undefined)
})

const key = "skill/server/weekly"
const enabled = { kind: "resource", id: key, enabled: true }

test("延迟补全不将参数中的光标或多行选区带回命令开头", () => {
  const value = " /we  周报📅\n明天"
  for (const command of ["w", "weekly"]) {
    const edit = completeScheduleCommand(value, "we", command)
    for (const [selectionStart, selectionEnd] of [[6, 6], [6, value.length], [value.length, value.length]]) {
      const next = scheduleCommandRange({ value, selectionStart, selectionEnd }, edit)
      assert.equal(next.text.slice(next.caret, next.end), value.slice(selectionStart, selectionEnd))
      assert.equal(next.text.length - next.caret, value.length - selectionStart)
    }
    assert.deepEqual(scheduleCommandRange({ value, selectionStart: 4, selectionEnd: 4 }, edit), edit)
  }
})

test("移除尚未确认的命令保留正文、缩进和新参数，不删除另一个命令或路径", () => {
  assert.deepEqual(removeScheduleCommand("/", ""), { text: "", caret: 0 })
  assert.deepEqual(removeScheduleCommand("  /weekly  新参数\n原文 ", "weekly"), { text: "   新参数\n原文 ", caret: 2 })
  assert.deepEqual(removeScheduleCommand("/we\n\t正文", "we"), { text: "\n\t正文", caret: 0 })
  for (const input of ["/new 正文", "正文 /we", "/we/file", ""]) assert.equal(removeScheduleCommand(input, "we"), undefined)
  for (const body of ["正文", " /路径/文件", "\n   缩进", "/goal 内容"]) {
    const { text } = beginScheduleCommand(body)
    assert.deepEqual(removeScheduleCommand(text, ""), { text: body, caret: 0 })
  }
})

test("技能菜单和命令候选用同一语言，别名仍可搜索，不改变原名、版本、草稿开关或聊天显示", () => {
  const config = { server: { skills: [{ id: "weekly", resourceId: key, version: "v1", name: "Weekly", command_name: "weekly",
    name_i18n: { "zh-CN": "周报", fr: "Bilan", "fr-FR": "Bilan de la semaine" }, description: "Summary",
    description_i18n: { fr: "Résumé", "zh-CN": "总结" }, scope: "shared", user: { name: "Ada" } }] },
    resourceSkills: [{ id: "skill/local/a", origin: "local", name: "Local", commandName: "local" }] }
  const choices = { [key]: true }
  const display = { language: "fr-FR", local: "Sur cet appareil", shared: name => "De " + name }
  const { catalog, items } = projectSkills(config, undefined, "", choices, true, display)
  const skill = items.find(s => s.id === key)
  assert.equal(skill.title, "Bilan de la semaine")
  assert.equal(skill.description, "Résumé")
  assert.equal(skill.originLabel, "De Ada")
  assert.equal(skill.version, "v1")
  assert.equal(skill.command, "weekly")
  assert.equal(skill.lookupName, "Weekly")
  assert.equal(skill.enabled, true)
  assert.equal(catalog[0].originLabel, "Sur cet appareil")
  assert.deepEqual(orderSkillChoices(catalog, "周报 résumé", new Map(), display.language), [skill])
  assert.equal(projectSkills(config, undefined, "").items.find(s => s.id === key).title, "周报")
  assert.deepEqual(choices, { [key]: true })
})

async function pendingSkill(t, { command, frozen = true, raw, invokable = true, version = "1", receipt = {}, ready = true } = {}) {
  const config = { viewRevision: 1, resourcePreferences: { enabled: { [key]: true } }, resourceSkills: [],
    server: { skills: [{ id: "weekly", resourceId: key, version: "1", name: "周报", command_name: command }] } }
  const download = Promise.withResolvers(), calls = []
  const library = deviceSkillLibrary({ canWrite: true, skillConfig: async () => config, request: async (method, params) => {
    calls.push([method, params])
    await download.promise
    Object.assign(config.server.skills[0], { version, ready })
    config.resourceSkills = [{ id: key, version, commandName: "weekly", name: "周报", invokable }]
    return receipt
  } })
  t.after(library.watch(""))
  await new Promise(resolve => setImmediate(resolve))
  const choices = scheduleResources(raw)
  const item = library.view("", "", choices.skills, frozen || choices.replaceSkills).catalog.items[0]
  let text = command ? "/" + command + " " : "/we"
  const result = prepareScheduleCommand({ library, choices, expert: "", frozen }, item, "we", () => text)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, [["_monkeyai/resources/skills/prepare", { id: "weekly" }]])
  return async latest => {
    text = latest; download.resolve()
    try { return await result }
    finally { assert.equal(calls.length, 1) }
  }
}

test("未知命令在准备完成后使用包内名称和最新参数，冻结的计划显式启用该技能", async t => {
  const finish = await pendingSkill(t)
  const { edit, resources } = await finish("/we  这一周\n按项目分组")
  assert.deepEqual(edit, { text: "/weekly  这一周\n按项目分组", caret: 8 })
  assert.deepEqual(JSON.parse(resources), [enabled])
})

test("已知命令不重复插入，沿用账号默认或保留任务已有的明确选择", async t => {
  const inherit = await pendingSkill(t, { command: "weekly", frozen: false })
  assert.deepEqual(await inherit("/weekly 今天"), { resources: undefined })
  const rows = [{ kind: "skill_selection", ids: [] }, { kind: "knowledge_selection", ids: [] }]
  const explicit = await pendingSkill(t, { command: "weekly", frozen: false, raw: JSON.stringify(rows) })
  const result = await explicit("/weekly 明天")
  assert.equal(result.edit, undefined)
  assert.deepEqual(JSON.parse(result.resources), [...rows, enabled])
})

test("等待时更换命令或切换草稿，不把旧技能和参数写到新任务", async t => {
  const edit = await pendingSkill(t)
  assert.equal(await edit("/other 改写"), undefined)
  const known = await pendingSkill(t, { command: "weekly" })
  assert.equal(await known("已清除"), undefined)
  const switched = await pendingSkill(t)
  await assert.rejects(switched(undefined), /会话已切换/)
})

test("下载后无法用于斜杠命令的包不产生可保存的资源变更", async t => {
  const finish = await pendingSkill(t, { invokable: false })
  await assert.rejects(finish("/we"), /不能用/)
})

test("准备前换版不下载，未提供版本或目录编号与准备编号不符时也不猜测", async t => {
  let version = "1"
  const library = deviceSkillLibrary({ canWrite: true, skillConfig: async () => ({ resourceSkills: [],
    server: { skills: [{ id: "weekly", resourceId: key, version, name: "周报" }] } }), request: assert.fail })
  t.after(library.watch(""))
  const choices = scheduleResources()
  const picked = (await library.forAction("", "")).items[0]
  const prepare = item => prepareScheduleCommand({ library, choices, expert: "", frozen: true }, item, "we", () => "/we")
  await assert.rejects(prepare({ ...picked, version: undefined }), /版本/)
  await assert.rejects(prepare({ ...picked, prepareId: "different" }), /版本/)
  version = "2"
  await library.reloadPackages()
  await assert.rejects(prepare(picked), /版本/)
  assert.deepEqual(choices.skills, {})
})

test("等待期间同名包升级或本地包仍未就绪，不能据目录命令名认定准备成功", async t => {
  for (const options of [{ version: "2" }, { command: "weekly", version: "2" }, { command: "weekly", ready: false }]) {
    const finish = await pendingSkill(t, options)
    await assert.rejects(finish(options.command ? "/weekly 参数" : "/we 参数"), /版本/)
  }
})

test("有准备明细时同时核对编号、版本、命令和目录，不重放未确认的请求", async t => {
  const good = { id: "weekly", version: "1", command: "weekly" }
  for (const receipt of [{ ...good, id: "other" }, { ...good, version: "2" }, { ...good, command: "other" }, { id: "weekly" }]) {
    const finish = await pendingSkill(t, { receipt })
    await assert.rejects(finish("/we"), /版本/)
  }
  const finish = await pendingSkill(t, { receipt: good })
  assert.equal((await finish("/we 明天")).edit.text, "/weekly 明天")
})
