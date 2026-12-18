import { useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type Ref } from "react"
import { useTranslation } from "react-i18next"
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { calendarTarget, monthGrid, pickDay, selectableDay, shiftMonth, validityFocus, validityFormat } from "@/lib/schedule-ranges"
import { ScheduleChevron } from "./schedule-chevron"

const steps = [
  [-12, "prevYear", ChevronsLeft], [-1, "prevMonth", ChevronLeft],
  [1, "nextMonth", ChevronRight], [12, "nextYear", ChevronsRight],
] as const

export function ScheduleValidity({ start, end, earliest, openEndFrom, singleDay = false, adjust, onChange, missingStart, error }: {
  start: string; end: string; earliest: string; onChange: (from: string, until: string) => void
  openEndFrom?: string; singleDay?: boolean; adjust?: Ref<(today: string) => void>
  missingStart?: boolean; error?: string
}) {
  const { t, i18n } = useTranslation("schedule")
  const language = i18n.language
  const format = useMemo(() => validityFormat(language), [language])
  const triggerId = useId(), description = useId(), endpointLabel = useId()
  const [open, setOpen] = useState(!!openEndFrom)
  const initial = validityFocus(start, end, singleDay, openEndFrom)
  const [range, setRange] = useState(initial.range)
  const [cursor, setCursor] = useState(initial.cursor)
  const [month, setMonth] = useState(() => shiftMonth(cursor, 0)!)
  const days = useRef<HTMLDivElement>(null)
  const active = useRef<HTMLButtonElement>(null)
  const endButton = useRef<HTMLButtonElement>(null)
  const focusAfterMove = useRef("")
  const label = t(singleDay ? "date" : "validDate")
  const rangeText = (day: string) => day ? format.date(day) : t("validityLong")
  const summary = singleDay ? rangeText(start) : (missingStart ? t("chooseDate") : rangeText(start)) + " – " + rangeText(end)
  const focused = range[range.editing] || range.start
  function show(adjustFrom?: string) {
    const next = validityFocus(start, end, singleDay, adjustFrom)
    setRange(next.range)
    setCursor(next.cursor)
    setMonth(shiftMonth(next.cursor, 0)!)
    setOpen(true)
  }
  useImperativeHandle(adjust, () => show)
  useLayoutEffect(() => {
    if (!focusAfterMove.current) return
    days.current?.querySelector<HTMLButtonElement>('[data-date="' + focusAfterMove.current + '"]:not([data-other])')?.focus()
    focusAfterMove.current = ""
  }, [month])

  function move(event: KeyboardEvent<HTMLButtonElement>, day: string) {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const target = calendarTarget(day, event.key, language, event.shiftKey)
    if (target === undefined) return
    event.preventDefault()
    if (!selectableDay(range, target, earliest)) return
    const button = days.current?.querySelector<HTMLButtonElement>('[data-date="' + target + '"]:not([data-other])')
    if (button?.getClientRects().length) button.focus()
    else {
      focusAfterMove.current = target
      setMonth(shiftMonth(target, 0)!)
    }
  }

  function calendar(first: string, index: number) {
    const grid = monthGrid(first, language)
    const current = (key: string) => key.slice(0, 7) === first.slice(0, 7)
    const available = (key: string) => current(key) && selectableDay(range, key, earliest)
    const tabStop = [cursor, focused].find(available) ?? grid.find(available)
    const title = format.month(first)
    return <section key={index} aria-label={title} className={index
      ? "hidden min-w-0 [@container(min-width:496px)]:block min-[561px]:supports-[not_(container-type:inline-size)]:block" : "min-w-0"}>
      <div className="grid min-h-9 grid-cols-[28px_28px_minmax(0,1fr)_28px_28px] items-center gap-0.5 text-center">
        {steps.map(([offset, label, Icon]) => {
          const target = shiftMonth(month, offset)
          return <Button key={label} type="button" size="icon-sm" variant="ghost" aria-label={t(label)}
            className="size-7" disabled={!target} onClick={() => { if (target) setMonth(target) }}>
            <Icon className="rtl:rotate-180" aria-hidden="true" />
          </Button>
        })}
        <strong aria-live="polite" className="col-start-3 row-start-1 text-balance font-semibold leading-tight [overflow-wrap:anywhere]">{title}</strong>
      </div>
      <div className="mt-2 grid grid-cols-7 justify-items-center text-xs tabular-nums">
        {/* 取第二周，避免公元第一年跨界的空格参与日期格式化。 */}
        {grid.slice(7, 14).map(day => <span key={day} className="flex min-h-7 max-w-full items-center text-center text-muted-foreground [overflow-wrap:anywhere] rtl:text-[11px]">
          {format.weekday(day)}
        </span>)}
        {grid.map((day, i) => {
          if (!day) return <span key={i} />
          const other = !current(day)
          const selected = day === range.start || day === range.end
          const between = !other && range.end && day > range.start && day < range.end
          const tone = selected ? "bg-foreground text-background" : between ? "bg-foreground/10" : other ? "text-muted-foreground" : ""
          return <button type="button" key={day} data-date={day} data-other={other || undefined}
            className={"h-8 w-full max-w-8 rounded-lg text-[13px] outline-offset-[-2px] hover:enabled:ring-1 hover:enabled:ring-ring focus-visible:outline focus-visible:outline-ring disabled:opacity-40 " + tone}
            ref={!index && day === tabStop ? active : undefined} tabIndex={day === tabStop ? 0 : -1}
            aria-label={format.full(day)} aria-pressed={selected} aria-describedby={singleDay ? undefined : endpointLabel}
            onFocus={() => setCursor(day)}
            disabled={!selectableDay(range, day, earliest)} onKeyDown={e => move(e, day)}
            onClick={() => setRange(singleDay ? { ...range, start: day } : pickDay(range, day, earliest))}>{format.day(day)}</button>
        })}
      </div>
    </section>
  }
  const second = shiftMonth(month, 1)
  return <Popover open={open} triggerId={triggerId} onOpenChange={next => next ? show() : setOpen(false)}>
    <PopoverTrigger id={triggerId} render={<Button type="button" variant="outline" className="schedule-field h-10 min-w-0 flex-1 justify-start gap-2 rounded-[10px] bg-card px-3 text-[13px] shadow-none" />}
      aria-label={label} aria-invalid={!!error} aria-describedby={error ? description + " " + error : description} title={summary}>
      <span className="font-normal text-muted-foreground">{label}</span>
      <span id={description} className="min-w-0 flex-1 truncate text-start tabular-nums">{summary}</span>
      <ScheduleChevron />
    </PopoverTrigger>
    <PopoverContent align="end" side="top" sideOffset={8} aria-label={label} initialFocus={active}
      className="max-h-[min(90vh,var(--available-height))] supports-[height:1dvh]:max-h-[min(90dvh,var(--available-height))]
        w-[min(536px,calc(100vw-24px))] gap-2 overflow-y-auto overscroll-contain rounded-xl p-3 [container-type:inline-size]">
      {!singleDay && <div role="group" aria-label={label} className="grid grid-cols-2 gap-2">
        {(["start", "end"] as const).map(endpoint => <Button key={endpoint} type="button" variant="outline"
          ref={endpoint === "end" ? endButton : undefined} aria-pressed={range.editing === endpoint}
          className="h-auto min-w-0 flex-col items-start gap-1 whitespace-normal py-1.5 text-start text-[13px] shadow-none [overflow-wrap:anywhere] aria-pressed:border-foreground aria-pressed:bg-muted [@container(min-width:400px)]:flex-row [@container(min-width:400px)]:flex-wrap [@container(min-width:400px)]:items-center [@container(min-width:400px)]:justify-between"
          onClick={() => {
            const target = range[endpoint] || range.start
            setRange({ ...range, editing: endpoint })
            setCursor(target)
            setMonth(shiftMonth(target, 0)!)
          }}>
          <span id={range.editing === endpoint ? endpointLabel : undefined} className="font-normal text-muted-foreground">{t(endpoint === "start" ? "effectiveDate" : "untilDate")}</span>
          <bdi className="max-w-full tabular-nums">{rangeText(range[endpoint])}</bdi>
        </Button>)}
      </div>}
      {/* 旧内核没有容器查询，按客户端 560px 分界切换单双月。 */}
      <div ref={days} className="grid grid-cols-1 gap-4 [@container(min-width:496px)]:grid-cols-2 min-[561px]:supports-[not_(container-type:inline-size)]:grid-cols-2">
        {calendar(month, 0)}{second && calendar(second, 1)}
      </div>
      <footer className="flex flex-wrap items-center justify-end gap-2 border-t pt-2">
        {range.end && <Button type="button" variant="ghost" size="sm" className="me-auto h-auto min-h-8 max-w-full whitespace-normal"
          onClick={() => {
            setRange({ ...range, end: "", editing: "end" })
            endButton.current?.focus()
          }}>{t("setOngoing")}</Button>}
        <Button type="button" size="sm" className="min-w-16" onClick={() => {
          if (missingStart || range.start !== start || range.end !== end) onChange(range.start, range.end)
          setOpen(false)
        }}>{t("confirm")}</Button>
      </footer>
    </PopoverContent>
  </Popover>
}
