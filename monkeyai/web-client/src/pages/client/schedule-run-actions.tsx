import { useLayoutEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { useLocation } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useAppToast } from "@/components/animated-toast-provider"
import type { DeviceSchedules, ScheduleRun } from "@/lib/device-schedules"
import { runAction, type RunAction } from "@/lib/schedule-history"

export function runTime(due: number, language: string, zone?: string) {
  return new Date(due).toLocaleString(language, {
    timeZone: zone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  })
}

type Target = {
  action: ReturnType<typeof runAction>
  run: ScheduleRun
  zone: string
  source: DeviceSchedules
  opener: HTMLButtonElement
}

export function useScheduleRunActions(source: DeviceSchedules, rows: ScheduleRun[] | undefined, deviceName: string,
  refresh: () => void, zone?: string, afterRemove?: (row: ScheduleRun) => void) {
  const [target, setTarget] = useState<Target>()
  const { key } = useLocation()
  useLayoutEffect(() => { setTarget(undefined) }, [source, key])
  function ask(run: ScheduleRun, kind: RunAction, opener: HTMLButtonElement) {
    setTarget({ action: runAction(source, run, kind), run, source, opener, zone: zone || Intl.DateTimeFormat().resolvedOptions().timeZone })
  }
  const dialog = target && target.source === source && <RunDialog target={target} rows={rows} deviceName={deviceName}
    close={() => setTarget(undefined)} refresh={refresh} afterRemove={afterRemove} />
  return { ask, dialog }
}

function RunDialog({ target, rows, deviceName, close, refresh, afterRemove }: {
  target: Target; rows?: ScheduleRun[]; deviceName: string; close: () => void; refresh: () => void
  afterRemove?: (row: ScheduleRun) => void
}) {
  const { t, i18n } = useTranslation("schedule")
  const { showToast } = useAppToast()
  const { action, zone, opener } = target
  const review = action.action === "reviewRun"
  const cancel = useRef<HTMLButtonElement>(null)
  const pending = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [unconfirmed, setUnconfirmed] = useState(false)
  useLayoutEffect(() => () => pending.current?.abort(), [])
  function dismiss() { if (!pending.current) close() }
  async function submit() {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    const success = await action.confirm(rows, controller.signal)
    if (controller.signal.aborted) return
    pending.current = null
    setBusy(false)
    refresh()
    if (!success) return setUnconfirmed(true)
    close()
    showToast({ status: "success", title: t(review ? "reviewed" : "removedRun") })
    if (!review) afterRemove?.(target.run)
  }
  const eligible = action.matches(rows)
  return <Dialog open onOpenChange={open => { if (!open) dismiss() }}>
    <DialogContent initialFocus={cancel} finalFocus={() => opener.isConnected ? opener : true} showCloseButton={!busy}
      className="supports-[not_(height:1dvh)]:max-h-[calc(100vh-2rem)]">
      <DialogHeader>
        <DialogTitle className="pe-8">{t(action.action)}</DialogTitle>
        <DialogDescription className="leading-relaxed [overflow-wrap:anywhere]">
          <span className="mb-2 block">{t("executionDevice")} · <bdi>{deviceName}</bdi></span>
          {t(review ? "confirmReview" : "confirmRemoveRun", {
            name: "⁨" + action.name + "⁩", time: runTime(action.due, i18n.language, zone),
          })}
        </DialogDescription>
      </DialogHeader>
      {unconfirmed && <p role="alert" className="text-sm text-destructive">{t(action.stale ? "missingRun" : "failedWrite")}</p>}
      {!busy && !unconfirmed && !eligible && <p role="alert" className="text-sm text-destructive">{t("statusUnavailable")}</p>}
      <DialogFooter>
        <Button ref={cancel} variant="outline" disabled={busy} onClick={dismiss}>{t(unconfirmed ? "close" : "cancel")}</Button>
        {!action.stale && <Button variant={review || unconfirmed ? "default" : "destructive"} loading={busy}
          disabled={!eligible && !unconfirmed} onClick={submit}>{t(unconfirmed ? "refresh" : action.action)}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
