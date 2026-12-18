import { useLayoutEffect, useRef } from "react"
import { Crop, FlipHorizontal2, FlipVertical2, Grid3X3, PenTool, RotateCcw, RotateCw, RotateCcwSquare } from "lucide-react"
import { canCrop, type CutoutMode } from "@/lib/canvas-crop"
import { Button } from "@/components/ui/button"
import type { CanvasEdit, CanvasItem, CanvasSnapshot } from "@/lib/device-canvas"
import { paintMarks } from "@/lib/canvas-image-export"
import { canTransform, imagePresentation, normalizedAngle, originalTransform, transformImage, type ImageTransform } from "@/lib/canvas-transform"

function Marks({ item }: { item: CanvasItem }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const marks = item.effects?.markups
  useLayoutEffect(() => {
    const el = canvas.current
    if (!el || !marks?.length) return
    const scale = Math.min(2, 1440 / Math.max(item.width, item.height))
    el.width = Math.max(1, Math.round(item.width * scale))
    el.height = Math.max(1, Math.round(item.height * scale))
    const ctx = el.getContext("2d")
    if (ctx) paintMarks(ctx, marks, el.width, el.height)
    return () => { el.width = el.height = 0 }
  }, [marks, item.width, item.height])
  return <canvas ref={canvas} className="pointer-events-none absolute inset-0 size-full" aria-hidden="true" />
}

export function CanvasImageContent({ item, url, onError, onLoad }: { item: CanvasItem; url: string; onError: () => void; onLoad?: (image: HTMLImageElement) => void }) {
  const { transform, crop, clipPath } = imagePresentation(item)
  return <div className="relative size-full overflow-hidden" style={{ transform }}>
    <div className="absolute inset-0 overflow-hidden" style={{ opacity: item.opacity, clipPath }}>
      <img src={url} alt="" draggable={false} onLoad={e => onLoad?.(e.currentTarget)} onError={onError} className="absolute inset-0 size-full max-w-none" style={crop} />
    </div>
    {!!item.effects?.markups?.length && <Marks item={item} />}
  </div>
}

export function CanvasImageTools({ snapshot, item, shown, disabled, preview, commit, onCrop }: {
  snapshot: CanvasSnapshot; item: CanvasItem; shown: CanvasItem; disabled: boolean
  onCrop?: (mode: CutoutMode) => void
  preview: (edit?: CanvasEdit) => void; commit: (edit: CanvasEdit) => void
}) {
  const active = useRef<{ pointer?: number; opacity: number; cancelled?: boolean } | null>(null)
  const blocked = disabled || !canTransform(item)
  const angle = Math.round(normalizedAngle(shown.rotation) * 10) / 10
  const percent = Math.round(shown.opacity * 100) + "%"
  const reset = transformImage(snapshot, item, originalTransform)
  function apply(change: ImageTransform) {
    if (blocked || active.current) return
    const edit = transformImage(snapshot, item, change)
    if (edit) commit(edit)
  }
  function finish(save: boolean) {
    const gesture = active.current
    if (!gesture) return
    active.current = null
    preview()
    if (save && !gesture.cancelled) apply({ opacity: gesture.opacity })
  }
  useLayoutEffect(() => {
    if (blocked) finish(false)
  }, [blocked])
  return <div role="group" aria-label="图片变换" className="mx-3 mb-2 flex shrink-0 flex-wrap items-center gap-1 rounded-xl border bg-background p-1">
    <div className="flex max-w-full flex-wrap items-center gap-0.5">
      {onCrop && <>
        <Button type="button" size="sm" variant="ghost" disabled={blocked || snapshot.imageUnavailable}
          onClick={() => onCrop("crop")}><Crop />裁剪</Button>
        <Button type="button" size="sm" variant="ghost" disabled={blocked || snapshot.imageUnavailable}
          onClick={() => onCrop("pen")}><PenTool />钢笔抠图</Button>
        <Button type="button" size="sm" variant="ghost" disabled={blocked || !canCrop(snapshot, item, 4)}
          onClick={() => onCrop("grid")}><Grid3X3 />宫格切图</Button>
      </>}
      <Button type="button" variant="ghost" size="icon-sm" aria-label="向左旋转 90 度" disabled={blocked}
        onClick={() => apply({ rotation: item.rotation - 90 })}><RotateCcw /></Button>
      <output className="min-w-10 text-center text-xs tabular-nums" aria-label="旋转角度">{angle}°</output>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="向右旋转 90 度" disabled={blocked}
        onClick={() => apply({ rotation: item.rotation + 90 })}><RotateCw /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="水平翻转" aria-pressed={item.flipX}
        className="aria-pressed:bg-muted" disabled={blocked} onClick={() => apply({ flipX: !item.flipX })}><FlipHorizontal2 /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="垂直翻转" aria-pressed={item.flipY}
        className="aria-pressed:bg-muted" disabled={blocked} onClick={() => apply({ flipY: !item.flipY })}><FlipVertical2 /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="重置图片变换" disabled={blocked || !reset}
        onClick={() => apply(originalTransform)}><RotateCcwSquare /></Button>
    </div>
    <label className="flex min-w-36 flex-1 items-center gap-2 px-1 text-xs">
      <span className="shrink-0">不透明度</span>
      <input type="range" min={0} max={1} step={0.05} value={shown.opacity} aria-label="不透明度" aria-valuetext={percent}
        className="h-8 min-w-0 flex-1 cursor-pointer accent-primary disabled:cursor-default" disabled={blocked}
        onPointerDown={event => {
          if (blocked || !event.isPrimary || event.button !== 0) return
          active.current = { pointer: event.pointerId, opacity: item.opacity }
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onChange={event => {
          if (blocked || active.current?.cancelled) return
          const opacity = event.currentTarget.valueAsNumber
          if (!active.current) { apply({ opacity }); return }
          active.current.opacity = opacity
          preview(transformImage(snapshot, item, { opacity }))
        }}
        onPointerUp={event => { if (active.current?.pointer === event.pointerId) finish(true) }}
        onPointerCancel={() => finish(false)} onLostPointerCapture={() => finish(false)}
        onKeyDown={event => {
          if (event.key === "Escape") {
            event.preventDefault()
            event.stopPropagation()
            // 保留捕获直到松手，忽略浏览器后续发出的 input 事件。
            if (active.current) { active.current.cancelled = true; preview() }
          }
          if (/^(Arrow|Page|Home|End)/.test(event.key)) active.current ??= { opacity: item.opacity }
        }}
        onKeyUp={() => { if (active.current?.pointer === undefined) finish(true) }}
        onBlur={() => finish(active.current?.pointer === undefined)} />
      <span className="w-9 text-right tabular-nums">{percent}</span>
    </label>
  </div>
}
