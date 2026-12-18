import type { ReactNode, RefObject } from "react"
import { useLocation } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { FileText, LockKeyhole } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { instructionSteps } from "@/lib/schedule-instructions"
import { archivedScheduleName } from "@/lib/schedule-chat"
import { canRepairRun } from "@/lib/schedule-draft"
import {
  latestRun, runLabels, runReason, runReasonText, runStatus, scheduleAttachmentImage, scheduleAttachments, scheduleDetailTiming,
  type DeviceSchedules, type ScheduleAttachment, type SchedulePlan, type ScheduleRun,
} from "@/lib/device-schedules"
import { FileIcon, fileKind } from "./device-chat-files"
import { runTime } from "./schedule-run-actions"

function DetailAttachments({ plan, images }: { plan: SchedulePlan; images?: ReadonlyMap<string, string> }) {
  const { t, i18n } = useTranslation("schedule")
  const files = scheduleAttachments(plan)
  if (!files.length) return null
  const count = new Intl.NumberFormat(i18n.language)
  const groups = new Map<ReturnType<typeof fileKind>, ScheduleAttachment[]>()
  for (const file of files) {
    const kind = fileKind(file.name)
    if (!groups.has(kind)) groups.set(kind, [])
    groups.get(kind)!.push(file)
  }
  return <section className="mt-7 text-xs text-muted-foreground">
    <h3 className="font-semibold">{t("attachmentHeading")} <span className="rounded bg-muted px-1.5">{count.format(files.length)}</span></h3>
    {[...groups].map(([kind, items]) => <div key={kind} className="mt-3">
      <h4>{t("attachmentGroup." + kind)} · {count.format(items.length)}</h4>
      <ul tabIndex={0} aria-label={t("attachmentGroup." + kind)} className="mt-1.5 flex gap-2 overflow-x-auto pb-1.5 focus-visible:outline-ring">
        {items.map((file, index) => {
          const image = scheduleAttachmentImage(file, images)
          return <li key={file.uri + ":" + index} className="w-[104px] shrink-0 overflow-hidden rounded-lg border bg-card text-card-foreground" title={file.name}>
            <div className="grid h-16 place-items-center bg-muted [&_svg]:!size-6">
              {image ? <img alt="" loading="lazy" src={image} className="h-16 w-full object-contain" />
                : <FileIcon path={file.name} />}
            </div>
            <bdi className="block truncate px-2 py-1.5 text-[11px]">{file.name}</bdi>
          </li>
        })}
      </ul>
    </div>)}
  </section>
}

type DetailRuns = { runs?: ScheduleRun[]; retry: () => void; repairAction?: ReactNode }

function LatestRun({ plan, zone, runs, retry, repairAction }: DetailRuns & { plan: SchedulePlan; zone: string }) {
  const { t, i18n } = useTranslation("schedule")
  const last = runs && latestRun(runs)
  const status = last && runStatus(last)
  const reason = last && runReason(last)
  const dot = status === "idle" ? "bg-success" : status === "error" ? "bg-destructive" : status === "running" ? "bg-blue-500" : "bg-muted-foreground"
  return <div className="flex flex-wrap items-center gap-2 border-t pt-3 text-xs text-muted-foreground">
    <span aria-hidden="true" className={"size-1.5 rounded-full " + dot} />
    {!runs ? <span role="alert">{t("runReadFailed")}</span>
      : !last ? t("noRunRecord") : <>
        {t(last.notStarted ? "recent" : "lastRun")}
        {status && <strong className="font-medium text-foreground">{t(runLabels[status])}</strong>}
        <time className="tabular-nums" dateTime={new Date(last.due).toISOString()}>
          {runTime(last.due, i18n.language, zone)}
        </time>
        {reason && <span className="min-w-0 [overflow-wrap:anywhere]">{runReasonText(last, i18n.language)}</span>}
        {canRepairRun(plan, reason) && repairAction}
      </>}
    {(!runs || last?.sessionStatusUnavailable) && <Button size="xs" variant="outline" onClick={retry}>{t("refresh")}</Button>}
  </div>
}

