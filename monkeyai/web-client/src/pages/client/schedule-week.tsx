import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { weekLabelStyle } from "@/lib/schedule-color"
import { runLabels, scheduleAttachmentImage, scheduleRule, type ScheduleAttachment, type SchedulePlan, type ScheduleSlot } from "@/lib/device-schedules"
import { dayKey, focusGroup, folderHeight, hourHeight, localDay, scheduleWeek, timelineTop, watchWeekLayout, weekCardLines, weekGroups, weekPosition, type WeekEntry } from "@/lib/schedule-week"
import { cn } from "@/lib/utils"
import { FileIcon } from "./device-chat-files"
import "./schedule-week.css"

type OpenEntry = (id: string, button: HTMLButtonElement, slot?: ScheduleSlot) => void
type WeekActions = { open: OpenEntry; menu: (plan: SchedulePlan) => ReactNode; clock: (date: Date) => string }

const segments = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : undefined
function initials(name: string) {
  const title = name.trim()
  if (!segments) return Array.from(title).slice(0, 2).join("")
  let result = "", count = 0
  for (const { segment } of segments.segment(title)) {
    result += segment
    if (++count === 2) break
  }
  return result
}

function CardFile({ file }: { file: ScheduleAttachment }) {
  const image = scheduleAttachmentImage(file)
  const [broken, setBroken] = useState<string>()
  return <div title={file.name} className="mx-2 mt-[3px] flex h-[32px] items-center gap-1 rounded bg-muted px-1 text-[11px] leading-3">
    {image && image !== broken ? <img alt="" src={image} loading="lazy" draggable={false} className="h-6 w-8 shrink-0 object-contain" onError={() => setBroken(image)} />
      : <span className="shrink-0"><FileIcon path={file.name} /></span>}
    <div className="min-w-0"><bdi className="block truncate">{file.name}</bdi>
      {file.preview?.text && <small className="block truncate text-muted-foreground">{file.preview.text}</small>}
    </div>
  </div>
}

const markColors = { created: "bg-muted-foreground", running: "bg-blue-500", idle: "bg-success", error: "bg-destructive", interrupted: "bg-amber-500" }
function SlotMark({ status }: Pick<WeekEntry, "status">) {
  const { t } = useTranslation("schedule")
  const label = status && t(runLabels[status])
  return <span className={cn("size-1.5 shrink-0 rounded-full", status ? markColors[status] : "border border-muted-foreground/50")}
    role={label ? "img" : undefined} aria-label={label} title={label} aria-hidden={!label || undefined} />
}

function SlotCard({ item, nextTop, open, clock, menu }: WeekActions & { item: WeekEntry; nextTop: number }) {
  const { t, i18n } = useTranslation("schedule")
  const { plan, date, status, attachment } = item
  const cadence = plan.rule.startsWith("interval:") ? scheduleRule(plan.rule, i18n.language) : ""
  const description = [cadence, plan.prompt.trim()].filter(Boolean).join(" · ")
  const time = item.slots.length > 1 ? t("dayFrom", { time: clock(date) }) : clock(date)
  const label = status ? t(runLabels[status]) : item.runId ? undefined : t("notRun")
  // 仅附件的间隔任务也有一行频率。卡头、标题和首行须装进时间轴预留的 80px，不能压住下一个时刻。
  return <article className="relative mx-auto max-w-[360px] rounded-xl border bg-card pb-[6px] text-card-foreground shadow-sm [container-type:inline-size] focus-within:ring-2 focus-within:ring-ring">
    <div className="flex h-[25px] items-center gap-1 rounded-t-[11px] border-b bg-card ps-1.5 text-[11px] [&_button]:size-6" style={weekLabelStyle(plan.color)}>
      <time dateTime={date.toISOString()} className="me-auto truncate font-medium tabular-nums" title={time}>{time}</time>
      <span className="min-w-0 truncate [@container(max-width:118px)]:sr-only" title={label}>{label}</span>{menu(plan)}
    </div>
    <div className="flex h-[25px] items-center gap-1.5 px-2">
      <SlotMark status={status} />
      <button type="button" data-week-task="" className="truncate text-start text-[13px] font-medium outline-none after:absolute after:inset-0"
        aria-haspopup="dialog" title={[plan.name, time, cadence].filter(Boolean).join(" · ")}
        onClick={e => open(plan.id, e.currentTarget, item.target)}>
        <bdi>{plan.name}</bdi><span className="sr-only"> · {time} {cadence}</span>
      </button>
    </div>
    {description && <p dir="auto" className="mx-2 mt-[4px] line-clamp-1 whitespace-pre-line text-xs leading-[16px] text-muted-foreground [overflow-wrap:anywhere]"
      style={{ WebkitLineClamp: weekCardLines(item, nextTop) }}>{description}</p>}
    {attachment && <CardFile file={attachment} />}
  </article>
}

