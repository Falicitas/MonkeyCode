import { useEffect, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Layers01Icon, PaintBoardIcon, RefreshIcon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Spinner } from "@/components/ui/spinner"
import ids from "@/assets/design-style-ids.json"
import thumbs from "@/assets/design-style-thumbs.jpg"
import type { DeviceChannel } from "@/lib/device-connection"
import { cachedPickerOptions, contexts, loadPickerOptions, type DesignOption, type DesignResource, type ResourceKind, type StyleContext } from "@/lib/design-resources"

type Read = NonNullable<DeviceChannel["readDesign"]>
type Props = {
  read: Read
  kind: ResourceKind
  selected?: DesignResource
  context?: StyleContext
  disabled: boolean
  onSelect: (kind: ResourceKind, item?: DesignResource) => void
}

export function DesignPreview({ item, read }: { item: DesignResource & { previewUrl?: string }; read: Read }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [url, setUrl] = useState("")
  const [attempt, setAttempt] = useState(0)
  const preview = item.previewUrl
  const index = item.ref.kind === "style" && (!preview || preview.startsWith("/design-styles/")) ? ids.indexOf(item.ref.id) : -1
  useEffect(() => {
    if (index >= 0 || !preview || !ref.current || attempt > 1) return
    const controller = new AbortController()
    const { signal } = controller
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      observer.disconnect()
      void read("design_resource_media", { url: preview, refresh: attempt > 0 }, signal).then(result => {
        if (!signal.aborted && typeof result.url === "string" && new URL(result.url).protocol === "https:") setUrl(result.url)
      }).catch(() => {})
    })
    observer.observe(ref.current)
    return () => { observer.disconnect(); controller.abort() }
  }, [preview, read, attempt, index])
  return (
    <span ref={ref} aria-hidden="true" className="flex aspect-[4/3] h-full shrink-0 items-center justify-center overflow-hidden rounded bg-muted"
      style={index < 0 ? undefined : {
        backgroundImage: "url(" + thumbs + ")", backgroundSize: "1200% 800%",
        backgroundPosition: (index % 12) * 100 / 11 + "% " + Math.floor(index / 12) * 100 / 7 + "%",
      }}>
      {index >= 0 ? null : url ? (
        <img alt="" src={url} referrerPolicy="no-referrer" className="size-full object-cover"
          onError={() => { setUrl(""); setAttempt(n => n + 1) }} />
      ) : item.colors?.length ? item.colors.map((color, i) => (
        <i key={i} className="h-full flex-1" style={{ backgroundColor: color }} />
      )) : <HugeiconsIcon icon={item.ref.kind === "style" ? PaintBoardIcon : Layers01Icon} size={15} />}
    </span>
  )
}

