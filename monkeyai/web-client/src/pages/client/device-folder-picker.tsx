import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react"
import { useTranslation } from "react-i18next"
import { ArrowLeft, ArrowRight, ArrowUp, Folder, FolderOpen, FolderPlus, HardDrive, House, Monitor, RotateCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { folderChild, type FolderPage } from "@/lib/device-sidebar-actions"
import {
  folderCreation, folderReadIssue, readFolderView, turnFolderPage,
  type CreateFolder, type FolderIssue, type FolderQuery, type FolderView, type ReadFolder,
} from "@/lib/device-folder-picker"
import { DeviceFolderRow } from "./device-folder-row"

type Listing = { request: FolderQuery } | FolderView | { error: FolderIssue; path: string }

export function DeviceFolderPicker({
  device,
  initial,
  read,
  createFolder,
  onFinish,
  returnFocus,
}: {
  device: string
  initial: string
  read: ReadFolder
  createFolder?: CreateFolder
  onFinish: (path: string | null) => void
  returnFocus?: RefObject<HTMLButtonElement | null>
}) {
  const { t } = useTranslation("schedule")
  const [open, setOpen] = useState(true)
  const selection = useRef<string | null>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const viewport = useRef<HTMLElement>(null)
  const [input, setInput] = useState(initial)
  const [listing, setListing] = useState<Listing>({ request: { path: initial, offsets: [0] } })
  const [roots, setRoots] = useState<FolderPage["roots"]>([])
  const [folderName, setFolderName] = useState<string | null>(null)
  const [operation, setOperation] = useState<"create" | "check" | null>(null)
  const [creation] = useState(folderCreation)
  const pending = useRef<{ controller: AbortController; checking: boolean } | null>(null)
  const newFolderButton = useRef<HTMLButtonElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const [issue, setIssue] = useState<FolderIssue>()
  const errorId = useId()
  const request = "request" in listing ? listing.request : undefined
  const view = "page" in listing ? listing : undefined
  const page = view?.page
  const busy = !!request || !!operation
  const current = !!page && input === page.path
  const adding = folderName !== null && !!createFolder
  const path = page && folderName ? folderChild(page.path, folderName) : undefined
  const review = path ? creation.review(path) : undefined
  const createError = operation ? undefined : issue ?? (folderName && !path ? "invalidName" : review)
  const home = roots.find(root => root.home)
  const locations = [
    { path: home?.path, name: t("folderPicker.home"), home: true },
    ...roots.filter(root => !root.home && root.path !== home?.path),
  ]

  function show(next: FolderView) {
    setListing(next)
    setRoots(next.page.roots)
    setInput(next.page.path)
    setFolderName(null)
    setIssue(undefined)
    if (viewport.current) viewport.current.scrollTop = 0
  }
  useEffect(() => {
    if (!request || !open) return
    const controller = new AbortController()
    const { signal } = controller
    void readFolderView(read, request, signal).then(next => {
      if (!signal.aborted) show(next)
    }, error => {
      if (!signal.aborted) setListing({ path: request.path, error: folderReadIssue(error) })
    })
    return () => controller.abort()
  }, [open, read, request])
  useLayoutEffect(() => () => pending.current?.controller.abort(), [])
  useLayoutEffect(() => {
    if (adding && !operation) nameInput.current?.focus()
  }, [adding, operation])

  function navigate(query: FolderQuery) {
    if (pending.current) return
    setFolderName(null)
    setIssue(undefined)
    setInput(query.path)
    setListing({ request: query })
  }
  function browse(path: string, keyboard = false) {
    if (keyboard) viewport.current?.focus({ preventScroll: true })
    navigate({ path, offsets: [0] })
  }
  function paginate(forward: boolean, keyboard: boolean) {
    const query = view && turnFolderPage(view, forward)
    if (!query) return
    if (keyboard) viewport.current?.focus({ preventScroll: true })
    navigate(query)
  }
  function canLeave() {
    if (!pending.current) return true
    if (!pending.current.checking) return false
    pending.current.controller.abort()
    pending.current = null
    setOperation(null)
    return true
  }
  function finish(path: string | null) {
    if (!canLeave()) return
    selection.current = path
    setOpen(false)
  }
  function cancelCreate() {
    if (!canLeave()) return
    setFolderName(null)
    setIssue(undefined)
    requestAnimationFrame(() => newFolderButton.current?.focus())
  }
  async function create() {
    if (!createFolder || !page || !current || !folderName || !path || busy || pending.current) return
    const controller = new AbortController()
    pending.current = { controller, checking: !!review }
    setOperation(review ? "check" : "create")
    setIssue(undefined)
    const result = await creation.submit(page.path, folderName, createFolder, read, controller.signal)
    if (controller.signal.aborted) return
    pending.current = null
    setOperation(null)
    if (!result) return
    if ("issue" in result) return setIssue(result.issue)
    viewport.current?.focus({ preventScroll: true })
    if ("page" in result) show({ page: result.page, offsets: [0] })
    else browse(result.path)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={next => { if (!next && canLeave()) setOpen(false) }}
      onOpenChangeComplete={next => { if (!next) onFinish(selection.current) }}
    >
      <DialogContent ref={dialog} initialFocus={dialog} finalFocus={returnFocus} showCloseButton={operation !== "create"}
        className="grid-cols-[minmax(0,1fr)] gap-3 p-4 [container-type:inline-size] sm:max-w-[39rem] sm:p-5">
        <DialogHeader className="min-w-0 gap-1 pe-9">
          <DialogTitle className="text-lg font-semibold">{t("folderPicker.title")}</DialogTitle>
          <DialogDescription className="flex items-center gap-1.5 text-xs">
            <Monitor aria-hidden="true" className="size-4 shrink-0" />
            <span className="sr-only">{t("executionDevice")}: </span><bdi className="truncate" title={device}>{device}</bdi>
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={event => {
          event.preventDefault()
          if (input && !busy && !adding) browse(input, true)
        }}>
          <InputGroup className="bg-muted/40 shadow-none">
            <InputGroupAddon><Folder aria-hidden="true" /></InputGroupAddon>
            <InputGroupInput dir="ltr" className="min-w-0 font-mono text-sm" aria-label={t("projectCreate.path")}
              placeholder={t("projectCreate.path")} autoComplete="off" spellCheck={false}
              disabled={busy || adding} value={input} onChange={event => setInput(event.target.value)} />
            <InputGroupAddon align="inline-end">
              <InputGroupButton type="submit" disabled={busy || adding || !input}>
                {t("folderPicker.go")}<ArrowRight aria-hidden="true" className="rtl:-scale-x-100" />
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </form>
        <div className="grid h-[clamp(14rem,44dvh,23rem)] min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden rounded-lg border [@container(min-width:480px)]:grid-cols-[9rem_minmax(0,1fr)] [@container(min-width:480px)]:grid-rows-[minmax(0,1fr)]">
          <nav aria-label={t("folderPicker.locations")} className="flex min-w-0 gap-1 overflow-auto border-b bg-muted/30 p-1.5 [@container(min-width:480px)]:flex-col [@container(min-width:480px)]:border-b-0 [@container(min-width:480px)]:border-e">
            <span className="hidden px-2 py-1.5 text-xs text-muted-foreground [@container(min-width:480px)]:block">{t("folderPicker.locations")}</span>
            {locations.map((root, index) => {
              const Icon = root.home ? House : HardDrive
              return (
                <Button key={index} type="button" size="sm" variant="ghost" className="max-w-full justify-start gap-2 aria-[current=location]:bg-accent aria-[current=location]:text-accent-foreground"
                  aria-current={page && page.path === root.path ? "location" : undefined}
                  disabled={busy} title={root.path ?? root.name} onClick={event => browse(root.home ? "" : root.path!, event.detail === 0)}>
                  <Icon aria-hidden="true" /><bdi className="truncate">{root.name}</bdi>
                </Button>
              )
            })}
          </nav>
          <div className="flex min-h-0 min-w-0 flex-col">
            <div className="flex items-center gap-1 border-b px-2 py-1">
              <span className="me-auto truncate text-xs text-muted-foreground">{t("folderPicker.folders")}</span>
              <Button type="button" size="icon-sm" variant="ghost" aria-label={t("folderPicker.parent")} title={t("folderPicker.parent")}
                disabled={busy || !page?.parent} onClick={event => page?.parent && browse(page.parent, event.detail === 0)}>
                <ArrowUp aria-hidden="true" />
              </Button>
              <Button type="button" size="icon-sm" variant="ghost" aria-label={t("refresh")} title={t("refresh")}
                disabled={busy} onClick={() => browse("path" in listing ? listing.path : page?.path ?? "")}>
                <RotateCw aria-hidden="true" />
              </Button>
              {createFolder && (
                <Button type="button" size="sm" variant="ghost" ref={newFolderButton} aria-expanded={adding}
                  className="min-w-0 shrink" disabled={busy || adding || !current} onClick={() => setFolderName("")}>
                  <FolderPlus aria-hidden="true" /><span className="truncate">{t("folderPicker.newFolder")}</span>
                </Button>
              )}
            </div>
            <section ref={viewport} aria-label={t("folderPicker.folders")} tabIndex={-1} aria-busy={busy}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              {adding && (
                <form className="flex flex-wrap items-center justify-end gap-1 p-1" aria-busy={!!operation}
                  onSubmit={event => { event.preventDefault(); void create() }}
                  onKeyDown={event => {
                    if (event.key !== "Escape") return
                    event.stopPropagation()
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return
                    event.preventDefault()
                    cancelCreate()
                  }}>
                  <Input ref={nameInput} aria-label={t("folderPicker.folderName")} placeholder={t("folderPicker.folderName")}
                    className="min-w-0 flex-[1_0_10rem]" autoComplete="off" spellCheck={false}
                    aria-invalid={createError === "invalidName" || undefined} aria-describedby={createError ? errorId : undefined}
                    value={folderName} disabled={!!operation} onChange={event => { setFolderName(event.target.value); setIssue(undefined) }} />
                  <Button type="button" size="sm" variant="ghost" disabled={operation === "create"} onClick={cancelCreate}>{t("cancel")}</Button>
                  <Button type="submit" size="sm" disabled={busy || !current || !path} loading={!!operation}>
                    {t(operation === "create" ? "projectCreate.creating" : review ? "folderPicker.check" : "create")}
                  </Button>
                  {createError && <p id={errorId} role="alert" className="w-full text-xs text-destructive">{t("folderPicker." + createError)}</p>}
                </form>
              )}
              {request ? (
                <div role="status" className="flex justify-center p-8"><Spinner /><span className="sr-only">{t("loading")}</span></div>
              ) : "error" in listing ? (
                <div className="flex flex-col items-center gap-2 p-4 text-center">
                  <p role="alert" className="text-sm text-destructive">{t("folderPicker." + listing.error)}</p>
                  <Button type="button" size="sm" variant="outline" onClick={event => browse(listing.path, event.detail === 0)}>
                    <RotateCw aria-hidden="true" />{t("retry")}
                  </Button>
                </div>
              ) : page?.entries.length ? (
                <ul aria-label={t("folderPicker.folders")}>
                  {open && page.entries.map(entry => (
                    <DeviceFolderRow key={entry.path} entry={entry} read={read} disabled={!!operation} onOpen={browse} />
                  ))}
                </ul>
              ) : !adding && (
                <div role="status" className="flex h-full flex-col items-center justify-center gap-2 text-center text-muted-foreground">
                  <FolderOpen aria-hidden="true" className="size-8" />{t("folderPicker.empty")}
                </div>
              )}
            </section>
          </div>
        </div>
        <DialogFooter className="min-w-0 flex-col flex-wrap items-stretch sm:items-center">
          {view && (view.offsets.length > 1 || view.page.nextOffset !== null) && (
            <div role="group" aria-label={t("folderPicker.folders")} className="flex items-center justify-center gap-2 sm:me-auto">
              <Button type="button" size="icon-sm" variant="outline" disabled={busy || adding || view.offsets.length < 2}
                aria-label={t("folderPicker.previous")} title={t("folderPicker.previous")} onClick={event => paginate(false, event.detail === 0)}>
                <ArrowLeft aria-hidden="true" className="rtl:-scale-x-100" />
              </Button>
              <span aria-live="polite" className="text-sm tabular-nums text-muted-foreground">{t("folderPicker.page", { number: view.offsets.length })}</span>
              <Button type="button" size="icon-sm" variant="outline" disabled={busy || adding || view.page.nextOffset === null}
                aria-label={t("folderPicker.next")} title={t("folderPicker.next")} onClick={event => paginate(true, event.detail === 0)}>
                <ArrowRight aria-hidden="true" className="rtl:-scale-x-100" />
              </Button>
            </div>
          )}
          <Button type="button" variant="ghost" disabled={operation === "create"} onClick={() => finish(null)}>{t("cancel")}</Button>
          <Button type="button" disabled={busy || adding || !current} onClick={() => { if (page && current) finish(page.path) }}>
            {t("folderPicker.select")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
