import { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { useLocation, useNavigate } from "react-router-dom"
import { ArrowRight01Icon, Clock01Icon, Tick02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { RefreshCw, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { runReasonText, runStatus, type DeviceSchedules, type ScheduleRun } from "@/lib/device-schedules"
import { readChatRuns, runPickerAction, scheduleBackSearch, type FollowUpTarget, type ScheduleRunRef } from "@/lib/schedule-chat"
import { noticeTarget } from "@/lib/schedule-notices"
import { scheduleTabSearch } from "@/lib/schedule-history"
import { scheduleSessionSearch } from "@/lib/schedule-manual"
import { slotSearch } from "@/lib/schedule-week"
import { runTime } from "./schedule-run-actions"
import { useScheduleRead } from "./use-schedule-read"

// 菜单和聊天定位共享同一次精确历史读取，不能独立轮询两份可能不同的结果。
export function useChatRuns(source: DeviceSchedules | undefined, plan: string, selected?: string, followUpSession?: string) {
  const read = useCallback((device: DeviceSchedules, signal: AbortSignal) =>
    readChatRuns(device, plan, selected, signal, followUpSession), [plan, selected, followUpSession])
  return useScheduleRead(plan ? source : undefined, read)
}

export function RetryDestination({ issue, retryScope, disabled, original, detach }: {
  issue?: "loading" | "disconnected" | "unsupported" | "receiptOtherDevice"
  retryScope?: () => void
  disabled: boolean
  original?: () => void
  detach: () => void
}) {
  const { t } = useTranslation("schedule")
  return <div className="mx-2 mt-2 flex min-w-0 flex-wrap items-center gap-1 rounded-xl bg-muted p-2 text-xs [overflow-wrap:anywhere]">
    <span role="status" className="min-w-0 grow">{t(retryScope ? "checkReplyFailed" : issue ?? (original ? "retryFollowUp" : "unsupported"))}</span>
    {issue ? retryScope && <Button type="button" size="sm" variant="outline" onClick={retryScope}>{t("retry")}</Button> : <>
      {original && <Button type="button" size="sm" variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal" disabled={disabled} onClick={original}>{t("returnToRun")}</Button>}
      <Button type="button" size="sm" variant="ghost" className="h-auto min-h-8 max-w-full whitespace-normal" disabled={disabled} onClick={detach}>{t("asNewMessage")}</Button>
    </>}
  </div>
}

// 编辑租约固定原消息的目标，不跟随地址栏，也不为待发列表中的每一行启动轮询。
export function QueueEditRun({ source, session, original }: {
  source?: DeviceSchedules
  session: string
  original: ScheduleRunRef
}) {
  const { t } = useTranslation("schedule")
  const [owner] = useState(source)
  const [attempt, setAttempt] = useState(0)
  const [target, setTarget] = useState<FollowUpTarget>({ issue: "loading" })
  const { plan, run } = original
  useEffect(() => {
    if (!source || source !== owner) return
    const controller = new AbortController()
    setTarget({ issue: "loading" })
    void noticeTarget(source, { session, plan, id: run }, controller.signal).then(row => {
      if (!controller.signal.aborted) setTarget(row ? { run: row } : { issue: "missingRun" })
    }, () => {
      if (!controller.signal.aborted) setTarget({ issue: "runReadFailed" })
    })
    return () => controller.abort()
  }, [owner, source, session, plan, run, attempt])
  if (!source || source !== owner) return <div className="mx-3 mt-2 text-xs" role="status">{t("runFollowUp")}</div>
  return <ScheduleFollowUp target={target} disabled={false} retry={() => { setAttempt(n => n + 1) }} />
}

export function ScheduleFollowUp({ target, disabled, retry, leave, retrying }: {
  target: FollowUpTarget
  retrying?: boolean
  disabled: boolean
  retry: () => Promise<unknown> | void
  leave?: () => void
}) {
  const { t, i18n } = useTranslation("schedule")
  const [reading, setReading] = useState(false)
  const { run, issue } = target
  const loading = issue === "loading"
  return <div className="mx-2 mt-2 flex min-w-0 shrink-0 items-center gap-1 rounded-xl bg-muted py-1 ps-3 pe-1 text-xs">
    {loading ? <Spinner small /> : <HugeiconsIcon icon={Clock01Icon} size={15} className="shrink-0" aria-hidden="true" />}
    <div role="status" aria-atomic="true" className="min-w-0 flex-1 px-1 [overflow-wrap:anywhere]">
      {run ? <>
        <div className="flex flex-wrap gap-x-1.5 font-medium">
          <span>{t(retrying ? "retryFollowUp" : "runFollowUp")}</span>
          <bdi className="min-w-0 flex-1 basis-20 truncate" title={run.name}>{run.name}</bdi>
        </div>
        <time className="text-muted-foreground tabular-nums" dateTime={new Date(run.due).toISOString()}>{runTime(run.due, i18n.language, target.zone)}</time>
      </> : leave ? t(issue) : t("runFollowUp") + " · " + t(issue)}
    </div>
    {(issue === "runReadFailed" || issue === "missingRun") && <Button type="button" variant="outline" size="icon-sm"
      loading={reading} disabled={disabled} title={t("refresh")} aria-label={t("refresh")}
      onClick={async () => { setReading(true); try { await retry() } finally { setReading(false) } }}><RefreshCw /></Button>}
    {leave && <Button type="button" variant="ghost" size="sm" disabled={disabled} title={t("plainChat")} aria-label={t("plainChat")}
      className="h-auto min-h-8 min-w-8 max-w-[45%] whitespace-normal px-2 [overflow-wrap:anywhere]" onClick={leave}>
      <X /><span className="hidden [@container(min-width:480px)]:inline">{t("plainChat")}</span>
    </Button>}
  </div>
}

export function ScheduleRunPicker({ history, plan, selected, disabled, leaveRun, canOpen }: {
  history: ReturnType<typeof useChatRuns>
  canOpen: DeviceSchedules["canOpenSession"]
  plan: string
  selected?: string
  disabled: boolean
  leaveRun?: () => void
}) {
  const { t, i18n } = useTranslation("schedule")
  const location = useLocation()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const { data, failed, retry } = history
  const badge = data?.badge && t("status_" + data.badge)
  const target = leaveRun && data?.runs.find(run => run.id === selected)
  const followUp = leaveRun && [t("runFollowUp"), target && runTime(target.due, i18n.language, data?.zone)].filter(Boolean).join(" · ")
  const label = [t("history"), followUp, badge && t("recent"), badge].filter(Boolean).join(" · ")

  function choose(run?: ScheduleRun, action?: ReturnType<typeof runPickerAction>) {
    if (disabled || (run && (run.plan !== plan || !action || action !== runPickerAction(run, canOpen)))) return
    setOpen(false)
    const back = scheduleBackSearch(location.pathname, location.state?.from)
    const search = !run ? slotSearch(back, plan) : action === "open" ? scheduleSessionSearch(run) : scheduleTabSearch(back, true, plan).toString()
    navigate({ search }, {
      state: { name: location.state?.name, platform: location.state?.platform, from: location.pathname + "?" + back },
    })
  }

  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger render={<Button type="button" variant={leaveRun ? "secondary" : "ghost"} size="sm" disabled={disabled}
      className="gap-1.5 text-sm data-[variant=ghost]:text-muted-foreground" aria-label={label} title={label} />}>
      <HugeiconsIcon icon={Clock01Icon} size={16} aria-hidden="true" />
      <span className="dw-task-label">{t("history")}</span>
      {badge && <span className={"max-w-[min(6rem,16vw)] supports-[width:1cqi]:max-w-[min(6rem,16cqi)] truncate rounded px-1.5 py-0.5 text-xs leading-none " +
        (data?.badge === "error" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground")}>{badge}</span>}
    </PopoverTrigger>
    <PopoverContent align="end" initialFocus={type => type === "keyboard"}
      className="max-h-[min(60vh,560px,var(--available-height))] supports-[height:1svh]:max-h-[min(60svh,560px,var(--available-height))]
        w-[min(440px,calc(100vw-2rem))] gap-1 rounded-lg p-1.5">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 px-1.5 text-xs text-muted-foreground">
        <PopoverTitle>{t("recentRuns")}</PopoverTitle>
        <Button type="button" variant="ghost" size="xs" className="h-6 gap-0.5 px-1" disabled={disabled} onClick={() => choose()}>
          {t("planDetail")}<HugeiconsIcon icon={ArrowRight01Icon} size={12} className="rtl:rotate-180" aria-hidden="true" />
        </Button>
      </div>
      {leaveRun && <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 rounded-md bg-muted px-2 py-1 text-xs">
        <span className="min-w-0 [overflow-wrap:anywhere]">{followUp}</span>
        <Button type="button" size="xs" variant="link" disabled={disabled} onClick={() => { setOpen(false); leaveRun() }}>
          {t("plainChat")}
        </Button>
      </div>}
      {failed ? <div role="alert" className="flex items-center gap-2 p-2 text-sm text-muted-foreground">
        {t("failedRead")}<Button type="button" size="xs" variant="outline" onClick={() => void retry()}>{t("refresh")}</Button>
      </div> : !data?.runs.length ? <p role="status" className="p-2 text-sm text-muted-foreground">
        {t(data ? "historyEmpty" : "loading")}
      </p> : <div className="min-h-0 overflow-y-auto overscroll-contain">
        {data.runs.map(run => {
          const status = runStatus(run)
          const reason = runReasonText(run, i18n.language)
          const action = runPickerAction(run, canOpen)
          const current = selected === run.id
          return <button type="button" key={run.id} aria-current={current || undefined} disabled={disabled || !action}
            className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-start enabled:hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=true]:bg-muted/70"
            onClick={() => choose(run, action)}>
            <HugeiconsIcon icon={current ? Tick02Icon : Clock01Icon} size={14} aria-hidden="true" className="mt-1 shrink-0 text-muted-foreground" />
            <span className="grid min-w-0 flex-1 gap-0.5 [overflow-wrap:anywhere]">
              <time dateTime={new Date(run.due).toISOString()} className="text-sm font-medium tabular-nums">
                {runTime(run.due, i18n.language, data.zone)}
              </time>
              <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                {status && <span className={status === "error" ? "text-destructive" : undefined}>
                  {t(status === "idle" ? "status_success" : "status_" + status)}
                </span>}
                <span>{t(run.manual ? "manual" : "scheduled")}</span>
                {action !== "open" && <span>{t(run.session ? "session_unavailable" : "noSession")}</span>}
              </span>
              {reason && <span className="text-xs text-muted-foreground">{reason}</span>}
            </span>
            {action && <span className="max-w-[35%] rounded-md border px-2 py-0.5 text-xs [overflow-wrap:anywhere]">{t(action)}</span>}
          </button>
        })}
      </div>}
    </PopoverContent>
  </Popover>
}
