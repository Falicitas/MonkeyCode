import { useEffect, useId, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react"
import { ChevronDown, Map as MapIcon, Maximize, Minus, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { centerView, mapActivity, mapKey, mapPan, mapProjection, mapShapes, mapSize, visibleRect, type MapDrag } from "@/lib/canvas-navigation"
import type { CanvasItem, CanvasView } from "@/lib/device-canvas"

type Navigation = {
  items: CanvasItem[]; view: CanvasView; size: { width: number; height: number }
  focused?: string; running: boolean
  onView: (view: CanvasView) => void; onLocate: (node: CanvasItem) => void
}

const point = (event: PointerEvent) => ({ x: event.clientX, y: event.clientY })

function Minimap({ items, view, size, focused, onView, onLocate, status, close, id }: Navigation & {
  status: ReturnType<typeof mapActivity>; close: () => void; id: string
}) {
  const [hover, setHover] = useState<string>()
  const nodes = useMemo(() => mapShapes(items), [items])
  const visible = visibleRect(view, size)
  const [frozen, freeze] = useState<ReturnType<typeof mapProjection>>()
  const map = frozen ?? mapProjection(nodes, visible)
  const drag = useRef<MapDrag | null>(null)
  const svg = useRef<SVGSVGElement>(null)
  useEffect(() => { svg.current?.focus({ preventScroll: true }) }, [])

  function pan(event: PointerEvent<SVGSVGElement>, gesture: MapDrag) {
    const next = mapPan(gesture, point(event))
    if (!next) return
    gesture.panning = true
    onView(next)
  }
  function end(event: PointerEvent<SVGSVGElement>) {
    const gesture = drag.current
    if (!gesture || gesture.id !== event.pointerId) return
    if (event.type === "pointerup") pan(event, gesture)
    drag.current = null
    freeze(undefined)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    if (event.type !== "pointerup" || gesture.panning || !gesture.hit) return
    const node = items.find(item => item.id === gesture.hit)
    if (node) onLocate(node)
  }
  return <svg ref={svg} id={id} viewBox={"0 0 " + mapSize.width + " " + mapSize.height} role="group" aria-label="画布小地图"
    tabIndex={0} className="dc-minimap" data-drag={!!frozen || undefined} data-hover={!!hover || undefined}
    style={{ width: Math.min(mapSize.width, Math.max(0, size.height - 84) * mapSize.width / mapSize.height, size.width - 24) }}
    onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return }
      if (event.ctrlKey || event.altKey || event.metaKey || drag.current) return
      const next = mapKey(view, event.key)
      if (next) { event.stopPropagation(); event.preventDefault(); onView(next) }
    }}
    onPointerDown={event => {
      if (drag.current || !event.isPrimary || event.button !== 0) return
      const el = event.currentTarget, start = point(event)
      const target = map.pointer(start, el.getBoundingClientRect())
      if (!target) return
      event.preventDefault()
      el.focus({ preventScroll: true })
      const origin = target.jump ? centerView(target.point, size, view.scale) : view
      drag.current = { id: event.pointerId, start, view: origin, unitsX: target.unitsX, unitsY: target.unitsY,
        hit: target.hit, panning: false }
      // 拖出原视口边缘时仍沿用按下瞬间的投影，防止边界伸缩导致指针漂移。
      freeze(map)
      setHover(undefined)
      el.setPointerCapture(event.pointerId)
      if (target.jump) onView(origin)
    }}
    onPointerMove={event => {
      if (drag.current) {
        if (drag.current.id === event.pointerId) pan(event, drag.current)
      } else setHover(map.pointer(point(event), event.currentTarget.getBoundingClientRect())?.hit)
    }}
    onPointerLeave={() => setHover(undefined)} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
    <rect {...map.project(visible)} rx={2} className="dc-minimap-window" />
    {nodes.map(node => {
      const shape = map.project(node.rect)
      const state = status.active.has(node.id) ? "running" : status.finished.has(node.id) ? "finished" : node.id === focused ? "focused" : "idle"
      const radius = Math.min(3, shape.width / 5, shape.height / 5)
      return <g key={node.id} data-state={state} data-hover={hover === node.id || undefined}>
        {state === "running" && <rect {...shape} rx={radius} className="dc-minimap-pulse" />}
        <rect {...shape} rx={radius} className="dc-minimap-node" />
      </g>
    })}
  </svg>
}

export function CanvasNavigation({ onZoom, onFit, onShowAll, children, ...navigation }: Navigation & {
  onZoom: (factor: number) => void; onFit: () => void; onShowAll: () => void; children?: ReactNode
}) {
  const { view, items, running, size } = navigation
  const [open, setOpen] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  const id = useId()
  const [status, setStatus] = useState(() => mapActivity({ active: new Set(), finished: new Set() }, items, running))
  useEffect(() => { setStatus(prev => mapActivity(prev, items, running)) }, [items, running])
  const available = items.length > 0 && size.width >= 100 && size.height >= 150
  const percent = new Intl.NumberFormat("zh-CN", { style: "percent", ...(view.scale < 0.01 ? { maximumSignificantDigits: 2 } : {}) }).format(view.scale)
  const close = () => { setOpen(false); toggle.current?.focus({ preventScroll: true }) }
  return <div className="dc-canvas-navigation" onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}>
    <div role="group" aria-label="画布工具" className="flex max-w-full flex-wrap justify-end gap-1">
      {children}
      <Button ref={toggle} type="button" size="icon-sm" variant="ghost" aria-label="小地图" aria-expanded={open && available}
        disabled={!available} aria-controls={open && available ? id : undefined} onClick={() => setOpen(!open)}
        onKeyDown={event => { if (event.key === "Escape" && open) { event.preventDefault(); close() } }}><MapIcon /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="缩小" disabled={view.scale <= 0.02} onClick={() => onZoom(0.8)}><Minus /></Button>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger render={<Button type="button" size="sm" variant="ghost" className="gap-1 px-2 tabular-nums" />} aria-label={"缩放比例 " + percent}>
          {percent}<ChevronDown className="size-3" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" aria-label="缩放比例" className="w-40">
          <DropdownMenuItem onClick={onFit}>适应画布<DropdownMenuShortcut>0</DropdownMenuShortcut></DropdownMenuItem>
          <DropdownMenuItem disabled={!items.length} onClick={onShowAll}>查看全部</DropdownMenuItem>
          <DropdownMenuSeparator />
          {[50, 100, 200].map(value => <DropdownMenuItem key={value} onClick={() => onZoom(value / 100 / view.scale)}>
            {value}%{value === 100 && <DropdownMenuShortcut>原始大小</DropdownMenuShortcut>}
          </DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="放大" disabled={view.scale >= 8} onClick={() => onZoom(1.25)}><Plus /></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="适应画布" onClick={onFit}><Maximize /></Button>
    </div>
    {open && available && <Minimap {...navigation} status={status} id={id} close={close} />}
  </div>
}
