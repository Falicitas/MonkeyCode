import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react"
import { Bold, FileText, Heading2, History, Italic, List, ListOrdered, Redo2, Undo2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Textarea } from "@/components/ui/textarea"
import { canvasTextConflict, canvasTextLimit, type CanvasItem, type CanvasText } from "@/lib/device-canvas"
import { prepareRich, richExtensions } from "../knowledge/rich-markdown"

function documentFor(editor: Editor, value: CanvasText) {
  if (value.contentFormat === "markdown") return prepareRich(editor, value.content)?.doc
  // 纯文本里的井号、星号和反引号不是格式指令。
  const schema = editor.schema
  return schema.node("doc", null, value.content.split(/\r?\n/).map(line =>
    schema.node("paragraph", null, line ? schema.text(line) : undefined)))
}

function FormatBar({ editor, disabled }: { editor: Editor; disabled: boolean }) {
  const state = useEditorState({ editor, selector: ({ editor: e }) => ({
    heading: e.isActive("heading", { level: 2 }), bold: e.isActive("bold"), italic: e.isActive("italic"),
    bullet: e.isActive("bulletList"), ordered: e.isActive("orderedList"), undo: e.can().undo(), redo: e.can().redo(),
  }) })
  const commands = [
    ["标题", Heading2, state.heading, () => editor.chain().focus().toggleHeading({ level: 2 }).run()],
    ["加粗", Bold, state.bold, () => editor.chain().focus().toggleBold().run()],
    ["斜体", Italic, state.italic, () => editor.chain().focus().toggleItalic().run()],
    ["无序列表", List, state.bullet, () => editor.chain().focus().toggleBulletList().run()],
    ["有序列表", ListOrdered, state.ordered, () => editor.chain().focus().toggleOrderedList().run()],
  ] as const
  return <div role="group" aria-label="文本格式" className="flex shrink-0 items-center gap-1 overflow-x-auto border-y px-3 py-1" onMouseDown={e => e.preventDefault()}>
    {commands.map(([label, Icon, pressed, run]) => <Button key={label} type="button" size="icon-sm" variant="ghost"
      aria-label={label} aria-pressed={pressed} className="aria-pressed:bg-muted" disabled={disabled} onClick={run}><Icon /></Button>)}
    <Button type="button" size="icon-sm" variant="ghost" aria-label="撤销文本修改" disabled={disabled || !state.undo} onClick={() => editor.chain().focus().undo().run()}><Undo2 /></Button>
    <Button type="button" size="icon-sm" variant="ghost" aria-label="重做文本修改" disabled={disabled || !state.redo} onClick={() => editor.chain().focus().redo().run()}><Redo2 /></Button>
  </div>
}

