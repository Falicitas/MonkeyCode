import assert from "node:assert/strict"
import test from "node:test"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }
import { nameForProjectFolder, projectFields, scheduleProjectCreation } from "../src/lib/schedule-project.ts"
import { directory } from "../src/lib/device-workspace.ts"
import { scheduleProjectView } from "../src/lib/schedule-draft.ts"
import { scheduleMentionSource } from "../src/lib/schedule-mentions.ts"

const create = "_monkeyai/projects/create"
const list = "_monkeyai/projects/list"
const project = { id: "p", name: "报表", cwd: "/docs/report", missing: false }
const fields = projectFields(" 报表 ", "  /docs/report  ", false)
const signal = new AbortController().signal
const invalid = reason => Object.assign(new Error(reason), { code: -32602 })

function dialog(...replies) {
  const calls = []
  const connection = new AbortController()
  const channel = {
    canWrite: true,
    connectionSignal: connection.signal,
    async request(...args) {
      calls.push(args)
      const reply = replies.shift()
      if (reply instanceof Error) throw reply
      return reply
    },
  }
  let editing = true
  const registration = scheduleProjectCreation(channel, () => editing)
  return {
    channel, calls, connection, close: () => { editing = false },
    current: registration.current,
    submit: (input = fields, readSignal = signal) => registration.submit(input, readSignal),
    use: match => registration.submit(fields, signal, match),
  }
}

test("任务项目目录拒绝同号异路径、空路径和非布尔失效标记，实际文件搜索保留有效路径原文", async () => {
  const read = rows => directory({ request: async method => method === list ? rows : { sessions: [] } })
  for (const rows of [[project, { ...project, cwd: "/elsewhere" }], [project, project], [{ ...project, id: " p" }],
    [{ ...project, cwd: "  " }], [{ ...project, missing: "true" }], [{ ...project, missing: null }]])
    await assert.rejects(read(rows))
  const device = { schedules: {} }, draft = { id: "new", revision: 0, project: project.id, newChat: true }
  for (const missing of [undefined, false, true]) {
    const cwd = project.cwd + "  "
    const { projects } = await read([{ ...project, cwd, missing }])
    const view = scheduleProjectView(draft, draft, { projects, loading: false, error: "", originChat: assert.fail })
    assert.equal(view.valid, !missing)
    assert.equal(scheduleMentionSource(device, device.schedules, view.files)?.cwd, missing ? undefined : cwd)
  }
})

test("项目建议名按设备的 80 个码点截取，切换目录不覆盖自定义名，手输超长不可提交", async () => {
  const name = "📁".repeat(80)
  assert.equal(nameForProjectFolder("", "", "/dir/" + name + "x///"), name)
  assert.equal(nameForProjectFolder("旧", "/旧/", "C:\\资料\\新\\"), "新")
  assert.equal(nameForProjectFolder("自定义", "/旧/", "/新"), "自定义")
  assert.equal(nameForProjectFolder("", "", "/"), "")
  assert.deepEqual(projectFields(" " + name + " ", " /目录 ", false), { name, cwd: "/目录", length: 80, valid: true })
  const dlg = dialog()
  for (const value of [" ", name + "超"]) {
    const input = projectFields(value, "/目录", false)
    assert.equal(input.valid, false)
    assert.equal((await dlg.submit(input)).kind, "invalidName")
  }
  assert.equal((await dlg.submit(projectFields("名称", "  ", true))).kind, "invalidFolder")
  assert.deepEqual(dlg.calls, [])
})

test("设备选择的路径保留尾部空格，成功只使用设备确认的项目，不写会话或立即保存任务", async () => {
  const pending = Promise.withResolvers()
  const dlg = dialog(pending.promise)
  const first = dlg.submit(projectFields(" 报表 ", "/link ", true))
  assert.equal(await dlg.submit(), undefined)
  pending.resolve({ ...project, missing: undefined })
  assert.deepEqual(await first, { kind: "created", project })
  assert.equal(await dlg.submit(), undefined)
  assert.deepEqual(dlg.calls, [[create, { name: project.name, cwd: "/link " }]])
})

test("仅结构化参数拒绝允许修改字段后再提交，已登记目录可核对后显式选用或改换目录", async () => {
  const other = { ...project, name: "已有项目" }
  const dlg = dialog(invalid("project_name_invalid"), invalid("project_folder_invalid"), invalid("project_folder_exists"), [other], project)
  assert.equal((await dlg.submit()).kind, "invalidName")
  assert.equal((await dlg.submit()).kind, "invalidFolder")
  assert.deepEqual(await dlg.submit(), { kind: "exists", cwd: fields.cwd })
  assert.deepEqual(await dlg.submit(projectFields("改名", fields.cwd, false)), { kind: "exists", cwd: fields.cwd, match: other })
  assert.equal((await dlg.submit(projectFields("报表", "/new", false))).kind, "created")
  assert.deepEqual(dlg.calls.map(([method]) => method), [create, create, create, list, create])
})

