import { useRef, type PointerEvent } from "react"
import { Move, Undo2, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { editAnchor, maxAnchors, penOutline, penTarget, snapAnchor, type PenAnchor, type PenPath, type PenPoint, type PenTarget } from "@/lib/canvas-pen"

export type PenControls = {
  path: PenPath; change: (next: PenPath) => void; moving: boolean; toggle: () => void; undo: () => void
}

export function PenToolbar({ pen, disabled }: { pen: PenControls; disabled: boolean }) {
  const { anchors, closed } = pen.path
  return <>
    <span className="text-xs tabular-nums text-muted-foreground" role="status">{anchors.length} 个锚点 · {closed ? "已闭合" : "未闭合"}</span>
    <Button type="button" variant="ghost" size="icon-sm" aria-label="撤销上个锚点" disabled={disabled || !anchors.length} onClick={pen.undo}><Undo2 /></Button>
    <Button type="button" variant="ghost" size="icon-sm" aria-label="清空全部锚点" disabled={disabled || !anchors.length}
      onClick={() => pen.change({ anchors: [], closed: false })}><Trash2 /></Button>
    <Button type="button" variant="ghost" size="sm" className="aria-pressed:bg-muted" disabled={disabled || !anchors.length}
      aria-pressed={pen.moving} onClick={pen.toggle}><Move />移动锚点</Button>
    <Button type="button" variant="outline" size="sm" disabled={disabled || anchors.length < 3}
      onClick={() => pen.change({ anchors, closed: !closed })}>{closed ? "打开路径" : "闭合路径"}</Button>
  </>
}

type Gesture = { id: number; index: number; kind: PenTarget; before: PenPath; base: PenPath; start: PenPoint; moved: boolean; close: boolean }

export function PenSelection({ pen, width, height, disabled }: {
  pen: PenControls; width: number; height: number; disabled: boolean
}) {
  const svg = useRef<SVGSVGElement>(null)
  const drag = useRef<Gesture | null>(null)
  const { anchors, closed } = pen.path
  const w = Math.max(1, width), h = Math.max(1, height)
  const path = penOutline(pen.path)
  function point(event: PointerEvent) {
    // 由 SVG 反变换同时消除窗口缩放、图片旋转和翻转，手柄允许超出图片范围。
    const matrix = svg.current?.getScreenCTM()
    if (!matrix) return
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
    if (Number.isFinite(p.x) && Number.isFinite(p.y)) return { x: p.x, y: p.y }
  }
  function start(event: PointerEvent, index?: number, handle?: "handleIn" | "handleOut") {
    event.stopPropagation()
    if (disabled || drag.current || !event.isPrimary || event.button !== 0 || !svg.current) return
    const p = point(event)
    if (!p || (index === undefined && (closed || pen.moving || anchors.length >= maxAnchors))) return
    event.preventDefault()
    const base = index === undefined ? { anchors: [...anchors, { point: snapAnchor(p, w, h) }], closed: false } : pen.path
    const kind = index === undefined ? "curve" : handle ?? (pen.moving ? "point" : penTarget(anchors[index], closed, event.altKey))
    drag.current = { id: event.pointerId, index: index ?? anchors.length, kind, base, before: pen.path,
      start: { x: event.clientX, y: event.clientY }, moved: false, close: !handle && index === 0 && anchors.length >= 3 && !closed }
    svg.current.setPointerCapture(event.pointerId)
    if (index === undefined) pen.change(base)
  }
  function update(event: PointerEvent) {
    const gesture = drag.current
    if (!gesture || gesture.id !== event.pointerId || disabled) return
    gesture.moved ||= Math.hypot(event.clientX - gesture.start.x, event.clientY - gesture.start.y) > 2
    const p = point(event)
    if (!p || !gesture.moved) return
    const { base, index, kind } = gesture
    const next = editAnchor(base.anchors[index], kind, p, kind !== "curve" && event.altKey)
    pen.change({ ...base, anchors: base.anchors.map((a, i) => i === index ? next : a) })
  }
  function cancel(event: PointerEvent) {
    if (drag.current?.id !== event.pointerId) return
    pen.change(drag.current.before)
    drag.current = null
  }
  function control(anchor: PenAnchor, index: number, kind: "handleIn" | "handleOut") {
    const p = anchor[kind]
    if (!p) return null
    return <>
      <line x1={anchor.point.x} y1={anchor.point.y} x2={p.x} y2={p.y} stroke="#ff7a16" vectorEffect="non-scaling-stroke" pointerEvents="none" />
      <ellipse cx={p.x} cy={p.y} rx={12 / w} ry={12 / h} fill="transparent" className="cursor-move" onPointerDown={e => start(e, index, kind)} />
      <ellipse cx={p.x} cy={p.y} rx={4 / w} ry={4 / h} fill="white" stroke="#c24c00" vectorEffect="non-scaling-stroke" pointerEvents="none" />
    </>
  }
  return <svg ref={svg} className="absolute inset-0 size-full cursor-crosshair touch-none select-none overflow-visible"
    role="group" aria-label="钢笔抠图路径" viewBox="0 0 1 1" preserveAspectRatio="none"
    onPointerDown={e => start(e)} onPointerMove={update} onPointerCancel={cancel} onLostPointerCapture={cancel}
    onPointerUp={event => {
      const gesture = drag.current
      if (gesture?.id !== event.pointerId) return
      update(event)
      drag.current = null
      if (!disabled && !gesture.moved && gesture.close) pen.change({ ...gesture.base, closed: true })
    }}>
    <rect x={-28 / w} y={-28 / h} width={1 + 56 / w} height={1 + 56 / h} fill="transparent" />
    {closed && <path d={"M0 0H1V1H0Z " + path} fill="rgb(0 0 0 / 48%)" fillRule="evenodd" pointerEvents="none" />}
    {path && <path d={path} fill="none" stroke="#ff7a16" strokeWidth={2} vectorEffect="non-scaling-stroke" pointerEvents="none" />}
    {anchors.map((anchor, i) => <g key={i}>
      {control(anchor, i, "handleIn")}{control(anchor, i, "handleOut")}
      <ellipse cx={anchor.point.x} cy={anchor.point.y} rx={12 / w} ry={12 / h} fill="transparent" className="cursor-pointer"
        onPointerDown={e => start(e, i)} />
      <ellipse cx={anchor.point.x} cy={anchor.point.y} rx={6 / w} ry={6 / h} strokeWidth={2} stroke="white"
        fill={i === 0 ? "#1b669e" : "#e9610c"} vectorEffect="non-scaling-stroke" pointerEvents="none" />
    </g>)}
  </svg>
}
