import test from "node:test"
import assert from "node:assert/strict"
import { parseChatMarkdown } from "../src/lib/device-chat-markdown.ts"
import { parseKnowledgeMarkdown } from "../src/lib/knowledge-markdown.ts"
import {
  activeLearningJobs,
  bookAvatarAccept,
  bookAvatarVersion,
  prepareBookAvatar,
  bookSharingSummary,
  canDropIntoFolder,
  knowledgeClient,
  deletionScope,
  directoryCounts,
  directoryFileName,
  directoryOrder,
  directoryPageFor,
  directoryResultPage,
  directoryRows,
  directoryTreeRows,
  documentByteLimit,
  documentFormat,
  documentTextChunks,
  documentTitleChange,
  documentUsage,
  initialDocumentView,
  markdownInlineEdit,
  markdownLineEdit,
  draftFileAccept,
  readDraftFile,
  KnowledgeAuthorizationError,
  KnowledgeReadInterrupted,
  newImport,
  fileIssue,
  importFileFormat,
  knowledgeImportAccept,
  orderApplied,
  planDirectoryMove,
  originalFileName,
  everyone,
  expandsGrant,
  grantName,
  groupTree,
  inheritedGrantLookup,
  matchesLearningStatus,
  reconcileSelection,
  reflectLearning,
  RevisionConflict,
  Unconfirmed,
} from "../src/lib/knowledge.ts"
const client = knowledgeClient(() => "test")
const signal = new AbortController().signal

test("目录只为可读且已发布的知识库计算排队和运行中的学习任务", () => {
  const book = { permissions: { can_read: true } }
  const working = { ...book, index_job_summary: { pending: 2, running: 1, failed: 4 } }
  assert.equal(activeLearningJobs(working), 3)
  assert.equal(activeLearningJobs({ ...book, index_job_summary: { pending: 1 } }), 1)
  assert.equal(activeLearningJobs({ ...book, index_job_summary: { running: 1 } }), 1)
  assert.equal(activeLearningJobs({ ...book, index_job_summary: { failed: 4 } }), 0)
  assert.equal(activeLearningJobs(book), 0)
  assert.equal(activeLearningJobs({ ...working, has_effective_content: false }), 0)
  assert.equal(activeLearningJobs({ ...working, permissions: { can_read: false } }), 0)
})

test("学习状态筛选区分等待、学习中和已学习，异常包含部分可用，文件夹不计入", () => {
  const statuses = ["pending", "learning", "learned", "failed"]
  const rows = statuses.map((status) => ({ node_type: "document", status, chunk_count: 0 }))
  const partial = { node_type: "document", status: "failed", chunk_count: 3 }
  const folders = statuses.map((status) => ({ node_type: "folder", status }))
  const matches = (filter) => [...rows, partial, ...folders].filter((row) => matchesLearningStatus(row, filter))
  assert.deepEqual(matches("pending"), [rows[0]])
  assert.deepEqual(matches("learning"), [rows[1]])
  assert.deepEqual(matches("learned"), [rows[2]])
  assert.deepEqual(matches("failed"), [rows[3], partial])
  assert.deepEqual(matches("processing"), [rows[0], rows[1]])
})

test("目录共享摘要仅对有管理权限的所有者展示，区分成员、分组和全体成员", () => {
  const book = { ownership_type: "user", user: { id: "me" }, permissions: { can_manage_permissions: true } }
  const users = [{ id: "a" }, { id: "b" }]
  const groups = [{ id: "g" }]
  const shared = { ...book, shared_users: users, shared_groups: groups }
  assert.equal(bookSharingSummary(book, "me"), "")
  assert.equal(bookSharingSummary({ ...book, shared_users: users }, "me"), "已共享给 2 人")
  assert.equal(bookSharingSummary({ ...book, shared_groups: groups }, "me"), "已共享给 1 个分组")
  assert.equal(bookSharingSummary(shared, "me"), "已共享给 2 人、1 个分组")
  assert.equal(bookSharingSummary({ ...shared, shared_groups: [...groups, { id: everyone }] }, "me"), "已共享给全体成员")
  assert.equal(bookSharingSummary(shared, "other"), "")
  assert.equal(bookSharingSummary({ ...shared, ownership_type: "system" }, "me"), "")
  assert.equal(bookSharingSummary({ ...shared, permissions: {} }, "me"), "")
  assert.equal(bookSharingSummary({ ...shared, has_effective_content: false }, "me"), "")
})

test("共享分组按父子关系排列，保留缺少父组和循环引用的对象", () => {
  const group = (id, parentId) => ({ type: "group", name: id, id, parentId })
  const tree = groupTree([
    group("子组", "研发"), group(everyone), group("研发", everyone),
    group("运营", everyone), group("独立", "缺失"), group("甲", "乙"), group("乙", "甲"),
  ])
  assert.deepEqual(tree.map((n) => n.group.id), [everyone, "独立", "甲"])
  assert.deepEqual(tree[0].children.map((n) => n.group.id), ["研发", "运营"])
  assert.equal(tree[0].children[0].children[0].group.id, "子组")
  assert.equal(tree[2].children[0].group.id, "乙")
  assert.deepEqual(tree[2].children[0].children, [])
})

test("文档格式以声明为准，别名统一，原件不会因转换后的文件名误判为 Markdown", () => {
  const doc = { node_type: "document", title: "手册", file_name: "手册.md", source_type: "file", mime_type: "text/markdown" }
  for (const [file_type, format] of [["PDF", "pdf"], ["JPEG", "jpg"], ["HTM", "html"], ["MARKDOWN", "md"], ["txt", "txt"], ["unknown", "unknown"]]) {
    assert.equal(documentFormat({ ...doc, file_type }), format)
  }
  assert.equal(documentFormat({ ...doc, node_type: "folder", file_type: "md" }), "")
})
test("缺少文件类型时按原文件名、来源和 MIME 识别旧文档，手写标题和链接不冒充上传文件", () => {
  const doc = { node_type: "document", title: "示例.html", source_type: "file" }
  assert.equal(documentFormat({ ...doc, file_name: "笔记.MARKDOWN", mime_type: "text/plain" }), "md")
  assert.equal(documentFormat(doc), "html")
  assert.equal(documentFormat({ ...doc, source_type: "text", mime_type: "text/plain" }), "md")
  assert.equal(documentFormat({ ...doc, source_type: "text", file_name: "笔记.TXT" }), "txt")
  assert.equal(documentFormat({ ...doc, source_type: "url", mime_type: "text/html" }), "")
  assert.equal(documentFormat({ ...doc, file_name: "笔记", mime_type: " Text/Markdown ; charset=utf-8" }), "md")
  assert.equal(documentFormat({ ...doc, file_name: "图片", mime_type: "image/svg+xml" }), "svg")
  assert.equal(documentFormat({ ...doc, file_name: "附件.bin", mime_type: "application/octet-stream" }), "")
})
test("原件下载还原转换前的扩展名，不把文档改名当作原始文件名", () => {
  const name = (title, file_name, file_type) => originalFileName({ title, file_name, file_type })
  assert.equal(name("月报", "月报.v2.md", "pdf"), "月报.v2.pdf")
  assert.equal(name("新标题", "销售明细.md", "xlsx"), "销售明细.xlsx")
  assert.equal(name("照片.JPEG", "照片.md", "jpg"), "照片.JPEG")
  assert.equal(name("演示", "原稿.PPTX", "pptx"), "原稿.PPTX")
  assert.equal(name("附件", undefined, "docx"), "附件.docx")
  assert.equal(name("笔记", "笔记.md", "md"), "笔记.md")
})

test("原件按库和文档 ID 读取，保留实际字节，允许合法 HTML 附件和压缩传输", async (t) => {
  let token = "first"
  const api = knowledgeClient(() => token)
  const responses = [
    new Response(new Uint8Array([0, 1, 254, 255]), { headers: { "Content-Type": "application/pdf", "Content-Length": "4" } }),
    new Response("<p>说明</p>", { headers: { "Content-Type": "text/html; charset=utf-8", "Content-Disposition": "attachment; filename=guide.html" } }),
    new Response("浏览器已解压", { headers: { "Content-Encoding": "gzip", "Content-Length": "30" } }),
  ]
  const calls = []
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(path, "/api/v1/kb/k/documents/d/file/detail?preview=true")
    assert.equal(init.method ?? "GET", "GET")
    assert.equal(init.credentials, "omit")
    assert.equal(init.redirect, "error")
    assert.equal(init.cache, "no-store")
    calls.push(init.headers.Authorization)
    return responses.shift()
  })
  const read = () => api.original("k", "d", signal)
  const pdf = await read()
  assert.equal(pdf.type, "application/pdf")
  assert.deepEqual(new Uint8Array(await pdf.arrayBuffer()), new Uint8Array([0, 1, 254, 255]))
  token = "second"
  assert.equal(await (await read()).text(), "<p>说明</p>")
  assert.equal(await (await read()).text(), "浏览器已解压")
  token = undefined
  await assert.rejects(read(), KnowledgeAuthorizationError)
  assert.deepEqual(calls, ["Bearer first", "Bearer second", "Bearer second"])
})
test("原件拒绝空响应、部分文件、长度不符、错误页和中断的流，不自动重发", async (t) => {
  const replies = [
    new Response(null, { status: 204 }), new Response(""), new Response("部分", { status: 206 }),
    new Response("a", { headers: { "Content-Range": "bytes 0-0/2" } }),
    ...["0", "1", "3", "bad"].map(length => new Response("ab", { headers: { "Content-Length": length } })),
    Response.json({ error: "不是原件" }),
    new Response("{}", { headers: { "Content-Type": "application/problem+json" } }),
    new Response("<p>登录</p>", { headers: { "Content-Type": "text/html; charset=utf-8" } }),
    new Response(new ReadableStream({ start(out) { out.error(new TypeError("连接断开")) } })),
  ]
  const count = replies.length
  const fetch = t.mock.method(globalThis, "fetch", async () => replies.shift())
  for (let i = 0; i < count; i++)
    await assert.rejects(client.original("k", "d", signal), /原件为空或传输不完整|未收到原件/)
  assert.equal(fetch.mock.callCount(), count)
})
test("原件声明超限时取消响应流，读取超时和切换文档也会终止在途读取", async (t) => {
  let deadline, started
  const timeout = t.mock.method(AbortSignal, "timeout", ms => {
    assert.equal(ms, 120_000)
    deadline = new AbortController()
    return deadline.signal
  })
  const cancel = t.mock.fn()
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    const headers = started ? {} : { "Content-Length": String(100 * 1024 * 1024 + 1) }
    return new Response(new ReadableStream({
      start(out) { out.enqueue(new Uint8Array([1, 2])) },
      pull() { started?.() },
      cancel,
    }), { headers })
  })
  await assert.rejects(client.original("k", "d", signal), /100 MiB/)
  assert.equal(cancel.mock.callCount(), 1)
  for (const expired of [false, true]) {
    const active = new AbortController()
    const ready = new Promise(resolve => { started = resolve })
    const reading = client.original("k", "d", active.signal)
    await ready
    if (expired) deadline.abort()
    else active.abort()
    await assert.rejects(reading, expired ? /读取原件超时/ : { name: "AbortError" })
  }
  await assert.rejects(client.original("k", "d", AbortSignal.abort()), { name: "AbortError" })
  assert.equal(cancel.mock.callCount(), 3)
  assert.equal(timeout.mock.callCount(), 3)
  assert.equal(fetch.mock.callCount(), 3)
})

const imageName = "a".repeat(64) + ".png"
const imagePath = "/api/kb/k/assets/" + imageName

test("库内插图保留顺序、表格和跨段引用；代码和原始标签不产生请求占位，聊天仍只展示文字", () => {
  const text = [
    "![图示](" + imagePath + ")",
    "![](" + imagePath + ")",
    "| 图 |\n| --- |\n| ![流程][示例] |",
    "~~~~md\n![代码](" + imagePath + ")\n~~~~",
    '<span data-kb-image="3"><img src="x"></span>',
    "[示例]: " + imagePath,
  ].join("\n\n")
  const { html, blocks, images } = parseKnowledgeMarkdown(text, "k")
  assert.deepEqual(images, ["图示", "正文图片", "流程"].map(alt => ({ path: imagePath, alt })))
  assert.match(html, /<span data-kb-image="0">图示<\/span>/)
  assert.match(html, /<span data-kb-image="1"><\/span>/)
  assert.match(blocks[0].html, /<span data-kb-image="2">流程<\/span>/)
  assert.equal(blocks[1].text, "![代码](" + imagePath + ")")
  assert.doesNotMatch(html + blocks[0].html, /<img|<span data-kb-image="3"|\/api\/kb\//)
  assert.deepEqual(parseKnowledgeMarkdown(text, "other").images, [])
  assert.deepEqual(parseChatMarkdown("![图示](" + imagePath + ")"), { html: "<p>图示</p>\n", blocks: [] })
})
test("正文插图拒绝外站、跨库、原件、路径变形和主动内容，不读取凭证或发起请求", async (t) => {
  const readToken = t.mock.fn(() => "test")
  const api = knowledgeClient(readToken)
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }))
  for (const path of [
    "https://ui.shadcn.com" + imagePath, "//ui.shadcn.com" + imagePath, "data:image/png;base64,AAAA",
    imagePath.replace("/k/", "/other/"), imagePath.replace("/k/", "/k%2fother/"),
    imagePath.replace("/assets/", "/assets/../assets/"), imagePath + "?v=1", imagePath + "#frag",
    imagePath.replace(imageName, everyone + ".png"), imagePath.replace(".png", ".svg"),
    imagePath.replace(imageName, "a".repeat(63) + ".jpg"),
  ]) {
    const parsed = parseKnowledgeMarkdown("![图](" + path + ")", "k")
    assert.deepEqual(parsed.images, [], path)
    await assert.rejects(api.image("k", path, signal), /当前知识库/)
  }
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(readToken.mock.callCount(), 0)
})
test("正文图片按次使用当前账号授权，不带 Cookie、不缓存、不跳转，授权失效不重试", async (t) => {
  let token = "first"
  const api = knowledgeClient(() => token)
  const calls = []
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64")
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(path, imagePath)
    assert.equal(init.method ?? "GET", "GET")
    assert.equal(init.credentials, "omit")
    assert.equal(init.cache, "no-store")
    assert.equal(init.redirect, "error")
    assert.equal(init.signal.aborted, false)
    calls.push(init.headers.Authorization)
    return new Response(png, { headers: { "Content-Type": "image/png" } })
  })
  const image = await api.image("k", imagePath, signal)
  assert.equal(image.name, imageName)
  assert.deepEqual(Buffer.from(await image.blob.arrayBuffer()), png)
  token = "second"
  await api.image("k", imagePath, signal)
  token = undefined
  await assert.rejects(api.image("k", imagePath, signal), KnowledgeAuthorizationError)
  assert.deepEqual(calls, ["Bearer first", "Bearer second"])
})
test("正文插图不展示越权、错误格式、空文件、部分响应及超限回执", async (t) => {
  let response
  const fetch = t.mock.method(globalThis, "fetch", async () => response)
  for (const [status, type, length] of [[403, "image/png"], [200, "text/html"], [200, "image/svg+xml"],
    [200, "image/jpeg"], [200, "image/png", 0], [206, "image/png"], [200, "image/png", 100 * 1024 * 1024 + 1]]) {
    const headers = new Headers({ "Content-Type": type })
    if (length !== undefined) headers.set("Content-Length", String(length))
    response = new Response(length === 0 ? null : "错误回执", { status, headers })
    await assert.rejects(client.image("k", imagePath, signal), /权限|图片/)
  }
  assert.equal(fetch.mock.callCount(), 7)
})

