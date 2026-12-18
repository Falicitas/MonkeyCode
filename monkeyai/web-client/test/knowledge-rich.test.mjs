import assert from "node:assert/strict"
import test from "node:test"
import { Editor } from "@tiptap/core"
import { history, redo, undo } from "@tiptap/pm/history"
import { EditorState } from "@tiptap/pm/state"
import { prepareRich, richExtensions, richSource, validAddress } from "../src/pages/knowledge/rich-markdown.ts"

function create(t) {
  const editor = new Editor({
    element: null,
    extensions: richExtensions(),
    content: { type: "doc", content: [{ type: "paragraph" }] },
  })
  t.after(() => editor.destroy())
  return editor
}

function load(editor, text) {
  const base = prepareRich(editor, text)
  assert.ok(base, text)
  assert.ok(editor.chain().setMeta("addToHistory", false).setContent(base.doc, { emitUpdate: false }).run())
  assert.equal(richSource(editor, base), text)
  return base
}

test("可视化打开和返回源码不改写初始文本，列表符号、行尾与实体按原样保留", t => {
  const editor = create(t)
  let updates = 0
  editor.on("update", () => updates++)
  for (const text of [
    "", "普通\n文字", "## 标题\r\n\r\n+ 甲\r\n+ 乙\r\n", "一段 **加粗** 和 *斜体* 以及 ~~删除~~",
    "1. 资料\n2. 目录", "- [x] 已读\n- [ ] 待核对", "> 正文 &amp; 内容", "~~~js\n<img src=x>\n~~~",
    "|名称|值|\n|---|---|\n|甲|乙|", "[文档](https://ui.shadcn.com/docs/components)", "![插图](./image.png)",
  ]) load(editor, text)
  assert.equal(updates, 0)
})

test("真实正文编辑生成 Markdown，撤销回基线恢复原始 CRLF 和列表标记，重做恢复编辑", t => {
  const editor = create(t)
  const text = "## 标题\r\n\r\n+ 正文\r\n"
  const base = load(editor, text)
  editor.view.updateState(EditorState.create({ schema: editor.schema, doc: base.doc, plugins: [history()] }))
  const dispatch = tr => editor.view.dispatch(tr)
  dispatch(editor.state.tr.insertText("新", 1))
  const changed = richSource(editor, base)
  assert.match(changed, /^## 新标题/)
  assert.match(changed, /正文/)
  assert.ok(undo(editor.state, dispatch))
  assert.equal(richSource(editor, base), text)
  assert.ok(redo(editor.state, dispatch))
  assert.equal(richSource(editor, base), changed)
})

test("可视化命令将当前选区转换为格式化 Markdown，不要求用户手写标记", t => {
  const editor = create(t)
  for (const [command, result] of [
    ["toggleBold", "**正文**"], ["toggleItalic", "*正文*"], ["toggleStrike", "~~正文~~"],
    ["toggleBulletList", "- 正文"], ["toggleOrderedList", "1. 正文"], ["toggleTaskList", "- [ ] 正文"],
    ["toggleBlockquote", "> 正文"], ["toggleCodeBlock", ["\x60\x60\x60", "正文", "\x60\x60\x60"].join("\n")],
  ]) {
    const base = load(editor, "正文")
    editor.commands.setTextSelection({ from: 1, to: 3 })
    assert.ok(editor.commands[command]())
    assert.equal(richSource(editor, base), result)
  }
  for (let level = 1; level <= 6; level++) {
    const base = load(editor, "正文")
    editor.commands.toggleHeading({ level })
    assert.equal(richSource(editor, base), "#".repeat(level) + " 正文")
  }
})

test("表格命令增删行列后可重新导入 Markdown，图片节点只呈现文字而不请求资源", t => {
  const editor = create(t)
  const base = load(editor, "")
  editor.commands.insertTable({ rows: 3, cols: 3, withHeaderRow: true })
  assert.ok(editor.commands.addColumnAfter())
  assert.ok(editor.commands.addRowAfter())
  assert.equal(editor.state.doc.firstChild.childCount, 4)
  assert.equal(editor.state.doc.firstChild.firstChild.childCount, 4)
  assert.ok(editor.commands.deleteRow())
  assert.ok(editor.commands.deleteColumn())
  assert.ok(prepareRich(editor, richSource(editor, base)))
  assert.ok(editor.commands.deleteTable())
  const image = load(editor, "![示意](https://ui.shadcn.com/image.png)").doc.firstChild.firstChild
  assert.equal(image.type.name, "image")
  const [tag, attrs, label] = image.type.spec.toDOM(image)
  assert.equal(tag, "span")
  assert.equal(attrs.src, undefined)
  assert.match(label, /示意/)
})

test("HTML、脚注、公式、引用定义和不允许的链接回到源码，不修改现有文档", t => {
  const editor = create(t)
  const base = load(editor, "保留这份正文")
  for (const source of [
    "<img src=x>", "嵌入 <i>文字</i>", "[脚注][^1]\n\n[^1]: 注释", "公式 $E=mc^2$",
    "[教程][地址]\n\n[地址]: https://ui.shadcn.com/docs/components", "---\ntitle: 标题\n---\n正文",
    "[链接](javascript:void)", "[文件](file:///tmp/abc)",
  ]) assert.equal(prepareRich(editor, source), null, source)
  assert.ok(editor.state.doc.eq(base.doc))
  for (const url of ["data:text/html,内容", "javascript:void", "file:///tmp/abc", "//example.com", "http://", "https://a b"]) {
    assert.equal(validAddress(url), false)
  }
  assert.equal(validAddress("mailto:reader@example.com"), true)
  assert.equal(validAddress("mailto:reader@example.com", true), false)
  assert.equal(validAddress("https://ui.shadcn.com/docs/components"), true)
})
