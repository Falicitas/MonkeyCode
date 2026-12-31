import assert from "node:assert/strict"
import test from "node:test"
import { markdownImages, readFilePreview } from "../src/lib/device-file-preview.ts"
import { resolveChatFile } from "../src/lib/device-chat-files.ts"
import { parseChatMarkdown } from "../src/lib/device-chat-markdown.ts"

const MiB = 1024 * 1024
const signal = new AbortController().signal
const from = bytes => async () => new Blob([bytes])

test("正文与表格按点击解析，文件面板只下载设备确认的路径", async () => {
  const { files } = parseChatMarkdown("[清单](./文件.md)\n\n|截图|\n|---|\n|[查看](file:///tmp/a.png)|")
  const calls = []
  const channel = {
    request: async (method, { sessionId, paths: [input] }) => {
      calls.push([method, sessionId, input])
      const path = input.startsWith("file:") ? "@temporary/a.png" : "文件.md"
      return { sessionId, items: [{ input, status: "resolved", kind: "file", path }] }
    },
    download: async (session, path, limit, caller) => {
      calls.push([session, path, limit]); assert.equal(caller, signal)
      return new Blob(["# 清单"])
    },
  }
  for (const file of files) {
    const path = await resolveChatFile(channel, "session", file)
    const result = await readFilePreview(channel.download, "session", path, signal)
    if (path.endsWith(".png")) assert.equal(result.blob.type, "image/png")
    else assert.deepEqual(result, { kind: "markdown", content: "# 清单" })
  }
  assert.deepEqual(calls, [
    ["_monkeyai/workspace/resolve", "session", "./文件.md"], ["session", "文件.md", 2 * MiB],
    ["_monkeyai/workspace/resolve", "session", "file:///tmp/a.png"], ["session", "@temporary/a.png", 12 * MiB],
  ])
})

test("点文件、无后缀文件和源码保留文本，Markdown、HTML 支持预览和原文", async () => {
  for (const [file, kind] of [[".gitignore", "text"], ["LICENSE", "text"], ["app.ts", "text"], ["README.MARKDOWN", "markdown"], ["index.htm", "html"]]) {
    const content = "首行\r\n\t正文\n"
    assert.deepEqual(await readFilePreview(from(content), "s", file, signal), { kind, content })
  }
  assert.deepEqual(await readFilePreview(from(""), "s", "empty", signal), { kind: "text", content: "" })
})

test("Markdown 按字节限制富文本渲染，超过 256 KiB 仍可读取完整源码，HTML 不受影响", async () => {
  const content = "a".repeat(256 * 1024)
  const large = "图".repeat(90 * 1024)
  assert.equal((await readFilePreview(from(content), "s", "a.md", signal)).kind, "markdown")
  assert.deepEqual(await readFilePreview(from(large), "s", "a.MARKDOWN", signal), { kind: "text", content: large })
  assert.equal((await readFilePreview(from(large), "s", "a.html", signal)).kind, "html")
})

test("图片、音视频、PDF 限量读取并固定媒体类型，拒绝伪装 PDF", async () => {
  for (const [path, kind, mime] of [["pic.JPG", "image", "image/jpeg"], ["plot.svg", "image", "image/svg+xml"], ["a.mp4", "video", "video/mp4"], ["a.mp3", "audio", "audio/mpeg"], ["a.pdf", "pdf", "application/pdf"]]) {
    const preview = await readFilePreview(async (_, __, limit) => {
      assert.equal(limit, (kind === "image" ? 12 : 64) * MiB)
      return new Blob(["%PDF-1.7"], { type: "text/html" })
    }, "s", path, signal)
    assert.equal(preview.kind, kind)
    assert.equal(preview.blob.type, mime)
  }
  assert.equal((await readFilePreview(from("<script>"), "s", "fake.pdf", signal)).kind, "unavailable")
})

