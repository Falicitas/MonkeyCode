import assert from "node:assert/strict"
import test from "node:test"
import { readFilePreview } from "../src/lib/device-file-preview.ts"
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
