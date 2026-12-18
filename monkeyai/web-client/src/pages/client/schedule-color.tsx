import { useLayoutEffect, useRef, useState, type PointerEvent } from "react"
import { useTranslation } from "react-i18next"
import { Check, Pipette, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { ColorSelector, ColorSelectorItem, ColorSelectorList } from "@/components/ui/color-selector"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  customSwatches, isCustomPlanColor, labelChannels, labelHex, planColors, pointColor, readLabelHex, sampleLabelColor, stepColor,
  type ColorControl, type LabelColor, type ScreenSampler,
} from "@/lib/schedule-color"
import { decimalDigits } from "@/lib/schedule-ranges"
import { cn } from "@/lib/utils"

type Field = { color: LabelColor; update: (next: LabelColor) => void }

function ColorSlider({ control, color, update }: Field & { control: ColorControl }) {
  const { t, i18n } = useTranslation("schedule")
  const pointer = useRef<number>(undefined)
  const area = control === "area"
  const x = area ? color.s : color.h / 3.6
  const y = area ? 100 - color.v : 50
  const hue = "hsl(" + color.h + " 100% 50%)"
  const unit = (n: number) => Math.round(n).toLocaleString(i18n.language)
  function move(event: PointerEvent<HTMLDivElement>) {
    if (pointer.current !== event.pointerId) return
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    update(pointColor(color, control, (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height))
  }
  function release(event: PointerEvent<HTMLDivElement>) {
    if (pointer.current === event.pointerId) pointer.current = undefined
  }
  return <div role="slider" tabIndex={0} dir="ltr" aria-label={t("colorPicker." + control)}
    aria-valuemin={0} aria-valuemax={area ? 100 : 360} aria-valuenow={Math.round(area ? color.s : color.h)}
    aria-valuetext={area ? t("colorPicker.position", { s: unit(color.s), v: unit(color.v) }) : unit(color.h) + "°"}
    className={cn("relative touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-2 [-webkit-touch-callout:none]",
      area ? "h-40 w-full shrink-0 cursor-crosshair rounded-xl" : "mx-1 h-8 min-w-0 flex-1 cursor-ew-resize rounded-md")}
    style={area ? { background: "linear-gradient(to top, #000, transparent),linear-gradient(to right, #fff, " + hue + ")" } : undefined}
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary || pointer.current !== undefined) return
      event.currentTarget.focus({ preventScroll: true })
      pointer.current = event.pointerId
      move(event)
      // 系统手势可能已接管触摸。此时只应用落点，不能留下永不结束的拖动。
      try { event.currentTarget.setPointerCapture(event.pointerId) } catch { release(event) }
    }} onPointerMove={move} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
    onKeyDown={event => {
      if (event.metaKey || event.altKey || event.ctrlKey) return
      const next = stepColor(color, control, event.key, event.shiftKey)
      if (!next) return
      event.preventDefault()
      update(next)
    }}>
    {!area && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-2 h-4 rounded-full"
      style={{ background: "linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)" }} />}
    <span aria-hidden="true" className="pointer-events-none absolute size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-md ring-1 ring-black/50"
      style={{ left: x + "%", top: y + "%", backgroundColor: area ? labelHex(color) : hue }} />
  </div>
}

