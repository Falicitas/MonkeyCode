import { useEffect, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowLeft01Icon, ArrowRight01Icon, Cancel01Icon, RefreshIcon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import type { DeviceChannel } from "@/lib/device-connection"
import type { DesignCategory } from "@/lib/device-design"
import type { DesignResource } from "@/lib/design-resources"
import { templatePage, templateDetail, type DesignTemplate } from "@/lib/design-templates"
import { CylinderCarousel, type CylinderCarouselHandle } from "./design-cylinder"

type Read = NonNullable<DeviceChannel["readDesign"]>
type Props = {
  read: Read
  category: DesignCategory
  selected?: DesignResource<"template">
  disabled: boolean
  onSelect: (item?: DesignTemplate) => void
}

function useMedia(read: Read, address?: string) {
  const [lease, setLease] = useState<{ address: string; url: string }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!address || attempt > 1) return
    const controller = new AbortController()
    void read("design_resource_media", { url: address, refresh: attempt > 0 }, controller.signal).then(result => {
      if (!controller.signal.aborted && typeof result.url === "string" && new URL(result.url).protocol === "https:")
        setLease({ address, url: result.url })
    }).catch(() => {})
    return () => controller.abort()
  }, [read, address, attempt])
  return {
    src: lease && lease.address === address ? lease.url : undefined,
    retry: () => { setLease(undefined); setAttempt(n => n + 1) },
  }
}

function Cover({ item, read, detail = false }: { item: DesignTemplate; read: Read; detail?: boolean }) {
  const [hover, setHover] = useState(false)
  const image = useMedia(read, item.previewUrl)
  const video = useMedia(read, detail || hover ? item.previewVideoUrl : undefined)
  const fit = detail ? "size-full object-contain" : "size-full object-cover"
  return (
    <span className="flex size-full items-center justify-center overflow-hidden bg-muted"
      onMouseEnter={() => setHover(!matchMedia("(prefers-reduced-motion: reduce)").matches)} onMouseLeave={() => setHover(false)}>
      {video.src ? <video className={fit} src={video.src} poster={image.src} controls={detail} muted loop playsInline
        autoPlay={!detail || !matchMedia("(prefers-reduced-motion: reduce)").matches} onError={video.retry} />
        : image.src ? <img alt="" className={fit} src={image.src} referrerPolicy="no-referrer" draggable={false} onError={image.retry} />
        : <span className="line-clamp-3 whitespace-normal break-words px-2 text-center text-xs text-muted-foreground">{item.name}</span>}
    </span>
  )
}

