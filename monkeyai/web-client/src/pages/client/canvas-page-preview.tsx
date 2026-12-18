import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { ChevronLeft, ChevronRight, Globe, Monitor, Presentation, RotateCw, Smartphone } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { orderedPages, pageFrame, pageTarget, pageTurn, readPageMarkers, type CanvasPage, type PageMarker } from "@/lib/canvas-pages"
import { loadPageDocument } from "@/lib/canvas-page-document"
import type { DeviceChannel } from "@/lib/device-connection"
import type { CanvasItem } from "@/lib/device-canvas"
import { CanvasMediaPreview } from "./canvas-media-preview"

type Context = { channel: DeviceChannel; session: string; deck: boolean }

function PageFrame({ channel, session, page, deck, mobile }: Context & { page: CanvasPage; mobile: boolean }) {
  const stage = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [content, setContent] = useState<string>()
  const [error, setError] = useState("")
  useLayoutEffect(() => {
    const el = stage.current!
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight })
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    measure()
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setContent(undefined)
    setError("")
    void loadPageDocument(channel, session, page, deck, signal).then(html => {
      if (!signal.aborted) setContent(html)
    }, reason => {
      if (signal.aborted) return
      controller.abort()
      setError(reason instanceof Error ? reason.message : "页面读取失败")
    })
    return () => controller.abort()
  }, [channel, session, page.id, page.source, deck])
  const frame = pageFrame(page, size.width, size.height, deck, mobile)
  return <div ref={stage} tabIndex={0} role="region" aria-label={page.title}
    className="relative grid min-h-0 min-w-0 flex-1 place-items-center overflow-hidden rounded-lg bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring">
    {error ? <p role="alert" className="max-w-full break-words p-4 text-sm text-destructive">{error}</p>
      : content && size.width && size.height ? <iframe title={page.title} srcDoc={content} sandbox="" referrerPolicy="no-referrer"
          tabIndex={deck ? -1 : 0} className="absolute origin-top-left border-0 bg-white shadow-sm"
          style={{ width: frame.width, height: frame.height, left: frame.left, top: frame.top,
            transform: "scale(" + frame.scale + ")", pointerEvents: deck ? "none" : undefined }} />
      : <span role="status" aria-label="读取页面"><Spinner /></span>}
  </div>
}

type Props = Context & {
  pages: CanvasPage[]; revision: number; open: boolean; chosen?: string
  onOpenChange: (open: boolean) => void; onChoose: (id: string) => void
  thumbnail: (item: CanvasItem) => ReactNode
}

