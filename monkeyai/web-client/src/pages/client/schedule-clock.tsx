import { useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react"
import { useTranslation } from "react-i18next"
import { clockEntry, clockFormat, clockParts, pastedClock, twoDigits } from "@/lib/schedule-ranges"

type ClockRef = RefObject<HTMLInputElement | null>

function Segment({ id, input, previous, next, value, max, label, digits, unit, onChange, onPaste }: {
  id?: string; input: ClockRef; previous?: ClockRef; next?: ClockRef
  label: string; digits: string[]; unit: Intl.NumberFormat
  value?: number; max: number; onChange: (value: number) => void; onPaste: (clock: string) => void
}) {
  const [prefix, setPrefix] = useState<string | null>(null)
  const drag = useRef<{ id: number; x: number; value: number } | null>(null)
  const formatted = value === undefined ? "" : twoDigits(value)
  useLayoutEffect(() => {
    if (document.activeElement !== input.current) return
    if (prefix === null) input.current?.select()
    else input.current?.setSelectionRange(prefix.length, prefix.length)
  }, [input, prefix, value])

  function adjust(n: number) {
    setPrefix(null)
    const bounded = Math.max(0, Math.min(max, n))
    if (bounded !== value) onChange(bounded)
  }

  return <span className="relative grid h-[30px] min-w-[26px] place-items-center rounded-md hover:bg-muted focus-within:bg-muted focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring">
    <input id={id} ref={input} type="text" inputMode="numeric" autoComplete="off" maxLength={2} role="spinbutton"
      className="absolute inset-0 size-full cursor-ew-resize touch-pan-y select-none opacity-0"
      aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-invalid={value === undefined}
      aria-valuetext={value === undefined ? undefined : unit.format(value)}
      value={prefix ?? formatted.split("").map(d => digits[Number(d)]).join("")}
      onFocus={e => e.currentTarget.select()} onBlur={() => setPrefix(null)}
      onChange={e => {
        const entry = clockEntry(e.target.value, max)
        if (!entry) { setPrefix(null); e.target.select(); return }
        onChange(entry.value)
        if (!entry.complete) setPrefix(e.target.value)
        else { setPrefix(null); e.target.select(); next?.current?.focus() }
      }}
      onPaste={e => {
        const text = e.clipboardData.getData("text")
        const clock = pastedClock(text)
        if (!clock && clockEntry(text, max)) return
        e.preventDefault()
        if (clock) { setPrefix(null); onPaste(clock); e.currentTarget.select() }
      }}
      onKeyDown={e => {
        if (e.defaultPrevented || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.altKey || e.metaKey || e.ctrlKey) return
        switch (e.key) {
          case "ArrowUp": adjust((value ?? 0) + (e.shiftKey ? 10 : 1)); break
          case "ArrowDown": adjust((value ?? 0) - (e.shiftKey ? 10 : 1)); break
          case "PageUp": adjust((value ?? 0) + 10); break
          case "PageDown": adjust((value ?? 0) - 10); break
          case "Home": adjust(0); break
          case "End": adjust(max); break
          case "ArrowLeft": previous?.current?.focus(); break
          case "ArrowRight": case ":": next?.current?.focus(); break
          case "Enter": e.currentTarget.blur(); break
          default: return
        }
        e.preventDefault()
        e.stopPropagation()
      }}
      onPointerDown={e => {
        if (value !== undefined && e.isPrimary && e.button === 0) {
          drag.current = { id: e.pointerId, x: e.clientX, value }
          e.currentTarget.setPointerCapture(e.pointerId)
        }
      }}
      onPointerMove={e => {
        const start = drag.current
        if (start?.id === e.pointerId) adjust(start.value + Math.trunc((e.clientX - start.x) / 8))
      }}
      onPointerUp={e => {
        if (drag.current?.id !== e.pointerId) return
        drag.current = null
        setPrefix(null)
        e.currentTarget.select()
      }}
      onLostPointerCapture={() => { drag.current = null }} />
    <span className="pointer-events-none flex select-none" aria-hidden="true">
      {!formatted && <span className="text-muted-foreground">––</span>}
      {formatted.split("").map((digit, i) => <span key={i} className="h-[1.25em] w-[0.64em] overflow-hidden text-center">
        <span className="block leading-[1.25em] motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out"
          style={{ transform: "translateY(-" + Number(digit) * 10 + "%)" }}>
          {digits.map(n => <span className="block" key={n}>{n}</span>)}
        </span>
      </span>)}
    </span>
  </span>
}

export function ScheduleClock({ clock, hours, onChange, error }: { clock: string; hours: ClockRef; onChange: (clock: string) => void; error?: string }) {
  const id = useId()
  const { t, i18n } = useTranslation("schedule")
  const format = useMemo(() => clockFormat(i18n.language), [i18n.language])
  const minutes = useRef<HTMLInputElement>(null)
  const { hour, minute } = clockParts(clock)
  return <div role="group" aria-label={t("startTime")} aria-invalid={!!error} aria-describedby={error}
    className="schedule-field flex h-10 min-w-0 max-w-full items-center gap-2 rounded-[10px] border bg-card px-3 text-[13px] text-muted-foreground aria-invalid:border-destructive">
    <label className="truncate" htmlFor={id}>{t("startTime")}</label>
    <span dir="ltr" className="inline-flex items-center text-[15px] font-medium tabular-nums text-foreground">
      <Segment id={id} input={hours} next={minutes} value={hour ? Number(hour) : undefined} max={23}
        label={t("hours")} digits={format.digits} unit={format.hours}
        onChange={n => onChange(twoDigits(n) + ":" + minute)} onPaste={onChange} />
      <span aria-hidden="true" className="select-none text-muted-foreground">:</span>
      <Segment input={minutes} previous={hours} value={minute ? Number(minute) : undefined} max={59}
        label={t("minutes")} digits={format.digits} unit={format.minutes}
        onChange={n => onChange(hour + ":" + twoDigits(n))} onPaste={onChange} />
    </span>
  </div>
}
