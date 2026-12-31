import assert from "node:assert/strict"
import test from "node:test"
import { chatPreviewText, parseChatMarkdown, writeMarkdownClipboard } from "../src/lib/device-chat-markdown.ts"

test("正文、表格文件链接只留下索引，保留格式和行号，网页链接仍是原生链接", () => {
  const { html, blocks, files } = parseChatMarkdown([
    "[**查看截图**](./a%20b.png) [清单](/tmp/清单.md) [网页](https://ui.shadcn.com) [邮件](mailto:a@example.org)",
    "| 文件 |\n| --- |\n| [源文件][src] |\n| [图](file:///tmp/%23.png) |",
    "[src]: src/index.ts#L17",
  ].join("\n\n"))
  assert.deepEqual(files, [{ target: "./a b.png" }, { target: "/tmp/清单.md" }, { target: "src/index.ts", line: 17 }, { target: "file:///tmp/%23.png" }])
  assert.match(html, /data-file="0"><strong>查看截图<\/strong>/)
  assert.match(html, /href="https:\/\/ui.shadcn.com"/)
  assert.match(html, /href="mailto:a@example.org"/)
  assert.match(blocks[0].html, /data-file="2">源文件/)
  assert.match(blocks[0].html, /data-file="3">图/)
  assert.doesNotMatch(html + blocks[0].html, /a%20b|\/tmp|src\/index/)
})

test("服务地址、锚点和未知协议不进入设备文件通道，原始 HTML 不能伪造引用", () => {
  const { html, files } = parseChatMarkdown([
    "[a](localhost:5173) [b](127.0.0.1:5173/a) [c](http://localhost:5173/) [d](//host/path) [k](demo.localhost:5173)",
    "[e](#section) [f](javascript:alert(1)) [g](data:text/html,abc) [h](%6aavascript%3Aalert) [i](a%00b) [j](bad%ZZ)",
    '<span data-file="0">伪造</span>',
  ].join("\n\n"))
  assert.equal(files, undefined)
  assert.equal((html.match(/<a /g) ?? []).length, 1)
  assert.match(html, /href="http:\/\/localhost:5173\/"/)
  assert.doesNotMatch(html, /<span data-file/)
})

test("仅文件预览解析文档相对图片，拒绝外部、越界和伪造协议的图片", () => {
  const text = "![图](./images/a%20b.png) ![越界](../x.png) ![外部](https://example.org/x.png) ![地址](file:///tmp/a.jpg)"
  assert.equal(parseChatMarkdown(text).files, undefined)
  const { files, html } = parseChatMarkdown(text, "docs/test.md")
  assert.deepEqual(files, [{ target: "docs/images/a b.png", imageAlt: "图" }])
  assert.doesNotMatch(html, /src=|images\/|https:|file:/)
})

test("折叠回答使用可见文本，保留表格、公式和代码，不拼接图片或链接地址", () => {
  const source = ["## **本轮** [摘要][文档] ![附件](private)", "- 完成 $x^2$\n- 继续", "| 任务 | 状态 |\n|---|---|\n| 日报 | 已完成 |",
    "~~~txt\n原样正文\n~~~", "[文档]: https://ui.shadcn.com/docs/components"].join("\n\n")
  assert.equal(chatPreviewText(source), "本轮 摘要 完成 x^2 继续 任务 状态 日报 已完成 原样正文")
  assert.equal(chatPreviewText("![图片](private)"), "")
  assert.equal(chatPreviewText("🌞".repeat(240)), "🌞".repeat(240))
  assert.equal(chatPreviewText("🌞".repeat(241)), "🌞".repeat(240) + "…")
})