test("正文图片按后缀、声明类型和实际文件头核对四种位图，支持跨块和压缩传输", async (t) => {
  let response
  t.mock.method(globalThis, "fetch", async () => response)
  for (const [ext, mime, head] of [
    ["png", "image/png", "89504e470d0a1a0a0000000d49484452"],
    ["jpg", "image/jpeg", "ffd8ffe000104a464946000101000001"],
    ["gif", "image/gif", "47494638376101000100800000000000"],
    ["gif", "image/gif", "47494638396101000100800000000000"],
    ["webp", "image/webp", "524946461a000000574542505650384c"],
  ]) {
    const path = imagePath.slice(0, -3) + ext
    const bytes = Buffer.from(head, "hex")
    response = new Response(new ReadableStream({ start(out) {
      out.enqueue(bytes.subarray(0, 2))
      out.enqueue(bytes.subarray(2))
      out.close()
    } }), { headers: { "Content-Type": mime, "Content-Encoding": "gzip", "Content-Length": "36" } })
    const result = await client.image("k", path, signal)
    assert.equal(result.blob.type, mime)
    assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()), bytes)
    response = new Response("<p>错误页</p>", { headers: { "Content-Type": mime } })
    await assert.rejects(client.image("k", path, signal), /正文图片内容与格式不符/)
  }
})
test("正文插图拒绝伪装的图片类型、部分范围、长度不符和中断的响应，不自动重试", async (t) => {
  const bytes = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex")
  const png = (body, extra) => new Response(body, { headers: { "Content-Type": "image/png", ...extra } })
  const replies = [
    png(Buffer.from("ffd8ffe000104a464946000101000001", "hex")),
    png(bytes, { "Content-Range": "bytes 0-15/123" }),
    png(bytes, { "Content-Length": "123" }),
    png(bytes, { "Content-Length": "0" }),
    png(new ReadableStream({ start(out) { out.error(new TypeError("连接断开")) } })),
  ]
  const count = replies.length
  const fetch = t.mock.method(globalThis, "fetch", async () => replies.shift())
  for (let i = 0; i < count; i++) await assert.rejects(client.image("k", imagePath, signal), /正文图片/)
  assert.equal(fetch.mock.callCount(), count)
})
test("正文图片传输限时两分钟，超时或切换文档会中止请求和源流，提前取消不访问接口", async (t) => {
  let deadline, started, reading
  t.mock.method(AbortSignal, "timeout", ms => {
    assert.equal(ms, 120_000)
    deadline = new AbortController()
    return deadline.signal
  })
  const cancel = t.mock.fn()
  const fetch = t.mock.method(globalThis, "fetch", async (_, init) => {
    reading = init.signal
    return new Response(new ReadableStream({
      start(out) { out.enqueue(new Uint8Array([137, 80])) },
      pull() { started() },
      cancel,
    }), { headers: { "Content-Type": "image/png" } })
  })
  for (const expired of [false, true]) {
    const active = new AbortController()
    const ready = new Promise(resolve => { started = resolve })
    const result = client.image("k", imagePath, active.signal)
    await ready
    if (expired) deadline.abort()
    else active.abort()
    assert.equal(reading.aborted, true)
    await assert.rejects(result, expired ? /读取正文图片超时/ : { name: "AbortError" })
  }
  await assert.rejects(client.image("k", imagePath, AbortSignal.abort()), { name: "AbortError" })
  assert.equal(fetch.mock.callCount(), 2)
  assert.equal(cancel.mock.callCount(), 2)
})

test("知识库图标只使用已发布、可读且与当前库匹配的版本标识", () => {
  const path = "/api/v1/kb/k/avatar"
  const version = path + "?v=sha256:" + "a".repeat(64)
  const book = { id: "k", permissions: { can_read: true }, avatar_path: version }
  assert.equal(bookAvatarVersion(book), version)
  assert.equal(bookAvatarVersion({ ...book, avatar_path: path }), path)
  assert.equal(bookAvatarVersion({ ...book, revision: 2 }), version)
  assert.equal(bookAvatarVersion({ ...book, id: "other" }), undefined)
  assert.equal(bookAvatarVersion({ ...book, has_effective_content: false }), undefined)
  assert.equal(bookAvatarVersion({ ...book, permissions: { can_read: false } }), undefined)
  assert.equal(bookAvatarVersion({ ...book, permissions: undefined }), undefined)
  for (const avatar_path of [undefined, null, "", "https://ui.shadcn.com" + version, path + "/other", "/api/admin/v1/kb/k/avatar",
    path + "?v=", path + "?v=old/avatar", version.slice(0, -1), version + "a", version + "&token=extra", version + "#fragment"])
    assert.equal(bookAvatarVersion({ ...book, avatar_path }), undefined)
})
test("知识库图标使用固定账号接口与最新授权，拒绝非位图、空响应、部分响应和超限回执", async (t) => {
  let token = "first"
  const api = knowledgeClient(() => token)
  const auth = []
  let response
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(path, "/api/v1/kb/k/avatar")
    assert.equal(init.method ?? "GET", "GET")
    assert.equal(init.credentials, "omit")
    assert.equal(init.cache, "no-store")
    assert.equal(init.redirect, "error")
    assert.equal(init.signal, signal)
    auth.push(init.headers.Authorization)
    return response
  })
  for (const type of ["image/png", "image/jpeg", "image/webp"]) {
    response = new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": type } })
    assert.equal((await api.avatar("k", signal)).type, type)
    token = "second"
  }
  assert.deepEqual(auth, ["Bearer first", "Bearer second", "Bearer second"])
  for (const [status, type, size] of [[403, "image/png"], [206, "image/png"], [200, "text/html"],
    [200, "image/svg+xml"], [200, "image/png", 0], [200, "image/png", 2 * 1024 * 1024]]) {
    const headers = new Headers({ "Content-Type": type })
    if (size !== undefined) headers.set("Content-Length", String(size))
    response = new Response(size === 0 ? null : "错误回执", { status, headers })
    await assert.rejects(api.avatar("k", signal), /权限|图标不可用/)
  }
  token = undefined
  await assert.rejects(api.avatar("k", signal), KnowledgeAuthorizationError)
  assert.equal(auth.length, 9)
})

