import assert from "node:assert/strict"
import test from "node:test"
import { SUPPORTED_LANGUAGES } from "../src/i18n/language.ts"
import locales from "../src/i18n/schedule.json" with { type: "json" }
import { folderCreation, readFolderBranch, readFolderView, turnFolderPage } from "../src/lib/device-folder-picker.ts"

const signal = new AbortController().signal
const entry = name => ({ name, path: "/docs/" + name })
const page = { path: "/docs", parent: "/", entries: [entry("a")], roots: [], revision: "r1", nextOffset: 202 }
const second = { ...page, entries: [entry("b")], nextOffset: 330 }
const tail = { ...page, entries: [], nextOffset: null }
const first = { page, offsets: [0] }
const rpc = (reason, code = -32602) => Object.assign(new Error(reason), { code })

test("满页尾游标没有子目录时保留上一页并收回下一页入口，不按行数推算游标", async () => {
  const calls = []
  const read = async (...args) => {
    calls.push(args)
    return args[1] === 202 ? second : tail
  }
  assert.equal(turnFolderPage(first, false), undefined)
  const next = await readFolderView(read, turnFolderPage(first, true), signal)
  assert.deepEqual(next, { page: second, offsets: [0, 202] })
  const end = await readFolderView(read, turnFolderPage(next, true), signal)
  assert.deepEqual(end, { page: { ...second, nextOffset: null }, offsets: [0, 202] })
  assert.equal(turnFolderPage(end, true), undefined)
  assert.equal(second.nextOffset, 330)
  const previous = turnFolderPage(end, false)
  assert.deepEqual(previous, { path: "/docs", revision: "r1", offsets: [0] })
  assert.deepEqual(await readFolderView(async () => page, previous, signal), first)
  assert.deepEqual(calls, [["/docs", 202, "r1", signal], ["/docs", 330, "r1", signal]])
  const home = await readFolderView(async () => tail, { path: "", offsets: [0] }, signal)
  assert.deepEqual(home, { page: tail, offsets: [0] })
})

test("前进、回到首页和末页回退都先核对路径与版本，不回显已变更的旧页", async () => {
  const next = turnFolderPage(first, true)
  const back = turnFolderPage({ page: second, offsets: next.offsets }, false)
  for (const query of [next, back]) {
    for (const bad of [{ ...tail, revision: "r2" }, { ...tail, path: "/other" }]) {
      await assert.rejects(readFolderView(async () => bad, query, signal), /directory_changed/)
    }
  }
})

test("分支独立追加和结束；不接受换目录、换版本、跨页重复或已经结束的游标", async () => {
  const calls = []
  const results = [page, second, tail]
  const read = async (...args) => { calls.push(args); return results.shift() }
  const a = await readFolderBranch(read, "/docs", undefined, signal)
  const b = await readFolderBranch(read, "/docs", a, signal)
  const done = await readFolderBranch(read, "/docs", b, signal)
  assert.deepEqual(done.entries, [entry("a"), entry("b")])
  assert.equal(done.nextOffset, null)
  assert.deepEqual(a.entries, [entry("a")])
  await assert.rejects(readFolderBranch(read, "/docs", done, signal), /directory_changed/)
  assert.deepEqual(calls, [["/docs", 0, undefined, signal], ["/docs", 202, "r1", signal], ["/docs", 330, "r1", signal]])
  for (const bad of [page, { ...second, revision: "r2" }, { ...second, path: "/other" }]) {
    await assert.rejects(readFolderBranch(async () => bad, "/docs", a, signal), /directory_changed/)
  }
})

test("收起子树和离开目录后，即便读取忽略取消也不能应用迟到结果", async () => {
  const controller = new AbortController()
  const { promise, resolve } = Promise.withResolvers()
  const pending = [
    readFolderBranch(() => promise, "/docs", page, controller.signal),
    readFolderView(() => promise, turnFolderPage(first, true), controller.signal),
  ]
  controller.abort()
  resolve(second)
  for (const request of pending) await assert.rejects(request, { name: "AbortError" })
})

