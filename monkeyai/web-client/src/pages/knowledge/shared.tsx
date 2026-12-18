import { createContext, useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { HugeiconsIcon } from "@hugeicons/react"
import { AlertCircleIcon, Cancel01Icon, LibraryIcon, RefreshIcon, Search01Icon } from "@hugeicons/core-free-icons"
import { Maximize2, Minimize2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogPortal,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog"
import { bookAvatarVersion, KnowledgeAuthorizationError, KnowledgeReadInterrupted, Unconfirmed, type Book } from "@/lib/knowledge"
import type { AccountKnowledge } from "@/lib/knowledge-first-pages"

export function message(error: unknown) {
  return error instanceof Error ? error.message : "操作失败，请重试。"
}

export function fileSize(bytes: number) {
  if (bytes < 1024) return bytes + " B"
  const mib = bytes >= 1024 * 1024
  const amount = bytes / (mib ? 1024 * 1024 : 1024)
  return amount.toLocaleString("zh-CN", { maximumFractionDigits: 2 }) + (mib ? " MiB" : " KiB")
}

export function BookIcon({ client, book, size = 18, menu = false }: { client: AccountKnowledge; book?: Book; size?: number; menu?: boolean }) {
  const fallback = <HugeiconsIcon icon={LibraryIcon} size={size} strokeWidth={1.5} aria-hidden="true" />
  if (!book) return fallback
  const version = bookAvatarVersion(book)
  if (!version) return fallback
  // 目录轮询会替换整条摘要，只有图标版本变更才重新读取。
  return <BookImage key={version} client={client} id={book.id} version={version} menu={menu}>{fallback}</BookImage>
}

function BookImage({ client, id, version, menu, children }: { client: AccountKnowledge; id: string; version: string; menu: boolean; children: ReactNode }) {
  const [image, setImage] = useState<{ src: string; discard: () => void }>()
  useEffect(() => {
    const controller = new AbortController()
    let active = true
    let url: string | undefined
    client.bookIcon(id, version, controller.signal, menu).then(({ blob, discard, src }) => {
      if (!active) return
      setImage({ src: src ?? (url = URL.createObjectURL(blob)), discard })
    }).catch(() => {
      if (active) setImage(undefined)
    })
    return () => {
      active = false
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [client, id, version, menu])
  return image ? (
    <img src={image.src} alt="" draggable={false} className="size-full min-h-0 min-w-0 rounded-[inherit] object-contain"
      onError={() => { image.discard(); setImage(undefined) }} />
  ) : children
}

export function FileMark({ format = "" }: { format?: string }) {
  let ink = "text-blue-700 dark:text-blue-300"
  if (!format) ink = "text-muted-foreground"
  else if (format === "pdf") ink = "text-destructive"
  else if (["csv", "xls", "xlsx"].includes(format)) ink = "text-success"
  else if (format === "pptx") ink = "text-warning"
  else if (["jpg", "jpeg", "png", "webp", "svg"].includes(format))
    ink = "text-violet-700 dark:text-violet-300"
  return (
    <span aria-hidden="true" dir="ltr" className="relative flex h-12 w-10 shrink-0 items-end justify-center pb-2">
      <svg viewBox="0 0 40 48" fill="currentColor" className={"absolute inset-0 size-full " + ink}>
        <path d="M4 0h22l14 14v30a4 4 0 0 1-4 4H4a4 4 0 0 1-4-4V4a4 4 0 0 1 4-4Z" opacity=".13" />
        <path d="M26 0l14 14H29a3 3 0 0 1-3-3ZM6 16h14v2H6Z" opacity=".55" />
      </svg>
      <b className="relative text-[0.6875rem] leading-none text-popover-foreground">
        {format === "markdown" ? "MD" : format.toUpperCase().slice(0, 4) || "?"}
      </b>
    </span>
  )
}

// 每次读取结束后只安排下一次刷新，后台标签页不继续轮询。
export function scheduleLearningRefresh(refresh: () => void, delay: number) {
  let timer: number | undefined
  function schedule() {
    window.clearTimeout(timer)
    if (!document.hidden) timer = window.setTimeout(refresh, delay)
  }
  schedule()
  document.addEventListener("visibilitychange", schedule)
  return () => {
    window.clearTimeout(timer)
    document.removeEventListener("visibilitychange", schedule)
  }
}
export function useRead<T>(
  load: (signal: AbortSignal) => Promise<T>,
  paused = false,
  { keepOnInterruption = false } = {},
) {
  const [state, set] = useState<{
    key: typeof load
    loading?: boolean
    value?: T
    error?: string
    needsAuth?: boolean
  }>()
  const [revision, increment] = useState(0)
  useEffect(() => {
    if (paused) return
    const c = new AbortController()
    set((previous) => {
      const last = previous?.key === load ? previous : undefined
      return {
        key: load,
        loading: true,
        value: last?.value,
        error: last?.value !== undefined ? last.error : undefined,
      }
    })
    load(c.signal).then(
      (value) => {
        if (!c.signal.aborted) set({ key: load, value })
      },
      (error) => {
        if (!c.signal.aborted)
          set((previous) => ({
            key: load,
            value: keepOnInterruption && error instanceof KnowledgeReadInterrupted && previous?.key === load
              ? previous.value
              : undefined,
            error: message(error),
            needsAuth: error instanceof KnowledgeAuthorizationError,
          }))
      },
    )
    return () => c.abort()
  }, [load, revision, paused, keepOnInterruption])
  return {
    loading: !paused && (state?.key !== load || state.loading === true),
    value: state?.key === load ? state.value : undefined,
    error: state?.key === load ? state.error : undefined,
    needsAuth: state?.key === load && state.needsAuth,
    refresh: useCallback(() => increment((v) => v + 1), []),
  }
}
export function SearchBox({
  label,
  value,
  change,
  onComposing,
  errorId,
}: {
  label: string
  value: string
  change: (s: string) => void
  onComposing?: (active: boolean) => void
  errorId?: string
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="kb-search relative min-w-0 grow">
      <HugeiconsIcon
        icon={Search01Icon}
        size={16}
        aria-hidden="true"
        className="pointer-events-none absolute start-3 top-2.5 size-4 text-muted-foreground"
      />
      <Input
        ref={input}
        className="ps-9 pe-9 [&::-webkit-search-cancel-button]:hidden"
        type="search"
        aria-label={label}
        aria-invalid={errorId ? true : undefined}
        aria-describedby={errorId}
        placeholder={label}
        value={value}
        onCompositionStart={() => onComposing?.(true)}
        onCompositionEnd={() => onComposing?.(false)}
        onChange={(e) => change(e.target.value)}
      />
      {value && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="absolute end-1.5 top-1.5 text-muted-foreground"
          aria-label="清空关键词"
          title="清空关键词"
          onClick={() => {
            onComposing?.(false)
            change("")
            input.current?.focus()
          }}
        >
          <HugeiconsIcon icon={Cancel01Icon} size={14} className="size-3.5" aria-hidden="true" />
        </Button>
      )}
    </div>
  )
}
export function RefreshFailure({ loading, retry }: { loading: boolean; retry: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 p-3">
      <p role="alert" className="min-w-0 flex-1 basis-48">
        刷新失败，暂时显示上次的结果。请重新加载后再操作。
      </p>
      <Button type="button" variant="outline" size="sm" disabled={loading} onClick={retry}>
        {loading ? "正在刷新…" : "重试刷新"}
      </Button>
    </div>
  )
}
export function Feedback({
  error,
  retry,
  empty,
  children,
}: {
  error?: string
  retry: () => void
  empty?: string
  children?: ReactNode
}) {
  return (
    <div
      className="flex flex-col items-center gap-3 px-3 py-12 text-center text-sm text-muted-foreground"
      role={error ? "alert" : "status"}
    >
      {empty ? (
        <HugeiconsIcon icon={LibraryIcon} size={32} strokeWidth={1.5} aria-hidden="true" />
      ) : (
        <HugeiconsIcon
          icon={error ? AlertCircleIcon : RefreshIcon}
          size={20}
          aria-hidden="true"
          className={error ? undefined : "motion-safe:animate-spin"}
        />
      )}
      {error || empty || "正在加载…"}
      {error ? (
        <Button variant="outline" onClick={retry}>
          重试
        </Button>
      ) : (
        children
      )}
    </div>
  )
}
export function useLeaveWarning(active: boolean) {
  useEffect(() => {
    if (!active) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [active])
}
type FocusMode = { focused: boolean; onToggle: () => void }
export function DocumentFocusButton({ focused, onToggle, inline }: FocusMode & { inline?: boolean }) {
  const label = focused ? "退出专注模式" : "专注模式"
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className={inline ? "ms-auto" : "absolute end-12 top-4 !mt-0"}
      title={label}
      aria-label={label}
      aria-pressed={focused}
      onClick={onToggle}
    >
      {focused ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
    </Button>
  )
}
// fieldset 的 disabled 不会禁用 contenteditable，富文本编辑器需同步保存状态。
export const SavingContext = createContext(false)

type GuardedNavigation = (leave: (proceed: () => void) => void, busy: boolean) => ReactNode
export type EditorPane = {
  container: RefObject<HTMLDivElement | null>
  directory: GuardedNavigation
}

export function FormDialog({
  title,
  description,
  children,
  close,
  submit,
  label,
  disabled,
  dirty,
  danger,
  focusMode,
  navigation,
  pane,
  initialFocus,
  saveShortcut = false,
  showDraftStatus = false,
}: {
  title: string
  description: string
  children?: ReactNode
  close: () => void
  submit: () => Promise<void>
  label: string
  disabled?: boolean
  dirty?: boolean
  danger?: boolean
  focusMode?: FocusMode
  navigation?: GuardedNavigation
  pane?: EditorPane
  initialFocus?: RefObject<HTMLInputElement | null>
  saveShortcut?: boolean
  showDraftStatus?: boolean
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [uncertain, lock] = useState(false)
  const pending = useRef(false)
  const [leaving, setLeaving] = useState<{ proceed: () => void }>()
  const keepEditing = useRef<HTMLButtonElement>(null)
  const focused = focusMode?.focused
  const inline = pane && !focused
  const fill = inline || focused
  const draftStatus = uncertain
    ? "保存结果待核对"
    : busy
      ? "正在保存…"
      : dirty
        ? "未保存"
        : ""
  useLeaveWarning(Boolean(dirty || busy || uncertain))
  function requestLeave(proceed: () => void) {
    if (pending.current || leaving) return
    if (dirty || uncertain) setLeaving({ proceed })
    else proceed()
  }
  const actions = (
    <>
      {inline ? (
        <DialogClose disabled={busy} render={<Button type="button" size="sm" variant="ghost" />}>取消</DialogClose>
      ) : (
        <Button type="button" variant="outline" disabled={busy} onClick={() => requestLeave(close)}>取消</Button>
      )}
      <Button
        type="submit"
        size={inline ? "sm" : "default"}
        aria-keyshortcuts={saveShortcut ? "Control+S Meta+S" : undefined}
        title={saveShortcut ? label + "（Ctrl+S / ⌘S）" : undefined}
        variant={danger ? "destructive" : "default"}
        loading={busy}
        disabled={disabled || uncertain}
      >
        {label}
      </Button>
    </>
  )
  const body = (
    <>
        <form
          className={inline
            ? "kb-editor-form flex min-h-0 min-w-0 flex-col gap-3 overflow-auto overscroll-contain px-1 pb-1 [overflow-wrap:anywhere]"
            : focused ? "flex min-w-0 flex-col gap-3 [overflow-wrap:anywhere]"
            : "grid min-w-0 gap-5 [overflow-wrap:anywhere]"}
          onKeyDown={(e) => {
            if (
              !saveShortcut || e.defaultPrevented || e.altKey || e.shiftKey ||
              !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "s"
            ) return
            e.preventDefault()
            e.stopPropagation()
            if (e.repeat || e.nativeEvent.isComposing || pending.current || disabled || uncertain) return
            e.currentTarget.requestSubmit()
          }}
          onSubmit={async (e) => {
            e.preventDefault()
            if (pending.current || disabled || uncertain || leaving) return
            pending.current = true
            setBusy(true)
            setError("")
            try {
              await submit()
            } catch (reason) {
              setError(message(reason))
              lock(reason instanceof Unconfirmed)
            } finally {
              pending.current = false
              setBusy(false)
            }
          }}
        >
          <div className={inline ? "sticky top-0 z-10 shrink-0 space-y-1 border-b bg-background pb-2" : focusMode ? "space-y-2 pe-16" : "space-y-2 pe-7"}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <DialogTitle>{title}</DialogTitle>
              {showDraftStatus && (
                <span
                  role="status"
                  aria-atomic="true"
                  className="inline-flex items-center gap-1.5 text-xs text-muted-foreground empty:hidden"
                >
                  {draftStatus && <span aria-hidden className="size-1 rounded-full bg-current" />}
                  {draftStatus}
                </span>
              )}
              {inline && (
                <div className="ms-auto flex items-center gap-1">
                  {focusMode && !busy && <DocumentFocusButton inline {...focusMode} />}
                  {actions}
                </div>
              )}
            </div>
            <DialogDescription className={inline ? "truncate text-xs" : undefined} title={inline ? description : undefined}>
              {description}
            </DialogDescription>
            {!inline && focusMode && !busy && <DocumentFocusButton {...focusMode} />}
          </div>
          {!focused && navigation?.(requestLeave, busy)}
          {inline && error && <p role="alert" className="shrink-0 text-destructive">{error}</p>}
          {children && (
            <fieldset disabled={busy} className={fill
              ? "flex min-w-0 flex-1 flex-col gap-3"
              : "grid min-w-0 gap-4"}>
              <SavingContext value={busy}>{children}</SavingContext>
            </fieldset>
          )}
          {!inline && error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          {!inline && <DialogFooter>{actions}</DialogFooter>}
        </form>
        <Dialog open={Boolean(leaving)} onOpenChange={(open) => { if (!open) setLeaving(undefined) }}>
          <DialogContent showCloseButton={false} initialFocus={keepEditing}>
            <DialogTitle>
              {uncertain ? "操作结果待核对，仍要关闭？" : "放弃未保存的修改？"}
            </DialogTitle>
            <DialogDescription>
              {uncertain
                ? "关闭不会撤销已提交的操作。请先核对结果，避免重复提交。"
                : "关闭后，本次未保存的修改将丢失。"}
            </DialogDescription>
            <DialogFooter>
              <Button
                ref={keepEditing}
                type="button"
                variant="outline"
                onClick={() => setLeaving(undefined)}
              >
                {uncertain ? "返回核对" : "继续编辑"}
              </Button>
              <Button type="button" variant="destructive" onClick={() => leaving?.proceed()}>
                {uncertain ? "仍然关闭" : "放弃修改"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
    </>
  )
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return
        if (focusMode?.focused && details.reason === "escape-key") {
          details.cancel()
          if (!leaving && !pending.current) focusMode.onToggle()
          return
        }
        if (dirty || uncertain || pending.current || leaving) details.cancel()
        requestLeave(close)
      }}
    >
      {inline ? (
        // 只将编辑区挂载在目录容器内；复用弹窗的焦点约束，避免外层设置先于草稿确认关闭。
        <DialogPortal container={pane.container} className="kb-editor-portal">
          <DialogPrimitive.Backdrop forceRender className="fixed inset-0 z-20 bg-background/40" />
          <DialogPrimitive.Popup initialFocus={initialFocus} finalFocus={false} className="kb-editor-layout relative z-30 bg-background outline-none">
            {pane.directory(requestLeave, busy)}
            {body}
          </DialogPrimitive.Popup>
        </DialogPortal>
      ) : (
        <DialogContent
          showCloseButton={!busy}
          className={focused
            ? "h-[calc(100dvh-2rem)] grid-cols-1 p-4 sm:max-w-5xl sm:p-6"
            : focusMode ? "sm:max-w-2xl" : ""}
        >
          {body}
        </DialogContent>
      )}
    </Dialog>
  )
}
export function date(value?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return ""
  return new Date(value).toLocaleDateString("zh-CN")
}
