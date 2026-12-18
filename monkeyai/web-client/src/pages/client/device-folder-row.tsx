import { useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { ArrowRight, ChevronDown, ChevronRight, Folder, FolderOpen } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { folderReadIssue, readFolderBranch, type ReadFolder } from "@/lib/device-folder-picker"
import type { FolderPage } from "@/lib/device-sidebar-actions"

type RowProps = {
  entry: FolderPage["entries"][number]
  depth?: number
  read: ReadFolder
  disabled: boolean
  onOpen: (path: string, keyboard: boolean) => void
}

export function DeviceFolderRow({ entry, depth = 0, ...actions }: RowProps) {
  const { t, i18n } = useTranslation("schedule")
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  const label = t(expanded ? "folderPicker.collapse" : "folderPicker.expand", { name: entry.name })
  const Toggle = expanded ? ChevronDown : ChevronRight
  const Icon = expanded ? FolderOpen : Folder
  return (
    <li>
      <div
        className="flex min-w-0 items-center gap-1 rounded-md hover:bg-muted/60"
        style={{ paddingInlineStart: Math.min(depth, 6) * 12 }}
        onKeyDown={event => {
          if (actions.disabled || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
          event.preventDefault()
          setExpanded(event.key === (i18n.dir() === "rtl" ? "ArrowLeft" : "ArrowRight"))
        }}
      >
        <Button type="button" variant="ghost" size="icon-sm" disabled={actions.disabled}
          aria-controls={expanded ? id : undefined} aria-expanded={expanded} aria-label={label} title={label}
          onClick={() => setExpanded(value => !value)}>
          <Toggle aria-hidden="true" className={expanded ? "size-4" : "size-4 rtl:-scale-x-100"} />
        </Button>
        <Button type="button" variant="ghost" className="min-w-0 flex-1 justify-start gap-2 px-1 font-normal"
          title={entry.path} disabled={actions.disabled} onClick={event => actions.onOpen(entry.path, event.detail === 0)}>
          <Icon aria-hidden="true" className="text-muted-foreground" />
          <bdi className="truncate">{entry.name}</bdi>
          <ArrowRight aria-hidden="true" className="ms-auto text-muted-foreground rtl:-scale-x-100" />
        </Button>
      </div>
      {expanded && <FolderBranch id={id} entry={entry} depth={depth + 1} {...actions} />}
    </li>
  )
}

function FolderBranch({ id, entry, depth = 1, read, ...actions }: RowProps & { id: string }) {
  const { t } = useTranslation("schedule")
  const [request, setRequest] = useState<{ previous?: FolderPage } | null>({})
  const [page, setPage] = useState<FolderPage>()
  const [issue, setIssue] = useState<ReturnType<typeof folderReadIssue>>()
  const group = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const action = useRef<HTMLButtonElement>(null)
  const nextFocus = useRef<number | null>(null)

  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    const { signal } = controller
    void readFolderBranch(read, entry.path, request.previous, signal).then(result => {
      if (signal.aborted) return
      setPage(result)
      setRequest(null)
    }, error => {
      if (signal.aborted) return
      setIssue(folderReadIssue(error))
      setRequest(null)
    })
    return () => controller.abort()
  }, [read, entry.path, request])

  useLayoutEffect(() => {
    if (request || nextFocus.current === null) return
    const index = nextFocus.current
    nextFocus.current = null
    if (document.activeElement !== group.current) return
    const firstNew = list.current?.children[index]?.querySelector<HTMLButtonElement>("button[aria-expanded]")
    const target = firstNew ?? action.current
    target?.focus()
  }, [request])

  function load(keyboard: boolean) {
    const previous = issue ? undefined : page
    if (keyboard) {
      nextFocus.current = previous?.entries.length ?? 0
      group.current?.focus({ preventScroll: true })
    }
    if (issue) setPage(undefined)
    setIssue(undefined)
    setRequest({ previous })
  }

  return (
    <div ref={group} id={id} role="group" aria-label={entry.name} tabIndex={-1} aria-busy={!!request}>
      {!!page?.entries.length && (
        <ul ref={list} aria-label={entry.name}>
          {page.entries.map(child => (
            <DeviceFolderRow key={child.path} entry={child} depth={depth} read={read} {...actions} />
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground empty:hidden"
        style={{ paddingInlineStart: Math.min(depth, 6) * 12 + 36 }}>
        {request ? (
          <span role="status" className="flex h-8 items-center"><Spinner small /><span className="sr-only">{t("loading")}</span></span>
        ) : issue || page?.nextOffset != null ? (
          <>
            {issue && <span role="alert" className="text-destructive">{t("folderPicker." + issue)}</span>}
            <Button ref={action} type="button" variant="ghost" size="sm" disabled={actions.disabled}
              onClick={event => load(event.detail === 0)}>{t(issue ? "retry" : "folderPicker.more")}</Button>
          </>
        ) : !page?.entries.length && <span role="status" className="py-2">{t("folderPicker.empty")}</span>}
      </div>
    </div>
  )
}
