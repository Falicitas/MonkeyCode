export const planColors = new Map([
  ["blue", "#7eb6e0"], ["mint", "#8fd0c0"], ["apricot", "#f0c48a"],
  ["purple", "#c4b4e0"], ["pink", "#e8a0b0"], ["sage", "#c5d4a0"],
])
export const customSwatches = ["#000000", "#ffffff", "#3478f6", "#9270e8", "#e55656", "#ed9141", "#65a65a", "#169d83"]

// 设备只接受六位不透明色号。输入框可以展开简写，不能把任意 CSS 或缩写当作设备色值。
export function isCustomPlanColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)
}

export function planTint(color = "") {
  return isCustomPlanColor(color) ? color : planColors.get(color)
}

export function weekLabelStyle(color: string | undefined, tab = false) {
  const tint = planTint(color)
  if (!tint) return
  // 普通表头只叠加浅底；文件夹标签保留原色，按相对亮度切换字色。
  if (!tab) return { backgroundColor: "color-mix(in srgb, var(--card) 74%, " + tint + ")" }
  const linear = (offset: number) => {
    const value = parseInt(tint.slice(offset, offset + 2), 16) / 255
    return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4
  }
  const luminance = .2126 * linear(1) + .7152 * linear(3) + .0722 * linear(5)
  return { backgroundColor: tint, color: luminance > .179 ? "#000" : "#fff" }
}

// 在调色面板内保留未量化的 HSV；只有最终写入任务草稿时才舍入为 RGB 字节。
export type LabelColor = { h: number; s: number; v: number }
const bound = (n: number, max: number) => Math.max(0, Math.min(max, n))

function fromRGB([r, g, b]: number[], previous?: LabelColor): LabelColor {
  const max = Math.max(r, g, b), span = max - Math.min(r, g, b)
  let h = previous?.h ?? 0
  if (span) {
    const sector = max === r ? (g - b) / span : max === g ? 2 + (b - r) / span : 4 + (r - g) / span
    h = (360 + 60 * sector) % 360
  }
  // 灰色不丢色相，拖到黑色再拖回来也不丢原有的饱和度。
  return { h, s: max ? 100 * span / max : previous?.s ?? 0, v: max * 100 / 255 }
}

function rgb({ h, s, v }: LabelColor) {
  return [5, 3, 1].map(phase => {
    const k = (phase + h / 60) % 6
    const factor = 1 - s / 100 * bound(Math.min(k, 4 - k), 1)
    return Math.round(255 * v / 100 * factor)
  })
}

export function labelHex(color: LabelColor) {
  return "#" + rgb(color).map(n => n.toString(16).padStart(2, "0")).join("")
}

export function readLabelHex(input: string, previous?: LabelColor, settle = false) {
  let hex = input.trim().replace(/^#/, "")
  if (settle && /^[0-9a-f]{3}$/i.test(hex)) hex = [...hex].map(c => c + c).join("")
  if (!isCustomPlanColor("#" + hex)) return
  return fromRGB([0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16)), previous)
}

export function labelChannels(color: LabelColor, format: "RGB" | "HSL") {
  const light = color.v * (1 - color.s / 200)
  const saturation = light > 0 && light < 100 ? 100 * (color.v - light) / Math.min(light, 100 - light) : 0
  const values = format === "RGB" ? rgb(color) : [color.h, saturation, light]
  const keys = format === "RGB" ? ["red", "green", "blueChannel"] : ["hue", "saturation", "lightness"]
  return keys.map((key, i) => {
    const max = format === "RGB" ? 255 : i === 0 ? 360 : 100
    function set(value: number) {
      const next = [...values]
      next[i] = bound(value, max)
      if (format === "RGB") return fromRGB(next, color)
      const [h, s, l] = next
      const v = l + Math.min(l, 100 - l) * s / 100
      return { h, s: v ? bound(200 * (1 - l / v), 100) : color.s, v }
    }
    return { key, max, short: format[i], value: Math.round(values[i]), set }
  })
}

export type ColorControl = "area" | "hue"

export function pointColor(color: LabelColor, control: ColorControl, x: number, y: number) {
  return control === "area" ? { ...color, s: bound(x, 1) * 100, v: (1 - bound(y, 1)) * 100 }
    : { ...color, h: bound(x, 1) * 360 }
}

export function stepColor(color: LabelColor, control: ColorControl, key: string, shift: boolean) {
  const step = shift ? 10 : 1
  const delta = key === "ArrowRight" || key === "ArrowUp" ? step : key === "ArrowDown" || key === "ArrowLeft" ? -step
    : key === "PageUp" ? 10 : key === "PageDown" ? -10 : undefined
  if (delta === undefined && key !== "Home" && key !== "End") return
  const channel = control === "hue" ? "h" : key === "ArrowLeft" || key === "ArrowRight" || delta === undefined ? "s" : "v"
  const max = channel === "h" ? 360 : 100
  const value = channel === "h" ? Math.round(color.h) : color[channel]
  return { ...color, [channel]: delta === undefined ? (key === "Home" ? 0 : max) : bound(value + delta, max) }
}

type Sampler = { open(options: { signal: AbortSignal }): Promise<{ sRGBHex: string }> }
export type ScreenSampler = new () => Sampler

export async function sampleLabelColor(Sampler: ScreenSampler, signal: AbortSignal) {
  if (signal.aborted) return
  try {
    const { sRGBHex } = await new Sampler().open({ signal })
    if (!signal.aborted && isCustomPlanColor(sRGBHex)) return sRGBHex
  } catch { /* 用户取消或浏览器不允许屏幕取色，保留原色。 */ }
}
