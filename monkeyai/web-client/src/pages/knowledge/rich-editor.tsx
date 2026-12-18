import { useContext, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react"
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react"
import {
  Bold, ChevronDown, CodeXml, ImagePlus, Italic, Link, List, ListChecks, ListOrdered,
  Quote, Redo2, Strikethrough, Table, Undo2,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { SavingContext } from "./shared"
import { prepareRich, richExtensions, richSource, validAddress, type RichBaseline } from "./rich-markdown"

function Toolbar({ editor, disabled }: { editor: Editor; disabled: boolean }) {
  const [address, change] = useState<{ image: boolean; value: string }>()
  const state = useEditorState({ editor, selector: ({ editor: current }) => ({
    heading: current.getAttributes("heading").level as number | undefined,
    bold: current.isActive("bold"), italic: current.isActive("italic"), strike: current.isActive("strike"),
    bulletList: current.isActive("bulletList"), orderedList: current.isActive("orderedList"),
    taskList: current.isActive("taskList"), blockquote: current.isActive("blockquote"), codeBlock: current.isActive("codeBlock"),
    table: current.isActive("table"), link: current.isActive("link"),
    undo: current.can().undo(), redo: current.can().redo(),
  }) })
  const actions = [
    ["bold", "加粗", Bold, () => editor.chain().focus().toggleBold().run()],
    ["italic", "斜体", Italic, () => editor.chain().focus().toggleItalic().run()],
    ["strike", "删除线", Strikethrough, () => editor.chain().focus().toggleStrike().run()],
    ["bulletList", "无序列表", List, () => editor.chain().focus().toggleBulletList().run()],
    ["orderedList", "有序列表", ListOrdered, () => editor.chain().focus().toggleOrderedList().run()],
    ["taskList", "任务列表", ListChecks, () => editor.chain().focus().toggleTaskList().run()],
    ["blockquote", "引用", Quote, () => editor.chain().focus().toggleBlockquote().run()],
    ["codeBlock", "代码块", CodeXml, () => editor.chain().focus().toggleCodeBlock().run()],
  ] as const
  const tables = [
    ["插入表格", () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()],
    ["在下方插入行", () => editor.chain().focus().addRowAfter().run()],
    ["在右侧插入列", () => editor.chain().focus().addColumnAfter().run()],
    ["删除当前行", () => editor.chain().focus().deleteRow().run()],
    ["删除当前列", () => editor.chain().focus().deleteColumn().run()],
    ["删除表格", () => editor.chain().focus().deleteTable().run()],
  ] as const
  const href = (address?.value.trim() ?? "").replace(/[()\[\]]/g, char => "%" + char.charCodeAt(0).toString(16))
  const allowed = validAddress(href, address?.image)
  function apply() {
    if (disabled || !address || !allowed) return
    const { from, to, empty } = editor.state.selection
    if (address.image) {
      const alt = editor.state.doc.textBetween(from, to, " ").replace(/[\[\]\\\r\n]/g, "") || "图片"
      editor.chain().focus().setImage({ src: href, alt }).run()
    } else if (empty && !state.link) {
      editor.chain().focus().insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] }).unsetLink().run()
    } else editor.chain().focus().extendMarkRange("link").setLink({ href }).run()
    change(undefined)
  }
  return (
    <>
      <div role="group" aria-label="可视化格式" className="kb-rich-tools flex shrink-0 items-center gap-0.5 overflow-x-auto border-b p-1">
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button type="button" size="sm" variant="ghost" disabled={disabled} />} aria-label="段落与标题">
            {state.heading ? "H" + state.heading : "段落"}<ChevronDown aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" finalFocus={false}>
            <DropdownMenuItem disabled={disabled} onClick={() => editor.chain().focus().setParagraph().run()}>普通段落</DropdownMenuItem>
            {([1, 2, 3, 4, 5, 6] as const).map(level => (
              <DropdownMenuItem key={level} disabled={disabled} onClick={() => editor.chain().focus().toggleHeading({ level }).run()}>标题 {level}</DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {actions.map(([name, label, Icon, run]) => (
          <Button key={name} type="button" size="icon-sm" variant="ghost" disabled={disabled}
            title={label} aria-label={label} aria-pressed={state[name]}
            onMouseDown={e => e.preventDefault()} onClick={run}><Icon aria-hidden /></Button>
        ))}
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button type="button" size="icon-sm" variant="ghost" disabled={disabled} />} title="表格" aria-label="表格">
            <Table aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" finalFocus={false}>
            {tables.map(([label, run], index) => (
              <DropdownMenuItem key={label} disabled={disabled || (index === 0 ? state.table : !state.table)} onClick={run}>{label}</DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {([[false, "链接", Link], [true, "图片地址", ImagePlus]] as const).map(([image, label, Icon]) => (
          <Button key={label} type="button" size="icon-sm" variant="ghost" disabled={disabled} title={label} aria-label={label}
            aria-pressed={image ? address?.image === true : state.link || address?.image === false}
            onMouseDown={e => e.preventDefault()}
            onClick={() => change(address?.image === image ? undefined : { image, value: image ? "" : editor.getAttributes("link").href ?? "" })}>
            <Icon aria-hidden />
          </Button>
        ))}
        <Button type="button" size="icon-sm" variant="ghost" title="撤销" aria-label="撤销" disabled={disabled || !state.undo}
          onClick={() => editor.chain().focus().undo().run()}><Undo2 aria-hidden /></Button>
        <Button type="button" size="icon-sm" variant="ghost" title="重做" aria-label="重做" disabled={disabled || !state.redo}
          onClick={() => editor.chain().focus().redo().run()}><Redo2 aria-hidden /></Button>
      </div>
      {address && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b p-2">
          <Input autoFocus className="min-w-0 flex-1 basis-36" aria-label={address.image ? "图片地址" : "链接地址"}
            value={address.value} placeholder="https://" disabled={disabled} aria-invalid={Boolean(href && !allowed)}
            onChange={e => change({ ...address, value: e.target.value })}
            onKeyDown={e => {
              if (e.key !== "Enter" && e.key !== "Escape") return
              e.stopPropagation()
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
              e.preventDefault()
              if (e.key === "Enter") apply()
              else { change(undefined); editor.commands.focus() }
            }} />
          <Button type="button" size="sm" variant="outline" disabled={!allowed || disabled} onClick={apply}>应用</Button>
          {!address.image && state.link && (
            <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => {
              editor.chain().focus().extendMarkRange("link").unsetLink().run()
              change(undefined)
            }}>移除链接</Button>
          )}
          <p className="basis-full text-xs text-muted-foreground">
            {address.image ? "支持 HTTP 或 HTTPS。只保存图片引用，不加载外部图片。" : "支持 HTTP、HTTPS 和 mailto 邮件链接。"}
          </p>
        </div>
      )}
    </>
  )
}

export function RichDraft({ ref, value, active, onChange, onFallback }: {
  ref: Ref<Editor | null>
  value: string
  active: boolean
  onChange: (markdown: string) => void
  onFallback: () => void
}) {
  const extensions = useMemo(richExtensions, [])
  const original = useRef<RichBaseline | null>(null)
  const latest = useRef<string | null>(null)
  const editor = useEditor({
    extensions,
    immediatelyRender: false,
    onUpdate: ({ editor: current }) => {
      if (!original.current || !active || !current.isEditable) return
      const next = richSource(current, original.current)
      latest.current = next
      onChange(next)
    },
  })
  useLayoutEffect(() => {
    if (!editor || !active || latest.current === value) return
    const baseline = prepareRich(editor, value)
    if (!baseline) { onFallback(); return }
    const applied = editor.chain().setMeta("addToHistory", false).setContent(baseline.doc, { emitUpdate: false }).run()
    if (!applied || !editor.state.doc.eq(baseline.doc)) { onFallback(); return }
    original.current = baseline
    latest.current = value
  }, [editor, active, value, onFallback])
  useImperativeHandle<Editor | null, Editor | null>(ref, () => editor, [editor])
  return null
}

export function RichEditor({ editor, active, id, describedBy, invalid, fill }: {
  editor: Editor
  active: boolean
  id: string
  describedBy: string
  invalid: boolean
  fill: boolean
}) {
  const busy = useContext(SavingContext)
  const disabled = busy || !active
  useLayoutEffect(() => {
    editor.setOptions({ editable: !disabled, editorProps: {
      attributes: {
        id, class: "kb-markdown", dir: "auto", role: "textbox", "aria-label": "文档正文",
        "aria-describedby": describedBy, "aria-invalid": String(invalid), "aria-required": "true",
        "aria-multiline": "true", "aria-readonly": String(disabled),
      },
      handleDOMEvents: {
        // 不让粘贴和拖放的 HTML 在解析阶段请求外部资源。
        paste(view, event) {
          event.preventDefault()
          const text = event.clipboardData?.getData("text/plain")
          if (text && view.editable) view.pasteText(text, event)
          return true
        },
        drop(view, event) {
          if (view.dragging) return false
          event.preventDefault()
          return true
        },
      },
    } })
  }, [editor, disabled, id, describedBy, invalid])
  return (
    <div hidden={!active} data-markdown-editor="" aria-invalid={invalid} className={"kb-rich min-w-0 flex-col overflow-hidden rounded-md border bg-background [&:not([hidden])]:flex " +
      (fill ? "h-0 min-h-52 flex-1" : "h-[40dvh] min-h-52")}>
      <Toolbar editor={editor} disabled={disabled} />
      <EditorContent editor={editor} className="kb-rich-body min-h-0 flex-1 overflow-auto overscroll-contain" />
    </div>
  )
}
