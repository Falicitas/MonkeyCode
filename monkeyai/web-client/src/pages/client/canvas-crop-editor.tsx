import { Fragment, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react"
import { ChevronDown, Crop, Grid3X3, PenTool, RotateCcw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { canvasMedia, loadCanvasMedia } from "@/lib/canvas-media"
import { cropRatio, cropRatios, dragCrop, fitCrop, handles, imageDelta, initialCrop, validCrop, type CropBox, type CropHandle, type CropRatio } from "@/lib/canvas-crop"
import { itemBounds } from "@/lib/canvas-navigation"
import type { CanvasItem } from "@/lib/device-canvas"
import type { DeviceChannel } from "@/lib/device-connection"
import { CanvasImageContent } from "./canvas-image-tools"
import { PenSelection, PenToolbar, type PenControls } from "./canvas-pen-selection"
import { validPenPath, type PenPath } from "@/lib/canvas-pen"
import type { CutoutMode, CutoutSelection } from "@/lib/canvas-crop"
import { evenGrid, gridCount, gridPixels } from "@/lib/canvas-grid"
import { GridPicker, GridSelection, type GridControls } from "./canvas-grid-selection"

const ratios = Object.keys(cropRatios) as CropRatio[]
const points = Object.keys(handles) as (keyof typeof handles)[]
const percent = (n: number) => n * 100 + "%"
type Gesture = { id: number; handle: CropHandle; x: number; y: number; box: CropBox; scale: number }

function CropSurface({ item, url, box, ratio, disabled, onChange, onError, onLoad, pen, grid }: {
  item: CanvasItem; url: string; box: CropBox; ratio: number; disabled: boolean
  pen?: PenControls
  grid?: GridControls
  onChange: (value: CropBox) => void; onError: () => void; onLoad: (image: HTMLImageElement) => void
}) {
  const stage = useRef<HTMLDivElement>(null)
  const drag = useRef<Gesture | null>(null)
  const [scale, setScale] = useState(0)
  const bounds = itemBounds(item)
  useLayoutEffect(() => {
    const el = stage.current!
    function resize() {
      setScale(Math.min(Math.max(1, el.clientWidth - 44) / bounds.width, Math.max(1, el.clientHeight - 44) / bounds.height))
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    return () => observer.disconnect()
  }, [bounds.width, bounds.height])
  function start(event: PointerEvent, handle: CropHandle) {
    event.stopPropagation()
    if (disabled || drag.current || !event.isPrimary || event.button !== 0 || !stage.current) return
    const el = stage.current, zoom = el.getBoundingClientRect().width / el.clientWidth
    if (!Number.isFinite(zoom) || zoom <= 0 || !scale) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, handle, box, scale: scale * zoom }
  }
  function update(event: PointerEvent) {
    const current = drag.current
    if (disabled || current?.id !== event.pointerId) return
    const delta = imageDelta(item, event.clientX - current.x, event.clientY - current.y, current.scale)
    onChange(dragCrop(current.box, current.handle, delta, ratio))
  }
  function cancel(event: PointerEvent) {
    if (drag.current?.id !== event.pointerId) return
    onChange(drag.current.box)
    drag.current = null
  }
  return <div ref={stage} className="relative grid min-h-0 flex-1 place-items-center overflow-hidden rounded-lg bg-muted/70">
    <div className="absolute" style={{ width: item.width * scale, height: item.height * scale, transform: "rotate(" + item.rotation + "deg)" }}>
      <CanvasImageContent item={item} url={url} onError={onError} onLoad={onLoad} />
      <div className="absolute inset-0 touch-none select-none" style={{ transform: "scale(" + (item.flipX ? -1 : 1) + "," + (item.flipY ? -1 : 1) + ")" }}
        onPointerMove={update} onPointerCancel={cancel} onLostPointerCapture={cancel}
        onPointerUp={event => { if (drag.current?.id === event.pointerId) { update(event); drag.current = null } }}
        onKeyDown={event => {
          if (disabled || event.ctrlKey || event.metaKey || event.altKey || !event.key.startsWith("Arrow")) return
          const handle = (event.target as HTMLElement).dataset.handle as CropHandle | undefined
          if (!handle) return
          event.preventDefault()
          const step = event.shiftKey ? 10 : 1
          const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0
          const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0
          onChange(dragCrop(box, handle, imageDelta(item, dx, dy, 1), ratio))
        }}>
        {grid ? <GridSelection grid={grid} item={item} scale={scale} disabled={disabled} />
        : pen ? <PenSelection pen={pen} width={item.width * scale} height={item.height * scale} disabled={disabled} /> : <>
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          <div className="dc-crop-guide" style={{ left: percent(box.x), top: percent(box.y), width: percent(box.width), height: percent(box.height) }} />
        </div>
        <div className="absolute" style={{ left: percent(box.x), top: percent(box.y), width: percent(box.width), height: percent(box.height) }}>
          <button type="button" className="absolute inset-0 cursor-move touch-none focus-visible:ring-2" aria-label="移动裁剪框"
            data-handle="move" disabled={disabled} onPointerDown={e => start(e, "move")} />
          {points.map(handle => <button type="button" key={handle} aria-label={"调整裁剪框：" + handles[handle]}
            data-handle={handle} className="dc-crop-handle" disabled={disabled} onPointerDown={e => start(e, handle)}
            style={{ left: handle.includes("w") ? 0 : handle.includes("e") ? "100%" : "50%",
              top: handle.includes("n") ? 0 : handle.includes("s") ? "100%" : "50%", cursor: handle + "-resize" }} />)}
        </div>
        </>}
      </div>
    </div>
  </div>
}

export function CanvasCropEditor({ channel, session, item, mode, available, checking, canFit, onCheck, onSave, onClose }: {
  channel: DeviceChannel; session: string; item: CanvasItem; available: boolean
  mode: CutoutMode; canFit: (count: number) => boolean
  checking: boolean; onCheck: () => void
  onSave: (selection: CutoutSelection) => Promise<boolean>; onClose: () => void
}) {
  const [box, setBox] = useState(initialCrop)
  const [path, setPath] = useState<PenPath>({ anchors: [], closed: false })
  const [moving, setMoving] = useState(false)
  const pen: PenControls | undefined = mode === "pen" ? {
    path, moving, toggle: () => setMoving(value => !value),
    change: next => { setPath(next); if (!next.anchors.length) setMoving(false) },
    undo: () => { setPath(prev => ({ anchors: prev.anchors.slice(0, -1), closed: false })); setMoving(false) },
  } : undefined
  const [lines, setLines] = useState(() => evenGrid())
  const grid = mode === "grid" ? { value: lines, change: setLines } : undefined
  const label = grid ? "宫格切图" : pen ? "钢笔抠图" : "裁剪"
  const [preset, setPreset] = useState<CropRatio>("自定义")
  const [url, setUrl] = useState("")
  const [natural, setNatural] = useState<{ width: number; height: number }>()
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const [attempt, retry] = useState(0)
  const lock = useRef(false)
  const ratio = cropRatio(item, preset)
  const blocked = !available || saving || failed || !natural
  const cannotSave = blocked || (grid ? !gridPixels(item, lines, natural) || !canFit(gridCount(lines))
    : pen ? !validPenPath(path) : !validCrop(box))
  useEffect(() => {
    const media = canvasMedia(item)
    if (!media || media.previewOnly || media.kind !== "image") { setFailed(true); return }
    const controller = new AbortController()
    let resource = ""
    setFailed(false)
    setUrl("")
    setNatural(undefined)
    void loadCanvasMedia(channel, session, media, controller.signal).then(blob => {
      if (controller.signal.aborted) return
      resource = URL.createObjectURL(blob)
      setUrl(resource)
    }).catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => { controller.abort(); if (resource) URL.revokeObjectURL(resource) }
  }, [channel, session, item, attempt])
  async function save() {
    if (cannotSave || lock.current) return
    lock.current = true
    setSaving(true)
    setSaveFailed(false)
    try {
      if (await onSave(grid ? { grid: lines } : pen ? { pen: path } : { crop: box })) onClose()
      else setSaveFailed(true)
    } catch { setSaveFailed(true) }
    finally { lock.current = false; setSaving(false) }
  }
  function dimension(axis: "width" | "height", label: string) {
    return <Input type="number" className="h-8 w-[5.5rem] px-2 tabular-nums" aria-label={label} min={1} max={Math.round(item[axis])}
      disabled={blocked} onFocus={event => event.currentTarget.select()}
      value={Math.max(1, Math.round(item[axis] * box[axis]))} onChange={event => {
        const value = event.target.valueAsNumber / item[axis]
        if (!(value > 0)) return
        const width = axis === "width" ? value : ratio ? value * ratio : box.width
        setBox(fitCrop(box, width, axis === "height" ? value : box.height, ratio))
      }} />
  }
  return <Dialog open onOpenChange={open => { if (!open && !lock.current) onClose() }}>
    <DialogContent showCloseButton={false} className="flex h-[min(90dvh,860px)] flex-col gap-3 overflow-hidden p-3 sm:max-w-[min(92vw,1100px)]"
      onKeyDown={event => {
        if (event.defaultPrevented || !event.currentTarget.contains(event.target as Node) || event.nativeEvent.isComposing) return
        if (pen && (event.key === "Backspace" || event.key === "Delete" ||
          (!event.shiftKey && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z"))) {
          event.preventDefault(); event.stopPropagation()
          if (!blocked && !event.repeat) pen.undo()
          return
        }
        if (event.key !== "Enter" || event.repeat || (event.target as HTMLElement).closest("button:not([data-handle])")) return
        event.preventDefault(); void save()
      }}>
      <div className="flex shrink-0 items-center justify-between gap-2">
        <DialogTitle className="truncate">{label} · {item.title}</DialogTitle>
        {!pen && <Button type="button" size="sm" variant="ghost" disabled={blocked} onClick={() => {
          if (grid) setLines(evenGrid(lines.columns.length + 1, lines.rows.length + 1))
          else { setBox(initialCrop); setPreset("自定义") }
        }}><RotateCcw />{grid ? "均分" : "重置"}</Button>}
      </div>
      {failed ? <div role="alert" className="flex flex-1 items-center justify-center gap-2">图片不可用<Button size="sm" variant="outline" onClick={() => retry(n => n + 1)}>重新加载</Button></div>
        : !url ? <div className="grid flex-1 place-items-center" role="status" aria-label="读取图片"><Spinner /></div>
        : <CropSurface item={item} url={url} box={box} ratio={ratio} disabled={blocked} onChange={setBox} pen={pen} grid={grid}
            onLoad={img => setNatural({ width: img.naturalWidth, height: img.naturalHeight })} onError={() => setFailed(true)} />}
      {!saving && (!available || saveFailed) && <div role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
        {saveFailed ? label + "结果未确认" : "图片版本或状态已变化"}
        {checking && <Button type="button" size="sm" variant="outline" onClick={onCheck}>核对原操作</Button>}
      </div>}
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {grid ? <GridPicker grid={grid} disabled={blocked} /> : pen ? <PenToolbar pen={pen} disabled={blocked} /> : <>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button type="button" size="sm" variant="outline" />} disabled={blocked} aria-label="裁剪比例">{preset}<ChevronDown /></DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="max-h-[55dvh] w-56 overflow-auto" aria-label="裁剪比例">
            <DropdownMenuRadioGroup value={preset} onValueChange={value => {
              if (!Object.hasOwn(cropRatios, value)) return
              const next = value as CropRatio
              setPreset(next)
              setBox(next === "适应（原始）" ? { x: 0, y: 0, width: 1, height: 1 }
                : fitCrop(box, box.width, box.height, cropRatio(item, next)))
            }}>
              {ratios.map((name, i) => <Fragment key={name}>
                {(i === 2 || i === 7) && <DropdownMenuSeparator />}
                <DropdownMenuRadioItem value={name}>{name}{cropRatios[name] > 0 && <span aria-hidden="true" className="ml-auto rounded-sm border border-current"
                  style={{ width: Math.min(24, 20 * cropRatios[name]), height: Math.min(20, 24 / cropRatios[name]) }} />}</DropdownMenuRadioItem>
              </Fragment>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="flex items-center gap-1" dir="ltr">{dimension("width", "裁剪宽度")}×{dimension("height", "裁剪高度")}</div>
        </>}
        <div className="ml-auto flex gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onClose}>取消</Button>
          <Button type="button" size="sm" disabled={cannotSave} loading={saving} onClick={() => void save()}>
            {grid ? <><Grid3X3 />切为 {gridCount(lines)} 张</> : <>{pen ? <PenTool /> : <Crop />}{label}</>}
          </Button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
}