export default function CanvasTextEditor({ original, current, disabled, onSave, onClose, onRefresh }: {
  original: CanvasItem; current?: CanvasItem; disabled: boolean; onSave: (draft: CanvasText) => Promise<boolean>
  onClose: () => void; onRefresh: () => void
}) {
  const [draft, setDraft] = useState<CanvasText>({ content: original.content ?? "", contentFormat: original.contentFormat })
  const [source, setSource] = useState(false)
  const [discard, setDiscard] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const lock = useRef(false)
  const baseline = useRef<Editor["state"]["doc"] | null>(null)
  const recovered = failed && !disabled && current?.content === draft.content && current.contentFormat === draft.contentFormat
  const dirty = !recovered && (draft.content !== original.content || draft.contentFormat !== original.contentFormat)
  const conflict = !recovered && canvasTextConflict(original, current)
  const tooLong = draft.content.length > canvasTextLimit
  const versions = current?.versions ?? original.versions ?? []
  const editor = useEditor({
    extensions: richExtensions(), immediatelyRender: false,
    editorProps: {
      attributes: { role: "textbox", "aria-label": "白板正文", "aria-multiline": "true", dir: "auto" },
      handleDOMEvents: {
        paste(view, event) {
          event.preventDefault()
          const text = event.clipboardData?.getData("text/plain")
          if (text && view.editable) view.pasteText(text, event)
          return true
        },
        drop(view, event) { if (view.dragging) return false; event.preventDefault(); return true },
      },
    },
    onUpdate: ({ editor: e, transaction }) => {
      if (!transaction.docChanged) return
      setDraft(baseline.current && e.state.doc.eq(baseline.current)
        ? { content: original.content ?? "", contentFormat: original.contentFormat }
        : { content: e.getMarkdown(), contentFormat: "markdown" })
    },
  }, [original.id])
  useLayoutEffect(() => {
    if (!editor) return
    const doc = documentFor(editor, { content: original.content ?? "", contentFormat: original.contentFormat })
    if (!doc) { setSource(true); return }
    editor.chain().setMeta("addToHistory", false).setContent(doc, { emitUpdate: false }).run()
    baseline.current = editor.state.doc
    editor.commands.focus("end")
  }, [editor, original])
  useEffect(() => { editor?.setEditable(!saving, false) }, [editor, saving])
  useEffect(() => { if (recovered) onClose() }, [recovered, onClose])

  function loadVersion(version: CanvasText) {
    if (!editor || saving) return
    const doc = documentFor(editor, version)
    setSource(!doc)
    if (doc) editor.commands.setContent(doc, { emitUpdate: false })
    setDraft({ content: version.content, contentFormat: version.contentFormat })
  }
  function close() {
    if (lock.current) return
    if (dirty) setDiscard(true)
    else onClose()
  }
  const blocked = disabled || conflict || current?.locked || current?.busy || tooLong || saving || discard || !editor
  async function save() {
    if (blocked || lock.current) return
    if (!dirty) { onClose(); return }
    lock.current = true
    setSaving(true)
    setFailed(false)
    try {
      if (await onSave(draft)) onClose()
      else setFailed(true)
    } catch { setFailed(true) }
    finally { lock.current = false; setSaving(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open && !discard) close() }}>
    <DialogContent showCloseButton={false} className="flex h-[min(800px,calc(100dvh-32px))] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[min(780px,calc(100vw-32px))]"
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { event.preventDefault(); void save() }
      }}>
      <header className="flex items-center gap-3 p-4">
        <FileText className="size-5 shrink-0 text-muted-foreground" />
        <DialogTitle className="min-w-0 flex-1 truncate">{original.title}</DialogTitle>
        <Button type="button" variant="ghost" size="icon-sm" disabled={saving} aria-label="关闭白板" onClick={close}><X /></Button>
      </header>
      {editor && !source && <FormatBar editor={editor} disabled={saving} />}
      {source ? <Textarea autoFocus aria-label="白板源码" value={draft.content} disabled={saving}
        className="min-h-0 flex-1 resize-none rounded-none p-5 font-mono"
        onChange={event => setDraft({ ...draft, content: event.target.value })} />
        : <EditorContent editor={editor} className="dc-whiteboard min-h-0 flex-1 overflow-y-auto overscroll-contain" />}
      {(failed || conflict) && <div className="flex items-center gap-2 px-4 py-2 text-sm" role="alert">
        {conflict ? "设备上的正文已变化" : "保存未确认"}
        <Button type="button" variant="outline" size="xs" onClick={onRefresh}>核对版本</Button>
      </div>}
      <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t px-4 py-3">
        <span className={tooLong ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{draft.content.length} / {canvasTextLimit}</span>
        <div className="ml-auto flex items-center gap-2">
          {!!versions.length && <DropdownMenu>
            <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="sm" disabled={saving} />}><History />历史版本</DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="end" className="w-64" aria-label="白板历史版本">
              {versions.map((version, index) => <DropdownMenuItem key={index} onClick={() => loadVersion(version)}>
                <span className="min-w-0"><span className="block truncate">{version.content.trim() || "空白版本"}</span>
                  <span className="text-xs text-muted-foreground">{new Date(version.createdAt).toLocaleString("zh-CN")}</span></span>
              </DropdownMenuItem>)}
            </DropdownMenuContent>
          </DropdownMenu>}
          <Button type="button" size="sm" aria-keyshortcuts="Control+S Meta+S" loading={saving} disabled={blocked || !dirty} onClick={() => void save()}>保存</Button>
        </div>
      </footer>
      <Dialog open={discard} onOpenChange={setDiscard}>
        <DialogContent showCloseButton={false}>
          <DialogTitle>放弃未保存的修改？</DialogTitle>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDiscard(false)}>继续编辑</Button>
            <Button variant="destructive" onClick={onClose}>放弃修改</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </DialogContent>
  </Dialog>
}
