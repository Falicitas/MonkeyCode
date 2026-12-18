import { useCallback, useEffect, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { FileZipIcon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Field, FieldLabel } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import {
  description,
  title,
  WorkspaceAuthError,
  type ExpertClient,
  type CatalogItem,
} from "@/lib/workspace-experts"
import {
  parseExpertPackage,
  prepareImport,
  importExpert,
  type Progress,
  type ImportOutcome,
} from "@/lib/expert-package"
import { ExpertPreview, ExpertSearch, LoadState, wideDialog, useExpertRead } from "./expert-preview"
import { ReviewTicket } from "./connector-sharing-dialog"

function Mapping({
  refs,
  items,
  ids,
  change,
  label,
}: {
  refs: string[]
  items: CatalogItem[]
  ids: string[]
  change: (ids: string[]) => void
  label: string
}) {
  const [query, search] = useState("")
  const visible = items.filter((item) =>
    (title(item) + " " + description(item) + " " + item.id).toLowerCase().includes(query.trim().toLowerCase())
  )
  return (
    <div className="space-y-4">
      <ExpertSearch query={query} change={search} label={"搜索" + label} />
      {!visible.length && <p className="text-sm text-muted-foreground">没有匹配的{label}</p>}
      {refs.map((ref, i) => {
        const selected = items.find((r) => r.id === ids[i])
        return (
          <Field key={ref} className="gap-2">
            <FieldLabel htmlFor={"mapping-" + label + i} className="break-all">
              {ref}
            </FieldLabel>
            <Select
              value={selected?.id ?? null}
              onValueChange={(value) => {
                if (value) {
                  const next = ids.slice()
                  next[i] = value
                  change(next)
                }
              }}
            >
              <SelectTrigger className="w-full min-w-0" id={"mapping-" + label + i}>
                <SelectValue placeholder={"选择" + label}>
                  {selected ? title(selected) + " · " + selected.id.slice(0, 8) : null}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {visible.map((row) => (
                  <SelectItem value={row.id} key={row.id} disabled={ids.includes(row.id) && ids[i] !== row.id}>
                    {title(row)} · {row.id.slice(0, 8)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )
      })}
    </div>
  )
}
export function ExpertImport({
  client,
  file,
  onClose,
  onAuth,
}: {
  client: ExpertClient
  file: File
  onClose: (changed?: boolean, created?: boolean) => void
  onAuth: (error: WorkspaceAuthError) => void
}) {
  const read = useExpertRead(
    useCallback(
      async (signal: AbortSignal) => {
        const pkg = await parseExpertPackage(file, signal).catch((e) => {
          throw e instanceof SyntaxError || e instanceof TypeError || e instanceof RangeError
            ? new Error("专家包内容无效，请检查 ZIP 和 expert.json。")
            : e
        })
        return { pkg, ...(await prepareImport(client, pkg, signal)) }
      },
      [client, file]
    )
  )
  const pkg = read.value?.pkg
  const [books, setBooks] = useState<string[]>([]),
    [connections, setConnections] = useState<string[]>([])
  const [busy, setBusy] = useState(false),
    [status, progress] = useState<Progress>(),
    [result, finish] = useState<ImportOutcome>()
  const flight = useRef<AbortController | null>(null)
  useEffect(() => () => flight.current?.abort(), [])
  const missingBook = pkg?.books.some((_, i) => !books[i]),
    missingConnector = pkg?.connectors.some((_, i) => !connections[i])
  const missing = missingBook ? "kb" : missingConnector ? "connectors" : undefined
  const [tab, select] = useState("prompt")
  function close() {
    if (!flight.current) onClose(!!result, !!result?.created)
  }
  async function submit() {
    if (!pkg || busy || flight.current || !read.value || read.error || read.loading) return
    if (missing) {
      select(missing)
      return
    }
    const controller = new AbortController()
    flight.current = controller
    setBusy(true)
    finish(undefined)
    progress(undefined)
    const timer = window.setTimeout(() => controller.abort("timeout"), 180000)
    try {
      const value = await importExpert(client, pkg, books, connections, controller.signal, progress)
      if (!controller.signal.aborted || controller.signal.reason === "timeout") finish(value)
    } finally {
      window.clearTimeout(timer)
      flight.current = null
      setBusy(false)
    }
  }
  const choices = read.value
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (!open) {
          if (flight.current || details.reason === "outside-press") details.cancel()
          else close()
        }
      }}
    >
      <DialogContent
        data-workspace-settings=""
        showCloseButton={!busy}
        closeLabel="关闭导入"
        className={wideDialog}
      >
        <DialogHeader className="max-h-[30dvh] shrink-0 overflow-auto px-5 pb-4 pe-14 pt-6 sm:ps-8">
          <div className="flex items-start gap-3">
            <span className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-xl bg-muted">
              {pkg?.avatar ? (
                <img src={pkg.avatar} alt="" className="size-full object-cover" />
              ) : (
                <HugeiconsIcon icon={FileZipIcon} size={22} />
              )}
            </span>
            <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
              <DialogTitle className="text-xl">{pkg?.name || "导入专家"}</DialogTitle>
              <DialogDescription>{pkg?.description || file.name}</DialogDescription>
              {choices?.approval && <p className="text-xs text-muted-foreground">专家或关联资源需要管理员审核</p>}
            </div>
          </div>
        </DialogHeader>
        {busy ? (
          <div role="status" className="space-y-3 px-8 py-10">
            <div className="flex items-center gap-2">
              <Spinner />
              {status ? "正在导入" + status.name : "正在核对关联资源…"}
            </div>
            {status && (
              <progress className="w-full" aria-label="导入进度" value={status.completed} max={status.total} />
            )}
          </div>
        ) : result ? (
          <div className="min-h-0 space-y-3 overflow-auto border-t px-8 py-6">
            <p role={result.failure ? "alert" : "status"} className={result.failure ? "text-destructive" : ""}>
              {result.failure ||
                (result.pending ? result.pending + " · 已提交审核" : "已导入专家“" + pkg?.name + "”")}
            </p>
            {result.approval && <ReviewTicket id={result.approval} />}
            {!result.created && <p>专家尚未确认创建，请核对已完成的资源。</p>}
            {result.ready.length > 0 && (
              <ul>
                {result.ready.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            )}
          </div>
        ) : !pkg || !choices ? (
          <LoadState
            error={read.error}
            reload={() => {
              if (read.error instanceof WorkspaceAuthError) onAuth(read.error)
              else read.reload()
            }}
          />
        ) : (
          <ExpertPreview
            value={tab}
            onValueChange={select}
            prompt={pkg.prompt}
            sections={[
              {
                kind: "kb",
                count: pkg.books.length,
                content: (
                  <Mapping refs={pkg.books} items={choices.kb} ids={books} change={setBooks} label="知识库" />
                ),
              },
              ...(["skill", "rule"] as const).map((kind) => {
                const entries = choices.plan.filter((p) => p.step.kind === kind)
                return {
                  kind: kind === "skill" ? ("skills" as const) : ("rules" as const),
                  count: entries.length,
                  content: (
                    <ul>
                      {entries.map(({ step, reused }) => (
                        <li key={step.name} className="space-y-1 border-b py-3 last:border-0">
                          <strong>{step.name}</strong> · {reused ? "复用已有资源" : "新建"}
                          <p className="whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
                            {step.kind === "skill"
                              ? step.description + " · " + step.count + " 个文件"
                              : step.content}
                          </p>
                        </li>
                      ))}
                    </ul>
                  ),
                }
              }),
              {
                kind: "connectors",
                count: pkg.connectors.length,
                content: (
                  <Mapping
                    refs={pkg.connectors}
                    items={choices.connectors}
                    ids={connections}
                    change={setConnections}
                    label="连接器"
                  />
                ),
              },
            ]}
          />
        )}
        <DialogFooter className="shrink-0 border-t px-6 py-4">
          <Button variant="outline" disabled={busy} onClick={close}>
            {result ? "关闭" : "取消"}
          </Button>
          {(!result || result.canResume) && (
            <Button loading={busy} disabled={!pkg || read.loading || !!read.error} onClick={() => void submit()}>
              {result?.canResume
                ? "重新核对并继续"
                : missingBook
                  ? "选择知识库"
                  : missingConnector
                    ? "选择连接器"
                    : "确认导入"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
