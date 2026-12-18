import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import type { SchedulePlan } from "@/lib/device-schedules"
import type { RemovalResult, scheduleRemoval } from "@/lib/schedule-removal"

export function ScheduleRemovalDialog({ action, plans, deviceName, refresh, finalFocus, close, removed }: {
  action: ReturnType<typeof scheduleRemoval>
  plans?: SchedulePlan[]
  deviceName: string
  refresh: () => Promise<SchedulePlan[] | undefined> | undefined
  finalFocus: () => HTMLElement | boolean
  close: () => void
  removed: () => void
}) {
  const { t } = useTranslation("schedule")
  const cancel = useRef<HTMLButtonElement>(null)
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<RemovalResult>()
  const issue = result ?? (!busy && plans && !action.matches(plans) ? "removeChanged" : undefined)
  function dismiss() {
    if (!lock.current) close()
  }
  async function submit() {
    if (lock.current || (!issue && !action.matches(plans))) return
    lock.current = true
    setBusy(true)
    // 切换路由或设备后，旧设备回执不能刷新新页面或让它跳转。
    const refreshCurrent = () => cancel.current ? refresh() : undefined
    try {
      const outcome = issue === "removeUnknown" ? await action.check(refreshCurrent) : await action.confirm(plans, refreshCurrent)
      if (!cancel.current) return
      if (outcome === "removedPlan") removed()
      else setResult(outcome)
    } finally {
      lock.current = false
      if (cancel.current) setBusy(false)
    }
  }
  return <Dialog open onOpenChange={open => { if (!open) dismiss() }}>
    <DialogContent initialFocus={cancel} finalFocus={finalFocus} showCloseButton={!busy} className="supports-[not_(height:1dvh)]:max-h-[calc(100vh-2rem)]">
      <DialogHeader>
        <DialogTitle className="pe-8">{t("remove")}</DialogTitle>
        <DialogDescription className="leading-relaxed [overflow-wrap:anywhere]">
          <span className="mb-2 block">{t("executionDevice")} · <bdi>{deviceName}</bdi></span>
          {t("confirmDelete", { name: "\u2068" + action.name + "\u2069" })}
        </DialogDescription>
      </DialogHeader>
      {issue && <p role="alert" className="text-sm text-destructive">{t(issue)}</p>}
      <DialogFooter>
        <Button ref={cancel} variant="outline" disabled={busy} onClick={dismiss}>
          {issue ? t("common.close", { ns: "translation" }) : t("cancel")}
        </Button>
        {!issue && <Button variant="destructive" loading={busy} disabled={!plans} onClick={submit}>{t("remove")}</Button>}
        {issue === "removeUnknown" && <Button loading={busy} onClick={submit}>{t("checkRemoval")}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