function DetailBody({ plan, images, tint, toggle, runs, retry, repairAction }: DetailRuns & {
  plan: SchedulePlan; images?: ReadonlyMap<string, string>; tint: string; toggle?: ReactNode
}) {
  const { t, i18n } = useTranslation("schedule")
  const { zone, stamp, nextText, rule } = scheduleDetailTiming(plan, i18n.language)
  const steps = instructionSteps(plan.prompt, !!plan.originSession)
  return <>
    <section aria-label={t("timing")} className="grid gap-3 rounded-[14px] border bg-background p-4 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-4">
          {stamp && <span aria-hidden="true" className="flex min-h-14 min-w-12 shrink-0 flex-col overflow-hidden rounded-lg border text-center shadow-sm">
            <span className="border-b px-1 py-0.5 text-[11px] font-semibold" style={{ background: "color-mix(in srgb, var(--background) 60%, " + tint + ")" }}>
              {stamp.month}
            </span>
            <strong className="text-[22px] font-medium tabular-nums">{stamp.day}</strong>
          </span>}
          <div className="min-w-0 text-xs text-muted-foreground">
            <div>{t("next")}</div>
            <strong className="mt-0.5 block text-[17px] font-semibold leading-snug tabular-nums text-foreground">
              {nextText}
            </strong>
            <p className="mt-1 leading-relaxed">{rule}</p>
          </div>
        </div>
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          {t(plan.enabled ? "enabledStatus" : "paused")}{toggle}
        </div>
      </div>
      <LatestRun plan={plan} zone={zone} runs={runs} retry={retry} repairAction={repairAction} />
    </section>
    <section className="mt-7 whitespace-pre-wrap text-[15px] leading-[1.85]">
      <h3 className="mb-3 flex items-center gap-2 text-xs font-semibold text-muted-foreground"><FileText size={17} aria-hidden="true" />{t("prompt")}</h3>
      {steps ? <>
        {steps.lead && <p dir="auto" className="mb-2">{steps.lead}</p>}
        <ol className="list-decimal space-y-1 ps-7">{steps.items.map((item, index) => <li key={index} dir="auto">{item}</li>)}</ol>
      </> : <p dir="auto">{plan.prompt}</p>}
    </section>
    <DetailAttachments plan={plan} images={images} />
  </>
}

export function ScheduleDetail({ task, plan, source, images, tint = "#a7b7a1", toggle, controls, feedback, repairAction, loading, failed, runs, retry, opener, onClose, unavailable }: DetailRuns & {
  task?: string | null
  unavailable?: ReactNode
  plan?: SchedulePlan
  images?: ReadonlyMap<string, string>
  source?: DeviceSchedules
  tint?: string
  toggle?: ReactNode
  controls?: ReactNode
  feedback?: ReactNode
  loading: boolean
  failed: boolean
  opener: RefObject<HTMLButtonElement | null>
  onClose: () => void
}) {
  const { t } = useTranslation("schedule")
  const { search } = useLocation()
  // 名称与最近状态取同一批次的记录，不再另行轮询已删除的计划。
  const archived = task && !plan && runs ? archivedScheduleName(runs, task, new URLSearchParams(search)) : null
  return <Dialog open={!!task} onOpenChange={next => { if (!next) onClose() }}>
    <DialogContent closeLabel={t("close")} finalFocus={() => opener.current?.isConnected ? opener.current : true}
      aria-describedby={undefined} className="flex supports-[not_(height:1dvh)]:max-h-[calc(100vh-2rem)] flex-col gap-0 overflow-hidden rounded-[20px] p-0 [overflow-wrap:anywhere] sm:max-w-[min(820px,calc(100%-3rem))]">
      <header className="shrink-0 px-5 pb-5 pt-4 pe-14 sm:ps-8">
        <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-muted-foreground">
          <span aria-hidden="true" className="size-2 rounded-full" style={{ background: tint }} />{t("title")}
          <div className="ms-auto flex max-w-full items-center gap-2 text-foreground">{controls}</div>
        </div>
        <DialogTitle dir="auto" className="mt-2 max-h-[25vh] supports-[height:1dvh]:max-h-[25dvh] overflow-y-auto text-xl font-semibold leading-snug sm:text-[22px]">{plan?.name ?? archived ?? t("planDetail")}</DialogTitle>
      </header>
      <div className="min-h-0 overflow-y-auto overscroll-contain px-5 pb-6 sm:px-8 sm:pb-8">
        {feedback}
        {plan && source ? <DetailBody runs={runs} retry={retry} plan={plan} images={images} tint={tint} toggle={toggle} repairAction={repairAction} />
          : loading ? <p role="status">{t("loading")}</p>
          : failed ? <div role="alert">{t("failedRead")} <Button size="sm" variant="outline" onClick={retry}>{t("refresh")}</Button></div>
          : !source && unavailable ? unavailable
          : source && !runs ? <div role="alert" className="flex flex-wrap items-center gap-2">{t("runReadFailed")}
            <Button size="sm" variant="outline" onClick={retry}>{t("refresh")}</Button></div>
          : archived ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <LockKeyhole className="size-4 shrink-0" aria-hidden="true" />{t("readOnlyRun")}
          </p>
          : <p role="status">{t(source ? "missingPlan" : "unsupported")}</p>}
      </div>
    </DialogContent>
  </Dialog>
}
