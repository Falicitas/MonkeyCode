import { useLayoutEffect, useMemo, useState, type ReactNode } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { History, RotateCw, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { useAppToast } from "@/components/animated-toast-provider"
import type { DeviceSchedules, RunReason, SchedulePlan, ScheduleSession } from "@/lib/device-schedules"
import { canRepairRun } from "@/lib/schedule-draft"
import { hasScheduleReceipt, manualSchedules, scheduleSessionSearch, type RunOutcome, type RunPhase } from "@/lib/schedule-manual"

type Notice = { id: string; phase: RunPhase } |
  { id: string; result: RunOutcome; detail?: RunReason; excluded?: boolean; revision?: number }

export function useScheduleRun(source: DeviceSchedules | undefined, records: (plan: SchedulePlan) => void) {
  const { t } = useTranslation("schedule")
  const { showToast } = useAppToast()
  const location = useLocation()
  const navigate = useNavigate()
  const [notice, setNotice] = useState<Notice>()
  const runner = useMemo(() => source && manualSchedules(source), [source])
  useLayoutEffect(() => {
    setNotice(undefined)
    return runner?.stop
  }, [runner, location.key])

  function open(run: ScheduleSession) {
    if (!source?.canOpenSession(run.session)) return
    navigate({ search: scheduleSessionSearch(run) }, {
      state: { name: location.state?.name, platform: location.state?.platform, from: location.pathname + location.search },
    })
  }
  function start(plan: SchedulePlan) {
    const { id } = plan
    // 旧回执不包含发起时的任务版本，不能把当时的失败归到现在的配置上。
    const revision = source && !hasScheduleReceipt(source, id) ? plan.revision : undefined
    runner?.start(plan, {
      progress: phase => setNotice({ id, phase }), open,
      finish(result, detail, excluded) {
        if (result === "reviewRequired") {
          showToast({ status: "error", title: t(result), description: plan.name })
          records(plan)
        } else setNotice({ id, result, detail, excluded, revision })
      },
    })
  }
  function stop() {
    runner?.stop()
    setNotice(undefined)
  }
  function control(plan: SchedulePlan) {
    if (plan.rule === "adaptive") return
    const current = notice?.id === plan.id ? notice : undefined
    const phase = current && "phase" in current ? current.phase : undefined
    const checking = source && hasScheduleReceipt(source, plan.id)
    return { busy: !!phase, checking, label: t(phase ?? (checking ? "checkRun" : "run")), start: () => start(plan) }
  }
  function repairable(plan: SchedulePlan) {
    return notice?.id === plan.id && "result" in notice && notice.result === "noSession" &&
      notice.revision === plan.revision && canRepairRun(plan, notice.detail)
  }
  function feedback(plan: SchedulePlan, editButton: (plan: SchedulePlan) => ReactNode) {
    if (!notice || notice.id !== plan.id) return null
    if ("phase" in notice) return <div role="status" className="flex items-center gap-2 text-xs"><Spinner small />{t(notice.phase)}</div>
    const check = notice.result === "runUnconfirmed" || notice.result === "runStatusUnavailable"
    return <div className="relative z-10 flex flex-wrap items-center gap-1.5 rounded-lg bg-muted p-2 text-xs">
      <span role="status" className="min-w-0 flex-1 basis-36 [overflow-wrap:anywhere]">
        {t(notice.detail ?? notice.result)}
      </span>
      {check && <Button size="sm" variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal" onClick={() => start(plan)}><RotateCw />{t("checkRun")}</Button>}
      {repairable(plan) && editButton(plan)}
      {!notice.excluded && <Button size="sm" variant="ghost" className="h-auto min-h-8 max-w-full whitespace-normal" onClick={() => records(plan)}><History />{t("taskRecords")}</Button>}
      <Button size="icon-sm" variant="ghost" aria-label={t("close")} onClick={stop}><X /></Button>
    </div>
  }
  return { control, feedback, repairable, open, stop, planId: notice?.id }
}
