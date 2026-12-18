import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react"
import { useTranslation } from "react-i18next"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { monthGrid, shiftMonth } from "@/lib/schedule-ranges"
import { dayKey, scheduleWeek, weekDate, weekDateTarget } from "@/lib/schedule-week"
import { cn } from "@/lib/utils"
import { ScheduleChevron } from "./schedule-chevron"

export function WeekDate({ day, choose }: { day: Date; choose: (key: string) => void }) {
  const { t, i18n } = useTranslation("schedule")
  const lang = i18n.language
  const selected = dayKey(day)
  const today = dayKey(new Date())
  const { dates } = scheduleWeek(day)
  const label = new Intl.DateTimeFormat(lang, { month: "short", day: "numeric" }).formatRange(dates[0], dates[6])
  const [open, setOpen] = useState(false)
  const triggerId = useId()
  const [cursor, setCursor] = useState(selected)
  const month = shiftMonth(cursor, 0)!
  const previous = weekDateTarget(cursor, "PageUp", lang), next = weekDateTarget(cursor, "PageDown", lang)
  const grid = monthGrid(month, lang)
  const active = useRef<HTMLButtonElement>(null)
  const focusDate = useRef(false)
  useLayoutEffect(() => {
    if (focusDate.current) active.current?.focus()
    focusDate.current = false
  }, [cursor])
  const date = (key: string, options: Intl.DateTimeFormatOptions) =>
    new Date(key).toLocaleDateString(lang, { ...options, timeZone: "UTC" })
  function move(e: KeyboardEvent<HTMLButtonElement>, key: string) {
    if (e.altKey || e.metaKey || e.ctrlKey) return
    const target = weekDateTarget(key, e.key, lang, e.shiftKey)
    if (target === undefined) return
    e.preventDefault()
    if (!target || target === cursor) return
    focusDate.current = true
    setCursor(target)
  }
  return <Popover open={open} triggerId={triggerId} onOpenChange={next => {
    if (next) setCursor(selected)
    setOpen(next)
  }}>
    <PopoverTrigger id={triggerId} render={<Button type="button" variant="ghost" size="sm" />} aria-label={t("chooseDate") + " · " + label}>
      {label}<ScheduleChevron />
    </PopoverTrigger>
    <PopoverContent align="start" initialFocus={active} aria-label={t("chooseDate")}
      className="w-[min(296px,calc(100vw-24px))] max-h-[var(--available-height)] gap-2 overflow-y-auto p-3">
      <div className="flex items-center justify-between rounded-lg bg-muted p-0.5">
        <Button variant="ghost" size="icon-sm" aria-label={t("prevMonth")} disabled={!previous}
          onClick={() => { if (previous) setCursor(previous) }}><ChevronLeft className="rtl:rotate-180" /></Button>
        <strong className="text-sm" aria-live="polite">{date(month, { month: "long", year: "numeric" })}</strong>
        <Button variant="ghost" size="icon-sm" aria-label={t("nextMonth")} disabled={!next}
          onClick={() => { if (next) setCursor(next) }}><ChevronRight className="rtl:rotate-180" /></Button>
      </div>
      <div className="grid grid-cols-7 text-center text-xs">
        {grid.slice(0, 7).map(key => <span key={key} className="leading-8 text-muted-foreground">{date(key, { weekday: "narrow" })}</span>)}
        {grid.map((key, i) => key ? <button type="button" key={key} ref={key === cursor ? active : undefined}
          className={cn("h-9 rounded-lg tabular-nums outline-offset-[-2px] hover:enabled:ring-1 hover:ring-ring focus-visible:outline focus-visible:outline-ring disabled:opacity-40",
            key === selected ? "bg-primary text-primary-foreground" : key.slice(0, 7) !== month.slice(0, 7) && "text-muted-foreground")}
          disabled={!weekDate(key)} tabIndex={key === cursor ? 0 : -1} aria-label={date(key, { dateStyle: "full" })}
          aria-current={key === today ? "date" : undefined}
          aria-pressed={key === selected} onKeyDown={e => move(e, key)} onClick={() => { choose(key); setOpen(false) }}>
          {date(key, { day: "numeric" })}
        </button> : <span key={i} />)}
      </div>
    </PopoverContent>
  </Popover>
}
