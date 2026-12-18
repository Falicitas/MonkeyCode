import assert from "node:assert/strict"
import test from "node:test"
import {
  beginScheduleMention, completeScheduleMention, scheduleMentionQuery, scheduleMentionSearch, scheduleMentionSource,
} from "../src/lib/schedule-mentions.ts"

test("任务引用只在当前连接和可用项目下开放，不依赖资源管理权限", () => {
  const schedules = {}, connection = new AbortController()
  const device = { schedules, connectionSignal: connection.signal }
  const project = { id: "p", cwd: "/work", missing: false }
  assert.deepEqual(scheduleMentionSource(device, schedules, project), { device, cwd: project.cwd })
  for (const item of [undefined, { ...project, cwd: "" }, { ...project, missing: true }]) {
    assert.equal(scheduleMentionSource(device, schedules, item), undefined)
  }
  assert.equal(scheduleMentionSource(device, {}, project), undefined)
  assert.equal(scheduleMentionSource({}, undefined, project), undefined)
  connection.abort()
  assert.equal(scheduleMentionSource(device, schedules, project), undefined)
})

test("引用查询只认独立词末尾的光标，忽略邮箱、选区、词中和已闭合的路径", () => {
  assert.deepEqual(scheduleMentionQuery("@", 1), { start: 0, end: 1, query: "" })
  assert.deepEqual(scheduleMentionQuery("/read\n@src 之后", 10), { start: 6, end: 10, query: "src" })
  for (const text of ["me@work", "@@", "@x@y", "@src ", '@"a b"', '@"a\nb', "不是@路径"]) {
    assert.equal(scheduleMentionQuery(text, text.length), null)
  }
  for (const range of [[2, 4], [3], [5], [-1]]) assert.equal(scheduleMentionQuery("@src", ...range), null)
})

test("添加引用保留光标两端的原文和空白，重复进入同一查询不多插入 @", () => {
  assert.deepEqual(beginScheduleMention("查看目录", 2), { text: "查看 @ 目录", caret: 4 })
  assert.deepEqual(beginScheduleMention("\n\t正文", 1), { text: "\n@\t正文", caret: 2 })
  assert.deepEqual(beginScheduleMention("@src 原文", 4), { text: "@src 原文", caret: 4 })
  assert.deepEqual(beginScheduleMention("正文", 12), { text: "正文 @", caret: 4 })
})

test("目录补全继续搜索，文件补全退出查询；空格、@、引号、后续换行和技能参数保留", () => {
  const input = "/read @s\n然后汇总"
  const token = scheduleMentionQuery(input, 8)
  for (const path of ["src", "src/a b", "src/@tools"]) {
    const dir = completeScheduleMention(input, token, { path, kind: "directory" })
    const next = scheduleMentionQuery(dir.text, dir.caret)
    assert.equal(next.query, path + "/")
    const file = completeScheduleMention(dir.text, next, { path: path + "/a.md", kind: "file" })
    const expected = path === "src" ? "@src/a.md" : '@"' + path + '/a.md"'
    assert.equal(file.text, "/read " + expected + "\n然后汇总")
    assert.equal(file.text.slice(file.caret), "然后汇总")
    assert.equal(scheduleMentionQuery(file.text, file.caret), null)
  }
  assert.deepEqual(completeScheduleMention("@", scheduleMentionQuery("@", 1), { path: "a b", kind: "file" }),
    { text: '@"a b" ', caret: 7 })
})

function workspace(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const calls = [], updates = [], connection = new AbortController()
  const device = { connectionSignal: connection.signal, request(method, params, signal) {
    const job = Promise.withResolvers()
    calls.push({ method, params, signal, ...job })
    return job.promise
  } }
  const start = cwd => {
    const request = scheduleMentionSearch(device, cwd)
    return query => request(query, value => { updates.push(value) })
  }
  return { start, calls, updates, connection, tick: ms => t.mock.timers.tick(ms) }
}

const file = { path: "src/index.ts", kind: "file" }

test("搜索防抖，仅发送 cwd 和查询；换词或离开时取消在途请求，迟到的成功和错误均不覆盖结果", async t => {
  const { start, calls, tick, updates } = workspace(t)
  const request = start("/work")
  const first = request("")
  tick(99)
  first()
  const cancel = request("s")
  tick(100)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, "_monkeyai/workspace/search")
  assert.deepEqual(calls[0].params, { cwd: "/work", query: "s" })
  cancel()
  assert.equal(calls[0].signal.aborted, true)
  const close = request("src")
  tick(100)
  calls[1].resolve({ entries: [file] })
  await Promise.resolve()
  calls[0].resolve({ entries: [] })
  close()
  const leave = request("src/")
  tick(100)
  leave()
  calls[2].reject(new Error("late"))
  await Promise.resolve()
  assert.equal(updates.length, 1)
  assert.deepEqual(updates[0].entries, [file])
})

test("缓存仅在当前项目本次浮层内复用，失败允许重试，断线后不再更新", async t => {
  const { start, calls, tick, updates, connection } = workspace(t)
  const request = start("/a")
  request("src")
  tick(100)
  calls[0].reject(new Error("offline"))
  await Promise.resolve()
  assert.deepEqual(updates, [null])
  request("src")
  tick(100)
  calls[1].resolve({ entries: [file] })
  await Promise.resolve()
  request("src")
  assert.equal(updates.length, 3)
  assert.deepEqual(updates[2].entries, [file])
  start("/b")("src")
  tick(100)
  assert.equal(calls.length, 3)
  assert.equal(calls[2].params.cwd, "/b")
  connection.abort()
  calls[2].resolve({ entries: [] })
  await Promise.resolve()
  request("src")
  assert.equal(updates.length, 3)
})

test("限制按码点计数，只返回可安全插入的相对路径和部分索引计数", async t => {
  const { start, calls, tick, updates } = workspace(t)
  const request = start("/work")
  request("a\0b")
  request("🦋".repeat(257))
  request("🦋".repeat(256))
  tick(100)
  assert.equal(calls.length, 1)
  const dir = { path: "src/中文 文件夹", kind: "directory" }
  calls[0].resolve({ indexed: 1024, truncated: true, entries: [file, dir, { ...file, kind: "symlink" }, null,
    ...["", "/root", "a/../b", "x/.", "C:/file", "a//b", "a\\b", 'a"b', "a\nb"].map(path => ({ ...file, path })),
  ] })
  await Promise.resolve()
  assert.deepEqual(updates.at(-1), { entries: [file, dir], partialCount: 1024 })
})
