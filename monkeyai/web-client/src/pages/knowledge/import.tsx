import { useEffect, useRef, useState } from "react"
import { Folder, FolderSearch, UploadCloud, X } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  newImport,
  fileIssue,
  importFileFormat,
  documentTitleIssue,
  knowledgeImportAccept,
  KnowledgeAuthorizationError,
  Unconfirmed,
  type KnowledgeClient,
  type ImportJob,
} from "@/lib/knowledge"
import { FileMark, fileSize, message, useLeaveWarning } from "./shared"

type Row = {
  key: string // 行标识不随转换任务重启而变。
  job: ImportJob
  state: string
  fileError?: string // 未返回时仍在检查文件头，空字符串表示可导入。
  error?: string
  documentId?: string
  uncertain?: boolean
}
export function ImportDialog({
  client,
  kb,
  parent,
  destination,
  locate,
  close,
}: {
  client: KnowledgeClient
  kb: string
  parent: string | null
  destination: string
  locate: (documentId: string) => void
  close: (imported: boolean) => void
}) {
  const [rows, set] = useState<Row[]>([]),
    [duplicate, setDuplicate] = useState(""),
    [drag, setDrag] = useState(false)
  const [batch, setBatch] = useState<{ total: number; processed: number; key?: string }>()
  const busy = batch !== undefined
  const active = batch?.key ? rows.find((row) => row.key === batch.key) : undefined
  const controller = useRef<AbortController | null>(null),
    input = useRef<HTMLInputElement>(null)
  const [confirmation, confirm] = useState<"close" | ImportJob | null>(null)
  const removing = confirmation === "close" ? null : confirmation
  const keepList = useRef<HTMLButtonElement>(null)
  const pause = useRef<{ resume?: () => void } | null>(null)
  function releaseQueue() {
    const waiting = pause.current
    pause.current = null
    waiting?.resume?.()
  }
  useEffect(() => () => {
    controller.current?.abort()
    releaseQueue()
  }, [])
  function add(files: FileList) {
    if (controller.current || confirmation) return
    const next = [...rows]
    const skipped: string[] = []
    for (const file of Array.from(files)) {
      if (
        next.some(
          ({ job }) =>
            job.file.name === file.name &&
            job.file.size === file.size &&
            job.file.lastModified === file.lastModified,
        )
      ) {
        skipped.push(file.name)
        continue
      }
      const job = newImport(file)
      const issue = fileIssue(file)
      next.push({ key: job.key, job, state: "待导入", fileError: typeof issue === "string" ? issue : undefined })
      if (typeof issue !== "string") void issue.then(fileError => change(job, { fileError }))
    }
    setDuplicate(
      skipped.length
        ? "已跳过同名、大小和修改时间相同的文件：" + skipped.join("、")
        : "",
    )
    set(next)
  }
  function change(job: ImportJob, patch: Partial<Row>) {
    set((items) =>
      items.map((row) => (row.job === job ? { ...row, ...patch } : row)),
    )
  }
  const completed = rows.filter((r) => r.documentId).length
  const allImported = !busy && rows.length > 0 && completed === rows.length
  const checking = rows.some((r) => r.fileError === undefined)
  const pending = rows.filter((r) => !r.documentId && r.fileError === "")
  const invalidTitle = pending.some(({ job }) => documentTitleIssue(job.submittedTitle ?? job.title))
  const uncertain = pending.some((r) => r.uncertain)
  useLeaveWarning(busy || uncertain)
  function dismiss() {
    if (confirmation) return
    if (!controller.current && !uncertain) return close(completed > 0)
    if (controller.current) pause.current = {}
    confirm("close")
  }
  function keepImport() {
    confirm(null)
    releaseQueue()
  }
  function remove(job: ImportJob) {
    setDuplicate("")
    set((items) => items.filter((row) => row.job !== job))
    confirm(null)
  }
  function acceptConfirmation() {
    if (removing) return remove(removing)
    controller.current?.abort()
    releaseQueue()
    close(completed > 0)
  }
  async function run() {
    if (controller.current || confirmation || checking || invalidTitle) return
    const c = new AbortController()
    controller.current = c
    const total = pending.length
    try {
      for (const [processed, { key, job }] of pending.entries()) {
        // 确认弹窗不阻塞正在处理的文件，但决定前不再提交下一份。
        const waiting = pause.current
        if (waiting) {
          setBatch({ total, processed })
          await new Promise<void>((resolve) => { waiting.resume = resolve })
        }
        if (c.signal.aborted) break
        setBatch({ total, processed, key })
        try {
          const documentId = await client.importFile(kb, parent, job, c.signal, (state) =>
            change(job, { state, error: "", uncertain: false }),
          )
          change(job, {
            state: "已导入",
            documentId,
            error: "",
            uncertain: false,
          })
        } catch (e) {
          if (c.signal.aborted) break
          const unknown = e instanceof Unconfirmed
          change(job, {
            state: unknown ? "待核对" : "失败",
            uncertain: unknown,
            error: !unknown ? message(e) : e.cause instanceof KnowledgeAuthorizationError
              ? "工作台授权已失效，暂时无法核对结果。请在恢复授权后核对，勿重复添加文件。"
              : (e.cause ? message(e.cause) : "未收到完整回执。") + "重试会沿用本次导入标识，请勿重新添加文件。",
          })
        }
      }
    } finally {
      controller.current = null
      setBatch(undefined)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return
        if (controller.current || uncertain || confirmation) details.cancel()
        dismiss()
      }}
    >
      <DialogContent className="grid-cols-1 sm:max-w-xl [overflow-wrap:anywhere]">
        <div className="min-w-0 space-y-2 pe-7">
          <DialogTitle>导入文件</DialogTitle>
          <DialogDescription>
            <span className="mb-2 flex min-w-0 items-start gap-1.5 text-xs leading-5">
              <Folder aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span className="shrink-0">导入到</span>
              <bdi dir="auto" className="min-w-0 select-text text-foreground [overflow-wrap:anywhere]">
                {destination}
              </bdi>
            </span>
            有阅读权限的成员也能查看这些文件。解析完成前请勿关闭页面。
          </DialogDescription>
        </div>
        <input
          hidden
          type="file"
          ref={input}
          accept={knowledgeImportAccept}
          disabled={busy}
          multiple
          onChange={(e) => {
            if (e.target.files) add(e.target.files)
            e.target.value = ""
          }}
        />
        <div
          onDragOver={(e) => {
            e.preventDefault()
            const allowed = !busy && e.dataTransfer.types.includes("Files")
            e.dataTransfer.dropEffect = allowed ? "copy" : "none"
            setDrag(allowed)
          }}
          onDragLeave={(e) => {
            if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
            setDrag(false)
          }}
          onDrop={(e) => {
            e.preventDefault()
            setDrag(false)
            if (!busy && e.dataTransfer.files.length) add(e.dataTransfer.files)
          }}
        >
          {batch ? (
            <div className="space-y-3 rounded-xl border bg-muted/40 p-4">
              <div role="status" aria-atomic="true" className="space-y-1">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium">{active?.state ?? "后续文件已暂停"}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    本轮已处理 {batch.processed} / {batch.total} 份
                  </span>
                </div>
                {active && (
                  <bdi className="block truncate text-muted-foreground" title={active.job.file.name}>
                    {active.job.file.name}
                  </bdi>
                )}
              </div>
              <progress
                aria-label={batch.total === 1 ? "当前文件处理进度" : "本轮文件处理进度"}
                className="block h-2 w-full overflow-hidden rounded-full accent-primary"
                max={batch.total}
                value={batch.total === 1 ? undefined : batch.processed}
              />
            </div>
          ) : (
            <button
              type="button"
              className={
                "grid w-full justify-items-center gap-2 rounded-xl border border-dashed px-4 py-6 transition-colors focus-visible:outline-ring " +
                (drag ? "border-primary bg-primary/5" : "border-input hover:bg-muted/60")
              }
              onClick={() => input.current?.click()}
            >
              <UploadCloud aria-hidden className="text-primary" />
              {drag ? "松开添加文件" : "点击选择或拖放文件"}
              <span className="text-xs leading-5 text-muted-foreground">
                PDF、DOCX、PPTX、XLSX、JPG、PNG、WebP ≤ 100 MiB
                <br />
                TXT、Markdown、CSV、HTML、SVG 正文 ≤ 16 MiB
              </span>
            </button>
          )}
        </div>
        {duplicate && (
          <p role="status" className="text-xs text-muted-foreground">
            {duplicate}
          </p>
        )}
        {rows.length > 0 && (
          <div className="min-w-0 space-y-2">
            <p role="status">
              已导入 {completed} / {rows.length} · {allImported ? "可定位到文档查看学习进度" : "学习进度请查看文档列表"}
            </p>
            <ul className="max-h-[30dvh] divide-y overflow-auto">
              {rows.map(({ key, job, state, fileError, error, documentId, uncertain }) => (
                <li key={key} className="flex items-center gap-2 py-2">
                  <FileMark format={importFileFormat(job.file)} />
                  <div className="min-w-0 flex-1 space-y-1">
                    {!job.submittedTitle && fileError === "" ? (
                      <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
                        知识库中的名称
                        <Input
                          dir="auto"
                          className="h-8 text-foreground"
                          aria-label={"「" + job.file.name + "」在知识库中的名称"}
                          aria-invalid={Boolean(error)}
                          aria-describedby={error ? "kb-title-" + key : undefined}
                          value={job.title}
                          disabled={busy}
                          required
                          onChange={(event) => {
                            const title = event.target.value
                            change(job, { job: { ...job, title }, error: documentTitleIssue(title) })
                          }}
                        />
                      </label>
                    ) : (
                      <p className="truncate" dir="auto" title={job.submittedTitle ?? job.file.name}>
                        {job.submittedTitle ?? job.file.name}
                      </p>
                    )}
                    <p
                      className="flex min-w-0 gap-1.5 text-xs text-muted-foreground tabular-nums"
                      title={job.file.size.toLocaleString("zh-CN") + " 字节"}
                    >
                      {(!job.submittedTitle || job.submittedTitle !== job.file.name) && fileError === "" && (
                        <span className="truncate" title={job.file.name}>原件：<bdi>{job.file.name}</bdi></span>
                      )}
                      <span className="shrink-0">{fileSize(job.file.size)}</span>
                    </p>
                    {(fileError || error) && (
                      <p id={"kb-title-" + key} className="text-xs text-destructive">{fileError || error}</p>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-col items-center gap-1 sm:flex-row sm:gap-2">
                    <span className="text-xs text-muted-foreground">
                      {fileError === undefined ? "检查中…" : (fileError || error) && !uncertain ? "未导入" : state}
                    </span>
                    {allImported && documentId && (
                      <Button
                        type="button"
                        variant="link"
                        size="xs"
                        aria-label={"在目录中定位「" + job.submittedTitle + "」"}
                        title="在目录中定位"
                        onClick={() => locate(documentId)}
                      >
                        <FolderSearch aria-hidden />
                        定位
                      </Button>
                    )}
                    {!busy && !documentId && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={"移除 " + job.file.name}
                        aria-haspopup={uncertain ? "dialog" : undefined}
                        onClick={() => uncertain ? confirm(job) : remove(job)}
                      >
                        <X />
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
        <DialogFooter>
          <Button variant={allImported ? "default" : "outline"} onClick={dismiss}>
            {busy ? "中断并关闭" : allImported ? "完成" : "关闭"}
          </Button>
          {!allImported && (
            <Button disabled={checking || !pending.length || invalidTitle} loading={busy} onClick={run}>
              {busy
                ? "导入中"
                : checking
                  ? "正在检查文件…"
                : invalidTitle
                  ? "请检查名称"
                : uncertain
                  ? "核对并重试"
                  : pending.some((r) => r.error)
                    ? "重试未完成项"
                    : "开始导入"}
            </Button>
          )}
        </DialogFooter>
        <Dialog open={confirmation !== null} onOpenChange={(open) => { if (!open) keepImport() }}>
          <DialogContent showCloseButton={false} initialFocus={keepList} className="grid-cols-1 [overflow-wrap:anywhere]">
            <DialogTitle>
              {removing ? "移除待核对的文件？" : busy ? "中断导入并关闭？" : uncertain ? "仍有导入结果待核对，确定关闭？" : "导入处理已结束"}
            </DialogTitle>
            <DialogDescription>
              {removing ? (
                <>「<bdi>{removing.file.name}</bdi>」可能已经入库。移除后将无法用本次导入记录核对结果。</>
              ) : busy ? (
                "后续文件已暂停。中断不会撤销已经提交的文件，请先在文档列表核对结果，避免重复导入。"
              ) : uncertain ? (
                "关闭后将无法继续核对本次导入。请先检查文档列表，避免重复导入。"
              ) : (
                "已导入 " + completed + " / " + rows.length + " 份文件。返回清单可查看每份文件的结果。"
              )}
            </DialogDescription>
            <DialogFooter>
              <Button ref={keepList} type="button" variant="outline" onClick={keepImport}>
                {busy ? "继续导入" : uncertain ? "返回核对" : "返回清单"}
              </Button>
              <Button type="button" variant={busy || uncertain ? "destructive" : "default"} onClick={acceptConfirmation}>
                {removing ? "仍然移除" : busy ? "中断并关闭" : uncertain ? "仍然关闭" : "关闭"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>
  )
}
