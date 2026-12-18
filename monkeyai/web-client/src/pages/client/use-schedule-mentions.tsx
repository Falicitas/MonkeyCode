import { useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type RefObject } from "react"
import { useTranslation } from "react-i18next"
import { ChevronRight, File, Folder } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent } from "@/components/ui/popover"
import { Spinner } from "@/components/ui/spinner"
import {
  beginScheduleMention, completeScheduleMention, scheduleMentionQuery, scheduleMentionSearch,
  type MentionResult, type scheduleMentionSource,
} from "@/lib/schedule-mentions"

export function useScheduleMentions({ input, text, cursor, files, enabled, position, close, placement }: {
  input: RefObject<HTMLTextAreaElement | null>
  placement: Pick<ComponentProps<typeof PopoverContent>, "side" | "sideOffset" | "style">
  text: string
  cursor: [number, number]
  files: ReturnType<typeof scheduleMentionSource>
  enabled: boolean
  position: (edit: { text: string; caret: number }, focus: boolean) => void
  close: () => void
}) {
  const { t, i18n } = useTranslation("schedule")
  const id = useId()
  const list = useRef<HTMLDivElement>(null)
  const [index, select] = useState(0)
  const [attempt, retry] = useState(0)
  const [result, setResult] = useState<MentionResult | null>()
  const token = files && enabled ? scheduleMentionQuery(text, ...cursor) : null
  const query = token?.query
  const device = token && files?.device, cwd = token && files?.cwd
  const search = useMemo(() => device && cwd ? scheduleMentionSearch(device, cwd) : undefined, [device, cwd])
  // 浮层退出动画期间旧按钮可能还挂在 DOM 上。文字相同也不能把旧项目的候选插入新草稿。
  const owner = useMemo(() => ({}), [search, text, token?.start, token?.end, attempt])
  const active = useRef<typeof owner>(undefined)
  useLayoutEffect(() => {
    active.current = owner
    return () => { active.current = undefined }
  }, [owner])
  useLayoutEffect(() => {
    setResult(undefined)
    select(0)
    if (query !== undefined && search) return search(query, setResult)
  }, [search, query, attempt])
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" })
  }, [index, result])

  const entries = result?.entries ?? []
  const waiting = result === undefined
  function choose(entry: MentionResult["entries"][number]) {
    if (active.current !== owner || !token || !files || files.device.connectionSignal?.aborted || input.current?.value !== text) return
    position(completeScheduleMention(text, token, entry), true)
  }
  function handle(key: string) {
    if (entries.length && (key === "ArrowDown" || key === "ArrowUp")) {
      select((index + (key === "ArrowDown" ? 1 : -1) + entries.length) % entries.length)
      return true
    }
    if (key !== "Enter" && key !== "Tab") return false
    if (entries[index]) choose(entries[index])
    else if (result === null && key === "Enter") retry(n => n + 1)
    else return query === ""
    return true
  }
  const popup = token && <Popover open modal={false} onOpenChange={value => { if (!value) close() }}>
    <PopoverContent anchor={input} {...placement} align="start" initialFocus={false} finalFocus={false} aria-label={t("projectMenu.mention")}
      className="w-[min(380px,var(--anchor-width),var(--available-width))] gap-1 overflow-y-auto overscroll-contain rounded-xl p-1.5"
      onMouseDown={e => e.preventDefault()}>
      <div className="px-2 py-1 text-xs text-muted-foreground">{t("projectMenu.files")}</div>
      <div id={id} ref={list} role="listbox" aria-label={t("projectMenu.files")} aria-busy={waiting} className="overflow-y-auto overscroll-contain [&:not(:empty)]:min-h-10">
        {entries.map((entry, i) => {
          const slash = entry.path.lastIndexOf("/")
          const directory = entry.kind === "directory"
          const Icon = directory ? Folder : File
          return <Button key={entry.path} type="button" variant="ghost" size="sm" role="option" id={id + "-" + i}
            tabIndex={-1} aria-selected={index === i} title={entry.path} onMouseMove={() => select(i)} onClick={() => choose(entry)}
            className="w-full justify-start gap-2 px-2 font-normal aria-selected:bg-muted">
            <Icon aria-hidden="true" />
            <bdi className="truncate">{entry.path.slice(slash + 1)}{directory && "/"}</bdi>
            {slash > 0 && <bdi className="max-w-[45%] truncate text-xs text-muted-foreground">{entry.path.slice(0, slash)}</bdi>}
            {directory && <ChevronRight aria-hidden="true" className="ms-auto text-muted-foreground rtl:rotate-180" />}
          </Button>
        })}
      </div>
      {!entries.length && <div role="status" className="flex flex-wrap items-center justify-center gap-2 p-2 text-sm text-muted-foreground">
        {waiting ? <><Spinner small />{t("projectMenu.searching")}</> : result === null ? <>{t("projectMenu.searchFailed")}
          <Button type="button" size="xs" variant="outline" onClick={() => retry(n => n + 1)}>{t("retry")}</Button>
        </> : t("projectMenu.noMatch")}
      </div>}
      {result?.partialCount !== undefined && <div className="border-t px-2 py-1 text-xs text-muted-foreground">
        {t("projectMenu.partial", { indexed: result.partialCount.toLocaleString(i18n.language) })}
      </div>}
    </PopoverContent>
  </Popover>
  return {
    popup, menu: token ? { waiting, handle } : undefined,
    controls: token ? id : undefined, active: token && entries[index] ? id + "-" + index : undefined,
    start: files ? () => position(beginScheduleMention(text, cursor[0]), true) : undefined,
  }
}