export function CanvasPagePreview({ channel, session, deck, pages, revision, open, chosen, onOpenChange, onChoose, thumbnail }: Props) {
  const [mobile, setMobile] = useState(false)
  const [refresh, reload] = useState(0)
  const [order, setOrder] = useState<{ key: string; markers: Map<string, PageMarker> }>()
  const currentThumb = useRef<HTMLButtonElement>(null)
  const key = JSON.stringify([session, revision, refresh, pages.map(p => [p.id, p.source, p.slideIndex])])
  useEffect(() => {
    if (!open || !deck || pages.length < 2 || pages.every(p => p.slideIndex !== undefined)) return
    const controller = new AbortController()
    void readPageMarkers(channel, session, pages, controller.signal).then(markers => {
      if (!controller.signal.aborted) setOrder({ key, markers })
    }).catch(() => { /* 保留已声明的页序和画布位置。 */ })
    return () => controller.abort()
  }, [open, deck, channel, key])
  const list = useMemo(() => deck && order?.key === key ? orderedPages(pages, true, order.markers) : pages, [deck, pages, order, key])
  const page = pageTarget(list, chosen)
  const index = page ? list.indexOf(page) : -1
  useEffect(() => {
    if (open) currentThumb.current?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [open, page?.id, index])
  function step(delta: number) {
    const next = list[index + delta]
    if (next) onChoose(next.id)
  }
  const title = deck ? "幻灯片预览" : "网页预览"
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogTrigger aria-label={title} render={<Button type="button" variant="outline" size="sm" className="absolute right-3 top-3 rounded-xl shadow-sm" />}>
      {deck ? <Presentation /> : <Globe />}预览
    </DialogTrigger>
    {open && <DialogContent className="flex h-[min(92dvh,960px)] min-w-0 flex-col gap-3 overflow-hidden p-3 sm:max-w-[min(94vw,1480px)]"
      onPointerDown={e => e.stopPropagation()} onKeyDown={e => {
        if (e.defaultPrevented || e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey ||
          !(e.target instanceof Element) || !e.currentTarget.contains(e.target) ||
          e.target.closest('input,textarea,select,[contenteditable=true],[role=combobox],[role=listbox]') ||
          (e.key === " " && e.target.closest("button"))) return
        const delta = pageTurn(e.key, deck)
        if (delta) { e.preventDefault(); step(delta) }
      }}>
      <DialogTitle className="sr-only">{title}</DialogTitle>
      <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-1 pr-10">
        <div role="group" aria-label="页面导航" className="flex min-w-0 flex-1 basis-44 items-center gap-1 sm:max-w-md">
          <Button size="icon" variant="ghost" aria-label="上一页" disabled={index <= 0} onClick={() => step(-1)}><ChevronLeft /></Button>
          <Select value={page?.id ?? null} onValueChange={id => { if (id) onChoose(id) }}>
            <SelectTrigger size="sm" aria-label="选择页面" className="min-w-0 flex-1">
              <SelectValue className="min-w-0"><span className="truncate" aria-live="polite">{page ? (index + 1) + " / " + list.length + " · " + page.title : title}</span></SelectValue>
            </SelectTrigger>
            <SelectContent className="max-w-[min(24rem,80vw)]">
              {list.map((item, i) => <SelectItem key={item.id} value={item.id}><span className="truncate">{i + 1} · {item.title}</span></SelectItem>)}
            </SelectContent>
          </Select>
          <Button size="icon" variant="ghost" aria-label="下一页" disabled={index >= list.length - 1} onClick={() => step(1)}><ChevronRight /></Button>
        </div>
        <div className="ml-auto flex items-center gap-1">
          {!deck && <div role="group" aria-label="网页视口" className="flex rounded-lg bg-muted p-0.5">
            <Button size="icon-sm" variant="ghost" aria-label="桌面宽度" aria-pressed={!mobile} className="aria-pressed:bg-background" onClick={() => setMobile(false)}><Monitor /></Button>
            <Button size="icon-sm" variant="ghost" aria-label="手机宽度" aria-pressed={mobile} className="aria-pressed:bg-background" onClick={() => setMobile(true)}><Smartphone /></Button>
          </div>}
          {page && <CanvasMediaPreview key={page.id} item={page} channel={channel} session={session} scale={1} snapshotButton />}
          <Button size="icon" variant="ghost" aria-label="刷新页面" disabled={!page} onClick={() => reload(n => n + 1)}><RotateCw /></Button>
        </div>
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col-reverse gap-2 sm:flex-row">
        {(deck || !page) && <ol aria-label={deck ? "幻灯片列表" : "网页列表"} className={page
          ? "flex shrink-0 gap-1 overflow-auto overscroll-contain p-1 sm:w-40 sm:flex-col"
          : "grid w-full grid-cols-2 content-start gap-2 overflow-auto p-1 sm:grid-cols-3 lg:grid-cols-4"}>
          {list.map((item, i) => <li key={item.id} className={page ? "w-28 shrink-0 sm:w-full" : "min-w-0"}>
            <button type="button" ref={item === page ? currentThumb : undefined} aria-current={item === page ? "page" : undefined}
              className="grid w-full min-w-0 gap-1 rounded-lg border border-transparent p-1 text-left hover:bg-muted aria-[current=page]:border-primary aria-[current=page]:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => onChoose(item.id)}>
              <span className="block aspect-video w-full min-w-0 overflow-hidden rounded border">{thumbnail(item)}</span>
              <span className="truncate text-xs tabular-nums">{i + 1} · {item.title}</span>
            </button>
          </li>)}
        </ol>}
        {page && <PageFrame key={JSON.stringify([session, page.id, page.source, revision, refresh])}
          channel={channel} session={session} page={page} deck={deck} mobile={mobile} />}
      </div>
    </DialogContent>}
  </Dialog>
}