test("公式支持行内、独立段落和表格，不把金额或代码识别为公式", () => {
  const { html, blocks } = parseChatMarkdown([
    "行内 $x$ 和 \\(y\\)，价格 $5 到 $10，代码 `$z$`",
    "$$a^2$$",
    "| 列 |\n|---|\n| $b$ |",
  ].join("\n\n"))
  assert.equal(html.match(/dc-math-inline/g)?.length, 2)
  assert.match(html, /dc-math-block">a\^2</)
  assert.ok(html.includes("$5 到 $10"))
  assert.ok(html.includes("<code>$z$</code>"))
  assert.match(blocks[0].html, /dc-math-inline">b</)
})

test("金额不吞掉行内代码，后续公式仍可解析", () => {
  const { html } = parseChatMarkdown("价格 $5，变量写作 `$`，匹配 ``end$``，公式 $x$")
  assert.ok(html.includes("价格 $5，变量写作 <code>$</code>，匹配 <code>end$</code>"))
  assert.match(html, /dc-math-inline">x</)
})

const table = [
  "| 名称 | 数量 | 备注 |",
  "| :-- | --: | :-: |",
  "| **苹果** | 3 | 梨 \\| 桃<br>下一行 |",
].join("\n")

test("多张表格分别保留源码、对齐和行内格式，不混入前后段落或嵌套引用标记", () => {
  const quoted = table.split("\n").map(line => "> " + line).join("\n")
  const other = "| 键 |\n| --- |\n| [文档][链接] |"
  const { html, blocks } = parseChatMarkdown(
    ["前言", quoted, "中间", other, "后记", "[链接]: https://ui.shadcn.com/docs/components"].join("\n\n")
  )
  assert.match(html, /<blockquote>\s*<div data-block="0"><\/div>/)
  assert.match(html, /<div data-block="1"><\/div>\s*<p>后记/)
  assert.deepEqual(blocks.map(b => b.text), [table, other])
  assert.match(blocks[0].html, /<strong>苹果<\/strong>/)
  assert.match(blocks[0].html, /<td align="right">3<\/td>/)
  assert.match(blocks[0].html, /<td align="center">梨 \| 桃<br>下一行<\/td>/)
  assert.match(blocks[1].html, /<a href="https:\/\/ui.shadcn.com\/docs\/components">文档<\/a>/)
})

test("表格只识别无属性换行，原始标签和伪造的操作占位符仍是文字", () => {
  const { html, blocks } = parseChatMarkdown(
    '<div data-block="0"></div>\n\n| 键 |\n| --- |\n| <kbd>Ctrl</kbd> <br onclick=x> <img src=x> |'
  )
  assert.match(html, /&lt;div data-block="0"&gt;/)
  assert.equal(blocks.length, 1)
  assert.match(blocks[0].html, /&lt;kbd&gt;Ctrl&lt;\/kbd&gt; &lt;br onclick=x&gt; &lt;img src=x&gt;/)
})

test("代码单独取原文，保留缩进和特殊字符，未闭合的围栏不会误判为完成", () => {
  const text = '  const s = "<a>&"\n\treturn s'
  const { blocks } = parseChatMarkdown(["~~~~ts", text, "~~~~", "", "~~~~js", "x", "~~~"].join("\n"))
  assert.deepEqual(blocks[0], { type: "code", language: "ts", text, closed: true })
  assert.equal(blocks[1].closed, false)
  assert.equal(blocks[1].text, "x\n~~~")
  assert.deepEqual(parseChatMarkdown("普通段落").blocks, [])
})

function clipboard(t, write, writeText) {
  for (const [target, key, value] of [
    [navigator, "clipboard", { write, writeText }],
    [globalThis, "ClipboardItem", class { constructor(data) { this.data = data } }],
  ]) {
    const old = Object.getOwnPropertyDescriptor(target, key)
    Object.defineProperty(target, key, { configurable: true, value })
    t.after(() => old ? Object.defineProperty(target, key, old) : Reflect.deleteProperty(target, key))
  }
}

test("表格在同一次写入中提供 HTML 和 Markdown，代码只写原文", async t => {
  const rich = [], plain = []
  clipboard(t, items => rich.push(items), text => plain.push(text))
  const html = '<table border="1"><tr><td>苹果</td></tr></table>'
  const pending = writeMarkdownClipboard(table, html)
  assert.equal(rich.length, 1, "点击时同步发起写入")
  await pending
  assert.equal(rich[0].length, 1)
  const { data } = rich[0][0]
  assert.equal(await data["text/html"].text(), html)
  assert.equal(await data["text/plain"].text(), table)
  await writeMarkdownClipboard("  原文\n")
  assert.deepEqual(plain, ["  原文\n"])
})

test("浏览器拒绝富文本或不支持多格式时退回 Markdown，两种写入都失败时报告错误", async t => {
  const plain = []
  clipboard(t, async () => { throw Error("拒绝富文本") }, text => plain.push(text))
  await writeMarkdownClipboard(table, "<table></table>")
  navigator.clipboard.writeText = async () => { throw Error("拒绝纯文本") }
  await assert.rejects(writeMarkdownClipboard(table, "<table></table>"), /拒绝纯文本/)
  delete globalThis.ClipboardItem
  navigator.clipboard.writeText = text => plain.push(text)
  await writeMarkdownClipboard(table, "<table></table>")
  assert.deepEqual(plain, [table, table])
})

function legacyClipboard(t, execCommand) {
  const doc = Object.assign(new EventTarget(), { execCommand })
  for (const [target, key, value] of [[navigator, "clipboard", undefined], [globalThis, "document", doc]]) {
    const old = Object.getOwnPropertyDescriptor(target, key)
    Object.defineProperty(target, key, { configurable: true, value })
    t.after(() => old ? Object.defineProperty(target, key, old) : Reflect.deleteProperty(target, key))
  }
  return doc
}

test("普通 HTTP 复制时同步写入原文，结束后不接管用户的下一次复制", async t => {
  const writes = []
  const doc = legacyClipboard(t, command => {
    assert.equal(command, "copy")
    const event = new Event("copy", { cancelable: true })
    event.clipboardData = { setData: (...args) => writes.push(args) }
    doc.dispatchEvent(event)
    return event.defaultPrevented
  })
  const pending = writeMarkdownClipboard(table, "<table></table>")
  assert.deepEqual(writes, [["text/plain", table]])
  await pending
  await writeMarkdownClipboard("  分行文本\n")
  assert.deepEqual(writes[1], ["text/plain", "  分行文本\n"])
  assert.equal(doc.dispatchEvent(new Event("copy", { cancelable: true })), true)
})

test("复制命令失败、抛错或未触发写入时不报告成功，也不遗留监听", async t => {
  const doc = legacyClipboard(t, () => false)
  for (const command of [undefined, () => false, () => true, () => { throw Error("拒绝复制") }]) {
    doc.execCommand = command
    await assert.rejects(writeMarkdownClipboard("仅本次复制"))
    assert.equal(doc.dispatchEvent(new Event("copy", { cancelable: true })), true)
  }
})