function HexField({ color, update }: Field) {
  const { t } = useTranslation("schedule")
  const [draft, setDraft] = useState<string>()
  const hex = labelHex(color)
  function settle() {
    // 六位输入已实时预览；三位简写只在完成编辑时展开，不能在输入途中闪一下。
    if (draft?.length === 3) {
      const next = readLabelHex(draft, color, true)
      if (next) update(next)
    }
    setDraft(undefined)
  }
  return <>
    <div className="relative min-w-0 flex-1" dir="ltr">
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true">#</span>
      <Input type="text" inputMode="text" autoComplete="off" spellCheck={false} aria-label={t("colorPicker.hex")}
        className="pl-6 font-mono uppercase" value={draft ?? hex.slice(1).toUpperCase()}
        aria-invalid={draft !== undefined && !/^[0-9a-f]{0,6}$/i.test(draft)} onFocus={e => e.currentTarget.select()}
        onChange={event => {
          const value = event.target.value.trim().replace(/^#(?=[0-9a-f])/i, "")
          setDraft(value)
          const next = readLabelHex(value, color)
          if (next) update(next)
        }} onBlur={settle} onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === "Enter") { event.preventDefault(); settle() }
          if (event.key === "Escape" && draft !== undefined) { event.preventDefault(); event.stopPropagation(); setDraft(undefined) }
        }} />
    </div>
    <span className="size-9 shrink-0 rounded-lg border border-foreground/20" style={{ backgroundColor: hex }} aria-hidden="true" />
  </>
}

function ChannelField({ channel, update }: Pick<Field, "update"> & { channel: ReturnType<typeof labelChannels>[number] }) {
  const { t } = useTranslation("schedule")
  const [draft, setDraft] = useState<string>()
  return <label className="flex min-w-0 flex-1 flex-col gap-1 text-center text-xs text-muted-foreground">
    <Input type="text" inputMode="numeric" autoComplete="off" className="px-1 text-center tabular-nums text-foreground" role="spinbutton"
      aria-label={t("colorPicker." + channel.key)} aria-valuemin={0} aria-valuemax={channel.max} aria-valuenow={channel.value}
      value={draft ?? channel.value} onFocus={e => e.currentTarget.select()} onBlur={() => setDraft(undefined)}
      onChange={event => {
        const value = decimalDigits(event.target.value)
        if (!/^[0-9]{0,3}$/.test(value)) return
        setDraft(value)
        if (value) update(channel.set(Number(value)))
      }} onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return
        const delta = event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0
        if (!delta && event.key !== "Enter") return
        event.preventDefault()
        setDraft(undefined)
        if (delta) update(channel.set(channel.value + delta * (event.shiftKey ? 10 : 1)))
      }} />
    <span aria-hidden="true">{channel.short}</span>
  </label>
}

function ColorPanel({ initial, change }: { initial: string; change: (hex: string) => void }) {
  const { t } = useTranslation("schedule")
  const [color, setColor] = useState(() => readLabelHex(initial)!)
  const [format, setFormat] = useState<"HEX" | "RGB" | "HSL">("HEX")
  const hex = labelHex(color)
  const sampler = useRef<AbortController>(undefined)
  const EyeDropper = (window as Window & { EyeDropper?: ScreenSampler }).EyeDropper
  useLayoutEffect(() => () => sampler.current?.abort(), [])
  function update(next: LabelColor) {
    sampler.current?.abort()
    setColor(next)
    change(labelHex(next))
  }
  async function sample() {
    if (!EyeDropper) return
    sampler.current?.abort()
    const controller = new AbortController()
    sampler.current = controller
    const value = await sampleLabelColor(EyeDropper, controller.signal)
    if (value && !controller.signal.aborted) update(readLabelHex(value, color)!)
  }
  return <>
    <ColorSlider control="area" color={color} update={update} />
    <div className="flex shrink-0 items-center gap-3">
      {EyeDropper && <Button type="button" size="icon" variant="outline" aria-label={t("colorPicker.eyeDropper")}
        title={t("colorPicker.eyeDropper")} onClick={sample}><Pipette aria-hidden="true" /></Button>}
      <ColorSlider control="hue" color={color} update={update} />
    </div>
    <div className="flex shrink-0 items-start gap-1.5">
      <Button type="button" variant="outline" className="w-12 px-1 text-xs" aria-label={t("colorPicker.format") + " · " + format}
        title={t("colorPicker.format")} onClick={() => setFormat(format === "HEX" ? "RGB" : format === "RGB" ? "HSL" : "HEX")}>{format}</Button>
      {format === "HEX" ? <HexField color={color} update={update} /> : <div className="flex min-w-0 flex-1 gap-1.5" dir="ltr">
        {labelChannels(color, format).map(channel => <ChannelField key={channel.key} channel={channel} update={update} />)}
      </div>}
    </div>
    <div role="group" aria-label={t("colorPicker.presets")} className="flex shrink-0 flex-wrap justify-between gap-x-0.5 gap-y-2 px-0.5 pt-1">
      {customSwatches.map(value => <Button key={value} type="button" variant="ghost" size="icon-xs" dir="ltr" aria-label={value}
        title={value} aria-pressed={value === hex} className="rounded-full border-foreground/20 aria-pressed:ring-2 aria-pressed:ring-foreground aria-pressed:ring-offset-2"
        style={{ backgroundColor: value }} onClick={() => update(readLabelHex(value, color)!)} />)}
    </div>
  </>
}

