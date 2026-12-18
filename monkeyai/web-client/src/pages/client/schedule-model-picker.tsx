import { useEffect, useState, type RefObject } from "react"
import { useTranslation } from "react-i18next"
import { LockKeyhole } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { DeviceSchedules, SchedulePlan } from "@/lib/device-schedules"
import { pinnedSchedule } from "@/lib/schedule-draft"
import {
  scheduleModelChange, scheduleModelView, validScheduleEffort, type ScheduleModels,
} from "@/lib/schedule-models"
import { DeviceModelMenu } from "./device-model-picker"

function useScheduleModels(source: DeviceSchedules) {
  const [attempt, retry] = useState(0)
  const [result, setResult] = useState<{ source: DeviceSchedules; attempt: number; data?: ScheduleModels }>()
  useEffect(() => source.modelSettings?.subscribe(() => retry(n => n + 1)), [source])
  useEffect(() => {
    const controller = new AbortController()
    void source.models(controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({ source, attempt, data })
    }, () => {
      if (!controller.signal.aborted) setResult({ source, attempt })
    })
    return () => controller.abort()
  }, [source, attempt])
  const current = result?.source === source ? result : undefined
  return {
    data: current?.data ?? { models: [] },
    failed: !!current && current.attempt === attempt && !current.data,
    loading: current?.attempt !== attempt,
    reload: () => retry(n => n + 1),
  }
}

type PickerProps = {
  source: DeviceSchedules
  draft: SchedulePlan
  disabled: boolean
  change: (patch: Partial<SchedulePlan>) => void
  manage?: (onClose: () => void) => void
  trigger: RefObject<HTMLButtonElement | null>
}

export function ScheduleModelPicker(props: PickerProps) {
  const { t } = useTranslation("schedule")
  if (pinnedSchedule(props.draft)) return <span className="ms-auto flex min-h-[34px] min-w-0 items-center gap-1.5 px-2 text-xs text-muted-foreground">
    <LockKeyhole size={14} className="shrink-0" aria-hidden="true" />{t("sourceModel")}
  </span>
  return <IndependentModelPicker {...props} />
}

// 切回来源时卸载独立目录；再次独立配置只保留草稿，不沿用切换前的读取状态。
function IndependentModelPicker({ source, draft, disabled, change, trigger, manage }: PickerProps) {
  const { t } = useTranslation("schedule")
  const { data, failed, ...catalog } = useScheduleModels(source)
  const { models, value, levels, defaultLevel, kinds, unavailable } = scheduleModelView(draft, data, source.options.mediaModels)
  const label = (key: string) => t("modelMenu." + key)
  const resetEffort = !validScheduleEffort(draft) || (draft.effort !== "default" && !catalog.loading &&
    !models.some(m => m.kind === "text" && m.id === value.model && m.ready))
  return <>
    {resetEffort && <Button type="button" variant="outline" size="xs" disabled={disabled}
      className="h-auto min-h-8 max-w-full whitespace-normal"
      onClick={() => { change({ effort: "default" }); trigger.current?.focus() }}>{label("resetEffort")}</Button>}
    <DeviceModelMenu catalog={{ ...catalog, models, error: failed ? label("loadFailed") : undefined }} value={value} disabled={disabled}
      plan={{
        explicit: draft, effort: draft.effort, levels, defaultLevel, kinds, unavailable, trigger, label,
        onManage: manage ? () => manage(() => {
          requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }))
        }) : undefined,
        onEffort: effort => {
          if (!disabled && !catalog.loading && levels.includes(effort) &&
              models.some(m => m.kind === "text" && m.id === value.model && m.ready)) change({ effort })
        },
      }}
      choose={selection => {
        if (disabled) return false
        // 清除失效选择不依赖目录。切换到具体模型则必须是本次读取的可用项。
        const kind = selection.model !== undefined ? "text" : selection.mediaModels?.image !== undefined ? "image" : "video"
        const id = kind === "text" ? selection.model : selection.mediaModels?.[kind]
        if (id === undefined || (id && (catalog.loading || !models.some(m => m.kind === kind && m.id === id && m.ready)))) return false
        change(scheduleModelChange(draft, selection))
        return true
      }} />
  </>
}