function Detail({ read, item, disabled, close, onUse }: {
  read: Read; item: DesignTemplate; disabled: boolean; close: () => void; onUse: (item: DesignTemplate) => void
}) {
  const [detail, setDetail] = useState<DesignTemplate>()
  const [failed, setFailed] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setFailed(false)
    void templateDetail(read, item, controller.signal).then(value => {
      if (!controller.signal.aborted) setDetail(value)
    }, () => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [read, item, attempt])
  return (
    <Dialog open onOpenChange={open => { if (!open) close() }}>
      <DialogContent className="max-h-[calc(100dvh-24px)] gap-0 overflow-hidden p-0 sm:max-w-[min(960px,calc(100vw-32px))] md:grid-cols-[minmax(0,1fr)_minmax(280px,360px)]">
        <div className="h-[38dvh] min-w-0 md:h-[min(72dvh,660px)]"><Cover read={read} item={detail ?? item} detail /></div>
        <div className="flex max-h-[50dvh] min-w-0 flex-col gap-4 p-5 md:max-h-[min(72dvh,660px)] md:pt-12">
          <DialogTitle className="break-words leading-snug">{detail?.name ?? item.name}</DialogTitle>
          {failed ? <Button type="button" variant="outline" onClick={() => retry(n => n + 1)}>
            <HugeiconsIcon icon={RefreshIcon} size={16} />重新加载详情
          </Button> : !detail ? <Spinner /> : <DialogDescription className="min-h-0 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words">
            {detail.examplePrompt}
          </DialogDescription>}
          <Button type="button" className="mt-auto" disabled={disabled || !detail} onClick={() => detail && onUse(detail)}>使用这个模板</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

const empty = { items: [] as DesignTemplate[], next: 1, done: false, failed: false, index: 0 }

export function DesignExamples({ category, read, selected, disabled, onSelect }: Props) {
  const carousel = useRef<CylinderCarouselHandle>(null)
  const [state, setState] = useState({ ...empty, read })
  const [detail, setDetail] = useState<DesignTemplate>()
  if (state.read !== read) {
    setState({ ...empty, read })
    setDetail(undefined)
  }
  const { items, index, done, failed, next } = state
  const page = !done && !failed && index + 6 >= items.length ? next : 0
  useEffect(() => {
    if (!page) return
    const controller = new AbortController()
    void templatePage(read, category, page, items, controller.signal).then(result => {
      if (!controller.signal.aborted) setState(prev => ({ ...prev, ...result, next: page + 1 }))
    }, () => { if (!controller.signal.aborted) setState(prev => ({ ...prev, failed: true })) })
    return () => controller.abort()
  }, [read, page, category, items])
  const ratio = category === "prototype" ? 3 / 2 : category === "pptx" || category === "video" ? 16 / 9 : 4 / 5
  const [height, setHeight] = useState(240)
  const section = useRef<HTMLElement>(null)
  useEffect(() => {
    const el = section.current, home = el?.closest<HTMLElement>(".dw-home")
    if (!el || !home) return
    const measure = () => {
      const used = el.getBoundingClientRect().top - home.getBoundingClientRect().top + home.scrollTop
      setHeight(Math.max(96, Math.floor(home.clientHeight - used - 128)))
    }
    const observer = new ResizeObserver(measure)
    observer.observe(home)
    if (el.parentElement) observer.observe(el.parentElement)
    measure()
    return () => observer.disconnect()
  }, [])
  return (
    <section ref={section} className="mt-8 min-w-0 [overflow-anchor:none]" aria-label="设计案例">
      <header className="mb-3 flex min-h-8 items-center gap-3">
        <h3 className="shrink-0 text-sm font-semibold">设计案例</h3>
        {selected && <Button variant="secondary" size="sm" className="min-w-0 shrink" type="button" disabled={disabled}
          aria-label={"移除模板：" + selected.name} onClick={() => onSelect()}>
          <span className="truncate">{selected.name}</span><HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" />
        </Button>}
        <a className="ml-auto shrink-0 text-sm text-muted-foreground hover:text-foreground" href="https://design-prompt.app.baizhi.cloud/catalog/templates" target="_blank" rel="noreferrer">更多</a>
      </header>
      {items.length > 0 ? <>
        <CylinderCarousel ref={carousel} variant="convex" itemSize={168} itemAspectRatio={ratio} minScale={0.62}
          height={height} aria-label="设计案例" onIndexChange={index => setState(prev => ({ ...prev, index }))}>
          {items.map((item, i) => (
            <Button key={item.ref.id} type="button" variant="ghost" aria-label={item.name} disabled={disabled}
              aria-pressed={selected?.ref.digest === item.ref.digest && selected.ref.id === item.ref.id}
              className="size-full overflow-hidden rounded-xl border-border p-0 hover:border-foreground/50 hover:shadow-md aria-pressed:ring-2 aria-pressed:ring-foreground aria-pressed:ring-offset-2"
              onClick={() => setDetail(item)}>
              {Math.min(Math.abs(i - index), items.length - Math.abs(i - index)) <= 4 && <Cover item={item} read={read} />}
            </Button>
          ))}
        </CylinderCarousel>
        <div className="mt-2 flex items-center justify-center gap-2 text-sm">
          <Button type="button" size="icon-sm" variant="ghost" aria-label="上一个案例" disabled={!index && items.length <= 6} onClick={() => carousel.current?.rollBy(-1)}>
            <HugeiconsIcon icon={ArrowLeft01Icon} aria-hidden="true" />
          </Button>
          <span className="max-w-[65%] truncate" aria-live="polite">{items[index]?.name}</span>
          <Button type="button" size="icon-sm" variant="ghost" aria-label="下一个案例" disabled={index === items.length - 1 && items.length <= 6} onClick={() => carousel.current?.rollBy(1)}>
            <HugeiconsIcon icon={ArrowRight01Icon} aria-hidden="true" />
          </Button>
        </div>
      </> : !failed && <div role="status" className="flex h-24 items-center justify-center text-sm text-muted-foreground">
        {done ? "暂无案例" : <Spinner />}
      </div>}
      {failed && <Button variant="outline" className="mx-auto flex" type="button" onClick={() => setState(prev => ({ ...prev, failed: false }))}>
        <HugeiconsIcon icon={RefreshIcon} />重新加载案例
      </Button>}
      {detail && <Detail read={read} item={detail} disabled={disabled} close={() => setDetail(undefined)} onUse={item => {
        onSelect(item)
        setDetail(undefined)
      }} />}
    </section>
  )
}
