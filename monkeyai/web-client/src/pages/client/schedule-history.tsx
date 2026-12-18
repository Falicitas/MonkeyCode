import { useLayoutEffect, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { ChevronRight, RefreshCw, Search, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { runLabels, runReasonText, runStatus, type DeviceSchedules, type SchedulePlan, type ScheduleRun, type ScheduleSession } from "@/lib/device-schedules"
import { canReview, historyGroups, historyNames, historySelection, historyTriggers } from "@/lib/schedule-history"
import { runTime, useScheduleRunActions } from "./schedule-run-actions"
import { ScheduleChevron } from "./schedule-chevron"

function FilterCaption({ name, option, label, disabled }: {
  name: string; option?: string; label?: string; disabled?: boolean
}) {
  const text = useRef<HTMLElement>(null)
  const [show, setShow] = useState(false)
  const trigger = option === undefined
  function clipped() {
    const el = text.current
    return !!el && el.clientWidth > 0 && el.scrollWidth > el.clientWidth
  }
  useLayoutEffect(() => {
    if (!show || !text.current) return
    if (disabled || !clipped()) { setShow(false); return }
    const resize = new ResizeObserver(() => { if (!clipped()) setShow(false) })
    resize.observe(text.current)
    return () => resize.disconnect()
  }, [show, name, disabled])
  const caption = <bdi ref={text} className={trigger ? "block min-w-0 truncate" :
    "block min-w-0 truncate [overflow-wrap:anywhere] max-sm:whitespace-normal [@media(pointer:coarse)]:whitespace-normal [@media(hover:none)]:whitespace-normal"}>{name}</bdi>
  // 共用下拉控件本身，不添加新的焦点；触屏选项直接换行，不依赖悬停。
  return <Tooltip disabled={disabled} open={show} onOpenChange={open => setShow(open && clipped())}>
    {trigger ? <TooltipTrigger data-slot="select-trigger" render={<SelectTrigger size="sm" indicator={<ScheduleChevron />} aria-label={label}
      className="w-full min-w-0 rounded-lg px-3 text-[13px] shadow-none data-[size=sm]:h-[34px] aria-expanded:border-ring aria-expanded:ring-1 aria-expanded:ring-ring" />}>
      <SelectValue className="min-w-0">{caption}</SelectValue>
    </TooltipTrigger> : <TooltipTrigger data-slot="select-item" render={<SelectItem value={option} label={name}
      className="[&>span:first-child]:min-w-0 [&>span:first-child]:flex-1 [@media(pointer:coarse)]:min-h-11" />}>
      {caption}
    </TooltipTrigger>}
    <TooltipContent side={trigger ? "top" : "inline-end"} className="max-w-[min(20rem,calc(100vw-2rem))] whitespace-normal [overflow-wrap:anywhere]">
      <bdi>{name}</bdi>
    </TooltipContent>
  </Tooltip>
}

function HistoryFilter({ label, options, value, select }: {
  label: string; options: Map<string, string>; value: string; select: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const name = options.get(value) ?? label
  return <Select value={value} onOpenChange={setOpen} onValueChange={next => select(next ?? "")}>
    <FilterCaption name={name} label={value ? label + " · ⁨" + name + "⁩" : label} disabled={open} />
    <SelectContent align="start" alignItemWithTrigger={false} className="min-w-0 max-w-[var(--available-width)] rounded-lg p-1">
      <FilterCaption option="" name={label} />
      {[...options].map(([id, title]) => <FilterCaption key={id} option={id} name={title} />)}
    </SelectContent>
  </Select>
}

const groupLabels = { created: "status_created", running: "status_running", completed: "status_success", exception: "exception" }

export function ScheduleHistory({ source, plans, rows, failed, retry, open, deviceName }: {
  source: DeviceSchedules; plans?: SchedulePlan[]; rows?: ScheduleRun[]; failed: boolean; retry: () => Promise<unknown> | undefined
  open: (run: ScheduleSession) => void; deviceName: string
}) {
  const { t, i18n } = useTranslation("schedule")
  const location = useLocation()
  const navigate = useNavigate()
  const params = new URLSearchParams(location.search)
  const { plan, keyword, trigger, status, matches, filtered } = historySelection(params)
  function change(values: Record<string, string>) {
    for (const [key, value] of Object.entries(values)) {
      if (value) params.set(key, value)
      else params.delete(key)
    }
    navigate({ search: params.toString() }, { replace: true, state: location.state })
  }
  const fallback = failed ? "failedRead" : !rows ? "loading" : "missingPlan"
  const names = historyNames(plans ?? [], rows ?? [], plan, t(fallback))
  const zone = plans?.find(p => p.id === plan)?.zone
  const [reading, setReading] = useState(false)
  const lock = useRef(false)
  async function refresh() {
    if (lock.current) return
    lock.current = true
    setReading(true)
    try { await retry() }
    finally { lock.current = false; setReading(false) }
  }
  const actions = useScheduleRunActions(source, rows, deviceName, retry, zone)
  const visible = rows?.filter(matches)
  return <>
    <div className="grid grid-cols-2 gap-2.5 [--action-shadow:none] [--field-surface:var(--background)] [@container(min-width:561px)]:grid-cols-4">
      <label className="relative min-w-0">
        <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input type="search" aria-label={t("searchRuns")} placeholder={t("searchRuns")}
          className="h-[34px] rounded-lg ps-8 shadow-none md:text-[13px]" value={keyword} onChange={event => change({ keyword: event.target.value })} />
      </label>
      <HistoryFilter label={t("allStatuses")} options={new Map(historyGroups.map(key => [key, t(groupLabels[key])]))}
        value={status} select={status => change({ status })} />
      <HistoryFilter label={t("allTypes")} options={new Map(historyTriggers.map(key => [key, t(key)]))}
        value={trigger} select={trigger => change({ trigger })} />
      <HistoryFilter label={t("allTasks")} options={names} value={plan} select={plan => change({ plan })} />
    </div>
    <div className="my-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      {visible && <span role="status">{filtered ? t("matchingRunCount", { count: visible.length }) : t("runTab")}</span>}
      {filtered && <Button size="sm" variant="ghost" onClick={() => change({ keyword: "", plan: "", status: "", trigger: "" })}>{t("resetFilters")}</Button>}
      <Button size="icon-sm" variant="ghost" className="ms-auto" aria-label={t("refresh")} loading={reading} onClick={refresh}><RefreshCw /></Button>
    </div>
    {failed ? <div role="alert" className="flex items-center justify-center gap-2 py-14 text-sm">
      {t("failedRead")}<Button variant="outline" size="sm" loading={reading} onClick={refresh}>{t("refresh")}</Button>
    </div> : !visible || (plan && !plans) ? <p className="py-14 text-center text-sm" role="status">{t("loading")}</p>
      : !visible.length ? <p className="py-14 text-center text-sm text-muted-foreground" role="status">{t(filtered ? "noMatchingRuns" : "noRuns")}</p>
      : <ul className="divide-y rounded-xl border bg-card px-3">
        {visible.map(row => {
          const state = runStatus(row)
          const reason = !row.sessionStatusUnavailable && runReasonText(row, i18n.language)
          const time = runTime(row.due, i18n.language, zone)
          const subject = " · ⁨" + row.name + "⁩ · " + time
          const review = canReview(row)
          const available = source.canOpenSession(row.session)
          return <li key={row.id} className="flex flex-wrap items-center gap-1 py-2">
            <button type="button" disabled={!available} onClick={() => { if (source.canOpenSession(row.session)) open(row) }}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-lg p-2 text-start text-sm enabled:hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
              <span className="min-w-0 flex-1">
                <bdi className="block truncate font-medium" title={row.name}>{row.name}</bdi>
                <span className="mt-1 block text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  <time dateTime={new Date(row.due).toISOString()}>{time}</time> · {t(row.manual ? "manual" : "scheduled")}
                  {reason && " · " + reason}
                  {!available && " · " + t(row.session ? "session_unavailable" : "noSession")}
                </span>
              </span>
              {state && <span className="max-w-[35%] rounded-md bg-muted px-2 py-1 text-xs [overflow-wrap:anywhere]">{t(runLabels[state])}</span>}
              {available && <><span className="sr-only">{t("view")}</span><ChevronRight className="size-4 shrink-0 rtl:rotate-180" /></>}
            </button>
            {row.removable && <Button size="icon-sm" variant="ghost" aria-label={t("removeRun") + subject} title={t("removeRun")}
              onClick={e => actions.ask(row, "removeRun", e.currentTarget)}><Trash2 /></Button>}
            {(row.sessionStatusUnavailable || review) && <div className="flex basis-full flex-wrap items-center gap-2 px-2 text-xs text-muted-foreground">
              {row.sessionStatusUnavailable && <>{t("statusUnavailable")}<Button size="sm" variant="outline" loading={reading}
                aria-label={t("refresh") + subject} onClick={refresh}>{t("refresh")}</Button></>}
              {review && <Button size="sm" variant="outline" aria-label={t("reviewRun") + subject}
                onClick={e => actions.ask(row, "reviewRun", e.currentTarget)}>{t("reviewRun")}</Button>}
            </div>}
          </li>
        })}
      </ul>}
    {actions.dialog}
  </>
}
