import { useEffect, useRef, useState } from "react"
import { LocateFixed, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { manuscriptTarget, recentResults } from "@/lib/canvas-results"
import type { CanvasItem, CanvasSnapshot, CanvasView } from "@/lib/device-canvas"

export function CanvasRecentResults({ confirmed, groupId, view, size, disabled, follow, onLocate, onReveal }: {
  confirmed: CanvasSnapshot; groupId?: string; view: CanvasView; size: { width: number; height: number }
  disabled: boolean; follow: boolean; onLocate: (node: CanvasItem) => boolean; onReveal: (node: CanvasItem) => void
}) {
  const [results] = useState(recentResults)
  const [, redraw] = useState(0)
  const last = useRef(-1)
  useEffect(() => {
    if (!confirmed.rawNodes || confirmed.revision <= last.current) return
    last.current = confirmed.revision
    const text = results.observe(confirmed)
    redraw(n => n + 1)
    if (text && follow) {
      const target = manuscriptTarget(text, confirmed.items, view, size, groupId)
      if (target) onReveal(target)
    }
  }, [confirmed, results, groupId, view, size, follow, onReveal])

  const batches = results.destinations(confirmed.items, view, size, groupId)
  const next = batches.at(-1)
  if (!next) return null
  const title = next.location.rawTitle?.trim() || (next.location.storyboard ? "分镜" : next.location.title)
  function consume(ids?: string[]) {
    results.consume(ids)
    redraw(n => n + 1)
  }
  return <div role="status" className="absolute left-1/2 top-14 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-1 rounded-xl border bg-card p-1 text-card-foreground shadow-sm"
    onPointerDown={e => e.stopPropagation()}>
    <Button type="button" size="sm" variant="ghost" className="min-w-0 shrink" disabled={disabled}
      aria-label={"定位新增结果：" + title} onClick={() => { if (onLocate(next.target)) consume(next.ids) }}>
      <LocateFixed aria-hidden="true" /><span className="shrink-0 text-xs tabular-nums">{batches.length} 处新增</span>
      <bdi dir="auto" className="max-w-44 truncate">{title}</bdi>
    </Button>
    <Button type="button" size="icon-sm" variant="ghost" aria-label="关闭新增结果" onClick={() => consume()}><X /></Button>
  </div>
}