test("目录创建只有明确拒绝后才能再次提交；校验名称时不写入，重复点击不并发", async () => {
  const creation = folderCreation()
  const reply = Promise.withResolvers()
  const writes = []
  const send = name => creation.submit("/docs", name, async (...args) => {
    writes.push(args)
    if (writes.length === 1) throw rpc("directory_busy")
    return reply.promise
  }, assert.fail, signal)
  assert.deepEqual(await send(".."), { issue: "invalidName" })
  assert.deepEqual(await send("a"), { issue: "busy" })
  const pending = send("a")
  assert.equal(await send("a"), undefined)
  assert.equal(await send("b"), undefined)
  reply.resolve("/docs/a")
  assert.deepEqual(await pending, { path: "/docs/a" })
  assert.deepEqual(writes, [["/docs", "a"], ["/docs", "a"]])
})

test("超时即使是参数错误码、回执不明或名称冲突，后续操作也只读取原路径，且要核对父目录", async () => {
  for (const [response, issue] of [
    [rpc("directory_timeout"), "unconfirmed"], [new Error("directory_exists"), "unconfirmed"],
    [rpc("directory_exists"), "exists"], [rpc("unknown"), "unconfirmed"], ["/other", "unconfirmed"],
  ]) {
    const creation = folderCreation()
    let writes = 0
    const reads = []
    const confirmed = { ...tail, path: "/docs/a", parent: "/docs" }
    const send = (reply, name = "a") => creation.submit("/docs", name, async () => {
      writes++
      if (response instanceof Error) throw response
      return response
    }, async (...args) => {
      reads.push(args)
      if (reply instanceof Error) throw reply
      return reply
    }, signal)
    assert.deepEqual(await send(), { issue })
    assert.equal(creation.review("/docs/a"), issue)
    assert.equal(creation.review("/other/a"), undefined)
    assert.deepEqual(await send(undefined, "../a"), { issue: "invalidName" })
    assert.deepEqual(await send(rpc("directory_unavailable")), { issue: "unavailable" })
    assert.deepEqual(await send({ ...confirmed, path: "/docs/b" }), { issue: "changed" })
    assert.deepEqual(await send({ ...confirmed, parent: "/other" }), { issue: "changed" })
    assert.deepEqual(await send(confirmed), { page: confirmed })
    assert.equal(writes, 1)
    assert.deepEqual(reads, Array(4).fill(["/docs/a", 0, undefined, signal]))
  }
})

test("目录创建或核对途中离开弹窗，迟到的成功回执不能导航", async () => {
  for (const checking of [false, true]) {
    const creation = folderCreation()
    const controller = new AbortController()
    const pending = Promise.withResolvers()
    let writes = 0
    const send = () => creation.submit("/docs", "a", async () => {
      writes++
      if (checking) throw rpc("directory_timeout")
      return pending.promise
    }, () => pending.promise, controller.signal)
    if (checking) await send()
    const result = send()
    controller.abort()
    pending.resolve(checking ? { ...tail, path: "/docs/a", parent: "/docs" } : "/docs/a")
    assert.equal(await result, undefined)
    assert.equal(await send(), undefined)
    assert.equal(writes, 1)
  }
})

test("十种语言区分展开、打开、选择和核对文件夹，保留名称与页码", () => {
  for (const language of SUPPORTED_LANGUAGES) {
    const strings = locales[language].folderPicker
    assert.deepEqual(Object.keys(strings).sort(), Object.keys(locales["zh-CN"].folderPicker).sort())
    assert.ok(Object.values(strings).every(value => value.trim()))
    assert.equal(new Set([strings.go, strings.select, strings.check, strings.expand, strings.collapse]).size, 5)
    assert.match(strings.page, /{{number}}/)
    assert.match(strings.expand, /{{name}}/)
    assert.match(strings.collapse, /{{name}}/)
  }
})
