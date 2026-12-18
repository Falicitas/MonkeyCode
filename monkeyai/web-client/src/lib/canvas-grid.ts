import type { CanvasItem } from "./device-canvas"

export type Grid = { columns: number[]; rows: number[] }
export type GridAxis = keyof Grid
export const gridCount = (grid: Grid) => (grid.columns.length + 1) * (grid.rows.length + 1)

export function evenGrid(columns = 2, rows = 2): Grid {
  const split = (n: number) => Array.from({ length: n - 1 }, (_, i) => (i + 1) / n)
  return { columns: split(columns), rows: split(rows) }
}

export function validGrid(grid: Grid) {
  const valid = (lines: number[]) => Array.isArray(lines) && lines.length >= 1 && lines.length <= 3 &&
    lines.every((v, i) => Number.isFinite(v) && v > 0 && v < 1 && (i === 0 || v - lines[i - 1] >= 0.01))
  return !!grid && valid(grid.columns) && valid(grid.rows)
}

export function moveLine(grid: Grid, axis: GridAxis, index: number, delta: number) {
  const lines = grid[axis].slice()
  if (!Number.isFinite(delta) || lines[index] === undefined) return grid
  const min = (lines[index - 1] ?? 0) + 0.02, max = (lines[index + 1] ?? 1) - 0.02
  lines[index] = Math.max(min, Math.min(max, lines[index] + delta))
  return { ...grid, [axis]: lines }
}

// 执行端先裁出现有可见区域，再把每条分割线舍入到同一条像素边界。
export function gridPixels(item: CanvasItem, grid: Grid, natural: { width: number; height: number }) {
  if (!validGrid(grid)) return
  const crop = item.effects?.crop
  function spans(lines: number[], length: number, start: number, fraction: number) {
    const pixels = Math.min(length, Math.ceil((start + fraction) * length)) - Math.floor(start * length)
    const edges = [0, ...lines, 1].map(value => Math.round(pixels * value))
    return edges.slice(1).map((edge, i) => edge - edges[i])
  }
  const widths = spans(grid.columns, natural.width, crop?.x ?? 0, crop?.width ?? 1)
  const heights = spans(grid.rows, natural.height, crop?.y ?? 0, crop?.height ?? 1)
  if ([...widths, ...heights].every(n => Number.isSafeInteger(n) && n > 0)) return { widths, heights }
}
