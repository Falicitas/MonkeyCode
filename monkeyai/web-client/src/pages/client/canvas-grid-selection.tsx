import { useRef, useState, type PointerEvent } from "react"
import { ChevronDown, Grid3X3 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { evenGrid, moveLine, type Grid, type GridAxis } from "@/lib/canvas-grid"
import { imageDelta } from "@/lib/canvas-crop"
import { itemBounds } from "@/lib/canvas-navigation"
import type { CanvasItem } from "@/lib/device-canvas"

export type GridControls = { value: Grid; change: (next: Grid) => void }

export function GridPicker({ grid, disabled }: { grid: GridControls; disabled: boolean }) {
  const columns = grid.value.columns.length + 1, rows = grid.value.rows.length + 1
  const [open, setOpen] = useState(false)
  const [hover, setHover] = useState({ columns, rows })
  const pointer = useRef<number | null>(null)
  function choose(x: number, y: number) {
    if (!disabled) grid.change(evenGrid(x, y))
    setOpen(false)
  }
  function position(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    const count = (v: number) => Math.min(4, Math.max(2, Math.ceil(v * 4)))
    const cell = { columns: count((e.clientX - box.left) / box.width), rows: count((e.clientY - box.top) / box.height) }
    setHover(cell)
    return cell
  }
  return <Popover open={open} onOpenChange={next => { pointer.current = null; setOpen(next); setHover({ columns, rows }) }}>
    <PopoverTrigger disabled={disabled} aria-label={"宫格尺寸：" + columns + " 列 " + rows + " 行"} render={<Button size="sm" variant="outline" type="button" />}>
      <Grid3X3 />{columns} × {rows}<ChevronDown />
    </PopoverTrigger>
    <PopoverContent side="top" align="start" className="w-48 gap-2 p-3">
      <div className="grid touch-none grid-cols-4 gap-1" role="group" aria-label="选择宫格尺寸" dir="ltr"
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return
          pointer.current = e.pointerId
          e.currentTarget.setPointerCapture(e.pointerId)
          position(e)
        }} onPointerMove={e => { if (e.pointerId === pointer.current) position(e) }}
        onPointerUp={e => {
          if (e.pointerId !== pointer.current) return
          pointer.current = null
          const cell = position(e)
          choose(cell.columns, cell.rows)
        }} onPointerCancel={() => { pointer.current = null; setHover({ columns, rows }) }}>
        {Array.from({ length: 16 }, (_, i) => {
          const x = i % 4 + 1, y = Math.floor(i / 4) + 1, col = Math.max(2, x), row = Math.max(2, y)
          return <button type="button" key={i} className="aspect-square rounded border bg-muted data-[active]:border-primary data-[active]:bg-primary/20 focus-visible:ring-2 focus-visible:ring-ring"
            data-active={x <= hover.columns && y <= hover.rows || undefined} aria-label={col + " 列 " + row + " 行"}
            tabIndex={x < 2 || y < 2 ? -1 : 0} onFocus={() => setHover({ columns: col, rows: row })}
            onPointerEnter={() => { if (pointer.current === null) setHover({ columns: col, rows: row }) }}
            onClick={() => choose(col, row)} />
        })}
      </div>
      <output className="text-center text-xs tabular-nums">{hover.columns} 列 × {hover.rows} 行 · {hover.columns * hover.rows} 张</output>
    </PopoverContent>
  </Popover>
}

export function GridSelection({ grid, item, scale, disabled }: {
  grid: GridControls; item: CanvasItem; scale: number; disabled: boolean
}) {
  const drag = useRef<{ id: number; axis: GridAxis; index: number; x: number; y: number; initial: Grid; zoom: number } | null>(null)
  const { columns, rows } = grid.value
  function update(e: PointerEvent) {
    const start = drag.current
    if (!start || disabled || e.pointerId !== start.id) return
    const delta = imageDelta(item, e.clientX - start.x, e.clientY - start.y, start.zoom)
    grid.change(moveLine(start.initial, start.axis, start.index, start.axis === "columns" ? delta.x : delta.y))
  }
  function cancel(e: PointerEvent) {
    if (drag.current?.id !== e.pointerId) return
    grid.change(drag.current.initial)
    drag.current = null
  }
  function lines(axis: GridAxis) {
    const vertical = axis === "columns"
    return grid.value[axis].map((line, index) => <button type="button" key={axis + index} role="slider" disabled={disabled}
      aria-label={"第 " + (index + 1) + (vertical ? " 条列分割线" : " 条行分割线")} aria-orientation={vertical ? "horizontal" : "vertical"}
      aria-valuenow={Math.round(line * 100)} aria-valuemin={Math.round((grid.value[axis][index - 1] ?? 0) * 100) + 2}
      aria-valuemax={Math.round((grid.value[axis][index + 1] ?? 1) * 100) - 2}
      className={"absolute touch-none focus-visible:ring-2 focus-visible:ring-ring " + (vertical
        ? "inset-y-0 w-6 -translate-x-1/2 cursor-col-resize" : "inset-x-0 h-6 -translate-y-1/2 cursor-row-resize")}
      style={vertical ? { left: line * 100 + "%" } : { top: line * 100 + "%" }}
      onKeyDown={e => {
        const sign = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0
        if (!sign || e.ctrlKey || e.metaKey || e.altKey) return
        e.stopPropagation(); e.preventDefault()
        grid.change(moveLine(grid.value, axis, index, sign * (e.shiftKey ? 0.05 : 0.01)))
      }}
      onPointerDown={e => {
        if (!e.isPrimary || e.button !== 0 || disabled || drag.current) return
        const width = e.currentTarget.parentElement!.getBoundingClientRect().width
        if (!width) return
        e.stopPropagation(); e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { id: e.pointerId, axis, index, x: e.clientX, y: e.clientY, initial: grid.value, zoom: width / itemBounds(item).width }
      }} onPointerMove={update} onPointerUp={e => { if (drag.current?.id === e.pointerId) { update(e); drag.current = null } }}
      onPointerCancel={cancel} onLostPointerCapture={cancel}>
      <span className={"pointer-events-none absolute bg-orange-500 shadow-[0_0_0_1px_#fff9] " + (vertical ? "inset-y-0 left-1/2 w-0.5" : "inset-x-0 top-1/2 h-0.5")} />
    </button>)
  }
  return <div className="absolute inset-0">
    {lines("columns")}{lines("rows")}
    {[0, ...rows].flatMap((top, row) => [0, ...columns].map((left, col) => {
      const width = item.width * ((columns[col] ?? 1) - left), height = item.height * ((rows[row] ?? 1) - top)
      if (Math.min(width, height) * scale < 24) return null
      return <span key={row + ":" + col} className="pointer-events-none absolute whitespace-nowrap rounded bg-black/65 px-1.5 py-0.5 text-xs tabular-nums text-white"
        style={{ left: (left + (columns[col] ?? 1)) * 50 + "%", top: (top + (rows[row] ?? 1)) * 50 + "%",
          transform: "translate(-50%,-50%) scale(" + (item.flipX ? -1 : 1) + "," + (item.flipY ? -1 : 1) + ") rotate(" + -item.rotation + "deg)" }}>
        {row + 1}-{col + 1}{width * scale > 110 && " · " + Math.round(width) + "×" + Math.round(height)}
      </span>
    }))}
  </div>
}