test("知识库列表按来源、搜索词分页，仅访问原有账号接口", (t) => {
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(path, "/api/v1/kb?owner=mine&q=a%26b&page=3&page_size=20")
    assert.equal(init.credentials, "omit")
    assert.equal(init.redirect, "error")
    assert.equal(init.headers.Authorization, "Bearer test")
    assert.ok(init.signal instanceof AbortSignal)
    assert.equal(init.signal.aborted, false)
    return Response.json({ knowledge_bases: [], total_count: 0 })
  })
  return client.list("mine", " a&b ", 3, signal)
})
test("搜索和翻页共用每次读取的 15 秒时限，收到响应头后读取正文卡住也可重试", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let response
  const fetch = t.mock.method(globalThis, "fetch", () => response)
  for (const [q, page, status] of [["资料", 1, 200], ["", 2, 503]]) {
    const headers = Promise.withResolvers(), body = Promise.withResolvers()
    response = headers.promise
    const read = () => client.list("all", q, page, signal)
    const failure = read().catch(error => error)
    const request = fetch.mock.calls.at(-1).arguments[1].signal
    t.mock.timers.tick(14_000)
    const json = t.mock.fn(() => body.promise)
    headers.resolve({ ok: status === 200, status, json })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(json.mock.callCount(), 1)
    assert.equal(request.aborted, false)
    t.mock.timers.tick(1_000)
    assert.equal(request.aborted, true)
    const error = await failure
    assert.ok(error instanceof KnowledgeReadInterrupted)
    assert.match(error.message, /超时.*重试/)
    assert.equal(signal.aborted, false)
    response = Response.json({ knowledge_bases: [], total_count: 0, page })
    assert.equal((await read()).page, page)
    body.resolve({})
  }
  assert.equal(fetch.mock.callCount(), 4)
})
test("列表读取主动取消时保留原原因，不等待网络、不误报超时，提前取消不发送请求", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const gate = Promise.withResolvers(), caller = new AbortController()
  const fetch = t.mock.method(globalThis, "fetch", () => gate.promise)
  const read = () => client.list("mine", "资料", 1, caller.signal)
  const failure = read().catch(error => error)
  const reason = new DOMException("切换搜索词", "AbortError")
  caller.abort(reason)
  assert.equal(fetch.mock.calls[0].arguments[1].signal.aborted, true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(await Promise.race([failure, "未结束"]), reason)
  await assert.rejects(read(), error => error === reason)
  t.mock.timers.tick(15_000)
  gate.resolve(new Response(null, { status: 401 }))
  assert.equal(fetch.mock.callCount(), 1)
})
test("目录刷新区分连接中断、服务故障与授权或权限错误", async (t) => {
  let status = 0
  t.mock.method(globalThis, "fetch", async () => {
    if (!status) throw new TypeError("连接中断")
    return new Response(null, { status })
  })
  const read = () => client.list("mine", "", 1, signal)
  await assert.rejects(read, KnowledgeReadInterrupted)
  status = 503
  await assert.rejects(read, KnowledgeReadInterrupted)
  await assert.rejects(client.save("新库", ""), Unconfirmed)
  status = 401
  await assert.rejects(read, KnowledgeAuthorizationError)
  for (status of [403, 404]) await assert.rejects(read, (e) => !(e instanceof KnowledgeReadInterrupted))
})
test("授权轮换后读取当前授权，失效后不再提交或查询成员", async (t) => {
  let token = "first"
  const current = knowledgeClient(() => token)
  const requests = []
  t.mock.method(globalThis, "fetch", async (path, init) => {
    requests.push(init.headers.Authorization)
    if (init.method === "POST")
      return Response.json(
        { id: "k", revision: 1, name: "新库" },
        { status: 201 },
      )
    return Response.json({ users: [], id: "k" })
  })
  await current.book("k", signal)
  token = "second"
  await current.recipients("user", "测试", signal)
  await current.save("新库", "")
  token = undefined
  await assert.rejects(current.save("新库", ""), KnowledgeAuthorizationError)
  await assert.rejects(
    current.recipients("user", "测试", signal),
    KnowledgeAuthorizationError,
  )
  assert.deepEqual(requests, ["Bearer first", "Bearer second", "Bearer second"])
})
const directory = Array.from({ length: 235 }, (_, i) => ({
  id: String(i + 1),
  kb_id: "k",
  revision: 1,
  node_type: "document",
}))
function directoryPage(page, rows = directory) {
  return {
    page,
    page_size: 100,
    total_count: rows.length,
    items: rows.slice((page - 1) * 100, page * 100),
  }
}
test("目录条目按完整目录统计直属项目，子目录只算一项，学习统计仍只计文档", () => {
  const folder = { id: "top", node_type: "folder", status: "failed" }
  const child = { ...folder, id: "child", parent_id: folder.id }
  const items = directory.map((row) => ({ ...row, parent_id: folder.id, status: "learned" }))
  const nested = { ...items[0], id: "nested", parent_id: child.id, status: "learning" }
  const outside = { ...items[1], id: "outside", parent_id: null, status: "failed" }
  const counts = directoryCounts([nested, child, ...items, folder, outside])
  assert.deepEqual(counts.children, new Map([["top", 236], ["child", 1]]))
  assert.equal(counts.processing, 1)
  assert.equal(counts.failed, 1)
})
test("目录显示和搜索均还原改名资料的原件后缀，不为手写文档编造文件名", () => {
  const pdf = { ...directory[0], title: "销售汇总", file_name: "月报.md", file_type: "pdf", status: "learned" }
  const text = { ...directory[1], title: "会议纪要", file_type: "md" }
  const sheet = { ...pdf, id: "sheet", file_type: "xlsx" }
  assert.equal(directoryFileName(pdf), "月报.pdf")
  assert.equal(directoryFileName(text), "")
  assert.deepEqual(directoryRows([pdf, sheet, text], null, " 月报.PDF "), [pdf])
  assert.deepEqual(directoryRows([pdf, sheet, text], null, "月报.xlsx", "failed"), [])
  assert.deepEqual(directoryRows([pdf, sheet, text], null, "销售汇总"), [pdf, sheet])
})
test("目录树在分页前按同级顺序展开，筛选自动保留祖先但不混入未命中的同名文档", () => {
  const folder = { ...directory[0], id: "p", node_type: "folder", position: 2 }
  const child = { ...folder, id: "q", parent_id: "p" }
  const empty = { ...folder, id: "empty", parent_id: "p", position: 1 }
  const docs = directory.map((n, i) => ({ ...n, parent_id: "q", title: "同名", position: i }))
  const root = { ...directory[0], id: "root", position: 1 }
  const rows = [folder, child, empty, ...docs, root]
  const byId = new Map(rows.map(n => [n.id, n]))
  const collapsed = new Set(["p", "q"])
  const tree = directoryTreeRows(byId, new Set())
  assert.deepEqual(tree.slice(0, 4).map(r => r.node.id), ["root", "p", "empty", "q"])
  assert.equal(tree[2].expanded, undefined)
  assert.deepEqual(tree.at(-1), { node: docs[234], level: 3, index: 234, size: 235, expanded: undefined })
  assert.deepEqual(directoryTreeRows(byId, collapsed).map(r => r.node.id), ["root", "p"])
  const found = directoryTreeRows(byId, collapsed, [docs[199]])
  assert.deepEqual(found.map(r => [r.node.id, r.expanded]), [["p", true], ["q", true], ["200", undefined]])
  assert.deepEqual(directoryTreeRows(byId, collapsed, []), [])
  assert.deepEqual(directoryTreeRows(byId, collapsed, [folder]).map(r => r.node.id), ["p"])
  assert.deepEqual([...collapsed], ["p", "q"])
})
test("从目录树阅读后返回筛选结果的实际页，不能将祖先和未命中项计入分页", () => {
  const parent = { ...directory[0], id: "p", node_type: "folder", title: "项目" }
  const docs = directory.map((n, i) => ({ ...n, parent_id: "p", status: i < 32 ? "learned" : "failed" }))
  const rows = [parent, ...docs]
  const results = directoryRows(rows, null, "", "failed")
  assert.equal(directoryResultPage(results, parent.id), null)
  assert.equal(directoryResultPage(results, docs[31].id), null)
  for (const i of [32, 131, 132, 231, 232, 234]) {
    assert.equal(directoryResultPage(results, docs[i].id), Math.floor((i - 32) / 100) + 1)
    assert.equal(directoryPageFor(rows, parent.id, docs[i].id), Math.floor(i / 100) + 1)
  }
})
test("从全库结果定位时按所在文件夹的实际顺序翻页，不混入同名文档或其他目录", () => {
  const folder = { ...directory[0], node_type: "folder", id: "parent", title: "项目" }
  const children = directory.map((row) => ({ ...row, parent_id: folder.id, title: "同名", status: "learned" }))
  children[99].file_name = "月报.PDF"
  const nested = { ...folder, id: "child", parent_id: folder.id }
  const rootDoc = { ...children[99], id: "root", parent_id: null, status: "failed" }
  const rows = [rootDoc, ...children, nested, folder]
  const results = directoryRows(rows, null, " 月报.pdf ", "learned")
  assert.deepEqual(results, [children[99]])
  assert.equal(directoryPageFor(rows, folder.id, children[98].id), 1)
  assert.equal(directoryPageFor(rows, folder.id, results[0].id), 2)
  assert.equal(directoryPageFor(rows, folder.id, children[199].id), 3)
  assert.equal(directoryPageFor(rows, folder.id, nested.id), 1)
  assert.equal(directoryPageFor(rows, null, rootDoc.id), 1)
  assert.equal(directoryPageFor(rows, null, results[0].id), null)
  assert.equal(directoryPageFor(rows, folder.id, "removed"), null)
  assert.equal(directoryRows(rows, folder.id)[100].id, results[0].id)
})
test("目录读取三页后顺序完整，空库不请求下一页", async (t) => {
  const calls = []
  t.mock.method(globalThis, "fetch", async (path) => {
    calls.push(path)
    return Response.json(
      directoryPage(
        Number(path.split("page=").at(-1)),
        calls.length > 3 ? [] : directory,
      ),
    )
  })
  assert.deepEqual(await client.documents("k", signal), directory)
  assert.deepEqual(await client.documents("k", signal), [])
  assert.deepEqual(
    calls,
    [1, 2, 3, 1].map(
      (page) => "/api/v1/kb/k/documents?page_size=100&page=" + page,
    ),
  )
})
test("阅读进度仅查询所在的目录摘要页，按同库 ID 识别同名文档，支持不升版的状态变化", async (t) => {
  const rows = directory.map(row => ({ ...row, title: "同名", status: "pending", chunk_count: 0 }))
  const before = rows[132]
  const page = directoryResultPage(rows, before.id)
  const calls = []
  t.mock.method(globalThis, "fetch", async (path, init) => {
    calls.push(path)
    assert.equal(init.method ?? "GET", "GET")
    assert.equal(init.signal, signal)
    assert.equal(init.credentials, "omit")
    assert.equal(init.redirect, "error")
    assert.equal(init.headers.Authorization, "Bearer test")
    return Response.json(directoryPage(2, rows))
  })
  rows[132] = { ...before, title: "改过名", status: "learning", content: "不应进入状态" }
  const active = await client.documentLearning(before, page, signal)
  assert.equal(active.page, 2)
  assert.equal(active.summary.status, "learning")
  assert.equal(active.summary.revision, before.revision)
  assert.equal("content" in active.summary, false)
  assert.equal("title" in active.summary, false)
  rows[132] = { ...rows[132], status: "failed", error_message: "向量学习未完成", chunk_count: 3 }
  const failed = await client.documentLearning(active.summary, active.page, signal)
  assert.equal(failed.summary.error_message, "向量学习未完成")
  assert.equal(failed.summary.chunk_count, 3)
  assert.equal(failed.summary.status, "failed")
  assert.deepEqual(calls, Array(2).fill("/api/v1/kb/k/documents?page_size=100&page=2"))
})
test("文档跨页移动后按 ID 重新定位，下一轮直接读新页；移除后不回退到同名文档", async (t) => {
  const rows = directory.map(row => ({ ...row, title: "同名", status: "learning", chunk_count: 0 }))
  const before = rows[201]
  rows.splice(201, 1)
  rows.unshift({ ...before, revision: 2 })
  const pages = []
  t.mock.method(globalThis, "fetch", async path => {
    const page = Number(path.split("page=").at(-1))
    pages.push(page)
    return Response.json(directoryPage(page, rows))
  })
  const next = await client.documentLearning(before, 3, signal)
  assert.equal(next.summary.id, before.id)
  assert.equal(next.page, 1)
  assert.equal(pages[0], 3)
  pages.length = 0
  rows[0].status = "learned"
  assert.equal((await client.documentLearning(next.summary, next.page, signal)).summary.status, "learned")
  assert.deepEqual(pages, [1])
  rows.shift()
  await assert.rejects(client.documentLearning(next.summary, 1, signal), /移除或不可访问/)
})
test("重新学习只接受升版后的摘要，拒绝旧失败、异常字段、错库和文件夹，不补发写入", async (t) => {
  const before = { ...directory[0], status: "failed", chunk_count: 0, revision: 4 }
  let row = before
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(path, "/api/v1/kb/k/documents?page_size=100&page=1")
    assert.equal(init.method ?? "GET", "GET")
    return Response.json(directoryPage(1, [row]))
  })
  const read = () => client.documentLearning(before, 1, signal, true)
  await assert.rejects(read(), /核对最新学习状态/)
  for (const delta of [{ revision: 3 }, { status: "strange" }, { chunk_count: -1 },
    { error_message: {} }, { kb_id: "other" }, { node_type: "folder" }]) {
    row = { ...before, revision: 5, ...delta }
    await assert.rejects(read(), /学习状态|目录已变化|不可访问/)
  }
  row = { ...before, status: "pending", revision: 5, error_message: null }
  assert.equal((await read()).summary.status, "pending")
})
test("阅读进度只更新目录的学习标记，不把新摘要的权限、版本、正文和位置混入旧文档", () => {
  const before = { ...directory[0], title: "原名", status: "learning", chunk_count: 0, content: "正文", content_editable: false }
  const rows = [before, directory[1]]
  const latest = { ...before, status: "failed", chunk_count: 2, error_message: "失败原因", revision: 4,
    title: "其他标题", parent_id: "f", content_editable: true, content: "其他正文" }
  const next = reflectLearning(rows, latest)
  assert.deepEqual(next[0], { ...before, status: "failed", chunk_count: 2, error_message: "失败原因" })
  assert.equal(next[1], rows[1])
  assert.equal(rows[0].status, "learning")
  assert.equal(reflectLearning(next, latest), next)
  for (const delta of [{ id: "unknown" }, { kb_id: "other" }, { node_type: "folder" }, { revision: 0 }])
    assert.equal(reflectLearning(rows, { ...latest, ...delta }), rows)
  assert.equal(directoryCounts(next).failed, 1)
  assert.equal(directoryCounts(next).processing, 0)
})
test("目录换页时总数变化、重复、错库或缺失行立即停止，不展示混合目录", async (t) => {
  const second = directoryPage(2)
  let payload
  let calls
  t.mock.method(globalThis, "fetch", async () =>
    Response.json(++calls === 1 ? directoryPage(1) : payload),
  )
  for (const change of [
    { total_count: 234 },
    { page: 1 },
    { page_size: 99 },
    { items: second.items.slice(1) },
    ...[{ id: "1" }, { kb_id: "other" }, { revision: undefined }].map(
      (fields) => ({
        items: [{ ...second.items[0], ...fields }, ...second.items.slice(1)],
      }),
    ),
  ]) {
    payload = { ...second, ...change }
    calls = 0
    await assert.rejects(client.documents("k", signal), /目录已变化/)
    assert.equal(calls, 2)
  }
})
test("刷新后按全量筛选结果保留跨页勾选，使用最新状态，不重新选中已移出筛选的条目", () => {
  const selected = [directory[0], directory[101], directory[233]]
  const latest = directory.map((row) => ({ ...row, parent_id: null, status: "learned" }))
  latest[101].status = "learning"
  const visible = latest.filter((row) => matchesLearningStatus(row, "learned"))
  const retained = reconcileSelection(visible, selected)
  assert.deepEqual(retained, [latest[0], latest[233]])
  assert.equal(retained[0], latest[0])
  assert.deepEqual(reconcileSelection(latest, retained), retained)
  assert.deepEqual(reconcileSelection(latest, []), [])
})
test("刷新时取消删除、移动、重命名、版本或类型变化的勾选，不按同名或错库条目替换", () => {
  const row = { ...directory[0], parent_id: "folder", title: "资料" }
  const other = directory[1]
  for (const change of [
    { id: "new" }, { revision: 2 }, { kb_id: "other" }, { parent_id: null },
    { title: "改名" }, { node_type: "folder" },
  ]) {
    assert.deepEqual(reconcileSelection([{ ...row, ...change }, other], [row, other]), [other])
  }
  assert.deepEqual(reconcileSelection([other], [row, other]), [other])
})
test("拖动移动仅接受同库文件夹或上级路径，排除当前目录、自身、子孙和过期条目", () => {
  const folder = (id, parent_id = null) => ({ ...directory[0], node_type: "folder", id, parent_id })
  const parent = folder("a"), child = folder("b", "a"), nested = folder("c", "b")
  const file = { ...directory[1], parent_id: "b" }
  const rows = [parent, child, nested, file, folder("d"), folder("broken", "missing"),
    folder("x", "y"), folder("y", "x"), { ...folder("foreign"), kb_id: "other" }]
  const byId = new Map(rows.map((row) => [row.id, row]))
  for (const target of [null, "a", "c", "d"]) assert.ok(canDropIntoFolder(file, target, byId))
  assert.ok(canDropIntoFolder(child, "d", byId))
  assert.ok(!canDropIntoFolder(parent, null, byId))
  assert.ok(!canDropIntoFolder(file, "b", byId))
  for (const target of ["a", "b", "c", file.id, "missing", "broken", "x", "foreign"])
    assert.ok(!canDropIntoFolder(parent, target, byId))
  assert.ok(!canDropIntoFolder({ ...file, revision: 2 }, "d", byId))
  assert.ok(!canDropIntoFolder({ ...file, id: "removed" }, "d", byId))
})
test("跨页混选移动只提交需改变父目录的项目和对应版本，已在目标目录的文件夹不移走子项", async (t) => {
  const folder = (id, parent_id = null) => ({ ...directory[0], id, parent_id, node_type: "folder", title: "资料" })
  const dest = folder("dest"), stationary = folder("stationary", dest.id), middle = folder("middle", stationary.id)
  const move = folder("move"), nested = folder("nested", move.id)
  const existing = { ...directory[0], title: "手册", parent_id: dest.id }
  const child = { ...directory[101], title: "手册", parent_id: middle.id }
  const incoming = { ...directory[233], title: "手册", parent_id: null, revision: 8 }
  const checked = [child, existing, incoming, nested, move, stationary]
  const byId = new Map([dest, middle, ...checked].map(node => [node.id, node]))
  const plan = planDirectoryMove(checked, dest.id, byId)
  assert.deepEqual(plan.unchanged, new Set([existing.id, stationary.id]))
  assert.deepEqual(plan.nested, new Set([nested.id, child.id]))
  assert.deepEqual(plan.moving, [incoming, move])
  const requests = []
  t.mock.method(globalThis, "fetch", async (path, init) => {
    requests.push([path, JSON.parse(init.body)])
    return Response.json({ succeeded: [move.id], failed: [{ id: incoming.id, reason: "移动失败" }] })
  })
  const result = await client.batch("k", "move", plan.moving, dest.id)
  assert.deepEqual(requests, [["/api/v1/kb/k/documents/move", {
    ids: [incoming.id, move.id], parent_id: dest.id, expected_revisions: { [incoming.id]: 8, move: 1 },
  }]])
  assert.deepEqual(result.remaining, [incoming])
  assert.deepEqual(planDirectoryMove(result.remaining, dest.id, byId).moving, [incoming])
  assert.deepEqual(planDirectoryMove([stationary, child, existing], dest.id, byId).moving, [])
  const root = planDirectoryMove(checked, null, byId)
  assert.deepEqual(root.moving, [existing, stationary])
  assert.deepEqual(root.unchanged, new Set([incoming.id, move.id]))
  assert.deepEqual(root.nested, plan.nested)
})
test("批量移动基于完整目录，拒绝过期选择、断裂或循环路径以及选中文件夹的子目录", () => {
  const folder = (id, parent_id = null) => ({ ...directory[0], id, parent_id, node_type: "folder" })
  const parent = folder("p"), child = folder("c", "p"), broken = folder("broken", "absent")
  const x = folder("x", "y"), y = folder("y", "x")
  const byId = new Map([parent, child, broken, x, y].map(node => [node.id, node]))
  for (const target of [parent.id, child.id, "absent", x.id])
    assert.equal(planDirectoryMove([parent], target, byId), null)
  for (const node of [broken, x, { ...child, revision: 2 }, { ...child, kb_id: "other" }])
    assert.equal(planDirectoryMove([node], null, byId), null)
  assert.deepEqual(planDirectoryMove([child, parent], null, byId).moving, [])
  assert.deepEqual(planDirectoryMove([child], null, byId).moving, [child])
})
const orderedRows = directory.map((node, i) => ({
  ...node, position: (i + 1) * 1000, title: "同名", node_type: i === 100 ? "folder" : "document",
}))
test("同级排序按位置混排文档和文件夹，使用整份目录的前后项并跨页定位", () => {
  const rows = directoryRows([...orderedRows].reverse(), null)
  assert.deepEqual(rows, orderedRows)
  const order = directoryOrder(rows, 100, 99)
  assert.equal(order.previous, rows[98])
  assert.equal(order.next, rows[99])
  const saved = { ...order.node, position: 99500, revision: 2 }
  const latest = rows.map((n) => n.id === saved.id ? saved : n)
  assert.equal(directoryPageFor(rows, null, saved.id), 2)
  assert.equal(directoryPageFor(latest, null, saved.id), 1)
  assert.equal(orderApplied(latest, order), true)
  assert.equal(orderApplied(rows, order), false)
  assert.equal(orderApplied(latest.map((n) => n === saved ? { ...saved, revision: 1 } : n), order), false)
  assert.equal(orderApplied(latest.filter((n) => n !== rows[99]), order), false)
  const down = directoryOrder(rows, 99, 100)
  assert.equal(down.previous, rows[100])
  assert.equal(down.next, rows[101])
})
test("同级排序拒绝原地、越界、跨目录、跨库、缺少位置和无法区分的相邻位置", () => {
  const [a,b,c] = orderedRows
  for (const i of [-1, 1, 3]) assert.equal(directoryOrder([a,b,c], 1, i), null)
  for (const change of [{ parent_id: "其他目录" }, { kb_id: "其他库" }, { position: undefined },
    { position: b.position }, { id: a.id }])
    assert.equal(directoryOrder([a,b,{ ...c, ...change }], 0, 1), null)
})
test("排序提交前重读目录，首尾及中间仅提交单项版本和实际存在的邻居", async (t) => {
  const rows = orderedRows.slice(0, 4)
  const calls = []
  t.mock.method(globalThis, "fetch", async (path, init) => {
    if (!init.method) return Response.json(directoryPage(1, rows))
    assert.equal(path, "/api/v1/kb/k/documents/move")
    assert.equal(init.method, "POST")
    const body = JSON.parse(init.body)
    calls.push(body)
    return Response.json({ succeeded: body.ids, failed: [] })
  })
  for (const to of [0, 2, 3]) await client.reorder("k", directoryOrder(rows, 1, to), signal)
  const common = { ids: ["2"], parent_id: null, expected_revisions: { "2": 1 } }
  assert.deepEqual(calls, [
    { ...common, next_id: "1" },
    { ...common, prev_id: "3", next_id: "4" },
    { ...common, prev_id: "4" },
  ])
})
test("确认排序时来源或邻居变更不写入，写入回执不明不重发", async (t) => {
  const [a,b,c,d] = orderedRows
  const order = directoryOrder([a,b,c,d], 0, 1)
  let rows, writes = 0
  t.mock.method(globalThis, "fetch", async (_, init) => {
    if (!init.method) return Response.json(directoryPage(1, rows))
    writes++
    return Response.json({ succeeded: [d.id], failed: [] })
  })
  for (rows of [[{ ...a, revision: 2 },b,c,d], [a,{ ...b, position: 2050 },c,d],
    [a,b,{ ...c, title: "改名" },d], [a,b,d], [a,b,{ ...d, position: 2500 },c]])
    await assert.rejects(client.reorder("k", order, signal), RevisionConflict)
  assert.equal(writes, 0)
  rows = [a,b,c,d]
  await assert.rejects(client.reorder("k", order, signal), Unconfirmed)
  assert.equal(writes, 1)
})
test("删除影响范围包含嵌套文件夹，父子同时勾选不重复计数", () => {
  const folder = { id: "a", node_type: "folder", revision: 1, title: "归档" }
  const sub = { ...folder, id: "b", parent_id: "a", title: "合同" }
  const file = { ...directory[0], parent_id: "b", title: "合同正文" }
  const other = directory[1]
  const rows = [file, sub, other, folder]
  const scope = deletionScope(rows, [folder, sub, file])
  assert.equal(scope.summary, "2 个文件夹和 1 篇文档")
  assert.deepEqual(scope.affected, [file, sub, folder])
  assert.ok(scope.matches([folder, sub, file]))
  assert.ok(!deletionScope(rows).matches([folder, sub, file]))
  assert.ok(!deletionScope([]).matches([file]))
  assert.ok(!scope.matches([...rows, { ...file, id: "another" }]))
  assert.ok(!scope.matches([folder, sub, other]))
  for (const change of [
    { revision: 2 },
    { parent_id: "a" },
    { parent_id: null },
    { id: "replaced" },
    { title: "修订版" },
  ]) {
    assert.ok(!scope.matches([folder, sub, { ...file, ...change }, other]))
  }
})
test("批量允许 200 项，空清单、重复和超限不发送", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (_, init) =>
    Response.json({ succeeded: JSON.parse(init.body).ids, failed: [] }),
  )
  for (const rows of [
    [],
    [directory[0], directory[0]],
    directory.slice(0, 201),
  ])
    await assert.rejects(client.batch("k", "delete", rows, null), /最多 200 项/)
  assert.equal(fetch.mock.callCount(), 0)
  const result = await client.batch(
    "k",
    "delete",
    directory.slice(0, 200),
    null,
  )
  assert.deepEqual(result.remaining, [])
  assert.equal(fetch.mock.callCount(), 1)
})
test("图标在本地按比例缩放且不放大小图，失败也释放位图，选图不上传", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("选图不应上传"))
  const close = t.mock.fn()
  const draw = t.mock.fn()
  let width = 1024, height = 512
  let encoded = new Blob(["缩略图"], { type: "image/webp" })
  const decode = t.mock.fn(async () => ({ width, height, close }))
  const canvas = {
    getContext: type => type === "2d" ? { drawImage: draw } : null,
    toBlob(resolve, type, quality) {
      assert.equal(type, "image/webp")
      assert.equal(quality, 0.9)
      resolve(encoded)
    },
  }
  for (const [key, value] of [["createImageBitmap", decode], ["document", { createElement: () => canvas }]]) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : Reflect.deleteProperty(globalThis, key))
  }
  const file = new File(["本地原图"], "照片.jpg", { type: "image/jpeg" })
  assert.equal(bookAvatarAccept, "image/png,image/jpeg,image/webp")
  await assert.rejects(prepareBookAvatar(new File(["x"], "a.svg", { type: "image/svg+xml" })), /PNG/)
  await assert.rejects(prepareBookAvatar(new File([], "a.png", { type: "image/png" })), /为空/)
  await assert.rejects(prepareBookAvatar(new File([new Uint8Array(5 * 1024 * 1024 + 1)], "a.png", { type: "image/png" })), /5 MiB/)
  assert.equal(decode.mock.callCount(), 0)
  for (const [w, h, x, y] of [[1024, 512, 256, 128], [100, 300, 85, 256], [32, 24, 32, 24], [1, 1200, 1, 256]]) {
    width = w
    height = h
    assert.equal(await prepareBookAvatar(file), encoded)
    assert.deepEqual([canvas.width, canvas.height], [x, y])
    assert.deepEqual(draw.mock.calls.at(-1).arguments.slice(1), [0, 0, x, y])
  }
  width = 5001
  height = 5000
  await assert.rejects(prepareBookAvatar(file), /分辨率/)
  width = 5000
  encoded = null
  await assert.rejects(prepareBookAvatar(file), /WebP/)
  encoded = new Blob([new Uint8Array(256 * 1024 + 1)], { type: "image/webp" })
  await assert.rejects(prepareBookAvatar(file), /256 KiB/)
  assert.equal(close.mock.callCount(), 7)
  assert.equal(fetch.mock.callCount(), 0)
})
test("新建和仅更换图标时只提交一次表单，保留版本和标签；不换图仍使用 JSON", async (t) => {
  const avatar = new Blob(["已处理图标"], { type: "image/webp" })
  const book = { id: "k", name: "手册", revision: 7, permissions: { can_read: true },
    avatar_path: "/api/v1/kb/k/avatar?v=old", tags: [{ id: "t" }] }
  const calls = []
  t.mock.method(globalThis, "fetch", async (path, init) => {
    calls.push({ path, ...init })
    return Response.json({ ...book, revision: 8, avatar_path: "/api/v1/kb/k/avatar?v=new" },
      { status: init.method === "POST" ? 201 : 200 })
  })
  assert.equal(await client.save(" 手册 ", "", undefined, avatar), "k")
  assert.equal(await client.save("手册", "", book, avatar), "k")
  assert.equal(await client.save("手册", "", book), "k")
  assert.equal(calls.length, 3)
  for (const [i, { path, method, headers, body }] of calls.entries()) {
    assert.equal(path, i ? "/api/v1/kb/k" : "/api/v1/kb")
    assert.equal(method, i ? "PUT" : "POST")
    assert.equal(headers["If-Match"], i ? '"7"' : undefined)
    assert.equal(headers.Authorization, "Bearer test")
    const metadata = { name: "手册", description: "", ...(i ? { tag_ids: ["t"] } : {}) }
    if (i === 2) {
      assert.equal(headers["Content-Type"], "application/json")
      assert.deepEqual(JSON.parse(body), metadata)
      continue
    }
    assert.equal(headers["Content-Type"], undefined)
    assert.deepEqual([...body.keys()], ["metadata", "avatar"])
    assert.deepEqual(JSON.parse(body.get("metadata")), metadata)
    const file = body.get("avatar")
    assert.equal(file.name, "avatar.webp")
    assert.equal(file.type, "image/webp")
    assert.equal(await file.text(), await avatar.text())
  }
})
test("带图标的退回申请仍先核对审批单，待审批不冒充已生效，图标回执不符不重发", async (t) => {
  const avatar = new Blob(["已处理图标"], { type: "image/webp" })
  const book = { id: "k", revision: 4, name: "手册", avatar_path: "/api/v1/kb/k/avatar?v=old", permissions: { can_read: true } }
  const draft = { id: "k", approval_id: "first", review_status: "rejected", has_effective_content: false, draft: { name: "手册" } }
  const calls = []
  let reply
  t.mock.method(globalThis, "fetch", async (_, init) => {
    calls.push(init)
    if (!init.method) return Response.json(draft)
    return reply
  })
  for (const bad of [null, new Blob([], { type: "image/webp" }), new Blob(["x"], { type: "image/svg+xml" }),
    new Blob([new Uint8Array(256 * 1024 + 1)], { type: "image/webp" })])
    await assert.rejects(client.save("手册", "", draft, bad), /图标无效/)
  assert.equal(calls.length, 0)
  reply = Response.json({ id: "k", resource_id: "k", approval_id: "new", review_status: "pending", has_effective_content: false }, { status: 202 })
  assert.equal(await client.save("手册", "", draft, avatar), null)
  assert.deepEqual(calls.map(c => c.method ?? "GET"), ["GET", "PUT"])
  assert.equal(calls[1].headers["If-Match"], undefined)
  assert.equal(calls[1].body.get("avatar").name, "avatar.webp")
  for (const avatar_path of [undefined, book.avatar_path, "/api/v1/kb/other/avatar?v=new"]) {
    reply = Response.json({ ...book, revision: 5, avatar_path })
    await assert.rejects(client.save("手册", "", book, avatar), Unconfirmed)
  }
  reply = new Response(null, { status: 412 })
  await assert.rejects(client.save("手册", "", book, avatar), RevisionConflict)
  assert.equal(calls.length, 6)
})
test("审批不是已创建；写入结果未知时不自动重发", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      {
        id: "k",
        resource_id: "k",
        approval_id: "a",
        review_status: "pending",
        has_effective_content: false,
      },
      { status: 202 },
    ),
  )
  assert.equal(await client.save("新库", ""), null)
  fetch.mock.mockImplementation(async () => {
    throw new TypeError()
  })
  await assert.rejects(client.save("新库", ""), Unconfirmed)
  assert.equal(fetch.mock.callCount(), 2)
})
test("退回的新建和修改申请保留原库标识，先检查审批单，已发布库另带版本", async (t) => {
  const calls = []
  let book
  t.mock.method(globalThis, "fetch", async (path, init) => {
    calls.push([
      path,
      init.method ?? "GET",
      init.headers["If-Match"],
      init.body && JSON.parse(init.body),
    ])
    if (!init.method) return Response.json(book)
    return Response.json(
      {
        id: "k",
        resource_id: "k",
        approval_id: "new",
        review_status: "pending",
        has_effective_content: book.has_effective_content,
      },
      { status: 202 },
    )
  })
  for (const live of [false, true]) {
    book = {
      id: "k",
      approval_id: "prev",
      review_status: "rejected",
      draft: { name: "旧申请", description: "" },
      has_effective_content: live,
      revision: live ? 5 : undefined,
      tags: [{ id: "published" }],
    }
    assert.equal(await client.save("新名称", "简介", book), null)
    assert.deepEqual(calls.splice(0), [
      ["/api/v1/kb/k", "GET", undefined, undefined],
      [
        "/api/v1/kb/k",
        "PUT",
        live ? '"5"' : undefined,
        { name: "新名称", description: "简介" },
      ],
    ])
    await assert.rejects(
      client.save("新名称", "简介", { ...book, approval_id: "earlier" }),
      /申请已变化/,
    )
    assert.deepEqual(calls.splice(0), [
      ["/api/v1/kb/k", "GET", undefined, undefined],
    ])
  }
})
test("名称按去除首尾空白后的 UTF-8 字节数校验，超限不提交", async (t) => {
  const name = "知".repeat(66) + "ab"
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ id: "k", revision: 1, name }, { status: 201 }),
  )
  await assert.rejects(client.save(name + "c", ""), /200 字节/)
  assert.equal(await client.save("  " + name + "  ", ""), "k")
  assert.equal(fetch.mock.callCount(), 1)
})
test("空审批、错库、错误版本和非删除回执不得显示成功", async (t) => {
  const book = { id: "k", revision: 2, name: "名称" }
  const replies = [
    Response.json({}, { status: 202 }),
    Response.json(
      {
        id: "k",
        resource_id: "k",
        approval_id: "a",
        review_status: "pending",
        has_effective_content: false,
      },
      { status: 202 },
    ),
    Response.json({ ...book, id: "other", revision: 3 }),
    Response.json(book),
    Response.json({ ...book, revision: 3, name: "其他" }),
    Response.json({ ...book, revision: 3 }),
    Response.json({}),
    new Response(null, { status: 204 }),
  ]
  t.mock.method(globalThis, "fetch", async () => replies.shift())
  for (let i = 0; i < 5; i++)
    await assert.rejects(client.save("名称", "", book), Unconfirmed)
  assert.equal(await client.save("名称", "", book), "k")
  await assert.rejects(client.remove(book), Unconfirmed)
  await client.remove(book)
})
test("本地草稿支持三种文本后缀，保留空白和完整正文，读取不产生网络请求", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("不应上传文件"))
  assert.equal(draftFileAccept, ".txt,.md,.markdown")
  const content = " 标题\r\n正文 "
  for (const name of ["资料.TXT", "记录.md", "计划.Markdown"]) {
    assert.deepEqual(await readDraftFile(new File(["\uFEFF" + content], name)), { title: name, content })
  }
  const full = "a".repeat(1024 * 1024)
  assert.equal((await readDraftFile(new File([full], "长文.md"))).content, full)
  assert.equal(fetch.mock.callCount(), 0)
})
test("本地草稿拒绝超限、错误格式、无效编码、空字符和空白文件", async () => {
  await assert.rejects(readDraftFile(new File(["正文"], "资料.md.pdf")), /Markdown/)
  await assert.rejects(readDraftFile(new File([new Uint8Array(1024 * 1024 + 1)], "长文.txt")), /1 MiB/)
  await assert.rejects(readDraftFile(new File([new Uint8Array([0xff])], "乱码.txt")), /UTF-8/)
  await assert.rejects(readDraftFile(new File(["a\0b"], "二进制.md")), /空字符/)
  await assert.rejects(readDraftFile(new File([" \n"], "空白.md")), /没有可填入/)
  await assert.rejects(readDraftFile({ name: "错误.txt", size: 1, arrayBuffer: async () => { throw new Error() } }), /无法读取/)
})
test("Markdown 行内格式保留选区外的空白和缩进，重复应用可取消，空选区放置光标", () => {
  const apply = (text, start, end, mark) => {
    const edit = markdownInlineEdit(text, start, end, mark)
    return [text.slice(0, edit.from) + edit.insert + text.slice(edit.to), edit.start, edit.end]
  }
  for (const mark of ["**", "*", "~~"]) {
    const text = "前言\n  资料𠮷  \n后记"
    const result = apply(text, 3, 11, mark)
    assert.equal(result[0], "前言\n  " + mark + "资料𠮷" + mark + "  \n后记")
    assert.equal(result[0].slice(result[1], result[2]), "资料𠮷")
    assert.deepEqual(apply(...result, mark), [text, 5, 9])
    const empty = apply("甲乙", 1, 1, mark)
    assert.deepEqual(empty, ["甲" + mark + mark + "乙", 1 + mark.length, 1 + mark.length])
    assert.deepEqual(apply(...empty, mark), ["甲乙", 1, 1])
  }
  const combined = apply("**正文**", 2, 4, "*")
  assert.deepEqual(combined, ["***正文***", 3, 5])
  assert.deepEqual(apply(...combined, "*"), ["**正文**", 2, 4])
  assert.deepEqual(apply(...combined, "**"), ["*正文*", 1, 3])
})
test("标题菜单切换当前行的六级标题与普通段落，保留光标和非标题井号", () => {
  const apply = (text, start, end, level) => {
    const edit = markdownLineEdit(text, start, end, level)
    return [text.slice(0, edit.from) + edit.insert + text.slice(edit.to), edit.start, edit.end]
  }
  const original = ["前言\n小节\n正文", 4, 4]
  let result = original
  for (let level = 1; level <= 6; level++) {
    result = apply(...result, level)
    assert.deepEqual(result, ["前言\n" + "#".repeat(level) + " 小节\n正文", 5 + level, 5 + level])
  }
  assert.deepEqual(apply(...result, 0), original)
  assert.deepEqual(apply("\n后记", 0, 0, 2), ["## \n后记", 3, 3])
  assert.deepEqual(apply("#标签", 1, 1, 1), ["# #标签", 3, 3])
})
test("多行标题保留空行和缩进代码，不误改选区末尾的下一行", () => {
  const selected = "  # 甲\n\n乙\n    代码\n"
  const text = selected + "丙"
  const edit = markdownLineEdit(text, 0, selected.length, 3)
  const next = edit.insert + text.slice(edit.to)
  assert.equal(next, "  ### 甲\n\n### 乙\n    代码\n丙")
  assert.equal(next.slice(edit.end), "丙")
  assert.equal(markdownLineEdit(next, edit.start, edit.end, 0).insert, "  甲\n\n乙\n    代码")
})
test("多行列表可切换和取消，空行和缩进代码不参与编号，行首边界不影响下一段", () => {
  const selected = "甲\n\n乙\n    原文\n丙\n"
  const text = selected + "后记"
  const apply = (text, start, end, format) => {
    const edit = markdownLineEdit(text, start, end, format)
    return [text.slice(0, edit.from) + edit.insert + text.slice(edit.to), edit.start, edit.end]
  }
  const ordered = apply(text, 0, selected.length, "ordered")
  assert.deepEqual(ordered, ["1. 甲\n\n2. 乙\n    原文\n3. 丙\n后记", 3, selected.length + 9])
  const bullets = apply(...ordered, "bullet")
  assert.deepEqual(bullets, ["- 甲\n\n- 乙\n    原文\n- 丙\n后记", 2, selected.length + 6])
  assert.deepEqual(apply(...bullets, "bullet"), [text, 0, selected.length])
  assert.deepEqual(apply(...ordered, "ordered"), [text, 0, selected.length])
})
test("列表兼容不同标记，保留版本号和负数，空行插入后光标位于标记后", () => {
  const text = "* 甲\n+ 乙\n3) 丙\n2.0 版本\n-1"
  assert.equal(markdownLineEdit(text, 0, text.length, "ordered").insert,
    "1. 甲\n2. 乙\n3. 丙\n4. 2.0 版本\n5. -1")
  assert.equal(markdownLineEdit("* 甲\n+ 乙", 0, 7, "bullet").insert, "甲\n乙")
  assert.deepEqual(markdownLineEdit("前言\n\n正文", 3, 3, "ordered"),
    { from: 3, to: 3, insert: "1. ", start: 6, end: 6 })
})
test("任务列表保留混选中的完成状态，跳过空行与缩进代码，不重复插入标记", () => {
  const text = "- [x] 已办\n待办\n\n2. [X] 复核\n    原样\n[ ] 下轮"
  const tasks = markdownLineEdit(text, 0, text.length, "task")
  assert.equal(tasks.insert, "- [x] 已办\n- [ ] 待办\n\n- [X] 复核\n    原样\n- [ ] 下轮")
  assert.equal(tasks.start, 6)
  assert.equal(tasks.end, tasks.insert.length)
  const plain = markdownLineEdit(tasks.insert, tasks.start, tasks.end, "task")
  assert.equal(plain.insert, "已办\n待办\n\n复核\n    原样\n下轮")
  assert.equal(plain.start, 0)
  assert.equal(plain.end, plain.insert.length)
  assert.deepEqual(markdownLineEdit("", 0, 0, "task"), { from: 0, to: 0, insert: "- [ ] ", start: 6, end: 6 })
})
test("任务列表兼容列表符后的多个空格，不把链接文字当成勾选状态", () => {
  const done = "-  [x] 归档\n2)    [X] 校对"
  assert.equal(markdownLineEdit(done, 0, done.length, "task").insert, "归档\n校对")
  const mixed = done + "\n[x](资料.md)\n待办"
  const edit = markdownLineEdit(mixed, 0, mixed.length, "task")
  assert.equal(edit.insert, "- [x] 归档\n- [X] 校对\n- [ ] [x](资料.md)\n- [ ] 待办")
  assert.equal(edit.end, edit.insert.length)
})
test("Markdown 超过 128 Ki 个 UTF-16 单位先读原文，HTML 和 SVG 仍先选择查看方式", () => {
  const exact = "中🔖".repeat(43690) + "🔖"
  assert.equal(exact.length, 128 * 1024)
  for (const kind of ["markdown", "markup"]) {
    assert.equal(initialDocumentView("短正文", kind), "preview")
    assert.equal(initialDocumentView(exact, kind), "preview")
  }
  assert.equal(initialDocumentView(exact + "文", "markdown"), "source")
  assert.equal(initialDocumentView(exact + "文", "markup"), "pending")
  assert.equal(initialDocumentView(exact.repeat(2), "markdown"), "source")
})
test("长正文按换行或空白分段，短正文保持整段，重新拼接不改变原文", () => {
  const short = "中".repeat(16384)
  assert.deepEqual(documentTextChunks(short), [short])
  const line = "标题".repeat(1500) + "\r\n"
  const text = line + "正文 ".repeat(5000) + "\t \n\n"
  const parts = documentTextChunks(text)
  assert.equal(parts[0], line)
  assert.ok(parts[1].endsWith(" "))
  assert.equal(parts.join(""), text)
})
test("长单行在边界处不拆开 CRLF 或扩展汉字，保留文末换行", () => {
  for (const boundary of ["\r\n", "𠮷"]) {
    const unit = "文".repeat(4095) + boundary
    const text = unit.repeat(5) + "\n"
    const chunks = documentTextChunks(text)
    assert.equal(chunks[0], unit)
    assert.equal(chunks.join(""), text)
    assert.ok(chunks.every(part => part.length > 0 && part.length <= 4097))
    assert.ok(chunks.every(part => part.isWellFormed() && !part.endsWith("\r")))
  }
})
test("正文按 UTF-8 原样计量，恰好 16 MiB 可用，超限时新建和编辑均不发送请求", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 500 }))
  const limit = 16 * 1024 * 1024
  const exact = "中".repeat((limit - 1) / 3) + " "
  assert.deepEqual(documentUsage(exact), { bytes: limit, error: undefined })
  assert.equal(documentUsage(" 文🔖 ").bytes, 9)
  const over = exact + " "
  assert.equal(documentUsage(over).bytes, limit + 1)
  for (const node of [undefined, { id: "d", revision: 1, content_editable: true }]) {
    await assert.rejects(client.saveDocument("k", null, false, "资料", over, node), /正文超过 16 MiB/)
  }
  assert.equal(fetch.mock.callCount(), 0)
})
test("文档和文件夹的新建、改名与正文编辑都拒绝空白或超过 200 个字符的标题，不发请求", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 500 }))
  const doc = { ...directory[0], title: "旧名", content_editable: true }
  const folder = { ...directory[1], title: "旧名", content_editable: false, node_type: "folder" }
  for (const [title, error] of [["  ", /请填写/], ["甲".repeat(201), /200 个字符/], ["𠮷".repeat(200) + "乙", /200 个字符/]]) {
    await assert.rejects(client.saveDocument("k", null, false, title, "新正文"), error)
    await assert.rejects(client.saveDocument("k", null, true, title, ""), error)
    await assert.rejects(client.saveDocument("k", null, false, title, "正文", doc), error)
    await assert.rejects(client.saveDocument("k", null, false, title, undefined, doc), error)
    await assert.rejects(client.saveDocument("k", null, true, title, undefined, folder), error)
  }
  assert.equal(fetch.mock.callCount(), 0)
})
test("标题按去除首尾空白后的字符计数，旧长标题可原样保存正文但不能改成另一个超长标题", async (t) => {
  const exact = "𠮷".repeat(200)
  const doc = { ...directory[0], title: exact + "甲", content: "原文", content_editable: true }
  const writes = []
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const body = JSON.parse(init.body)
    writes.push(body)
    return Response.json({ ...doc, ...body, revision: 2 }, { status: 202 })
  })
  await assert.rejects(client.saveDocument("k", null, false, exact + "乙", "新正文", doc), /200 个字符/)
  await client.saveDocument("k", null, false, doc.title, "新正文", doc)
  await client.saveDocument("k", null, false, " " + exact + " ", undefined, doc)
  assert.deepEqual(writes, [{ title: doc.title, content: "新正文" }, { title: exact }])
})
test("阅读管理遇到学习升版先重读全文，核对通过后仅对当前文档使用新版操作", async (t) => {
  const opened = { ...directory[0], title: "指南", parent_id: "f", content_editable: true, content: "原文", status: "learning" }
  const current = { ...opened, status: "learned", revision: 4, chunk_count: 10 }
  const requests = []
  t.mock.method(globalThis, "fetch", async (path, init) => {
    requests.push([path, init.method ?? "GET", init.body && JSON.parse(init.body)])
    if (!init.method) {
      assert.equal(init.signal, signal)
      assert.equal(init.credentials, "omit")
      assert.equal(init.redirect, "error")
      assert.equal(init.headers.Authorization, "Bearer test")
      return Response.json(current)
    }
    return Response.json({ succeeded: [opened.id], failed: [] })
  })
  const checked = await client.readerTarget(opened, 4, signal)
  assert.deepEqual(checked, current)
  assert.equal(opened.revision, 1)
  assert.equal(requests.length, 1)
  await client.batch("k", "move", [checked], "destination")
  assert.deepEqual(requests, [
    ["/api/v1/kb/k/documents/1", "GET", undefined],
    ["/api/v1/kb/k/documents/move", "POST", { ids: ["1"], parent_id: "destination", expected_revisions: { 1: 4 } }],
  ])
})
test("阅读中有他人修改、权限变化、原件变化或版本落后时，不能沿用新版本移动或删除", async (t) => {
  const opened = { ...directory[0], title: "说明", content: "原文", content_editable: true, file_name: "原始.txt", has_original: true }
  let latest
  const writes = []
  t.mock.method(globalThis, "fetch", async (_, init) => {
    if (init.method) writes.push(init.method)
    return Response.json(latest)
  })
  for (const change of [
    { id: "other" }, { kb_id: "other" }, { node_type: "folder" }, { revision: 2 },
    { title: "同事修改" }, { parent_id: "new" }, { content: "原文 " },
    { content_editable: false }, { file_name: "另一份.txt" }, { has_original: false },
  ]) {
    latest = { ...opened, revision: 3, ...change }
    await assert.rejects(client.readerTarget(opened, 3, signal), /已变化|不匹配/)
  }
  assert.deepEqual(writes, [])
})
test("目录直接重命名文档和文件夹，使用摘要版本且只提交标题", async (t) => {
  const calls = []
  const doc = { ...directory[0], title: "旧标题", content_editable: true, file_name: "原件.txt", parent_id: "p" }
  const folder = { ...directory[1], title: "旧文件夹", content_editable: false, node_type: "folder" }
  const replies = [
    { ...doc, revision: 2, title: "新标题", content: "已有正文" },
    { ...folder, revision: 2, title: "新文件夹" },
  ]
  t.mock.method(globalThis, "fetch", async (path, init) => {
    calls.push([path, init.method, init.headers["If-Match"], JSON.parse(init.body)])
    return Response.json(replies.shift(), { status: 202 })
  })
  const saved = await client.saveDocument("k", "p", false, " 新标题 ", undefined, doc)
  assert.equal(saved.file_name, "原件.txt")
  assert.equal(saved.content, "已有正文")
  await client.saveDocument("k", null, true, "新文件夹", undefined, folder)
  assert.deepEqual(calls, [
    ["/api/v1/kb/k/documents/1", "PUT", '"1"', { title: "新标题" }],
    ["/api/v1/kb/k/documents/2", "PUT", '"1"', { title: "新文件夹" }],
  ])
})
test("重命名冲突后不自动提交；用户核对新版后仍只改标题，错误回执不当作成功", async (t) => {
  const doc = { ...directory[0], title: "原名", content_editable: true }
  const latest = { ...doc, revision: 2, title: "他人修改", content: "他人新正文" }
  const writes = []
  t.mock.method(globalThis, "fetch", async (_, init) => {
    if (!init.method) return Response.json(latest)
    writes.push([init.headers["If-Match"], JSON.parse(init.body)])
    if (writes.length === 1) return new Response(null, { status: 412 })
    return Response.json({ ...latest, revision: 3 }, { status: 202 })
  })
  const rename = (node) => client.saveDocument("k", null, false, "我的名称", undefined, node)
  await assert.rejects(rename({ ...doc, kb_id: "other" }), /无法确认/)
  await assert.rejects(rename(doc), RevisionConflict)
  assert.equal(writes.length, 1)
  const current = await client.document("k", doc.id, signal)
  assert.equal(writes.length, 1)
  await assert.rejects(rename(current), Unconfirmed)
  assert.deepEqual(writes, [['"1"', { title: "我的名称" }], ['"2"', { title: "我的名称" }]])
})
test("派生文件只重命名，写入带版本，遇到冲突不覆盖", async (t) => {
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(path, "/api/v1/kb/k/documents/d")
    assert.equal(init.method, "PUT")
    assert.equal(init.headers["If-Match"], '"3"')
    assert.deepEqual(JSON.parse(init.body), { title: "资料" })
    return new Response(null, { status: 412 })
  })
  await assert.rejects(
    client.saveDocument("k", null, false, "资料", "不可修改", {
      id: "d",
      revision: 3,
      content_editable: false,
    }),
    /最新版本/,
  )
})
test("核对改名时只忽略标题首尾空白，同名不报冲突，真正不同的改名保留草稿供手动核对", () => {
  assert.deepEqual(documentTitleChange("　手册 ", "手册", "新版"), {
    changed: false, conflict: false, merged: "新版",
  })
  assert.deepEqual(documentTitleChange(" 新版 ", "手册", "新版"), {
    changed: true, conflict: false, merged: "新版",
  })
  assert.deepEqual(documentTitleChange("新 手册", "新手册", "新手册"), {
    changed: true, conflict: false, merged: "新 手册",
  })
  assert.deepEqual(documentTitleChange(" 我的改名 ", "手册", "他人改名"), {
    changed: true, conflict: true, merged: " 我的改名 ",
  })
})
test("冲突只发一次写请求，核对后沿用新版标题并原样保留正文空白", async (t) => {
  const base = {
    id: "d",
    kb_id: "k",
    node_type: "document",
    revision: 3,
    title: "原名",
    content: "原文",
    content_editable: true,
  }
  const latest = { ...base, revision: 4, title: "新名" }
  const calls = []
  t.mock.method(globalThis, "fetch", async (path, init) => {
    calls.push([path, init.method ?? "GET", init.headers["If-Match"]])
    if (init.method === "PUT") {
      if (calls.length === 1) return new Response(null, { status: 412 })
      return Response.json(
        { ...latest, ...JSON.parse(init.body), revision: 5 },
        { status: 202 },
      )
    }
    return Response.json(latest)
  })
  const title = " 原名 "
  const content = "  草稿  "
  await assert.rejects(
    client.saveDocument("k", null, false, title, content, base),
    RevisionConflict,
  )
  assert.equal(calls.length, 1)
  const current = await client.document("k", "d", signal)
  assert.deepEqual(current, latest)
  const { merged } = documentTitleChange(title, base.title, current.title)
  assert.equal(calls.length, 2)
  const saved = await client.saveDocument(
    "k",
    null,
    false,
    merged,
    content,
    current,
  )
  assert.equal(saved.title, "新名")
  assert.equal(saved.content, content)
  assert.equal(saved.revision, 5)
  assert.deepEqual(calls, [
    ["/api/v1/kb/k/documents/d", "PUT", '"3"'],
    ["/api/v1/kb/k/documents/d", "GET", undefined],
    ["/api/v1/kb/k/documents/d", "PUT", '"4"'],
  ])
})
test("文档缺失版本不写入，读取错库或保存回执内容不符不得当作成功", async (t) => {
  const doc = {
    id: "d",
    kb_id: "k",
    node_type: "document",
    revision: 2,
    title: "标题",
    content: "正文",
    content_editable: true,
  }
  let payload = { ...doc, kb_id: "other" }
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json(payload, { status: 202 }),
  )
  await assert.rejects(
    client.saveDocument("k", null, false, "标题", "正文", {
      ...doc,
      revision: undefined,
    }),
    /最新版本/,
  )
  assert.equal(fetch.mock.callCount(), 0)
  await assert.rejects(client.document("k", "d", signal), /不匹配/)
  for (const changes of [
    { kb_id: "other" },
    { id: "x" },
    { revision: 1 },
    { revision: undefined },
    { node_type: "folder" },
    { title: "其他" },
    { content: "不符" },
  ]) {
    payload = { ...doc, ...changes }
    await assert.rejects(
      client.saveDocument("k", null, false, "标题", "正文", {
        ...doc,
        revision: 1,
      }),
      Unconfirmed,
    )
  }
  payload = doc
  assert.equal(
    (await client.saveDocument("k", null, false, "标题", "正文")).id,
    "d",
  )
  assert.equal(fetch.mock.callCount(), 9)
})
test("新建文档、文件夹和导入使用同一目标，根目录不沿用之前的父目录", async (t) => {
  const submitted = []
  t.mock.method(globalThis, "fetch", async (path, init) => {
    if (init.body instanceof FormData) {
      submitted.push([path, init.method, init.body.get("parent_id")])
      return Response.json({ status: "completed", document_id: "imported" })
    }
    const data = JSON.parse(init.body)
    submitted.push([path, init.method, data.parent_id])
    return Response.json({ ...data, id: "saved", kb_id: "k", revision: 1, content_editable: data.node_type === "document" })
  })
  for (const parent of ["nested", null]) {
    await client.saveDocument("k", parent, false, "新文档", "正文")
    await client.saveDocument("k", parent, true, "新目录", "")
    const job = newImport(new File(["文件正文"], "资料.txt"))
    await client.importFile("k", parent, job, signal, () => {})
    assert.deepEqual(submitted.splice(0), [
      ["/api/v1/kb/k/documents", "POST", parent],
      ["/api/v1/kb/k/documents", "POST", parent],
      ["/api/v1/kb/k/imports/upload", "POST", parent],
    ])
  }
})
test("新建回执与指定目录不符时保留待核对状态，不能确认成功或自动重发", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (_, init) => {
    const body = JSON.parse(init.body)
    return Response.json({ ...body, id: "saved", kb_id: "k", revision: 1,
      content_editable: body.node_type === "document", parent_id: body.parent_id ? null : "other" })
  })
  await assert.rejects(client.saveDocument("k", "nested", false, "说明", "正文"), Unconfirmed)
  await assert.rejects(client.saveDocument("k", null, true, "归档", ""), Unconfirmed)
  assert.equal(fetch.mock.callCount(), 2)
})
test("批量操作向用户报告部分失败", async (t) => {
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.deepEqual(JSON.parse(init.body).expected_revisions, { d: 1, e: 3 })
    return Response.json({
      succeeded: ["e"],
      failed: [{ id: "d", reason: "已被更新" }],
    })
  })
  const result = await client.batch(
    "k",
    "move",
    [
      { id: "d", title: "手册", revision: 1 },
      { id: "e", revision: 3 },
    ],
    "p",
  )
  assert.equal(result.summary, "手册：已被更新")
  assert.deepEqual(result.remaining, [{ id: "d", title: "手册", revision: 1 }])
  assert.deepEqual(result.reasons, new Map([["d", "已被更新"]]))
})
test("跨目录同名项按 ID 对应乱序失败原因，显式重试只保留未成功的项目与原版本", async (t) => {
  const nodes = ["a", "b", "c"].map((id, i) => ({ id, parent_id: "p" + i, title: "手册", revision: i + 1 }))
  const requests = []
  const replies = [
    { succeeded: ["b"], failed: [{ id: "c", reason: "无权限" }, { id: "a", reason: "已更新" }] },
    { succeeded: ["a"], failed: [{ id: "c", reason: "目标不可用" }] },
  ]
  t.mock.method(globalThis, "fetch", async (_, init) => {
    requests.push(JSON.parse(init.body))
    return Response.json(replies.shift())
  })
  const first = await client.batch("k", "move", nodes, "dest")
  assert.deepEqual(first.remaining, [nodes[0], nodes[2]])
  assert.deepEqual(first.reasons, new Map([["a", "已更新"], ["c", "无权限"]]))
  assert.equal(requests.length, 1)
  const retry = await client.batch("k", "move", first.remaining, "dest")
  assert.deepEqual(requests[1], { ids: ["a", "c"], parent_id: "dest", expected_revisions: { a: 1, c: 3 } })
  assert.equal(requests.length, 2)
  assert.deepEqual(retry.remaining, [nodes[2]])
  assert.deepEqual(retry.reasons, new Map([["c", "目标不可用"]]))
})
test("明确失败但原因缺失、空白或格式异常时给出可读提示", async (t) => {
  const nodes = ["a", "b", "c"].map(id => ({ id, title: "同名文档", revision: 1 }))
  t.mock.method(globalThis, "fetch", async () => Response.json({
    succeeded: [], failed: [{ id: "a" }, { id: "b", reason: "  " }, { id: "c", reason: {} }],
  }))
  const result = await client.batch("k", "delete", nodes, null)
  assert.deepEqual(result.remaining, nodes)
  for (const node of nodes) assert.equal(result.reasons.get(node.id), "未提供失败原因")
})
test("单篇重新学习只发送当前文档标识，区分已提交、明确失败和未知回执", async (t) => {
  const doc = { id: "d", title: "手册", content: "正文", status: "failed" }
  const replies = [
    { succeeded: ["d"], failed: [] },
    { succeeded: [], failed: [{ id: "d", reason: "无法学习" }] },
    { succeeded: ["other"], failed: [] },
  ]
  const fetch = t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(path, "/api/v1/kb/documents/restudy")
    assert.equal(init.method, "POST")
    assert.deepEqual(JSON.parse(init.body), { kb_id: "k", ids: ["d"] })
    return Response.json(replies.shift())
  })
  const submit = () => client.batch("k", "restudy", [doc], null)
  assert.deepEqual((await submit()).remaining, [])
  assert.deepEqual(await submit(), {
    remaining: [doc], summary: "手册：无法学习", reasons: new Map([["d", "无法学习"]]),
  })
  await assert.rejects(submit, Unconfirmed)
  assert.equal(fetch.mock.callCount(), 3)
})
test("批量回执缺失或冲突时不允许直接重提", async (t) => {
  const replies = [
    { succeeded: [], failed: [{ id: "d", reason: "失败" }] },
    { succeeded: ["d"], failed: [{ id: "d", reason: "失败" }] },
    { succeeded: ["d", "e"], failed: [{ id: "e", reason: "失败" }] },
  ]
  t.mock.method(globalThis, "fetch", async () => Response.json(replies.shift()))
  for (let i = 0; i < 3; i++) {
    await assert.rejects(
      client.batch("k", "restudy", [{ id: "d" }, { id: "e" }], null),
      Unconfirmed,
    )
  }
})
test("导入格式标识对应原件的最后一个后缀，不随知识库改名或文件大小变化", () => {
  for (const ext of knowledgeImportAccept.split(",")) {
    const job = newImport(new File(["内容"], "报告.第二版" + ext.toUpperCase()))
    job.title = "新标题.txt"
    assert.equal(importFileFormat(job.file), ext === ".markdown" ? "md" : ext.slice(1))
    assert.equal(fileIssue(job.file), "")
  }
  assert.equal(importFileFormat(new File([], "空文件.PDF")), "pdf")
  for (const name of ["资料", "报告.pdf.zip", "文档.", "notpdf"]) {
    const file = new File(["内容"], name)
    assert.equal(importFileFormat(file), "")
    assert.match(fileIssue(file), /格式不支持/)
  }
})
test("文本别名使用相同大小限制，取消后不再上传", async (t) => {
  const content = new Blob([new Uint8Array(documentByteLimit).fill(97)])
  for (const name of ["手册.MARKDOWN", "说明.htm"]) {
    assert.equal(fileIssue({ name, size: 16777216 }), "")
    assert.match(await fileIssue(new File([content, "a"], name)), /16 MiB/)
  }
  const controller = new AbortController()
  controller.abort()
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({}),
  )
  await assert.rejects(
    client.importFile(
      "k",
      null,
      newImport(new File(["正文"], "文档.md")),
      controller.signal,
      () => {},
    ),
    { name: "AbortError" },
  )
  assert.equal(fetch.mock.callCount(), 0)
})
test("文本导入只扣除一个开头的 UTF-8 BOM，临界文件只检查前三字节，上传保留原件", async (t) => {
  const content = new Blob([new Uint8Array(documentByteLimit).fill(97)])
  const bom = Uint8Array.of(0xef, 0xbb, 0xbf)
  for (const ext of ["txt", "md", "MARKDOWN", "html", "HTM", "svg", "csv"]) {
    for (const extra of [1, 2, 3]) {
      const body = content.slice(0, documentByteLimit + extra - 3)
      assert.equal(await fileIssue(new File([bom, body], "资料." + ext)), "")
      assert.match(await fileIssue(new File([body, bom], "资料." + ext)), /16 MiB/)
    }
  }
  const original = new File([bom, content], "资料.md")
  const slice = t.mock.method(original, "slice")
  const job = newImport(original)
  const fetch = t.mock.method(globalThis, "fetch", async (path, { body }) => {
    assert.equal(path, "/api/v1/kb/k/imports/upload")
    assert.equal(body.get("file"), original)
    assert.equal(body.get("file").size, documentByteLimit + 3)
    assert.equal(body.get("upload_key"), job.key)
    return Response.json({ status: "completed", document_id: "ok" })
  })
  assert.equal(await client.importFile("k", null, job, signal, () => {}), "ok")
  assert.deepEqual(slice.mock.calls.map(c => c.arguments), [[0, 3]])
  for (const file of [new File([bom, content, "a"], "大.txt"), new File([content, "a"], "大.csv"),
    new File([Uint8Array.of(0xef, 0xbb, 0xbe), content], "伪文件头.md")]) {
    const rejected = newImport(file)
    await assert.rejects(client.importFile("k", null, rejected, signal, () => {}), /16 MiB/)
    assert.equal(rejected.submittedTitle, undefined)
  }
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(fileIssue({ name: "文档.pdf", size: 100 * 1024 * 1024 }), "")
  assert.match(fileIssue({ name: "文档.pdf", size: 100 * 1024 * 1024 + 1 }), /100 MiB/)
})
test("读取文件头时取消不提交，读取失败不锁定名称，已有导入回执无需重新读本地文件", async (t) => {
  const file = new File([Uint8Array.of(0xef, 0xbb, 0xbf), new Uint8Array(documentByteLimit).fill(97)], "临界.txt")
  const job = newImport(file)
  const fetch = t.mock.method(globalThis, "fetch", async (path, { body }) => {
    if (path.endsWith("/upload")) return Response.json({ status: "pending", import_context: "original" })
    assert.equal(path, "/api/v1/kb/k/imports/result")
    assert.deepEqual(JSON.parse(body), { import_context: "original" })
    return Response.json({ exists: true, document_id: "ok" })
  })
  const run = (s = signal) => client.importFile("k", null, job, s, () => {})
  const controller = new AbortController()
  const reading = run(controller.signal)
  controller.abort()
  await assert.rejects(reading, { name: "AbortError" })
  const fail = () => { throw new Error("原件不可读") }
  const slice = t.mock.method(file, "slice", fail)
  await assert.rejects(run(), /无法读取文件头/)
  assert.equal(job.submittedTitle, undefined)
  assert.equal(fetch.mock.callCount(), 0)
  slice.mock.restore()
  await assert.rejects(run(), Unconfirmed)
  const unused = t.mock.method(file, "slice", fail)
  assert.equal(await run(), "ok")
  assert.equal(unused.mock.callCount(), 0)
  assert.equal(fetch.mock.callCount(), 2)
})
test("导入前逐项改名，保留原件名，重试沿用首次提交名称与上传标识", async (t) => {
  const first = newImport(new File(["正文"], "旧名.md"))
  const second = newImport(new File(["资料"], "原件.txt"))
  const sent = []
  t.mock.method(globalThis, "fetch", async (_, { body }) => {
    sent.push([body.get("file").name, body.get("title"), body.get("upload_key")])
    if (sent.length === 1) throw new TypeError("连接中断")
    return Response.json({ status: "completed", document_id: "d" })
  })
  const submit = (job) => client.importFile("k", null, job, signal, () => {})
  first.title = "  操作手册  "
  await assert.rejects(submit(first), Unconfirmed)
  first.title = "重试时不能替换"
  await submit(first)
  await submit(second)
  assert.deepEqual(sent, [
    ["旧名.md", "操作手册", first.key], ["旧名.md", "操作手册", first.key],
    ["原件.txt", null, second.key],
  ])
})
test("导入标题按字符计数，空白和超限不提交也不锁定名称", async (t) => {
  const job = newImport(new File(["内容"], "资料.txt"))
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ status: "completed", document_id: "d" }))
  const run = () => client.importFile("k", null, job, signal, () => {})
  job.title = "   "
  await assert.rejects(run(), /请填写/)
  job.title = "知".repeat(200) + "识"
  await assert.rejects(run(), /200 个字符/)
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(job.submittedTitle, undefined)
  job.title = "𠮷".repeat(200)
  assert.equal(await run(), "d")
  assert.equal(job.submittedTitle, job.title)
})
test("上传类型与文本大小边界，重试保留原始上传标识", async (t) => {
  assert.ok(fileIssue({ name: "报价.xls", size: 20 }))
  assert.match(await fileIssue(new File([new Uint8Array(16777217).fill(97)], "表.csv")), /16 MiB/)
  assert.equal(fileIssue({ name: "表.csv", size: 16777216 }), "")
  const job = newImport(new File(["hello"], "file.md"))
  assert.match(job.key, /^[0-9a-f]{32}$/)
  const keys = []
  t.mock.method(globalThis, "fetch", async (path, init) => {
    keys.push(init.body.get("upload_key"))
    assert.equal(init.body.get("parent_id"), "p")
    if (keys.length === 1) throw new Error()
    return Response.json({ status: "completed", document_id: "d" })
  })
  const run = () => client.importFile("k", "p", job, signal, () => {})
  await assert.rejects(run(), Unconfirmed)
  assert.equal(await run(), "d")
  assert.deepEqual(keys, [job.key, job.key])
})
test("导入定位只采用确认的文档标识，异常回执不能标记成功或自动再次上传", async (t) => {
  let reply
  const paths = []
  t.mock.method(globalThis, "fetch", async (path) => {
    paths.push(path.split("/").at(-1))
    return Response.json(reply)
  })
  const run = (receipt) => client.importFile("k", null, {
    ...newImport(new File(["正文"], "同名.md")), receipt,
  }, signal, () => {})
  for (const document_id of [undefined, "", "  ", 42, {}]) {
    reply = { status: "completed", document_id }
    await assert.rejects(run(), Unconfirmed)
    reply = { exists: true, document_id }
    await assert.rejects(run("receipt"), Unconfirmed)
    assert.deepEqual(paths.splice(0), ["upload", "result"])
  }
  reply = { exists: false, document_id: "conflict" }
  await assert.rejects(run("receipt"), Unconfirmed)
  assert.deepEqual(paths, ["result"])
})
test("转换明确要求重启后先核对，只有明确未入库时才换新标识并保留目录和名称", async (t) => {
  const job = newImport(new File(["示例"], "方案.pdf"))
  const originalKey = job.key
  job.title = "项目方案"
  const requests = []
  t.mock.method(globalThis, "fetch", async (path, init) => {
    requests.push([path, init.body])
    if (requests.length === 1)
      return Response.json({
        status: "failed",
        restart_required: true,
        import_context: "expired",
        error: "请重新开始",
      })
    if (requests.length === 2) return Response.json({ exists: false })
    return Response.json({ status: "completed", document_id: "d" })
  })
  const run = () => client.importFile("k", "p", job, signal, () => {})
  await assert.rejects(run(), /请重新开始/)
  assert.equal(requests.length, 1)
  assert.equal(job.key, originalKey)
  assert.equal(await run(), "d")
  assert.deepEqual(
    requests.map(([p]) => p.split("/").pop()),
    ["upload", "result", "upload"],
  )
  assert.deepEqual(JSON.parse(requests[1][1]), { import_context: "expired" })
  assert.equal(requests[0][1].get("upload_key"), originalKey)
  assert.notEqual(job.key, originalKey)
  assert.match(job.key, /^[0-9a-f]{32}$/)
  assert.equal(requests[2][1].get("upload_key"), job.key)
  for (const index of [0, 2]) {
    assert.equal(requests[index][1].get("title"), "项目方案")
    assert.equal(requests[index][1].get("parent_id"), "p")
  }
})
test("导入核对时授权失效或查询被拒绝仍待核对，恢复后只查结果，不再提交文件", async (t) => {
  const job = { ...newImport(new File(["pdf"], "说明.pdf")), receipt: "original", task: "conversion" }
  const calls = []
  const replies = [
    new Response(null, { status: 401 }),
    Response.json({ exists: false }),
    new Response(null, { status: 403 }),
    Response.json({ exists: true, document_id: "saved" }),
  ]
  t.mock.method(globalThis, "fetch", async (path, init) => {
    calls.push([path.split("/").at(-1), JSON.parse(init.body)])
    return replies.shift()
  })
  const run = () => client.importFile("k", null, job, signal, () => {})
  await assert.rejects(run(), e => e instanceof Unconfirmed && e.cause instanceof KnowledgeAuthorizationError)
  assert.equal(job.unverified, true)
  assert.equal(calls.length, 1)
  await assert.rejects(run(), e => e instanceof Unconfirmed && /访问权限/.test(e.cause.message))
  assert.equal(job.unverified, true)
  assert.equal(job.receipt, "original")
  assert.equal(job.task, "conversion")
  assert.equal(await run(), "saved")
  assert.equal(job.unverified, false)
  const result = ["result", { import_context: "original" }]
  assert.deepEqual(calls, [result, result, ["query", { task_context: "conversion" }], result])
})
test("首次拒绝与丢失回执后再被拒绝不同，直到明确回执前沿用同一导入记录", async (t) => {
  const job = newImport(new File(["正文"], "说明.txt"))
  const keys = []
  let token = "first"
  const api = knowledgeClient(() => token)
  t.mock.method(globalThis, "fetch", async (_, init) => {
    keys.push(init.body.get("upload_key"))
    if (keys.length === 1) return new Response(null, { status: 401 })
    if (keys.length === 2) throw new TypeError("网络断开")
    return Response.json({ status: "failed", error: "原件内容无效" })
  })
  const run = () => api.importFile("k", null, job, signal, () => {})
  await assert.rejects(run(), KnowledgeAuthorizationError)
  assert.ok(!job.unverified)
  await assert.rejects(run(), Unconfirmed)
  token = undefined
  await assert.rejects(run(), e => e instanceof Unconfirmed && e.cause instanceof KnowledgeAuthorizationError)
  assert.equal(job.unverified, true)
  assert.equal(keys.length, 2)
  token = "second"
  await assert.rejects(run(), /原件内容无效/)
  assert.equal(job.unverified, false)
  assert.deepEqual(keys, [job.key, job.key, job.key])
})
test("导入回执互相矛盾或解析凭据无效，不覆盖可核对的记录、不自动续传", async (t) => {
  const job = { ...newImport(new File(["pdf"], "手册.pdf")), receipt: "i", task: "t" }
  const paths = []
  let response
  t.mock.method(globalThis, "fetch", async path => {
    paths.push(path.split("/").at(-1))
    return Response.json(path.endsWith("result") ? { exists: false } : response)
  })
  for (response of [
    { status: "failed", document_id: "d" },
    { status: "pending", task_context: {} },
    { status: "pending", task_context: " " },
    { status: "pending", import_context: 42 },
  ]) {
    await assert.rejects(client.importFile("k", null, job, signal, () => {}), Unconfirmed)
    assert.equal(job.unverified, true)
    assert.equal(job.receipt, "i")
    assert.equal(job.task, "t")
    assert.deepEqual(paths.splice(0), ["result", "query"])
  }
})
test("解析查询中断后优先核对已入库结果，不再上传", async (t) => {
  const paths = []
  const job = newImport(new File(["pdf"], "file.pdf"))
  t.mock.method(globalThis, "fetch", async (path, init) => {
    paths.push(path.split("/").at(-1))
    if (path.endsWith("upload"))
      return Response.json({
        status: "pending",
        task_context: "t",
        import_context: "i",
        poll_after_seconds: 1,
      })
    if (path.endsWith("query")) {
      assert.deepEqual(JSON.parse(init.body), { task_context: "t" })
      throw new TypeError()
    }
    assert.deepEqual(JSON.parse(init.body), { import_context: "i" })
    return Response.json({ exists: true, document_id: "d" })
  })
  const run = () => client.importFile("k", null, job, signal, () => {})
  await assert.rejects(run(), Unconfirmed)
  assert.equal(await run(), "d")
  assert.deepEqual(paths, ["upload", "query", "result"])
})
test("知识库写入策略独立取 kb.write，不受共享策略和其他资源影响", async (t) => {
  let write = "approval"
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(path, "/api/v1/settings/member_resource_policy")
    assert.equal(init.signal, signal)
    return Response.json({ value: { skill: { write: "allow" }, kb: { write, share: "deny" } } })
  })
  for (write of ["allow", "approval", "deny"]) assert.equal(await client.writePolicy(signal), write)
  for (write of [undefined, "unexpected"]) await assert.rejects(client.writePolicy(signal), /写入策略/)
})
test("知识库共享策略只取 kb.share，缺少或不识别的规则不视为允许", async (t) => {
  let mode = "approval"
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(path, "/api/v1/settings/member_resource_policy")
    assert.equal(init.credentials, "omit")
    assert.equal(init.headers.Authorization, "Bearer test")
    assert.equal(init.signal, signal)
    return Response.json({ value: { skill: { share: "allow" }, kb: { write: "allow", share: mode } } })
  })
  for (mode of ["allow", "approval", "deny"]) assert.equal(await client.sharePolicy(signal), mode)
  for (mode of [undefined, "unexpected"]) await assert.rejects(client.sharePolicy(signal), /共享策略/)
})
test("共享策略按已生效的直接授权区分新增、升级、降级和恢复原权限", () => {
  assert.equal(expandsGrant(undefined, "read_only"), true)
  assert.equal(expandsGrant(undefined, "read_write"), true)
  assert.equal(expandsGrant("read_only", "read_write"), true)
  assert.equal(expandsGrant("read_only", "read_only"), false)
  assert.equal(expandsGrant("read_write", "read_only"), false)
  assert.equal(expandsGrant("read_write", "read_write"), false)
})
test("继承提示按清单取上级最高权限，移除直接授权不影响继承", async (t) => {
  const group = (id, parent_id, access_level) => ({
    group_id: id, group: { id, name: id, parent_id }, access_level,
  })
  t.mock.method(globalThis, "fetch", async () => Response.json({
    revision: 1,
    grants: [group(everyone, null, "read_only"), group("研发", everyone, "read_write"),
      group("客户端", "产品线", "read_only")],
  }))
  const { grants } = await client.permissions("k", signal)
  const [all, department, child] = grants
  const directory = [{ type: "group", id: "产品线", parentId: "研发" }]
  const inherited = inheritedGrantLookup(grants, directory)
  assert.equal(inherited(all), undefined)
  assert.equal(inherited(department), all)
  assert.equal(inherited(child), department)
  assert.equal(inherited({ type: "user", id: "客户端" }), all)
  assert.equal(inheritedGrantLookup([all, department], directory)(child), department)
  assert.equal(inheritedGrantLookup([all, child], directory)(child), all)
  assert.equal(inheritedGrantLookup([child], [{ type: "group", id: "产品线", parentId: child.id }])(child), undefined)
})
test("全员授权按根组标识展示，待审批升级不覆盖已经生效的权限", async (t) => {
  const payload = {
    revision: 4,
    grants: [
      {
        group_id: everyone,
        group: { id: everyone, name: "示例团队" },
        access_level: "read_only",
      },
    ],
    pending_shares: [
      {
        subject_type: "group",
        subject_id: everyone,
        requested_access_level: "read_write",
        effective_access_level: "read_only",
        status: "pending",
        name: "示例团队",
        approval_id: "a",
      },
    ],
  }
  t.mock.method(globalThis, "fetch", async () => Response.json(payload))
  const data = await client.permissions("k", signal)
  assert.equal(grantName(data.grants[0]), "全体成员")
  assert.equal(data.grants[0].level, "read_only")
  assert.equal(data.pending[0].level, "read_write")
  assert.equal(data.pending[0].approval, "a")
  delete payload.pending_shares[0].subject_id
  await assert.rejects(client.permissions("k", signal), /信息不完整/)
})
test("共享审批记录仅保留本库目标，区分已通过、已撤回、待发布与当前直接权限", async (t) => {
  const member = { type: "kb", id: "k", subject_type: "user", subject_id: "u", access_level: "read_write", withdrawn: false }
  const team = { ...member, subject_type: "group", subject_id: everyone }
  const other = { ...member, id: "other", subject_id: "不应显示的对象" }
  const skill = { ...member, type: "skill", subject_id: "技能对象" }
  const review = { action: "share", status: "approved", created_at: "2026-12-01T12:00:00Z", waiting_for_content: true }
  const payload = {
    grants: [{ user_id: "u", user: { id: "u", name: "李文" }, access_level: "read_only" }],
    pending_shares: [{ approval_id: "a", subject_type: "group", subject_id: everyone,
      name: "示例团队", requested_access_level: "read_write", status: "waiting_for_content" }],
    requests: [
      { ...review, id: "a", resource_type: "skill", resource_id: "other", summary: { items: [skill, other, member, team] } },
      { ...review, id: "b", action: "permissions", status: "rejected", reason: "  仅限项目成员  ", summary: { items: [team] } },
      { ...review, id: "c", status: "pending", summary: { items: [{ ...member, withdrawn: true }] } },
      { ...review, id: "d", resource_type: "kb", resource_id: "k", reason: "其他资源的意见", summary: { items: [other, skill] } },
    ],
  }
  t.mock.method(globalThis, "fetch", async () => Response.json(payload))
  const records = await client.shareHistory("k", signal)
  assert.deepEqual(records.map(r => [r.id, r.action, r.status]), [
    ["a", "share", "approved"], ["b", "permissions", "rejected"], ["c", "share", "pending"],
  ])
  assert.equal(records[0].created, review.created_at)
  assert.deepEqual(records[0].targets, [
    { key: "user:u", name: "李文", requested: "read_write", direct: "read_only", waiting: false, withdrawn: false },
    { key: "group:" + everyone, name: "全体成员", requested: "read_write", direct: undefined, waiting: true, withdrawn: false },
  ])
  assert.equal(records[1].reason, "仅限项目成员")
  assert.equal(records[1].targets[0].waiting, false)
  assert.equal(records[2].targets[0].withdrawn, true)
  assert.doesNotMatch(JSON.stringify(records), /不应显示的对象|技能对象|其他资源的意见/)
})
test("审批历史按需只读本库并使用最新授权，取消、失权或回执不完整不自动重试", async (t) => {
  let token = "first"
  const api = knowledgeClient(() => token)
  const kb = "k&resource_type=skill"
  const empty = { requests: [], grants: [], pending_shares: [] }
  const bad = { id: "a", action: "permissions", status: "approved", summary: { items: [{ type: "kb", id: kb }] } }
  const responses = [Response.json(empty), Response.json({ ...empty, requests: [bad] }), Response.json({ grants: [] }), new Response(null, { status: 403 })]
  const calls = []
  const fetch = t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(path, "/api/v1/resources/shares?resource_type=kb&resource_id=k%26resource_type%3Dskill")
    assert.equal(init.method ?? "GET", "GET")
    assert.equal(init.body, undefined)
    assert.equal(init.credentials, "omit")
    assert.equal(init.cache, "no-store")
    assert.equal(init.redirect, "error")
    calls.push(init.headers.Authorization)
    if (responses.length) return responses.shift()
    return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }))
  })
  assert.deepEqual(await api.shareHistory(kb, signal), [])
  token = "second"
  await assert.rejects(api.shareHistory(kb, signal), /审批记录不完整/)
  await assert.rejects(api.shareHistory(kb, signal), /审批记录不完整/)
  await assert.rejects(api.shareHistory(kb, signal), /访问权限/)
  const controller = new AbortController()
  const pending = api.shareHistory(kb, controller.signal)
  controller.abort()
  await assert.rejects(pending, { name: "AbortError" })
  token = undefined
  await assert.rejects(api.shareHistory(kb, signal), KnowledgeAuthorizationError)
  assert.equal(fetch.mock.callCount(), 5)
  assert.deepEqual(calls, ["Bearer first", ...Array(4).fill("Bearer second")])
})
const person = { type: "user", id: "u", name: "李文", level: "read_only" }
test("只撤回待审申请时，必须返回空授权清单和新版本", async (t) => {
  const replies = [
    { grants: [], revision: 5 },
    { revision: 5 },
    { grants: [], revision: 4 },
    { grants: [person], revision: 5 },
  ]
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.deepEqual(JSON.parse(init.body), { kb_id: "k", grants: [] })
    assert.equal(init.headers["If-Match"], '"4"')
    return Response.json(replies.shift())
  })
  const run = () => client.share("k", 4, [], [])
  assert.match(await run(), /已更新/)
  for (let i = 0; i < 3; i++) await assert.rejects(run(), Unconfirmed)
})
const group = { type: "group", id: "g", name: "项目组", level: "read_write" }
const receipt = (r, status) => ({
  resource_type: "kb",
  resource_id: "k",
  subject_type: r.type,
  subject_id: r.id,
  access_level: r.level,
  status,
})
test("混合审批按知识库、接收对象和权限匹配，分别说明生效、审批与拒绝", async (t) => {
  const responses = [
    Response.json(
      {
        results: [
          { ...receipt(group, "pending"), approval_id: "a" },
          receipt(person, "effective"),
        ],
      },
      { status: 202 },
    ),
    Response.json({
      revision: 5,
      results: [receipt(person, "effective"), receipt(group, "denied")],
    }),
    Response.json({
      revision: 5,
      results: [receipt(person, "effective"), receipt(group, "effective")],
    }),
  ]
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(init.method, "PUT")
    assert.equal(init.headers["If-Match"], '"4"')
    assert.deepEqual(JSON.parse(init.body), {
      kb_id: "k",
      grants: [
        { user_id: "u", access_level: "read_only" },
        { group_id: "g", access_level: "read_write" },
      ],
    })
    return responses.shift()
  })
  const save = () => client.share("k", 4, [person, group], [])
  assert.match(await save(), /项目组：待审批；李文：已生效/)
  assert.match(await save(), /李文：已生效；分组 · 项目组：被拒绝/)
  assert.match(await save(), /已更新/)
})
test("撤销必须取得原对象回执，错误或不完整的回执不能当作成功", async (t) => {
  const ok = receipt(person, "effective"),
    removed = receipt(group, "revoked")
  const results = [
    [ok],
    [ok, ok],
    [ok, { ...removed, resource_id: "other" }],
    [ok, receipt(group, "effective")],
    [{ ...ok, access_level: "read_write" }, removed],
    [receipt(person, "pending"), removed],
    [ok, removed],
  ]
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ revision: 5, results: results.shift() }),
  )
  const save = () => client.share("k", 4, [person], [group])
  for (let i = 0; i < 6; i++) await assert.rejects(save(), Unconfirmed)
  assert.match(await save(), /已更新/)
})