function SlotFolder({ items, open, clock }: Pick<WeekActions, "open" | "clock"> & { items: WeekEntry[] }) {
  const { t } = useTranslation("schedule")
  const first = items[0], last = items[items.length - 1]
  const range = first.top === last.top ? clock(first.date) : clock(first.date) + "–" + clock(last.date)
  const count = t("groupCount", { count: items.length })
  return <div className="flex max-w-[360px] flex-col rounded-xl border bg-card text-card-foreground shadow-sm [container-type:inline-size]" style={{ maxHeight: folderHeight }}>
    <div className="flex shrink-0 items-center justify-between gap-1 rounded-t-xl bg-muted px-1.5 py-1 text-[11px]" title={range}>
      <strong className="truncate font-medium">{count}</strong><span className="truncate tabular-nums [@container(max-width:118px)]:sr-only">{range}</span>
    </div>
    <div role="group" aria-label={count + " · " + range} className="min-h-0 divide-y overflow-y-auto overscroll-contain rounded-b-xl">
      {items.map(item => {
        const { plan, date } = item
        const subject = [plan.name, clock(date), item.status && t(runLabels[item.status])].filter(Boolean).join(" · ")
        return <button type="button" data-week-task="" key={item.key} title={subject} aria-haspopup="dialog"
          onClick={e => open(plan.id, e.currentTarget, item.target)}
          className="flex h-8 w-full items-center gap-1 ps-1.5 text-start text-xs hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
          <SlotMark status={item.status} />
          <bdi className="min-w-0 flex-1 truncate">{plan.name}</bdi>
          <time dateTime={date.toISOString()} className="text-[10px] text-muted-foreground [@container(max-width:170px)]:sr-only">{clock(date)}</time>
          <bdi aria-hidden="true" className="w-7 shrink-0 truncate rounded-s bg-muted px-0.5 text-center text-[10px] leading-6" style={weekLabelStyle(plan.color, true)}>{initials(plan.name)}</bdi>
        </button>
      })}
    </div>
  </div>
}

