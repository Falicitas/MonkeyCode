import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react"
import { useTranslation } from "react-i18next"
import { CalendarClock, LockKeyhole, MessageSquare, RotateCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { cronPreset, isScheduleSnapshot, nextScheduleTime, scheduleAttachmentIssue, scheduleClockLabel, scheduleRule, scheduleSaveRejection, type DeviceSchedules, type SchedulePlan, type ScheduleSave } from "@/lib/device-schedules"
import {
  changeScheduleRule, changeValidity, checkScheduleResult, editSchedule, hasScheduleInput, instantAt, isInstant, localMinute, pinnedSchedule,
  presetCron, scheduleDay, scheduleDestination, scheduleDraftChanged, scheduleInput, scheduleProjectView, timingIssue,
  validityEnd, type SaveCheck, type ScheduleOrigin, type ScheduleProjectDirectory,
} from "@/lib/schedule-draft"
import { previewTime, schedulePreview, updatePreview, watchPreviewTime } from "@/lib/schedule-preview"
import { clockParts, intervalField } from "@/lib/schedule-ranges"
import { scheduleModelRepair, validScheduleEffort } from "@/lib/schedule-models"
import { WorkspaceControl } from "./composer-controls"
import { ScheduleComposerContext } from "./device-skill-context"
import { ScheduleClock } from "./schedule-clock"
import { ScheduleChevron } from "./schedule-chevron"
import { ScheduleColor } from "./schedule-color"
import { ScheduleDraftAttachments } from "./schedule-draft-attachments"
import { ScheduleModelPicker } from "./schedule-model-picker"
import { SchedulePrompt } from "./schedule-prompt"
import { ScheduleValidity } from "./schedule-validity"
import { useScheduleTools } from "./use-schedule-tools"
import { useLeaveWarning } from "../knowledge/shared"
import "./schedule-editor.css"
import "./schedule-interval.css"

function useNextRun(source: DeviceSchedules | undefined, initial: SchedulePlan, draft: SchedulePlan, missingTime: string) {
  const [previous, setPreview] = useState(() => schedulePreview(source, draft))
  const preview = schedulePreview(source, draft, previous)
  if (preview !== previous) setPreview(preview)
  const issue = !source ? "disconnected" : missingTime ? "missingLocalTime" : timingIssue(draft, source.options)
  const next = issue ? undefined : previewTime(initial, draft, preview)
  const retry = useCallback(() => setPreview(current => updatePreview(current, preview, "retry")), [preview])
  const noFuture = () => setPreview(current => updatePreview(current, preview, "noFuture"))
  useEffect(() => {
    if (!source || issue || !draft.enabled || next !== undefined) return
    const controller = new AbortController()
    function finish(value: number | "error") {
      if (!controller.signal.aborted) setPreview(current => updatePreview(current, preview, value))
    }
    const timer = setTimeout(() => {
      void source.preview(preview.timing.params, controller.signal).then(finish, () => finish("error"))
    }, 150)
    return () => { clearTimeout(timer); controller.abort() }
  }, [source, issue, draft.enabled, preview, next])
  useEffect(() => {
    if (typeof next !== "number" || !next) return
    return watchPreviewTime(next, retry)
  }, [next, retry])
  return { next, retry, issue, noFuture, rejected: preview.next === "noFuture" }
}

function Choice({ label, value, items, disabled, compact, onChange, error }: {
  label: string; value: string; items: [string, string][]; disabled?: boolean; compact?: boolean; onChange: (value: string) => void; error?: string
}) {
  const { t } = useTranslation("schedule")
  const id = useId()
  return <Select value={value} disabled={disabled} onValueChange={next => { if (next) onChange(next) }}>
    <SelectTrigger indicator={<ScheduleChevron />} aria-label={label} aria-invalid={!!error} aria-describedby={error ? id + " " + error : id} className={compact
      ? "min-w-0 flex-1 gap-1 border-0 px-1 shadow-none data-[size=default]:h-8"
      : "schedule-field min-h-10 min-w-0 max-w-full gap-2 whitespace-normal rounded-[10px] bg-card px-3 text-start text-[13px] shadow-none data-[size=default]:h-auto"}>
      {!compact && <span className="max-w-[45%] font-normal text-muted-foreground [overflow-wrap:anywhere]">{label}</span>}
      <SelectValue id={id} className="min-w-0"><span className={compact ? "truncate" : "[overflow-wrap:anywhere]"}>{items.find(([key]) => key === value)?.[1] ?? t("chooseRule")}</span></SelectValue>
    </SelectTrigger>
    <SelectContent align="start" alignItemWithTrigger={false} className="w-max min-w-[var(--anchor-width)] max-w-[min(100vw-24px,var(--available-width))]">
      {items.map(([key, name]) => <SelectItem key={key} value={key} className="[&>span]:min-w-0 [&>span]:whitespace-normal [overflow-wrap:anywhere]">{name}</SelectItem>)}
    </SelectContent>
  </Select>
}

function ScheduleFields({ draft, options, disabled, change, missingTime, setMissingTime, adjustValidity, timing, timingId, origin }: {
  draft: SchedulePlan; options: DeviceSchedules["options"]; disabled: boolean; change: (patch: Partial<SchedulePlan>) => void
  missingTime: string; setMissingTime: (value: string) => void
  adjustValidity?: boolean; timing: ReturnType<typeof useNextRun>; timingId: string; origin?: ScheduleOrigin
}) {
  const { t, i18n } = useTranslation("schedule")
  const amountId = useId(), originId = useId()
  const timeInput = useRef<HTMLInputElement>(null)
  const adjustDates = useRef<(today: string) => void>(null)
  const correction = useRef<HTMLButtonElement>(null)
  const { next, issue, retry, rejected } = timing
  // 只在保存被拒后把焦点交给修正入口。预览自行过期不能打断正文输入。
  useLayoutEffect(() => {
    if (rejected && !disabled) correction.current?.focus()
  }, [rejected, disabled])
  const [editingCron, setEditingCron] = useState(false)
  const [repairClock, setRepairClock] = useState(() => !clockParts(draft.clock).valid)
  const cron = draft.rule.startsWith("cron:")
  const simple = cronPreset(draft.rule)
  const customRule = cron && (!simple || editingCron)
  const instant = isInstant(draft)
  const hasDates = options.planFields || instant
  const destination = scheduleDestination(draft)
  const adaptive = destination === "adaptive"
  const rules = ["daily", "weekdays", "1", "2", "3", "4", "5", "6", "0"]
  const supportsInterval = options.intervals && options.planFields
  if (supportsInterval) rules.unshift("interval")
  if (adaptive && instant) rules.unshift("adaptive")
  if (cron) rules.push("custom")
  const interval = supportsInterval ? intervalField(draft.rule, i18n.language) : undefined
  const selected = interval ? "interval" : customRule ? "custom" : simple?.preset ?? (draft.rule === "interval" ? "" : draft.rule)
  const zone = instant ? draft.displayZone || draft.zone : draft.zone
  const today = scheduleDay(Date.now(), zone)
  const local = missingTime || (instant ? localMinute(draft.at!, zone) : "")
  const start = local.slice(0, 10) || draft.startDate || today
  const clock = local.slice(11) || (simple && clockParts(draft.clock).valid ? simple.clock : draft.clock)
  const clockError = issue === "startTimeRequired" || issue === "missingLocalTime" ? timingId : undefined
  const missingStart = !instant && !draft.startDate && (!!interval || !draft.revision)
  function setInstant(day: string, time: string) {
    const input = day + "T" + time
    if (!draft.at || input === local) return
    const at = instantAt(input, zone, draft.at)
    setMissingTime(at ? "" : input)
    if (at && input !== localMinute(draft.at, zone)) change({ at })
  }
  function setClock(value: string) {
    if (instant) return setInstant(start, value)
    if (value === clock) return
    change({ clock: value, at: undefined, rule: simple && value ? presetCron(simple.preset, value) : draft.rule })
  }
  function setRule(value: string) {
    if (value === selected) return
    setEditingCron(value === "custom")
    if (value === "custom") {
      setRepairClock(!clockParts(draft.clock).valid)
      return
    }
    setMissingTime("")
    change(changeScheduleRule(draft, value, clock, start, today, options.planFields))
  }
  return <>
    <div className="flex min-w-0 flex-wrap items-center gap-2 [&>[data-slot=select-trigger]]:min-w-[min(18em,100%)]">
      {adaptive ? <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <span className="text-muted-foreground">{t("automaticDestination")}</span>
        <span className="inline-flex items-center gap-1.5"><LockKeyhole size={14} aria-hidden="true" />{t("originalChat")}</span>
      </div> : <Choice label={t("automaticDestination")} value={destination === "new" ? "new" : "original"}
        items={[["new", t("freshChat")], ["original", t("originalChat")]]}
        onChange={value => { if (value === "new" || value === "original") change({ newChat: value === "new" }) }} />}
      {origin && <span className="inline-flex min-w-0 max-w-full items-center gap-1 text-xs text-muted-foreground" title={origin.title}>
        <MessageSquare className="size-3.5 shrink-0" aria-hidden="true" /><bdi className="truncate">{origin.title}</bdi>
      </span>}
    </div>
    <div className="schedule-timing">
    <div className={interval ? "schedule-interval" : "schedule-fields flex flex-wrap items-center gap-2 [&>[data-slot=select-trigger]]:grow"}
      data-standard={!interval && !customRule && hasDates && !(draft.originSession && draft.endClock !== undefined) || undefined}>
      <Choice label={t("rule")} value={selected} items={rules.map(key => [key, scheduleRule(key, i18n.language)])}
        error={issue === "chooseRule" || issue === "intervalUnsupported" ? timingId : undefined}
        disabled={disabled || (adaptive && instant)} onChange={setRule} />
      {interval && <div className="schedule-cadence schedule-field rounded-[10px] border border-input bg-card">
        <label className="text-xs text-muted-foreground [overflow-wrap:anywhere]" htmlFor={amountId}>{t("intervalLabel")}</label>
        <Input id={amountId} type="text" role="spinbutton" inputMode="numeric" autoComplete="off" required dir="ltr"
          className="h-8 w-[6ch] shrink-0 border-0 px-1 text-end tabular-nums shadow-none"
          aria-valuemin={1} aria-valuemax={9999} aria-valuenow={interval.value} aria-invalid={interval.value === undefined}
          aria-describedby={interval.value === undefined ? timingId : draft.startDate ? originId : undefined}
          value={interval.text} onChange={e => change({ rule: interval.edit(e.currentTarget.value) })}
          onKeyDown={e => {
            if (e.defaultPrevented || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.altKey || e.metaKey || e.ctrlKey) return
            const rule = interval.step(e.key)
            if (!rule) return
            e.preventDefault()
            if (rule !== draft.rule) change({ rule })
          }} />
        <Choice compact disabled={disabled} label={t("intervalUnit")} value={interval.unit} items={[["m", t("minutes")], ["h", t("hours")]]}
          onChange={unit => { if (unit === "m" || unit === "h") change({ rule: interval.changeUnit(unit) }) }} />
      </div>}
      {customRule && <Input ref={timeInput} aria-label={t("cronRule")} dir="ltr" className="h-10 min-w-36 flex-1 font-mono" required maxLength={256}
        aria-invalid={issue === "invalidCron"} aria-describedby={issue === "invalidCron" ? timingId : undefined}
        value={draft.rule.slice(5)} onChange={e => { setEditingCron(true); change({ rule: "cron:" + e.target.value }) }} />}
      {!customRule && hasDates && <ScheduleClock hours={timeInput} clock={clock} error={clockError} onChange={setClock} />}
      {(customRule ? repairClock : !hasDates) && <label className="schedule-field flex h-10 min-w-0 flex-1 items-center gap-2 rounded-[10px] border bg-card px-3 text-[13px] text-muted-foreground">
        {t("startTime")}<input ref={customRule ? undefined : timeInput} className="min-w-0 bg-transparent text-sm tabular-nums text-foreground"
          required type="time" aria-invalid={!!clockError} aria-describedby={clockError} value={customRule ? draft.clock : clock}
          onChange={e => customRule ? change({ clock: e.target.value }) : setClock(e.target.value)} />
      </label>}
      {hasDates && <div className="flex min-w-0 flex-[1.5_1_18rem]">
        <ScheduleValidity adjust={adjustDates} singleDay={instant} start={start} end={instant ? "" : validityEnd(draft)}
          missingStart={missingStart} error={issue === "startDateRequired" || issue === "invalidDateRange" ? timingId : undefined}
          earliest={(draft.revision || instant) && start < today ? start : today}
          openEndFrom={adjustValidity || (!instant && draft.revision > 0 && draft.enabled && !draft.next) ? today : undefined}
          onChange={(from, until) => instant ? setInstant(from, clock) : change(changeValidity(draft, today, from, until))} />
      </div>}
      {draft.originSession && draft.endClock !== undefined && <label className="schedule-field flex h-10 items-center gap-2 rounded-[10px] border bg-card px-3 text-[13px] text-muted-foreground">
        {t("endTime")}<input type="time" className="min-w-0 bg-transparent text-sm tabular-nums text-foreground" min={clock}
          aria-invalid={issue === "invalidTimeRange"} aria-describedby={issue === "invalidTimeRange" ? timingId : undefined}
          value={draft.endClock} onChange={e => change({ endClock: e.target.value })} />
      </label>}
    </div>
    </div>
    {interval && draft.startDate && <span id={originId} className="text-xs tabular-nums text-muted-foreground [overflow-wrap:anywhere]">
      {t("intervalFrom", { start: scheduleClockLabel(draft.clock, i18n.language, draft.startDate) })}
    </span>}
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <div id={timingId} role="status" className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-muted-foreground [overflow-wrap:anywhere]">
        <CalendarClock size={16} aria-hidden="true" />
        {issue ? t(issue) : !draft.enabled ? t("paused") : next === "error" ? t("previewError")
          : next === 0 ? t(instant ? "noFutureInstant" : "noFuture") : !next || next <= Date.now() ? <><Spinner small />{t("checkingNext")}</>
            : <span>{t("next")} <strong className="font-medium text-foreground">{nextScheduleTime(next, zone, Date.now(), i18n.language)}</strong></span>}
        <span>{t("timeZone")} <bdi>{zone}</bdi></span>
      </div>
      {next === "error" && <Button type="button" variant="outline" size="sm" aria-describedby={timingId} onClick={retry}>{t("retry")}</Button>}
      {next === 0 && <>
        {hasDates && <Button ref={correction} type="button" variant="outline" size="sm" aria-haspopup="dialog" aria-describedby={timingId}
          className="h-auto min-h-8 max-w-full whitespace-normal" onClick={() => adjustDates.current?.(scheduleDay(Date.now(), zone))}>
          {t(instant || start === validityEnd(draft) ? "adjustDate" : "adjustValidity")}
        </Button>}
        <Button ref={hasDates ? undefined : correction} type="button" variant="outline" size="sm" aria-describedby={timingId} className="h-auto min-h-8 max-w-full whitespace-normal"
          onClick={() => { timeInput.current?.focus(); if (customRule) timeInput.current?.select() }}>
          {t(customRule ? "adjustRule" : "adjustTime")}
        </Button>
      </>}
    </div>
    {options.planFields && <ScheduleColor value={draft.color} customColors={options.customColors} disabled={disabled}
      change={color => change({ color })} />}
  </>
}

export type ScheduleWorkspace = ScheduleProjectDirectory & {
  refresh: () => void
  create?: (onCreated: (id: string) => void, editing: () => boolean) => void
}

export function ScheduleEditor({ initial, copyFrom, source, images, deviceName, workspace, opener, close, refresh, saved, reload, adjustValidity }: {
  initial: SchedulePlan
  adjustValidity?: boolean
  copyFrom?: ScheduleSave["copyFrom"]
  images?: ReadonlyMap<string, string>
  workspace: ScheduleWorkspace
  source?: DeviceSchedules
  deviceName: string
  opener: RefObject<HTMLButtonElement | null>
  close: () => void
  refresh: () => Promise<SchedulePlan[] | undefined> | undefined
  saved: (plan: SchedulePlan) => void
  reload: (plan: SchedulePlan) => void
}) {
  const { t } = useTranslation("schedule")
  const editing = initial.revision > 0
  const [original] = useState(() => editSchedule(initial, !!source?.options.planFields))
  const [draft, setDraft] = useState(original)
  const [missingTime, setMissingTime] = useState("")
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState<SaveCheck>()
  // 嵌套设置可能整页跳转授权。只防止意外离页，不把草稿、附件或待核对的写入带入授权请求。
  useLeaveWarning(busy || !!checking || !!missingTime || scheduleDraftChanged(original, draft))
  const [conflict, setConflict] = useState<SchedulePlan>()
  const [copyChanged, setCopyChanged] = useState(false)
  const [error, setError] = useState("")
  const prompt = useRef<HTMLTextAreaElement>(null)
  const modelTrigger = useRef<HTMLButtonElement>(null)
  const focusPrompt = () => requestAnimationFrame(() => prompt.current?.focus({ preventScroll: true }))
  const lock = useRef(false)
  const mounted = useRef(false)
  const connected = useRef(source)
  useLayoutEffect(() => { connected.current = source }, [source])
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const timing = useNextRun(source, initial, draft, missingTime)
  const { next, issue, retry } = timing
  const timingId = useId()
  const pinned = pinnedSchedule(draft)
  const project = scheduleProjectView(initial, draft, workspace)
  const { origin } = project
  const originProject = initial.newChat ? origin?.projectId : undefined
  const tools = useScheduleTools({
    source, draft, initial, originExpert: project.originExpert, project: project.files,
    originRevision: project.originRevision, refreshOrigin: workspace.refresh,
    disabled: busy || !!checking, change, input: prompt, focusPrompt,
  })
  const { expanded, toggleExpanded, prompt: { tooLong } } = tools.commands
  const { attachments, id, revision } = draft
  const snapshotSource = copyFrom && attachments?.some(isScheduleSnapshot) ? copyFrom : undefined
  const attachmentIssue = useMemo(() => source && !checking
    ? scheduleAttachmentIssue({ id, revision, attachments }, source.options, snapshotSource) : undefined,
  [source, checking, id, revision, attachments, snapshotSource])
  const copyIssue = source && snapshotSource && !checking && (copyChanged || attachmentIssue?.reason === "copyUnsupported")
  const repair = source && scheduleModelRepair(draft, initial, source.options.mediaModels, error)
  const ready = !!source && !conflict && !copyIssue && !attachmentIssue && repair?.reason !== "mediaUnsupported" && !issue && validScheduleEffort(draft) &&
    !tools.updating && !tools.commands.error && tools.expertValid && tools.resourcesValid && project.valid &&
    (!draft.enabled || (typeof next === "number" && next > Date.now())) &&
    hasScheduleInput(draft) && !tooLong
  function change(patch: Partial<SchedulePlan>) {
    if (lock.current || checking) return
    setDraft(prev => ({ ...prev, ...patch }))
    setError("")
  }
  function selectProject(project: string) {
    if (mounted.current && !pinned) change({ project })
  }
  async function submit() {
    if (lock.current || !mounted.current || !source?.scopeReady || connected.current !== source) return
    if (!checking && !ready) return
    if (!checking && typeof next === "number" && next <= Date.now()) { retry(); return }
    lock.current = true
    setBusy(true)
    setError("")
    // 核对时沿用实际发出的项目和配置，不能随来源聊天目录刷新而改变核对条件。
    const input = checking?.input ?? scheduleInput(draft, initial, originProject, copyFrom, source.options)
    const capture = checking ? checking.capture : tools.capture
    let acknowledged = checking?.acknowledged ?? false
    try {
      if (!checking) {
        try {
          await source.save(input)
          acknowledged = true
        }
        catch (err) {
          if (!mounted.current) return
          const reason = scheduleSaveRejection(err)
          if (reason) {
            if (input.copyFrom && reason === "conflict") {
              setCopyChanged(true)
              return
            }
            if (reason === "noFuture" && input.enabled) {
              if (connected.current === source) timing.noFuture()
              return
            }
            setError(reason)
            if (reason === "originUnavailable") workspace.refresh()
            if (editing && reason === "conflict" && connected.current === source) {
              const newer = (await refresh())?.find(p => p.id === initial.id && p.revision > initial.revision)
              if (mounted.current && connected.current === source) setConflict(newer)
            }
            return
          }
        }
      }
      // 超时或断线不能证明写入失败。核对结果时只重读，绝不重发写请求。
      if (!mounted.current) return
      const check = checking ?? { input, acknowledged, capture }
      const result = await checkScheduleResult(check, refresh, () => mounted.current && connected.current === source)
      if (!mounted.current) return
      if (result?.confirmed && connected.current === source) saved(result.plan)
      else {
        setConflict(connected.current === source ? result?.plan : undefined)
        setChecking(check)
      }
    } finally {
      lock.current = false
      if (mounted.current) setBusy(false)
    }
  }
  return <Dialog open onOpenChange={(open, details) => {
    if (open) return
    if (lock.current) return details.cancel()
    if (details.reason === "escape-key" && (details.event.repeat || details.event.isComposing || details.event.keyCode === 229)) return details.cancel()
    if (expanded) {
      details.cancel()
      toggleExpanded(false)
      return
    }
    close()
  }}>
    <DialogContent finalFocus={() => opener.current?.isConnected ? opener.current : true} showCloseButton={!busy && !expanded} closeLabel={t(checking ? "close" : "cancel")} aria-describedby={undefined}
      data-expanded={expanded || undefined} className="schedule-editor max-h-[90vh] supports-[height:1dvh]:max-h-[90dvh] gap-3.5 rounded-[24px] p-4
        data-[expanded]:h-[min(740px,90vh)] supports-[height:1dvh]:data-[expanded]:h-[min(740px,90dvh)] data-[expanded]:overflow-clip
        sm:max-w-[min(946px,calc(100%-24px))] sm:px-[22px] sm:pt-5">
      <DialogTitle className="pe-10 text-lg font-semibold">{t(copyFrom ? "duplicatePlan" : editing ? "editPlan" : "createPlan")}{initial.originSession && " · " + t("fromChat")}</DialogTitle>
      <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{t("executionDevice")} · <bdi>{deviceName}</bdi></p>
      <form className="flex min-w-0 flex-col gap-3.5" onInvalidCapture={() => { if (expanded) toggleExpanded(false) }} onSubmit={e => {
        e.preventDefault()
        // 保存结果、排期与冲突操作在正文面板外；字节超限时留在原处继续编辑。
        if (expanded && !tooLong) toggleExpanded(false)
        void submit()
      }}>
        <fieldset className="flex min-w-0 flex-col gap-3.5" disabled={busy || !!checking}>
          <Input inert={expanded} aria-label={t("shortName")} placeholder={t("nameHint")} maxLength={48} className="schedule-field h-10 rounded-[10px] bg-card px-4 shadow-none sm:px-6"
            value={draft.name} onChange={e => change({ name: e.target.value })} />
          <SchedulePrompt input={prompt} commands={tools.commands}>
            <ScheduleDraftAttachments original={initial.attachments} files={draft.attachments} images={images}
              issue={copyIssue ? undefined : attachmentIssue}
              onChange={attachments => { change({ attachments: attachments.length ? attachments : undefined }); focusPrompt() }} />
            {copyIssue && <div role="alert" className="flex flex-wrap items-center gap-2 px-3 pb-2 text-xs text-muted-foreground">
              {t(copyChanged ? "copyChanged" : "copyUnsupported")}
              <Button type="button" variant="outline" size="xs" onClick={() => {
                change({ attachments: draft.attachments?.filter(file => !isScheduleSnapshot(file)) })
                focusPrompt()
              }}>{t("removeSnapshots")}</Button>
            </div>}
            {source && <div className="flex min-w-0 flex-wrap items-center gap-1 px-2 pb-2 sm:px-4 [--composer-control:34px] [&>.dc-tools-left]:max-w-full">
              <ScheduleComposerContext.Provider value={true}>{tools.menu}</ScheduleComposerContext.Provider>
              {tools.needsOrigin && <Button type="button" size="xs" variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal"
                disabled={busy || !!checking || workspace.loading}
                onClick={workspace.refresh}>{workspace.loading ? <Spinner small /> : <RotateCw />}{t("refreshOrigin")}</Button>}
              <ScheduleModelPicker source={source} draft={draft} disabled={busy || !!checking} change={change} trigger={modelTrigger} manage={tools.manageModels} />
            </div>}
            {source && (!pinned || origin) && <div className="flex min-h-10 min-w-0 items-center border-t border-border/50 px-2 sm:px-4 [--composer-control:28px] [&>.dc-workspace]:max-w-full [&>.dc-workspace]:text-xs">
              <WorkspaceControl
                projects={project.projects} project={project.id} locked={pinned}
                loading={workspace.loading} error={workspace.error} disabled={busy || !!checking}
                onProject={selectProject} onRefresh={workspace.refresh}
                onCreate={!pinned && workspace.create ? () => workspace.create?.(selectProject, () => mounted.current && !lock.current) : undefined} />
            </div>}
            {source && tools.feedback}
          </SchedulePrompt>
          <div inert={expanded} className="contents">
            {source ? <ScheduleFields draft={draft} options={source.options} disabled={busy || !!checking} change={change} missingTime={missingTime} setMissingTime={setMissingTime}
              adjustValidity={adjustValidity} timing={timing} timingId={timingId} origin={origin} />
              : <div id={timingId} role="status" className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                {t("disconnected")} · {t("timeZone")} <bdi>{isInstant(draft) ? draft.displayZone || draft.zone : draft.zone}</bdi>
              </div>}
          </div>
        </fieldset>
        {conflict ? <div inert={expanded} role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          {t("newerPlan")}<Button type="button" variant="outline" size="sm" disabled={busy || !source}
            className="h-auto min-h-8 max-w-full whitespace-normal [overflow-wrap:anywhere]" onClick={() => {
              if (!lock.current && source && connected.current === source && mounted.current) reload(conflict)
            }}>{t("reloadPlan")}</Button>
        </div> : checking && !busy ? <p role="alert" className="text-sm text-destructive">{t(editing ? "saveUnconfirmed" : "createUnconfirmed")}</p>
          : (repair || error) && <div inert={expanded} role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            {t(repair?.reason ?? error)}
            {repair?.action &&
              <Button type="button" variant="outline" size="sm" className="h-auto min-h-8 max-w-full whitespace-normal text-foreground"
                disabled={busy || !!checking} onClick={() => {
                  modelTrigger.current?.focus()
                  if (repair.action === "removeMedia") change({ mediaModels: undefined })
                  else if (repair.action === "resetEffort") change({ effort: "default" })
                  else modelTrigger.current?.click()
                }}>{t("modelMenu." + repair.action)}</Button>}
          </div>}
        <footer inert={expanded} className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" disabled={busy} onClick={close}>{t(checking ? "close" : "cancel")}</Button>
          <Button type="submit" loading={busy} disabled={checking ? !source : !ready} aria-describedby={checking ? undefined : timingId} className="h-auto min-h-9 max-w-full whitespace-normal">
            {t(checking ? editing ? "checkSave" : "checkCreate" : editing ? "save" : "create")}
          </Button>
        </footer>
      </form>
      <ScheduleComposerContext.Provider value={true}>{tools.dialog}</ScheduleComposerContext.Provider>
    </DialogContent>
  </Dialog>
}