test("项目回执超时、畸形或原因码未经确认时只核对原路径，命中也不冒充创建成功", async () => {
  for (const reply of [new Error("project_folder_invalid"), new Error("超时"),
    Object.assign(new Error("project_name_invalid"), { code: -32603 }), {}, null,
    { ...project, id: "  " }, { ...project, cwd: "" }, { ...project, name: undefined },
    { ...project, name: "别的名称" }, { ...project, missing: true }, { ...project, missing: "false" }]) {
    const dlg = dialog(reply, new Error("暂不可读"), [], [project])
    const review = { kind: "unconfirmed", cwd: fields.cwd }
    assert.deepEqual(await dlg.submit(), review)
    assert.deepEqual(await dlg.submit(), { ...review, issue: "failed" })
    assert.deepEqual(await dlg.submit(), { ...review, issue: "notFound" })
    assert.deepEqual(await dlg.submit(projectFields("新名称", "/other", false)), { ...review, match: project })
    assert.deepEqual(dlg.calls, [[create, { name: fields.name, cwd: fields.cwd }], ...Array(3).fill([list, {}, signal])])
  }
})

test("同名、目录别名、大小写差异、重复路径或编号、目录失效和损坏记录均不作为候选", async () => {
  const other = { ...project, id: "q" }
  const dlg = dialog(null, [{ ...project, cwd: "/report" }], [{ ...project, cwd: "/docs/Report" }],
    [{ ...project, missing: true }], [project, other], [project, { ...project, cwd: "/other" }], [project, {}], { items: [project] })
  await dlg.submit()
  for (const issue of ["notFound", "notFound", "notFound", "failed", "failed", "failed", "failed"]) {
    assert.deepEqual(await dlg.submit(), { kind: "unconfirmed", cwd: fields.cwd, issue })
  }
  assert.equal(dlg.calls.filter(([method]) => method === create).length, 1)
})

test("显式使用前再核对编号、目录和项目名，变更后只能重新选择，整个核对过程不写设备", async () => {
  const renamed = { ...project, name: "已改名" }
  const replacement = { ...renamed, id: "q" }
  const moved = { ...replacement, cwd: "/elsewhere" }
  const dlg = dialog(null, [project], [renamed], [replacement], [moved], [replacement], [replacement])
  assert.equal(await dlg.use(project), undefined)
  await dlg.submit()
  const first = await dlg.submit()
  const second = await dlg.use(first.match)
  assert.equal(second.issue, "changed")
  assert.deepEqual(second.match, renamed)
  const third = await dlg.use(second.match)
  assert.equal(third.issue, "changed")
  assert.deepEqual(third.match, replacement)
  assert.equal((await dlg.use(third.match)).issue, "notFound")
  const last = await dlg.submit()
  assert.deepEqual(await dlg.use(last.match), { kind: "selected", project: replacement })
  assert.equal(await dlg.submit(), undefined)
  assert.deepEqual(dlg.calls.map(([method]) => method), [create, list, list, list, list, list, list])
})

test("项目创建绑定当前设备和草稿，离开、断开或撤销权限后不回填也不另行创建", async () => {
  for (const stop of [dlg => dlg.close(), dlg => dlg.connection.abort(), dlg => { dlg.channel.canWrite = false }]) {
    const pending = Promise.withResolvers()
    const dlg = dialog(pending.promise)
    const first = dlg.submit()
    stop(dlg)
    pending.resolve(project)
    assert.equal(dlg.current(), false)
    assert.equal(await first, undefined)
    assert.equal(await dlg.submit(), undefined)
    assert.equal(dlg.calls.length, 1)
    const stale = dialog()
    stop(stale)
    assert.equal(await stale.submit(), undefined)
    assert.equal(stale.calls.length, 0)
  }
  const denied = dialog(Object.assign(new Error("permission_denied"), { code: -32600 }))
  assert.deepEqual(await denied.submit(), { kind: "rejected" })
  assert.equal(await denied.submit(), undefined)
  assert.equal(denied.calls.length, 1)
})

test("核对项目可取消，旧读取不能回填已关闭或已更换的草稿", async () => {
  for (const close of [false, true]) {
    const read = new AbortController()
    const pending = Promise.withResolvers()
    const dlg = dialog(null, pending.promise)
    await dlg.submit()
    const check = dlg.submit(fields, read.signal)
    if (close) dlg.close()
    else read.abort()
    pending.resolve([project])
    assert.equal(await check, undefined)
    assert.deepEqual(dlg.calls[1], [list, {}, read.signal])
    assert.equal(dlg.calls.length, 2)
  }
})

test("十种界面语言都提供项目校验、核对和明确选用操作", () => {
  for (const language of SUPPORTED_LANGUAGES) {
    const strings = locales[language].projectCreate
    assert.deepEqual(Object.keys(strings).sort(), Object.keys(locales["zh-CN"].projectCreate).sort())
    assert.match(strings.invalidName, /{{limit}}/)
    assert.ok(Object.values(strings).every(value => value.trim()))
    assert.notEqual(strings.use, strings.check)
  }
})