export function ScheduleWeek({ day, choose, plans, slots, query, clearFilters, open, menu, focus }: {
  day: Date; choose: (key: string) => void; plans: SchedulePlan[]; slots: ScheduleSlot[]; query: string
  clearFilters: () => void
  open: OpenEntry; menu: WeekActions["menu"]; focus?: { id: string; due: number }
}) {
  const { t, i18n } = useTranslation("schedule")
  const root = useRef<HTMLDivElement>(null)
  const reveal = useRef<number>(undefined)
  const [position] = useState(weekPosition)
  const { dates } = scheduleWeek(day)
  const now = new Date(), today = +localDay(now)
  const days = weekGroups(dates, plans, slots, query, +now)
  const selected = days[dates.findIndex(d => +d === +day)]
  const focused = focusGroup(selected, focus)
  const focusKey = focused && focus ? focus.id + ":" + focus.due : ""
  const view = dayKey(dates[0]) + ":" + query.trim().toLocaleLowerCase()
  const first = days.findIndex(groups => groups.length > 0)
  const earliest = Math.min(...days.map(groups => groups[0]?.top ?? Infinity))
  const selectedTop = selected[0]?.top
  const focusTop = focused?.top
  const selectedDay = +day
  useLayoutEffect(() => {
    if (root.current) return watchWeekLayout(root.current)
  }, [])
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const single = el.hasAttribute("data-single-day")
    // 仅空白日的主动跳转需要移交焦点。日期按钮间切换和后台刷新仍保留原滚动位置。
    const jump = single && reveal.current === selectedDay
    reveal.current = undefined
    const top = jump ? selectedTop : position(view, earliest, single ? selectedTop : undefined, focusKey, focusTop)
    if (top !== undefined) el.scrollTop = Math.max(0, top - Math.min(hourHeight, el.clientHeight / 4))
    if (jump) el.querySelector<HTMLButtonElement>(".week-column[data-selected] [data-week-task]")?.focus({ preventScroll: true })
  }, [position, view, earliest, selectedDay, selectedTop, focusKey, focusTop])

  const lang = i18n.language
  const numbers = new Intl.NumberFormat(lang)
  const timeOptions = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const
  const clock = new Intl.DateTimeFormat(lang, timeOptions).format
  const hours = new Intl.DateTimeFormat(lang, { ...timeOptions, timeZone: "UTC" })
  return <div ref={root} tabIndex={0} aria-label={t("weekView")} role="region"
    className="schedule-week min-h-48 flex-1 scroll-pt-20 overflow-auto overscroll-contain rounded-xl border focus-visible:outline-ring">
    <div className="week-heading sticky top-0 z-20 grid border-b bg-background">
      <span />
      {dates.map(date => <button type="button" key={+date} aria-pressed={+day === +date}
        disabled={date.getFullYear() < 1970 || date.getFullYear() > 9999} aria-current={+date === today ? "date" : undefined}
        aria-label={date.toLocaleDateString(lang, { dateStyle: "full" })} onClick={() => choose(dayKey(date))}
        className="grid min-w-0 justify-items-center gap-1 py-2 text-xs text-muted-foreground hover:bg-muted/60 focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:bg-muted disabled:opacity-40">
        <span className="max-w-full truncate">{date.toLocaleDateString(lang, { weekday: "short" })}</span>
        <b className={cn("grid size-7 place-items-center rounded-full text-base font-medium text-foreground",
          +day === +date ? "bg-foreground text-background" : +date === today && "ring-1 ring-inset ring-current")}>{numbers.format(date.getDate())}</b>
      </button>)}
    </div>
    {first < 0 ? <div className="flex flex-col items-center gap-3 px-3 py-10 text-center text-sm text-muted-foreground">
      <p role="status">{t(query.trim() ? "noMatch" : "emptyWeek")}</p>
      {query.trim() && <Button type="button" size="sm" variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal" onClick={clearFilters}>
        {t("resetFilters")}
      </Button>}
    </div>
      : <div className="week-timeline relative grid" style={{ height: hourHeight * 24 }}>
        <div className="relative text-center font-mono text-[10px] text-muted-foreground">
          {Array.from({ length: 24 }, (_, hour) => <span className="absolute inset-x-0 -translate-y-1/2 first:translate-y-0" key={hour} style={{ top: hour * hourHeight }}>
            {hours.format(Date.UTC(2026, 0, 1, hour))}
          </span>)}
        </div>
        {dates.map((date, index) => <div key={+date} data-selected={+day === +date || undefined} className="week-column relative min-w-0 border-s data-selected:bg-muted/60">
          {+day === +date && !days[index].length && <div className="week-empty sticky top-20 z-[1] bg-background p-4 text-center text-sm text-muted-foreground">
            {t("emptyDay")} <Button type="button" variant="link" className="h-auto max-w-full whitespace-normal" onClick={() => {
              reveal.current = +dates[first]
              choose(dayKey(dates[first]))
            }}>{t("goToTaskDay")}</Button>
          </div>}
          {days[index].map((group, i) => <div key={group.items[0].key} className="absolute inset-x-0.5 z-[1] rounded-xl" style={{ top: group.top }}>
            {group.items.length === 1 ? <SlotCard item={group.items[0]} open={open} menu={menu} clock={clock} nextTop={days[index][i + 1]?.top ?? Infinity} />
              : <SlotFolder items={group.items} open={open} clock={clock} />}
          </div>)}
        </div>)}
        {dates.some(date => +date === today) && <div data-selected={+day === today || undefined}
          className="week-now pointer-events-none absolute start-[49px] end-0 border-t border-foreground" style={{ top: timelineTop(now) }}>
          <span className="absolute end-full me-1 -translate-y-1/2 rounded-lg bg-foreground px-1 py-0.5 font-mono text-[10px] text-background">{clock(now)}</span>
        </div>}
      </div>}
  </div>
}
