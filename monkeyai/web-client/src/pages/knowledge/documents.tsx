import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import type { Editor as RichInstance } from "@tiptap/core"
import DOMPurify from "dompurify"
import { ArrowLeft, Bold, ChevronDown, CodeXml, Download, Ellipsis, Eye, EyeOff, FileInput, Italic, List, ListChecks, ListOrdered, Strikethrough, Type } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  autoPreviewLength,
  documentByteLimit,
  documentFormat,
  documentTitleChange,
  documentTitleIssue,
  documentUsage,
  draftFileAccept,
  initialDocumentView,
  KnowledgeReadInterrupted,
  markdownInlineEdit,
  markdownLineEdit,
  matchesLearningStatus,
  originalFileName,
  readDraftFile,
  RevisionConflict,
  Unconfirmed,
  type DocumentLearning,
  type DocumentNode,
  type HeadingLevel,
  type KnowledgeClient,
  type Operation,
} from "@/lib/knowledge"
import { DocumentFocusButton, Feedback, FileMark, FormDialog, useRead, date, fileSize, message, scheduleLearningRefresh, type EditorPane } from "./shared"
import { Markdown, PlainText } from "./markdown"

export const learningStatuses = {
  pending: "等待学习",
  learning: "学习中",
  learned: "已学习",
  failed: "学习失败",
} as const
export function status(node: DocumentLearning) {
  if (node.node_type === "folder") return ""
  if (node.status === "failed" && node.chunk_count > 0) return "部分可用"
  return learningStatuses[node.status] ?? "状态未知"
}
type Props = {
  client: KnowledgeClient
  kb: string
  pane?: EditorPane
  renderLocation?: (node: DocumentNode | undefined, leave?: (proceed: () => void) => void, busy?: boolean) => ReactNode
  close: () => void
  done: (note: string, saved: DocumentNode) => void
}
function VersionReview({
  client,
  kb,
  base,
  title,
  content,
  accept,
}: Pick<Props, "client" | "kb"> & {
  base: DocumentNode
  title: string
  content: string | undefined
  accept: (latest: DocumentNode, mergedTitle: string) => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])
  const load = useCallback(
    async (signal: AbortSignal) => {
      const latest = await client.document(kb, base.id, signal)
      if (
        latest.revision <= base.revision ||
        latest.node_type !== base.node_type ||
        latest.content_editable !== base.content_editable
      )
        throw new Error("无法确认最新版本，请保留草稿并重新读取。")
      return latest
    },
    [client, kb, base],
  )
  const { value: latest, error, refresh } = useRead(load)
  const name = documentTitleChange(title, base.title, latest?.title)
  const overlap =
    latest &&
    [
      name.conflict && (base.node_type === "folder" ? "文件夹名称" : "标题"),
      content !== undefined && latest.content_editable &&
        content !== base.content &&
        latest.content !== base.content &&
        content !== latest.content &&
        "正文",
    ]
      .filter(Boolean)
      .join("和")
  return (
    <section className="grid min-w-0 gap-2 rounded-lg border bg-muted/40 p-3">
      <h3
        ref={heading}
        tabIndex={-1}
        className="font-semibold focus-visible:outline-ring"
      >
        有新版本，本次修改未保存
      </h3>
      {!latest ? (
        <Feedback
          error={error}
          retry={() => {
            heading.current?.focus()
            refresh()
          }}
        />
      ) : (
        <>
          <p className="select-text">
            最新版本（第 {latest.revision} 版） · {latest.title}
          </p>
          {latest.parent_id !== base.parent_id && (
            <p>所在目录已变更，保存不会移回原处。</p>
          )}
          {content !== undefined && latest.content_editable && latest.content !== base.content && (
            <div
              role="region"
              aria-label="最新正文"
              tabIndex={0}
              className="max-h-[22dvh] overflow-auto overscroll-contain rounded-md border bg-background p-3 leading-6 whitespace-pre-wrap select-text focus-visible:outline-ring"
            >
              {latest.content || "（正文为空）"}
            </div>
          )}
          {overlap && (
            <p className="font-medium">
              双方都修改了{overlap}
              。请手动合并到下方草稿，保存时会用草稿替换新版的{overlap}。
            </p>
          )}
          <p className="text-muted-foreground">
            你未修改的部分将沿用新版。继续编辑不会直接保存。
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="justify-self-start"
            onClick={() => accept(latest, name.merged)}
          >
            已核对，继续编辑
          </Button>
        </>
      )}
    </section>
  )
}
function DraftFileDialog({ file, replace, close, apply }: {
  file: File
  replace: boolean
  close: () => void
  apply: (draft: Awaited<ReturnType<typeof readDraftFile>>) => void
}) {
  const cancel = useRef<HTMLButtonElement>(null)
  const load = useCallback(() => readDraftFile(file), [file])
  const { value, error } = useRead(load)
  const excerpt = 2000
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent initialFocus={cancel} className="grid-cols-1 gap-4 [overflow-wrap:anywhere]">
        <DialogTitle className="pe-8">从文件填入草稿</DialogTitle>
        <DialogDescription>
          {replace ? "确认后将替换当前标题和正文。" : "将用文件名作为标题，文件内容作为正文。"}
          保存后才会写入知识库。
        </DialogDescription>
        {error ? (
          <p role="alert" className="text-destructive">{error}原草稿未更改。</p>
        ) : !value ? (
          <p role="status">正在读取本地文件…</p>
        ) : (
          <div className="grid min-w-0 grid-cols-1 gap-2">
            <bdi className="font-medium">{value.title}</bdi>
            <div role="region" aria-label="文件正文预览" tabIndex={0} dir="auto"
              className="max-h-[30dvh] overflow-auto overscroll-contain rounded-md border p-3 leading-6 whitespace-pre-wrap select-text focus-visible:outline-ring">
              {value.content.slice(0, excerpt)}
            </div>
            {value.content.length > excerpt && (
              <p className="text-xs text-muted-foreground">仅预览开头，确认后会填入完整正文。</p>
            )}
          </div>
        )}
        <DialogFooter>
          <Button ref={cancel} type="button" variant="outline" onClick={close}>取消</Button>
          <Button type="button" disabled={!value} onClick={() => value && apply(value)}>
            {replace ? "替换草稿" : "填入草稿"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
const toolbarFormats = [
  { mark: "**", label: "加粗", icon: Bold, key: "b" },
  { mark: "*", label: "斜体", icon: Italic, key: "i" },
  { mark: "~~", label: "删除线", icon: Strikethrough, key: "" },
  { mark: "bullet", label: "无序列表", icon: List, key: "" },
  { mark: "ordered", label: "有序列表", icon: ListOrdered, key: "" },
  { mark: "task", label: "任务列表", icon: ListChecks, key: "" },
] as const

export function Editor({
  node,
  pane,
  renderLocation,
  renameOnly = false,
  onUnconfirmed,
  folder,
  parent,
  destination,
  client,
  kb,
  close,
  done,
}: Props & {
  node?: DocumentNode
  renameOnly?: boolean
  onUnconfirmed?: () => void
  folder: boolean
  parent: string | null
  destination: string
}) {
  const [title, setTitle] = useState(node?.title ?? ""),
    [content, setContent] = useState(node?.content ?? "")
  const [base, setBase] = useState(node)
  const [reviewing, review] = useState(false)
  const titleInput = useRef<HTMLInputElement>(null)
  const contentInput = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [draftFile, setDraftFile] = useState<File>()
  const editable = !renameOnly && !folder && (!node || node.content_editable)
  const renaming = Boolean(node && !editable)
  const [titleTouched, setTitleTouched] = useState(false)
  const [contentTouched, setContentTouched] = useState(false)
  const titleHintId = useId()
  const titleIssue = documentTitleIssue(title, editable ? base?.title : undefined)
  const titleError = titleTouched || title ? titleIssue : ""
  const markdown = !node || documentFormat(node) === "md"
  const [mode, setMode] = useState<"rich" | "source" | "preview">(
    editable && markdown && content.length <= autoPreviewLength ? "rich" : "source",
  )
  const [richModule, setRichModule] = useState<typeof import("./rich-editor")>()
  const [instance, setInstance] = useState<RichInstance | null>(null)
  const [notice, setNotice] = useState("")
  const rich = mode === "rich"
  const fallback = useCallback(() => {
    setMode("source")
    setRichModule(undefined)
    setNotice("可视化编辑可能改变原文格式，已保留完整源码。")
  }, [])
  useEffect(() => {
    if (!rich || richModule) return
    let active = true
    import("./rich-editor").then(module => {
      if (active) setRichModule(module)
    }, () => {
      if (!active) return
      setMode("source")
      setNotice("可视化编辑器加载失败，仍可使用源码编辑。")
    })
    return () => { active = false }
  }, [rich, richModule])
  const changeContent = useCallback((next: string) => {
    setContentTouched(true)
    setContent(next)
  }, [])
  function replaceSource(next: string) {
    // 源码被替换后不能再从旧的可视化撤销记录恢复另一份草稿。
    setRichModule(undefined)
    setNotice("")
    changeContent(next)
  }
  const [focused, setFocused] = useState(false)
  const fill = focused || Boolean(pane && editable)
  const contentId = useId()
  const usageId = useId()
  const previewHintId = useId()
  const fileHintId = useId()
  const usage = useMemo(() => editable ? documentUsage(content) : undefined, [editable, content])
  const missingContent = editable && !content.trim()
  const contentError = usage?.error ?? (missingContent && contentTouched ? "请填写正文。" : "")
  const previewHint = missingContent ? "输入正文后即可预览。" : ""
  const preview = mode === "preview"
  const viewLabel = markdown ? (rich ? "可视化" : preview ? "预览" : "源码") : "文档选项"
  const composing = useRef(false)
  function format(mark: typeof toolbarFormats[number]["mark"] | HeadingLevel) {
    const field = contentInput.current
    if (!field || !markdown || mode !== "source" || composing.current || field.matches(":disabled")) return
    const direction = field.selectionDirection
    const edit = mark === "**" || mark === "*" || mark === "~~"
      ? markdownInlineEdit(field.value, field.selectionStart, field.selectionEnd, mark)
      : markdownLineEdit(field.value, field.selectionStart, field.selectionEnd, mark)
    field.focus({ preventScroll: true })
    if (document.activeElement !== field || field.value.slice(edit.from, edit.to) === edit.insert) return
    field.setSelectionRange(edit.from, edit.to)
    // 优先保留浏览器原生撤销记录；不支持插入命令时只替换选区。
    if (!document.execCommand?.("insertText", false, edit.insert))
      field.setRangeText(edit.insert, edit.from, edit.to)
    replaceSource(field.value)
    field.setSelectionRange(edit.start, edit.end, direction)
  }
  const contentChanged = editable && content !== (base?.content ?? "")
  const dirty = documentTitleChange(title, base?.title).changed || contentChanged
  const merged = base?.revision !== node?.revision
  const form = (
    <FormDialog
      pane={editable ? pane : undefined}
      navigation={editable && renderLocation ? (leave, busy) => renderLocation(base, leave, busy) : undefined}
      initialFocus={titleInput}
      focusMode={editable ? { focused, onToggle: () => setFocused((active) => !active) } : undefined}
      saveShortcut={editable}
      showDraftStatus={editable}
      title={
        node
          ? editable
            ? "编辑文档"
            : folder ? "重命名文件夹" : "重命名文档"
          : folder
            ? "新建文件夹"
            : "新建文档"
      }
      description={
        renaming
          ? folder ? "仅更改文件夹名称，其中的内容不会移动。" : "只修改知识库中的标题，不会更改正文或原件文件名。"
          : node || (editable && renderLocation)
          ? "保存后，其他可阅读此知识库的成员也会看到修改。"
          : "保存到 " + destination
      }
      label={
        renaming ? "保存名称" : merged ? "保存合并结果" : node ? "保存" : folder ? "创建" : "保存并学习"
      }
      disabled={
        reviewing ||
        Boolean(draftFile) ||
        !dirty ||
        Boolean(titleIssue) ||
        Boolean(usage?.error) ||
        missingContent
      }
      dirty={dirty}
      close={close}
      submit={async () => {
        let saved: DocumentNode
        try {
          saved = await client.saveDocument(kb, parent, folder, title, renaming ? undefined : content, base)
        } catch (e) {
          if (e instanceof Unconfirmed) onUnconfirmed?.()
          if (!base || !(e instanceof RevisionConflict)) throw e
          setMode("source")
          review(true)
          return
        }
        let note = node ? "修改已保存" : "文档已保存"
        if (renaming) note = "已重命名"
        else if (folder) note = "文件夹已创建"
        else if (contentChanged && saved.status === "pending")
          note += node ? "，等待重新学习。" : "，等待学习。"
        done(note, saved)
      }}
    >
      {reviewing && base ? (
        <VersionReview
          client={client}
          kb={kb}
          base={base}
          title={title}
          content={renaming ? undefined : content}
          accept={(latest, mergedTitle) => {
            setMode("source")
            setTitle(mergedTitle)
            if (editable && content === (base.content ?? ""))
              replaceSource(latest.content ?? "")
            setBase(latest)
            review(false)
            titleInput.current?.focus()
          }}
        />
      ) : (
        merged && (
          <p role="status">
            {dirty
              ? renaming ? "已保留你输入的名称，请核对后保存。" : "已保留草稿，请检查合并结果后保存。"
              : "与最新版本一致，无需保存。"}
          </p>
        )
      )}
      <label className="grid gap-2">
        {folder ? "文件夹名称" : "文档标题"}
        <Input
          ref={titleInput}
          autoFocus
          dir="auto"
          value={title}
          aria-invalid={Boolean(titleError)}
          aria-describedby={titleError ? titleHintId : undefined}
          required
          onChange={(e) => {
            setTitleTouched(true)
            setTitle(e.target.value)
          }}
          enterKeyHint={editable ? "next" : undefined}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
            if (titleIssue) {
              e.preventDefault()
              setTitleTouched(true)
              return
            }
            if (!editable) return
            e.preventDefault()
            if (rich) {
              instance?.commands.focus()
            } else if (preview) {
              setMode("source")
              requestAnimationFrame(() => contentInput.current?.focus())
            } else {
              contentInput.current?.focus()
            }
          }}
        />
      </label>
      {titleError && (
        <p id={titleHintId} role="alert" className="-mt-2 text-xs text-destructive">{titleError}</p>
      )}
      {editable && (
        <div className={fill ? "flex min-w-0 flex-1 flex-col gap-2" : "grid min-w-0 gap-2"}>
          <div className="flex flex-wrap items-center gap-2">
            {rich ? <span className="me-auto">正文</span> : <label htmlFor={contentId} className="me-auto">正文</label>}
            {markdown && mode === "source" && (
              <div role="group" aria-label="Markdown 格式" className="order-last flex basis-full flex-wrap items-center gap-0.5 sm:order-none sm:basis-auto">
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={<Button type="button" variant="ghost" size="sm" />}
                    aria-label="段落与标题"
                    title="段落与标题"
                  >
                    段落 <ChevronDown aria-hidden />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" finalFocus={contentInput}>
                    {([0, 1, 2, 3, 4, 5, 6] as const).map((level) => (
                      <DropdownMenuItem key={level} onClick={() => requestAnimationFrame(() => format(level))}>
                        {level ? "标题 " + level : "普通段落"}
                        {level > 0 && <span aria-hidden className="ms-auto text-xs text-muted-foreground">H{level}</span>}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
                {toolbarFormats.map(({ mark, label, icon: Icon, key }) => (
                  <Button
                    key={mark}
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="size-7 max-[360px]:size-6 sm:size-8"
                    aria-label={label}
                    aria-controls={contentId}
                    aria-keyshortcuts={key ? "Control+" + key.toUpperCase() + " Meta+" + key.toUpperCase() : undefined}
                    title={key ? label + "（Ctrl+" + key.toUpperCase() + " / ⌘" + key.toUpperCase() + "）" : label}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => format(mark)}
                  >
                    <Icon aria-hidden />
                  </Button>
                ))}
              </div>
            )}
            <input
              ref={fileInput}
              hidden
              type="file"
              accept={draftFileAccept}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ""
                if (file && !reviewing) setDraftFile(file)
              }}
            />
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button type="button" variant="ghost" size="sm" />}
                aria-label={markdown ? "文档选项，当前为" + viewLabel : viewLabel}
                title="文档选项"
              >
                {markdown && (rich ? <Type aria-hidden /> : preview ? <Eye aria-hidden /> : <CodeXml aria-hidden />)}
                {viewLabel}
                <ChevronDown aria-hidden />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60 max-w-[var(--available-width)]">
                {markdown && (
                  <>
                    <DropdownMenuRadioGroup
                      value={mode}
                      onValueChange={(next) => {
                        if (next !== "rich" && next !== "source" && next !== "preview") return
                        setMode(next)
                        setNotice("")
                      }}
                    >
                      <DropdownMenuLabel>编辑视图</DropdownMenuLabel>
                      <DropdownMenuRadioItem value="rich" closeOnClick>
                        <Type aria-hidden />可视化
                      </DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="source" closeOnClick>
                        <CodeXml aria-hidden />源码
                      </DropdownMenuRadioItem>
                      <DropdownMenuRadioItem
                        value="preview"
                        closeOnClick
                        disabled={Boolean(previewHint)}
                        aria-describedby={previewHint ? previewHintId : undefined}
                      >
                        <Eye aria-hidden />预览
                      </DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                    {previewHint && (
                      <p id={previewHintId} className="px-2 pb-1 text-xs leading-5 text-muted-foreground">
                        {previewHint}
                      </p>
                    )}
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuItem
                  disabled={reviewing}
                  aria-describedby={fileHintId}
                  onClick={() => fileInput.current?.click()}
                >
                  <FileInput aria-hidden />从文件填入
                </DropdownMenuItem>
                <p id={fileHintId} className="px-2 pb-1 text-xs leading-5 text-muted-foreground">
                  支持 UTF-8 编码的 Markdown 或 TXT，最大 1 MiB。确认后替换标题和正文。
                </p>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {draftFile && (
            <DraftFileDialog
              file={draftFile}
              replace={Boolean(title || content)}
              close={() => setDraftFile(undefined)}
              apply={(draft) => {
                setTitle(draft.title)
                replaceSource(draft.content)
                setMode(markdown && draft.content.length <= autoPreviewLength ? "rich" : "source")
                setDraftFile(undefined)
              }}
            />
          )}
          {notice && <p role="status" className="text-xs leading-5 text-muted-foreground">{notice}</p>}
          {rich && !instance && <p role="status" className="text-sm text-muted-foreground">正在加载可视化编辑器…</p>}
          {richModule && instance && (
            <richModule.RichEditor
              editor={instance}
              active={rich}
              id={contentId + "-rich"}
              describedBy={usageId}
              invalid={Boolean(contentError)}
              fill={fill}
            />
          )}
          {preview && (
            <article
              tabIndex={0}
              aria-label="正文预览"
              className={"min-w-0 overflow-auto rounded-md border p-3 leading-7 " +
                (fill ? "h-0 min-h-40 flex-1" : "h-[40dvh]")}
            >
              <Markdown text={content} kb={kb} client={client} />
            </article>
          )}
          <Textarea
            ref={contentInput}
            id={contentId}
            hidden={mode !== "source"}
            aria-invalid={contentError ? true : undefined}
            aria-describedby={usageId}
            value={content}
            onCompositionStart={() => { composing.current = true }}
            onCompositionEnd={() => { composing.current = false }}
            onKeyDown={(event) => {
              if (!markdown || mode !== "source" || event.defaultPrevented || event.altKey || event.shiftKey ||
                !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              const item = toolbarFormats.find(({ key }) => key && key === event.key.toLowerCase())
              if (!item) return
              event.preventDefault()
              event.stopPropagation()
              if (!event.repeat) format(item.mark)
            }}
            onChange={(e) => replaceSource(e.target.value)}
            className={"leading-7 [&[hidden]]:hidden " +
              (fill
                ? "!h-0 min-h-40 flex-1 resize-none"
                : reviewing ? "h-[22dvh] resize-y" : "h-[40dvh] resize-y")}
            placeholder={
              markdown ? "输入或粘贴文本，支持 Markdown" : "输入或粘贴文本"
            }
            required={mode === "source"}
          />
          {usage && (
            <div id={usageId} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs">
              {contentError ? (
                <span role="alert" className="text-destructive">{contentError}</span>
              ) : missingContent && <span className="text-muted-foreground">正文必填</span>}
              <span className="ms-auto text-muted-foreground tabular-nums">
                {usage.bytes.toLocaleString("zh-CN")} / {documentByteLimit.toLocaleString("zh-CN")} 字节
              </span>
            </div>
          )}
        </div>
      )}
    </FormDialog>
  )
  // 右栏和弹窗使用不同的 Portal；撤销历史属于当前草稿，不能跟着展示层重建。
  return (
    <>
      {richModule && (
        <richModule.RichDraft ref={setInstance} active={rich} value={content} onChange={changeContent} onFallback={fallback} />
      )}
      {form}
    </>
  )
}
type OriginalPreview = { url: string; blob: Blob }

function Original({
  node,
  client,
  kb,
  preview,
  setPreview,
  focused,
}: {
  node: DocumentNode
  client: KnowledgeClient
  kb: string
  preview: OriginalPreview | null
  setPreview: (next: OriginalPreview | null) => void
  focused: boolean
}) {
  const [error, setError] = useState("")
  const [busy, setBusy] = useState<"preview" | "download" | null>(null)
  const [size, setSize] = useState<number>()
  const request = useRef<AbortController | null>(null)
  const name = originalFileName(node)
  const format = documentFormat(node)
  const pdf = format === "pdf"
  const canPreview = pdf
    ? navigator.pdfViewerEnabled
    : ["jpg", "png", "webp"].includes(format)
  const downloadOnly = !canPreview && ["pdf", "docx", "pptx", "xls", "xlsx"].includes(format)
  useEffect(() => () => request.current?.abort(), [])

  async function open(action: "preview" | "download") {
    if (request.current) return
    setError("")
    if (action === "preview" && preview) {
      setPreview(null)
      return
    }
    const c = new AbortController()
    request.current = c
    setBusy(action)
    try {
      const blob = preview?.blob ?? await client.original(kb, node.id, c.signal)
      if (c.signal.aborted) return
      if (action === "download") {
        const link = document.createElement("a")
        link.download = name
        link.href = URL.createObjectURL(blob.slice(0, blob.size, "application/octet-stream"))
        // 让浏览器先接管下载，关闭预览时也不提前释放下载地址。
        window.setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
        link.click()
      } else {
        const supported = pdf
          ? blob.type === "application/pdf"
          : ["image/jpeg", "image/png", "image/webp"].includes(blob.type)
        if (!supported) throw new Error("暂时无法预览，请下载原件查看。")
        setPreview({ url: URL.createObjectURL(blob), blob })
      }
      // 文档大小可能是转换后的正文大小，原件以实际读取到的字节为准。
      setSize(blob.size)
    } catch (e) {
      if (!c.signal.aborted) setError(message(e))
    } finally {
      request.current = null
      if (!c.signal.aborted) setBusy(null)
    }
  }
  return (
    <div className={focused ? "flex min-h-0 min-w-0 flex-1 flex-col gap-3" : "grid min-w-0 grid-cols-1 gap-3"}>
      <div
        role="group"
        aria-label="原件操作"
        aria-busy={Boolean(busy)}
        className={focused
          ? "flex shrink-0 flex-wrap items-center gap-2"
          : "flex shrink-0 flex-wrap items-center gap-3 rounded-xl border bg-muted/30 p-3"}
      >
        <div className="flex min-w-0 flex-1 basis-52 items-center gap-3">
          {!focused && <FileMark format={format} />}
          <div className="min-w-0 space-y-1">
            <bdi className="block truncate select-text font-medium" title={name}>{name}</bdi>
            <p className="text-xs leading-5 text-muted-foreground">
              原始文件
              {size !== undefined && (
                <span className="tabular-nums" title={size.toLocaleString("zh-CN") + " 字节"}>
                  {" · "}{fileSize(size)}
                </span>
              )}
            </p>
          </div>
        </div>
        <div className="ms-auto flex flex-wrap items-center justify-end gap-2">
          {canPreview && (
            <Button
              size="sm"
              variant={preview ? "outline" : "default"}
              aria-expanded={Boolean(preview)}
              disabled={Boolean(busy)}
              loading={busy === "preview"}
              onClick={() => void open("preview")}
            >
              {preview ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
              {preview ? "收起预览" : "预览"}
            </Button>
          )}
          <Button
            size="sm"
            variant={canPreview ? "outline" : "default"}
            disabled={Boolean(busy)}
            loading={busy === "download"}
            onClick={() => void open("download")}
          >
            <Download aria-hidden />
            下载原件
          </Button>
        </div>
        {downloadOnly && (
          <p className="basis-full text-xs leading-5 text-muted-foreground">
            当前浏览器不支持预览此格式，请下载原件查看。
          </p>
        )}
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {preview && (pdf ? (
        <iframe
          className={focused ? "min-h-40 w-full flex-1" : "h-[52dvh] w-full"}
          title={name}
          src={preview.url}
        />
      ) : (
        <img
          className={focused ? "min-h-40 w-full flex-1 object-contain" : "max-h-[52dvh] max-w-full object-contain"}
          alt={name}
          src={preview.url}
        />
      ))}
    </div>
  )
}
function staticHtmlDocument(text: string) {
  if (!DOMPurify.isSupported) return null
  try {
    // 先在模板的惰性文档中解析，避免清理前加载原文中的资源。
    const inert = document.createElement("template").content.ownerDocument.createElement("html")
    inert.innerHTML = text
    const page = DOMPurify.sanitize(inert, {
      WHOLE_DOCUMENT: true,
      RETURN_DOM: true,
      USE_PROFILES: { html: true },
      FORBID_TAGS: [
        "base", "link", "meta", "script", "iframe", "object", "embed", "template",
        "form", "input", "textarea", "select", "button", "audio", "video", "source",
      ],
      FORBID_ATTR: ["href", "ping", "srcset", "srcdoc", "action", "formaction", "autofocus", "contenteditable"],
    })
    if (!(page instanceof HTMLHtmlElement)) return null
    const head = page.querySelector("head")
    const body = page.querySelector("body")
    if (!head || !body || (!body.childElementCount && !body.textContent?.trim())) return null
    // 只在沙箱中应用文件自带的排版，禁止脚本、联网及嵌套页面。
    const policy = page.ownerDocument.createElement("meta")
    policy.httpEquiv = "Content-Security-Policy"
    policy.content = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"
    head.prepend(policy)
    return "<!doctype html>" + page.outerHTML
  } catch {
    return null
  }
}

function HtmlPreview({ text, title, focused }: { text: string; title: string; focused: boolean }) {
  const srcDoc = useMemo(() => staticHtmlDocument(text), [text])
  if (!srcDoc) return <p role="alert" className="text-sm text-muted-foreground">没有可静态预览的内容，请切换到「源码」查看。</p>
  return (
    <iframe
      className={"block w-full rounded-lg border bg-white " + (focused ? "h-full" : "h-[50dvh]")}
      title={"HTML 静态预览：" + title}
      sandbox=""
      referrerPolicy="no-referrer"
      allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'"
      srcDoc={srcDoc}
    />
  )
}

function SvgPreview({ text, title, focused }: { text: string; title: string; focused: boolean }) {
  const [src, setSrc] = useState<string | null>()
  useEffect(() => {
    // 仅作为图片解码，不把知识库提供的 SVG 挂到当前页面或同源文档中。
    const reader = new FileReader()
    reader.onload = () => setSrc(typeof reader.result === "string" ? reader.result : null)
    reader.onerror = () => setSrc(null)
    reader.readAsDataURL(new Blob([text], { type: "image/svg+xml" }))
    return () => {
      reader.onload = null
      reader.onerror = null
      reader.abort()
    }
  }, [text])
  if (src === undefined) return <p role="status" className="text-sm text-muted-foreground">正在载入 SVG…</p>
  if (!src) return <p role="alert" className="text-sm text-destructive">无法预览这份 SVG，请切换到「源码」查看。</p>
  return (
    <img
      className={"block w-full rounded-lg bg-muted/30 object-contain " + (focused ? "h-full" : "h-[50dvh]")}
      src={src}
      alt={title}
      draggable={false}
      onError={() => setSrc(null)}
    />
  )
}

type ReadingProgress = {
  source: DocumentNode
  page: number
  summary: DocumentLearning
  submitted?: boolean
  error?: string
  interrupted?: boolean
  retrying?: boolean
}

function useReadingProgress(client: KnowledgeClient, node: DocumentNode | undefined, page: number, paused: boolean) {
  const [state, setState] = useState<ReadingProgress>()
  const current = state?.source === node ? state : undefined
  const summary = current?.summary ?? node
  useEffect(() => {
    if (!node || !summary || paused || !matchesLearningStatus(summary, "processing") ||
      (current?.error && !current.retrying)) return
    const controller = new AbortController()
    const stop = scheduleLearningRefresh(async () => {
      stop()
      const target = current ?? { source: node, summary, page }
      try {
        const result = await client.documentLearning(summary, target.page, controller.signal, current?.submitted)
        if (!controller.signal.aborted) setState({ source: node, ...result })
      } catch (cause) {
        if (!controller.signal.aborted) setState({
          ...target, retrying: false, error: message(cause), interrupted: cause instanceof KnowledgeReadInterrupted,
        })
      }
    }, current?.submitted || current?.retrying ? 0 : 5000)
    return () => {
      stop()
      controller.abort()
    }
  }, [client, node, page, paused, summary, current])
  return {
    summary,
    submitted: current?.submitted,
    error: current?.error,
    interrupted: current?.interrupted,
    retrying: current?.retrying,
    retry: () => current && setState({ ...current, retrying: true }),
    queued() {
      if (!node || !summary) return
      setState({
        source: node, page: current?.page ?? page, submitted: true,
        summary: { ...summary, status: "pending", error_message: undefined, chunk_count: 0 },
      })
    },
  }
}

type ReaderAction = Operation | "rename"
type ReaderControls = {
  renderMoveTarget: (value: string, change: (value: string) => void) => ReactNode
  done: (note: string, saved?: DocumentNode) => void
}

function ReaderActionDialog({
  client, kb, opened, learning, op, close, done, renderMoveTarget, queued, onUnconfirmed,
}: Pick<Props, "client" | "kb" | "close"> & ReaderControls & {
  opened: DocumentNode
  learning: DocumentLearning
  op: ReaderAction
  queued: () => void
  onUnconfirmed: () => void
}) {
  const [target, move] = useState(opened.parent_id ?? "")
  // 重学使用文档 ID；其余操作必须以实际读取过的版本为准。
  const recheck = op !== "restudy" && learning.revision > opened.revision
  const load = useCallback((signal: AbortSignal) => client.readerTarget(opened, learning.revision, signal),
    [client, opened, learning.revision])
  const { value, error, refresh } = useRead(load, !recheck)
  const node = recheck ? value : opened
  if (!node) return (
    <Dialog open onOpenChange={open => { if (!open) close() }}>
      <DialogContent>
        <DialogTitle>核对文档版本</DialogTitle>
        <DialogDescription>学习期间版本已更新，正在核对「{opened.title}」。</DialogDescription>
        <Feedback error={error} retry={refresh} />
      </DialogContent>
    </Dialog>
  )
  if (op === "rename") return (
    <Editor {...{ client, kb, node, close, done, onUnconfirmed }} renameOnly folder={false}
      parent={node.parent_id ?? null} destination="" />
  )
  const label = { move: "移动", delete: "删除", restudy: "重新学习" }[op]
  const name = "「" + node.title + "」"
  return (
    <FormDialog
      title={label + "这篇文档？"}
      description={op === "delete"
        ? "删除后，所有成员都将无法访问" + name + "。此操作无法撤销。"
        : op === "move"
          ? "请选择" + name + "的目标文件夹。"
          : matchesLearningStatus(learning, "processing")
            ? "将取消" + name + "当前的学习任务并重新排队，不修改正文。"
            : "仅重新学习" + name + "，不修改正文。"}
      label={"确认" + label}
      danger={op === "delete"}
      close={close}
      disabled={op === "move" && target === (node.parent_id ?? "")}
      submit={async () => {
        try {
          const result = await client.batch(kb, op, [node], op === "move" ? target || null : null)
          if (result.remaining.length) throw new Error(result.summary)
        } catch (reason) {
          if (reason instanceof Unconfirmed) onUnconfirmed()
          throw reason
        }
        if (op === "restudy") {
          queued()
          close()
        } else if (op === "move") done("文档已移动。", node)
        else done("文档已删除。")
      }}
    >
      {op === "move" && renderMoveTarget(target, move)}
    </FormDialog>
  )
}

export function Reader({
  client,
  kb,
  id,
  write,
  edit,
  inline = false,
  directoryPage,
  onLearning,
  onParent,
  renderMoveTarget,
  renderLocation,
  pane,
  close,
  done,
}: Omit<Props, "done"> & ReaderControls & {
  id: string; write: boolean; edit: boolean; inline?: boolean
  directoryPage: number; onLearning: (summary: DocumentLearning) => void
  onParent: (parent: string | null | undefined) => void
}) {
  const [editRevision, readForEdit] = useState(0)
  const load = useCallback(
    async (s: AbortSignal) => {
      const detail = await client.document(kb, id, s)
      if (detail.revision < editRevision) throw new Error("未能读取最新文档，请重试。")
      return detail
    },
    [client, kb, id, editRevision],
  )
  const { value: detail, error, refresh, loading } = useRead(load)
  const [editing, set] = useState(edit)
  const [action, setAction] = useState<{ op: ReaderAction; inline: boolean; learning: DocumentLearning }>()
  const [unknown, setUnknown] = useState<ReaderAction>()
  const progress = useReadingProgress(client, detail, directoryPage, editing || Boolean(action || unknown))
  const learning = progress.summary
  useEffect(() => {
    if (learning && !editing && !unknown) onLearning(learning)
  }, [learning, editing, unknown, onLearning])
  const unavailable = !editing && !action && progress.error && !progress.interrupted
  const node = unavailable ? undefined : detail
  const parent = inline && node?.node_type === "document" && !unknown && !progress.error
    ? node.parent_id ?? null : undefined
  useLayoutEffect(() => {
    onParent(parent)
    return () => onParent(undefined)
  }, [onParent, parent])
  const [view, setView] = useState<{ id: string; revision: number; mode: "preview" | "source" }>()
  const [preview, setPreview] = useState<OriginalPreview | null>(null)
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview.url)
  }, [preview])
  // 在进入专注时确定目标，避免稍后返回的原件请求打断正文阅读。
  const [focus, setFocus] = useState<"content" | "original" | null>(null)
  useEffect(() => {
    if (unavailable) {
      setFocus(null)
      setPreview(null)
    }
  }, [unavailable])
  const focused = focus !== null
  const canFocus = Boolean(node && (node.content || preview))
  // 确认或改名期间保持当前挂载位置，避免宽窄切换重建表单、丢失草稿或解除提交锁。
  const embedded = (action?.inline ?? inline) && !focused && !(node && editing && write)
  const back = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!embedded || !back.current) return
    const pane = back.current.closest(".kb-browser-main")
    if (pane) pane.scrollTop = 0
    // 从目录树连续阅读时保留方向键焦点；从列表打开时提供明确的返回入口。
    if (!document.activeElement?.closest(".kb-tree")) back.current.focus({ preventScroll: true })
  }, [embedded, id])
  const toggleFocus = () => setFocus(focused ? null : preview ? "original" : "content")
  const canManage = write && node?.node_type === "document"
  const disabled = Boolean(progress.error || progress.submitted || unknown)
  function manage(op: ReaderAction) {
    if (canManage && learning && !disabled && !action) setAction({ op, inline, learning })
  }
  const format = node ? documentFormat(node) : ""
  const markdown = format === "md" && node?.content
  const markup = (format === "svg" || format === "html") && node?.content
  const initial = initialDocumentView(node?.content ?? "", markup ? "markup" : "markdown")
  const display = view && view.id === node?.id && view.revision === node.revision ? view.mode : initial
  const labels = markup ? { preview: "预览", source: "源码" } : { preview: "排版", source: "原文" }
  if (node && editing && write)
    return (
      <Editor
        node={node}
        folder={node.node_type === "folder"}
        parent={node.parent_id ?? null}
        destination=""
        {...{ client, kb, pane, done, renderLocation }}
        close={inline && !edit ? () => set(false) : close}
      />
    )
  const Title = embedded ? "h3" : DialogTitle
  const Description = embedded ? "p" : DialogDescription
  const body = (
    <>
        <div className={embedded ? "min-w-0 space-y-1" : canFocus ? "min-w-0 space-y-2 pe-16" : "min-w-0 space-y-2 pe-8"}>
          {node && !focused && renderLocation?.(node)}
          <Title className={embedded ? "text-xl font-semibold" : focused ? "truncate leading-8" : undefined} title={node?.title}>
            {node?.title || "文档详情"}
          </Title>
          <Description aria-live="polite" className={embedded ? "text-xs text-muted-foreground" : focused ? "sr-only" : undefined}>
            {node
              ? [
                  format.toUpperCase(),
                  date(node.updated_at),
                  unknown ? undefined : progress.error ? "学习状态待核对" : progress.submitted ? "已提交学习任务" : status(learning ?? node),
                ]
                  .filter(Boolean)
                  .join(" · ")
              : "读取文档内容"}
          </Description>
          {canFocus && !embedded && <DocumentFocusButton focused={focused} onToggle={toggleFocus} />}
        </div>
        {!node ? (
          <Feedback error={loading ? undefined : unavailable ? progress.error : error} retry={refresh} />
        ) : (
          <>
            {focus !== "original" && (unknown ? (
              <p role="status" className="text-sm text-muted-foreground">
                {unknown === "restudy" ? "未能确认学习任务是否提交" : "未能确认操作结果"}，请返回文档列表核对，避免重复提交。
              </p>
            ) : progress.error ? (
              <div className="flex flex-wrap items-center gap-2">
                <p role="alert" className="min-w-0 flex-1 basis-48 text-sm text-muted-foreground">
                  {progress.submitted && "学习任务已提交。"}学习状态刷新失败。{progress.error}
                </p>
                <Button type="button" size="sm" variant="outline" disabled={progress.retrying} onClick={progress.retry}>
                  {progress.retrying ? "正在刷新…" : "刷新学习状态"}
                </Button>
              </div>
            ) : learning?.status === "failed" && (
              <div className="flex flex-wrap items-center gap-2">
                <p role="alert" className="min-w-0 flex-1 basis-48 text-destructive">
                  {learning.error_message?.trim() ||
                    (canManage ? "学习未完成。" : "学习未完成，请联系知识库管理员。")}
                </p>
                {canManage && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    aria-haspopup="dialog"
                    onClick={() => manage("restudy")}
                  >
                    重新学习
                  </Button>
                )}
              </div>
            ))}
            {canManage && action && (
              <ReaderActionDialog {...{ client, kb, done, renderMoveTarget }} opened={node}
                op={action.op} learning={action.learning} queued={progress.queued}
                close={() => setAction(undefined)} onUnconfirmed={() => setUnknown(action.op)} />
            )}
            {focus !== "original" && (markdown || markup || (!focused && canManage)) && (
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {(markdown || markup) && (
                  <div
                    role="group"
                    aria-label="正文显示方式"
                    className="inline-flex gap-0.5 rounded-lg bg-muted p-[3px]"
                  >
                    {(["preview", "source"] as const).map((mode) => (
                      <Button
                        key={mode}
                        type="button"
                        variant="ghost"
                        size="xs"
                        aria-pressed={display === mode}
                        className="px-3 text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
                        onClick={() => setView({ id: node.id, revision: node.revision, mode })}
                      >
                        {labels[mode]}
                      </Button>
                    ))}
                  </div>
                )}
                {markdown && initial === "source" && display === "source" && (
                  <span className="text-xs text-muted-foreground">长文默认显示原文，可切换到排版阅读。</span>
                )}
                {markup && format !== "svg" && display === "preview" && (
                  <span className="text-xs text-muted-foreground">静态预览，不运行脚本或加载外部资源。</span>
                )}
                {!focused && canManage && (
                  <div className="ms-auto flex items-center gap-1">
                    {node.content_editable ? (
                      <Button size="sm" disabled={disabled} onClick={() => {
                        setPreview(null)
                        if (learning && learning.revision > node.revision) readForEdit(learning.revision)
                        set(true)
                      }}>编辑文档</Button>
                    ) : (
                      <Button size="sm" disabled={disabled} aria-haspopup="dialog" onClick={() => manage("rename")}>重命名</Button>
                    )}
                    <DropdownMenu>
                      <DropdownMenuTrigger disabled={disabled} render={
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={"管理「" + node.title + "」"} title="更多文档操作" />
                      }>
                        <Ellipsis aria-hidden />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {node.content_editable && <DropdownMenuItem onClick={() => manage("rename")}>重命名</DropdownMenuItem>}
                        <DropdownMenuItem onClick={() => manage("move")}>移动</DropdownMenuItem>
                        <DropdownMenuItem onClick={() => manage("restudy")}>重新学习</DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onClick={() => manage("delete")}>删除</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                )}
              </div>
            )}
            {node.has_original && (
              <div hidden={focus === "content"} className={focus === "original" ? "flex min-h-0 min-w-0 flex-1 flex-col" : "min-w-0"}>
                <Original
                  node={node}
                  client={client}
                  kb={kb}
                  preview={preview}
                  focused={focus === "original"}
                  setPreview={(next) => {
                    setPreview(next)
                    if (!next) setFocus(null)
                  }}
                />
              </div>
            )}
            {node.content ? (
              <article
                hidden={focus === "original"}
                tabIndex={0}
                aria-label="文档正文"
                className={
                  "min-w-0 border-t pt-4 leading-8 select-text " +
                  (embedded ? "text-sm" : focused ? "mx-auto min-h-0 w-full flex-1 overflow-auto text-base" : "max-h-[55dvh] overflow-auto text-base") +
                  (focused && !markup ? " max-w-3xl" : "")
                }
              >
                {display === "pending" ? (
                  <p className="text-sm text-muted-foreground">这份 {format === "svg" ? "SVG" : "HTML"} 较大，请选择「预览」或「源码」。</p>
                ) : markup && display === "preview" ? (
                  format === "svg" ? (
                    <SvgPreview key={node.revision} text={node.content} title={node.title} focused={focused} />
                  ) : (
                    <HtmlPreview text={node.content} title={node.title} focused={focused} />
                  )
                ) : markdown && display === "preview" ? (
                  <Markdown text={node.content} kb={kb} client={client} />
                ) : (
                  <div className={markup ? "whitespace-pre-wrap font-mono text-sm leading-6" : "whitespace-pre-wrap"}>
                    <PlainText text={node.content} />
                  </div>
                )}
              </article>
            ) : (
              !node.has_original && <p>暂无可显示的正文。</p>
            )}
          </>
        )}
    </>
  )
  if (embedded) return (
    <section aria-label="文档阅读" className="grid min-w-0 grid-cols-1 gap-4 px-2 pb-4 [overflow-wrap:anywhere]">
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background pb-2">
        <Button ref={back} type="button" size="sm" variant="ghost" className="-ms-2" onClick={close}>
          <ArrowLeft aria-hidden />返回列表
        </Button>
        {canFocus && <DocumentFocusButton inline focused={false} onToggle={toggleFocus} />}
      </div>
      {body}
    </section>
  )
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return
        if (action) {
          details.cancel()
          return
        }
        if (focused && details.reason === "escape-key") {
          details.cancel()
          setFocus(null)
          return
        }
        close()
      }}
    >
      <DialogContent
        className={focused
          ? "flex h-[calc(100dvh-2rem)] flex-col gap-3 p-4 sm:max-w-5xl sm:p-6 [overflow-wrap:anywhere]"
          : "grid-cols-1 gap-4 sm:max-w-3xl [overflow-wrap:anywhere]"}
      >
        {body}
      </DialogContent>
    </Dialog>
  )
}