function ResourceList({ read, kind, context, selected, choose }: Pick<Props, "read" | "kind" | "context" | "selected"> & {
  choose: (item?: DesignOption) => void
}) {
  const [loaded, setLoaded] = useState<{ read: Read; kind: ResourceKind; options: Awaited<ReturnType<typeof loadPickerOptions>> }>()
  const options = loaded?.read === read && loaded.kind === kind ? loaded.options : cachedPickerOptions(read, kind)
  const [retry, setRetry] = useState(0)
  const [filter, setFilter] = useState(context)
  const [query, setQuery] = useState("")
  useEffect(() => {
    const controller = new AbortController()
    void loadPickerOptions(read, kind, controller.signal).then(result => {
      if (controller.signal.aborted) return
      const cached = cachedPickerOptions(read, kind)
      setLoaded({ read, kind, options: result.failed && cached ? { ...cached, failed: true } : result })
    }).catch(() => {
      if (!controller.signal.aborted) setLoaded({ read, kind, options: { items: cachedPickerOptions(read, kind)?.items ?? [], failed: true } })
    })
    return () => controller.abort()
  }, [read, kind, retry])
  const term = query.normalize("NFKC").toLowerCase().trim()
  const visible = options?.items.filter(item => (!filter || item.context === filter) && item.search.includes(term))
  const label = kind === "style" ? "风格" : "设计系统"
  return <>
    <Input type="search" placeholder={"搜索" + label} aria-label={"搜索" + label} value={query}
      onChange={event => setQuery(event.target.value)} className="shrink-0" />
    {kind === "style" && <div className="flex flex-wrap gap-1" role="group" aria-label="风格类型">
      {[undefined, ...Object.keys(contexts) as StyleContext[]].map(key => (
        <Button key={key ?? "all"} type="button" size="xs" variant={filter === key ? "secondary" : "ghost"}
          aria-pressed={filter === key} onClick={() => { setFilter(key); setQuery("") }}>
          {key ? contexts[key] : "全部"}
        </Button>
      ))}
    </div>}
    <div className="grid min-h-0 grid-cols-1 gap-1 overflow-y-auto overscroll-contain p-1 min-[440px]:grid-cols-2" aria-busy={!options}>
      {!options && <div role="status" aria-label="加载中" className="col-span-full mx-auto my-3"><Spinner /></div>}
      {visible?.map(item => (
        <Button key={item.ref.id} type="button" variant="ghost" aria-pressed={selected?.ref.id === item.ref.id}
          className="h-14 w-full min-w-0 justify-start gap-2 rounded-lg p-2 text-left aria-pressed:bg-muted aria-pressed:ring-1 aria-pressed:ring-ring"
          onClick={() => choose(item)}>
          <DesignPreview item={item} read={read} />
          <span className="min-w-0"><span className="block truncate">{item.name}</span>
            <span className="block truncate text-xs font-normal text-muted-foreground">{item.description}</span></span>
        </Button>
      ))}
      {options && !visible?.length && !options.failed && <span role="status" className="col-span-full py-3 text-center text-muted-foreground">无匹配项</span>}
      {options?.failed && <Button type="button" size="sm" variant="ghost" className="col-span-full" onClick={() => setRetry(n => n + 1)}>
        <HugeiconsIcon icon={RefreshIcon} size={14} />重新加载{label}
      </Button>}
    </div>
    {selected && <Button type="button" variant="ghost" size="sm" onClick={() => choose()}>清除{label}</Button>}
  </>
}

export function DesignResourcePicker({ read, kind, context, selected, disabled, onSelect }: Props) {
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState<{ read: Read; item: DesignOption }>()
  const current = preview?.read === read && preview.item.ref.digest === selected?.ref.digest ? preview.item : selected
  const label = kind === "style" ? "风格" : "设计系统"
  useEffect(() => { setOpen(false) }, [read, context, disabled])
  return (
    <Popover open={open && !disabled} onOpenChange={setOpen}>
      <PopoverTrigger disabled={disabled} aria-label={selected ? label + "：" + selected.name : label}
        render={<Button type="button" size="xs" variant="ghost" className="dc-chip dc-design-resource" />}>
        {current ? <span className="h-[18px]"><DesignPreview key={current.ref.digest} item={current} read={read} /></span> : (
          <HugeiconsIcon icon={kind === "style" ? PaintBoardIcon : Layers01Icon} size={14} strokeWidth={1.6} aria-hidden="true" />
        )}
        <span className="dc-design-name max-w-24">{selected?.name ?? label}</span>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={8} aria-label={"选择" + label}
        collisionAvoidance={{ side: "none", align: "shift", fallbackAxisSide: "none" }}
        className="max-h-[min(420px,var(--available-height))] w-[min(440px,calc(100vw-24px))] gap-2 overflow-y-auto rounded-xl p-3">
        <ResourceList read={read} kind={kind} context={context} selected={selected} choose={item => {
          if (!disabled) {
            setPreview(item ? { read, item } : undefined)
            onSelect(kind, item)
          }
          setOpen(false)
        }} />
      </PopoverContent>
    </Popover>
  )
}