test("不预下载压缩包和二进制文档；无效 UTF-8、NUL 和超限不作为源码显示", async () => {
  for (const path of ["f.zip", "x.tar.gz", "f.bin", "a.docx"]) {
    assert.equal((await readFilePreview(assert.fail, "s", path, signal)).kind, "unavailable")
  }
  for (const content of [new Uint8Array([0xff]), "text\0", new Uint8Array(2 * MiB + 1)]) {
    assert.equal((await readFilePreview(from(content), "s", "x", signal)).kind, "unavailable")
  }
})

test("关闭或切换文件取消下载，迟到的内容不参与渲染，失败不尝试第二个通道", async () => {
  const stop = new AbortController()
  await assert.rejects(readFilePreview(async (_, __, ___, caller) => {
    assert.equal(caller, stop.signal)
    stop.abort()
    return new Blob(["旧内容"])
  }, "s", "old.txt", stop.signal), { name: "AbortError" })
  await assert.rejects(readFilePreview(assert.fail, "s", "old.md", stop.signal), { name: "AbortError" })
  let calls = 0
  await assert.rejects(readFilePreview(async () => { calls++; throw Error("超限") }, "s", "a.png", signal), /超限/)
  assert.equal(calls, 1)
})

test("同一 Markdown 的配图按路径共享下载和 URL，关闭释放，重新打开不复用", async () => {
  const stop = new AbortController()
  const calls = []
  const download = async (session, path) => {
    calls.push([session, path])
    return new Blob(["image"])
  }
  const read = markdownImages(download, "s", stop.signal)
  const { files } = parseChatMarkdown("![图](./a.png) ![同图](a.png?v=2)", "docs/report.md")
  const [first, second] = await Promise.all(files.map(file => read(file.target)))
  assert.match(first, /^blob:/)
  assert.equal(second, first)
  assert.equal(await read("docs/a.png"), first)
  assert.deepEqual(calls, [["s", "docs/a.png"]])
  stop.abort()
  await assert.rejects(fetch(first))
  const next = new AbortController()
  const other = await markdownImages(download, "other", next.signal)("docs/a.png")
  assert.notEqual(other, first)
  assert.deepEqual(calls[1], ["other", "docs/a.png"])
  next.abort()
})

test("Markdown 配图最多并发 3 个，单张 8 MiB，共享 24 MiB，剩余额度交给后续可见图片", async () => {
  const stop = new AbortController()
  const limits = []
  let active = 0, peak = 0
  const read = markdownImages(async (_, path, limit) => {
    limits.push(limit / MiB)
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setImmediate(resolve))
    active--
    return new Blob([new Uint8Array(Math.min(7 * MiB, limit))])
  }, "s", stop.signal)
  const urls = await Promise.all(["a", "b", "c", "d", "e"].map(name => read(name + ".png")))
  assert.equal(peak, 3)
  assert.deepEqual(limits, [8, 8, 8, 3])
  assert.deepEqual(urls.map(Boolean), [true, true, true, true, false])
  stop.abort()
})

test("切换 Markdown 取消在途和排队的配图，迟到结果不发放 URL", async () => {
  const stop = new AbortController()
  const calls = []
  const read = markdownImages(async (_, path, limit, signal) => {
    calls.push(path)
    await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }))
    return new Blob(["late"])
  }, "s", stop.signal)
  const pending = ["a.png", "b.png", "c.png", "queued.png"].map(read)
  stop.abort()
  assert.deepEqual(await Promise.all(pending), Array(4).fill(undefined))
  assert.equal(await read("new.png"), undefined)
  assert.deepEqual(calls, ["a.png", "b.png", "c.png"])
})

test("配图读取失败不影响同批图片，SVG 仅使用图片 data URL", async () => {
  const stop = new AbortController()
  const read = markdownImages(async (_, path) => {
    if (path === "bad.png") throw new Error("读取失败")
    return new Blob(["<svg/>"])
  }, "s", stop.signal)
  const [missing, svg, invalid] = await Promise.all([read("bad.png"), read("icon.svg"), read("other.txt")])
  assert.equal(missing, undefined)
  assert.match(svg, /^data:image\/svg\+xml;charset=utf-8,/)
  assert.equal(invalid, undefined)
  stop.abort()
})
