import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Copy, RotateCw, Undo2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import type { DeviceChannel } from "@/lib/device-connection"
import type { DeviceSchedules, SchedulePlan } from "@/lib/device-schedules"
import type { deviceSkillLibrary } from "@/lib/device-skill-library"
import { pinnedSchedule, scheduleExpertChoice, scheduleResourceMode } from "@/lib/schedule-draft"
import { exceedsResourceLimit, independentResources, scheduleOriginChoices, watchScheduleOrigin, type OriginPreferences } from "@/lib/schedule-origin-resources"
import { scheduleResources } from "@/lib/schedule-resources"

type Preview = OriginPreferences | "loading" | "failed"
const empty = JSON.stringify([{ kind: "skill_selection", ids: [] }])

export function useScheduleResourceDraft({ device, source, library, version, draft, initial, originExpert, originRevision, refreshOrigin, disabled, edit }: {
  device?: DeviceChannel
  source?: DeviceSchedules
  library?: ReturnType<typeof deviceSkillLibrary>
  version: number
  draft: SchedulePlan
  initial: SchedulePlan
  originExpert?: string
  originRevision?: number
  refreshOrigin: () => void
  disabled: boolean
  edit: (patch: Partial<SchedulePlan>) => void
}) {
  const { t } = useTranslation("schedule")
  const { frozen, snapshot, origin } = scheduleResourceMode(draft, initial)
  const switching = origin !== undefined
  const inherit = switching && (draft.resources ?? "") === origin
  // 切换去向或刷新工作区时只保留版本下限，不复用旧的来源内容。
  const floor = useMemo(() => ({ revision: 0, preferences: 0 }), [device, source, initial.originSession])
  const target = useMemo(() => {
    if (!inherit || !library || !device || !source?.originResources || device.schedules !== source ||
        !initial.originSession || originExpert === undefined) return
    return { device, read: source.originResources, chat: {
      id: initial.originSession, project: initial.project, expert: originExpert, revision: originRevision,
    } }
  }, [inherit, library, device, source, initial.originSession, initial.project, initial.id, initial.revision, originExpert, originRevision])
  const [result, show] = useState<{ target: typeof target; value: Preview }>()
  const watcher = useRef<ReturnType<typeof watchScheduleOrigin>>(undefined)
  const current = useRef<Preview>(undefined)
  useLayoutEffect(() => {
    if (!target) { show(undefined); return }
    const observer = watchScheduleOrigin(target.device, target.read, target.chat, value => {
      current.current = value
      show({ target, value })
    }, floor)
    watcher.current = observer
    return () => {
      current.current = undefined
      watcher.current = undefined
      observer.close()
    }
  }, [target, floor])
  const preview = target && result?.target === target ? result.value : undefined
  const directory = useMemo(() => target && library?.scheduleDirectory(), [target, library, version])
  const raw = useMemo(() => {
    if (!inherit) return draft.resources ?? ""
    if (directory && typeof preview === "object") return scheduleOriginChoices(preview, directory)
  }, [inherit, draft.resources, preview, directory])
  // 首次改动以已核实的来源为整组基线，而不是计划里的旧字符串。只预览不改保存参数。
  const choices = useMemo(() => raw === undefined ? undefined : scheduleResources(raw, switching), [raw, switching, preview])
  const [history, remember] = useState<{ source?: DeviceSchedules; base: string; redo?: string; filter?: OriginPreferences["filter"] }>()
  const previous = history?.source === source ? history : undefined
  const filter = inherit ? (typeof preview === "object" ? preview.filter : undefined) : previous?.filter
  const capture = switching ? {
    resources: raw, frozenBuiltinTools: filter, expert: scheduleExpertChoice(draft, initial, originExpert).active,
  } : undefined
  const base = !switching ? initial.resources : inherit ? raw : previous?.base ?? raw
  const pinned = pinnedSchedule(draft)
  const tooLarge = useMemo(() => !pinned && exceedsResourceLimit(raw, switching), [pinned, switching, raw])
  // 目录同步会暂时隐藏可选项。只在目录恢复且整组与发起操作时相同后允许修改。
  function canEditResources() {
    return !disabled && !device?.connectionSignal?.aborted && !!choices && raw !== undefined &&
      (!inherit || (!!library && typeof preview === "object" && current.current === preview &&
        scheduleOriginChoices(preview, library.scheduleDirectory()) === raw))
  }
  function change(patch: Partial<SchedulePlan>) {
    if (disabled) return false
    if (!switching || patch.resources === undefined) { edit(patch); return true }
    if (!canEditResources() || raw === undefined) return false
    if (inherit) {
      remember({ source, base: raw, filter })
    }
    edit({ ...patch, resources: independentResources(patch.resources, origin) })
    return true
  }
  function controls(updating: boolean) {
    const locked = disabled || updating
    const button = "h-auto min-h-8 max-w-full whitespace-normal [overflow-wrap:anywhere]"
    if (!switching) {
      if (!tooLarge) return null
      return <div className="flex flex-wrap items-center gap-2 px-3 pb-2 text-xs">
        <span role="alert" className="text-destructive">{t("resourceSource.limit")}</span>
        {draft.resources !== initial.resources && <Button type="button" variant="outline" size="xs" className={button}
          disabled={locked} onClick={() => { if (!locked) change({ resources: initial.resources }) }}>
          <Undo2 aria-hidden="true" />{t("resourceSource.undo")}
        </Button>}
      </div>
    }
    const loading = inherit && target && (!preview || preview === "loading" || (directory?.loading && !choices))
    const unavailable = inherit && !!target && !loading && !choices
    return <div className="flex flex-wrap items-center gap-2 px-3 pb-2 text-xs text-muted-foreground">
      <span role="status" className="inline-flex min-w-0 items-center gap-1.5 [overflow-wrap:anywhere]">
        {loading && <Spinner small />}{t(inherit ? "resourceSource.inherit" : "resourceSource.custom")}
      </span>
      {unavailable && <span role="status">{t("resourceSource.failed")}</span>}
      {tooLarge && <span role="alert" className="text-destructive">{t("resourceSource.limit")}</span>}
      {inherit ? <>
        {target && <Button type="button" variant="ghost" size="xs" className={button} disabled={locked || !!loading}
          title={t("refreshOrigin")} aria-label={t("refreshOrigin")} onClick={() => {
            if (unavailable && preview === "failed") { refreshOrigin(); return }
            if (unavailable && !directory?.rules) void library?.refreshRules("", false).catch(() => {})
            if (unavailable && !directory?.local) void library?.refreshConnectors("", false).catch(() => {})
            watcher.current?.refresh()
          }}><RotateCw aria-hidden="true" />{unavailable && t("retry")}</Button>}
        {choices && raw !== undefined && <Button type="button" variant="outline" size="xs" className={button} disabled={locked}
          onClick={() => change({ resources: raw })}><Copy aria-hidden="true" />{t("resourceSource.copy")}</Button>}
        {(unavailable || tooLarge) && <Button type="button" variant="outline" size="xs" className={button} disabled={locked} onClick={() => {
          remember({ source, base: empty, filter })
          edit({ resources: independentResources(empty, origin) })
        }}>{t("resourceSource.empty")}</Button>}
        {previous?.redo !== undefined && <Button type="button" variant="ghost" size="xs" className={button} disabled={locked}
          onClick={() => edit({ resources: previous.redo })}><Undo2 aria-hidden="true" />{t("resourceSource.redo")}</Button>}
      </> : <Button type="button" variant="outline" size="xs" className={button} disabled={locked} onClick={() => {
        remember({ source, base: base ?? "", redo: draft.resources ?? "", filter })
        edit({ resources: initial.resources })
      }}><Undo2 aria-hidden="true" />{t("rulePicker.origin")}</Button>}
    </div>
  }
  return { choices, raw, base, frozen, snapshot, inherit, preview, capture, change, canEditResources, controls, valid: !tooLarge }
}