export function ScheduleColor({ value = "", customColors, disabled, change }: {
  value?: string; customColors: boolean; disabled: boolean; change: (color: string) => void
}) {
  const { t } = useTranslation("schedule")
  const [open, setOpen] = useState(false)
  const active = open && !disabled && customColors
  useLayoutEffect(() => { if (disabled || !customColors) setOpen(false) }, [disabled, customColors])
  const custom = isCustomPlanColor(value) ? value : undefined
  const label = t("colorPicker.label"), title = t("colorPicker.custom")
  const chip = custom && <><span className="size-[18px] shrink-0 rounded-full border border-foreground/20" style={{ backgroundColor: custom }} />
    <bdi dir="ltr" className="font-mono">{custom.toUpperCase()}</bdi></>
  return <div role="group" aria-label={label} className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-muted-foreground">
    <span>{label}</span>
    <ColorSelector aria-label={label} disabled={disabled} value={value} onValueChange={change}>
      <ColorSelectorList className="gap-0.5 p-0">
        {[["", "transparent"], ...planColors].map(([key, color]) => {
          const name = t("colorPicker." + (key || "none"))
          return <span key={key} title={name} className="inline-flex">
            <ColorSelectorItem value={key} label={name} color={color} className={cn(
              "size-7 border-0 bg-transparent peer-focus-visible:outline-dashed peer-focus-visible:outline-offset-0 [&>span:last-child]:size-[18px] [&>span:last-child]:border-foreground/15",
              "[&>span:not(:last-child)]:inset-0.5 [&>span:not(:last-child)]:!border-foreground",
              !key && "after:absolute after:h-px after:w-[18px] after:-rotate-45 after:bg-muted-foreground",
            )} />
          </span>
        })}
      </ColorSelectorList>
    </ColorSelector>
    {customColors ? <Popover open={active} onOpenChange={setOpen}>
      <PopoverTrigger disabled={disabled} title={title} aria-label={custom ? title + " · " + custom.toUpperCase() : title}
        render={<Button type="button" variant="ghost" size="xs" className="h-auto min-h-7 max-w-full gap-1.5 whitespace-normal rounded-lg [overflow-wrap:anywhere]" />}>
        {chip ? <><Check aria-hidden="true" />{chip}</> : <><Plus aria-hidden="true" />{title}</>}
      </PopoverTrigger>
      <PopoverContent aria-label={title} side="top" align="start" sideOffset={8}
        className="overflow-y-auto overscroll-contain rounded-xl motion-reduce:animate-none
          max-h-[calc(min(90vh,var(--available-height,100vh))/var(--workspace-scale,1))]
          supports-[height:1dvh]:max-h-[calc(min(90dvh,var(--available-height,100dvh))/var(--workspace-scale,1))]"
        style={{ maxWidth: "calc(min(100vw - 24px, var(--available-width, 100vw)) / var(--workspace-scale, 1))" }}
        onKeyDown={event => event.stopPropagation()}>
        {active && <ColorPanel initial={custom ?? "#4a90e2"} change={hex => { if (hex !== custom?.toLowerCase()) change(hex) }} />}
      </PopoverContent>
    </Popover> : chip && <span className="inline-flex items-center gap-1.5" title={title}>{chip}</span>}
  </div>
}
