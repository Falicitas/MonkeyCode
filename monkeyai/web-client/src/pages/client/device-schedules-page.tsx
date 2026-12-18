import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { useLocation, useNavigate } from "react-router-dom"
import { Bell, BellOff, BellRing, CalendarDays, Clock, Copy, Ellipsis, History, KeyRound, LayoutGrid, Pencil, Play, Plus, RotateCw, Search, Trash2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { useAppToast } from "@/components/animated-toast-provider"
import type { ConnectionPhase } from "@/lib/device-connection"
import { ScheduleDetail } from "./device-schedule-detail"
import { ScheduleCard } from "./schedule-card"
import { ScheduleReminders } from "./schedule-reminders"
import { notificationPermission } from "./schedule-notifications"
import { ScheduleHistory } from "./schedule-history"
import { ScheduleWeek } from "./schedule-week"
import { WeekDate } from "./schedule-week-date"
import { useScheduleRun } from "./use-schedule-run"
import { ScheduleEditor, type ScheduleWorkspace } from "./device-schedule-editor"
import { ScheduleStarters } from "./schedule-starters"
import { ScheduleRemovalDialog } from "./schedule-removal-dialog"
import { scheduleListSearch, scheduleRemoval } from "@/lib/schedule-removal"
import { blankSchedule, canDuplicateSchedule, duplicateSchedule, planTint, scheduleEditorSource, scheduleReceiptSource } from "@/lib/schedule-draft"
import { createdScheduleView, readScheduleDetail, readScheduleHistory, scheduleTabSearch } from "@/lib/schedule-history"
import { scheduleDetailRun } from "@/lib/schedule-chat"
import { checkToggle, submitToggle, toggleRecovery, type ToggleIssue } from "@/lib/schedule-toggle"
import { dayKey, layoutKey, preferredLayout, readScheduleList, scheduleWeek, selectedDay, slotSearch, weekVisible } from "@/lib/schedule-week"
import type { SchedulePreset } from "@/lib/schedule-starters"
import { cn } from "@/lib/utils"
import { useScheduleImages, useScheduleRead } from "./use-schedule-read"
import {
  canTogglePlan, filterPlans, nextScheduleTime, scheduleClockLabel, scheduleRule,
  type DeviceSchedules, type PlanFilter, type ReadReminders, type SchedulePlan, type ScheduleRun, type ScheduleSlot,
} from "@/lib/device-schedules"

const filters: PlanFilter[] = ["all", "active", "paused"]
type PageData = { plans?: SchedulePlan[]; slots?: ScheduleSlot[]; runs?: ScheduleRun[] }

export function ScheduleAccess({ authorize, loading, disabled, leave }: {
  authorize: () => void; loading: boolean; disabled: boolean; leave?: () => void
}) {
  const { t } = useTranslation("schedule")
  const action = "h-auto min-h-8 max-w-full whitespace-normal [overflow-wrap:anywhere]"
  return <div className="mx-2 mt-2 flex min-w-0 shrink-0 flex-wrap items-center gap-2 rounded-xl bg-muted p-2 text-xs">
    <span role="status" className="min-w-0 flex-[1_1_14rem] [overflow-wrap:anywhere]">{t("scheduleAccess")}</span>
    <Button type="button" size="sm" className={action} disabled={disabled} loading={loading} onClick={authorize}>
      {!loading && <KeyRound aria-hidden="true" />}{t("authorizeSchedule")}
    </Button>
    {leave && <Button type="button" size="sm" variant="outline" className={action} disabled={loading || disabled} onClick={leave}>
      {t("plainChat")}
    </Button>}
  </div>
}

function DesktopNotifications() {
  const { t } = useTranslation("schedule")
  const [permission, setPermission] = useState(notificationPermission)
  const [asking, setAsking] = useState(false)
  useLayoutEffect(() => {
    const sync = () => setPermission(notificationPermission())
    window.addEventListener("focus", sync)
    return () => window.removeEventListener("focus", sync)
  }, [])
  if (!permission) return null
  if (permission !== "default") {
    const Icon = permission === "granted" ? BellRing : BellOff
    const status = t(permission === "granted" ? "notificationsEnabled" : "notificationsBlocked")
    return <span role="status" title={status} className="ms-auto inline-flex size-8 shrink-0 items-center justify-center text-muted-foreground">
      <Icon aria-hidden="true" className="size-4" /><span className="sr-only">{status}</span>
    </span>
  }
  async function enable() {
    if (asking) return
    const current = notificationPermission()
    if (current !== "default") { setPermission(current); return }
    setAsking(true)
    try { setPermission(await Notification.requestPermission()) }
    catch { setPermission(notificationPermission()) }
    finally { setAsking(false) }
  }
  const label = t("enableNotifications")
  return <Button size="icon-sm" variant="outline" className="ms-auto" disabled={asking} aria-busy={asking}
    aria-label={label} title={label} onClick={() => void enable()}>
    {asking ? <Spinner small /> : <Bell aria-hidden="true" />}
  </Button>
}

function PlanActions({ plan, disabled, edit, remove, records, run }: {
  plan: SchedulePlan; disabled: boolean; edit: (plan: SchedulePlan, button: HTMLButtonElement, copyFrom?: SchedulePlan) => void
  remove: (plan: SchedulePlan, button: HTMLButtonElement) => void
  records: (plan: SchedulePlan) => void
  run?: { checking?: boolean; busy: boolean; label: string; start: () => void }
}) {
  const { t } = useTranslation("schedule")
  const trigger = useRef<HTMLButtonElement>(null)
  const handoff = useRef(false)
  function openEditor(copy: boolean) {
    if (!trigger.current || disabled) return
    const draft = copy ? duplicateSchedule(plan, t("duplicatePlan")) : plan
    if (!draft) return
    handoff.current = true
    edit(draft, trigger.current, copy ? plan : undefined)
  }
  return <DropdownMenu onOpenChange={open => { if (open) handoff.current = false }}>
    <DropdownMenuTrigger ref={trigger} disabled={disabled} aria-label={t("menu") + " · " + plan.name}
      render={<Button variant="ghost" size="icon-sm" className="relative z-10 shrink-0" />}>
      <Ellipsis aria-hidden="true" />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" finalFocus={() => !handoff.current}>
      <DropdownMenuItem onClick={() => records(plan)}><History aria-hidden="true" />{t("taskRecords")}</DropdownMenuItem>
      <DropdownMenuItem disabled={disabled} onClick={() => openEditor(false)}><Pencil aria-hidden="true" />{t("edit")}</DropdownMenuItem>
      {run && <DropdownMenuItem disabled={disabled || run.busy} onClick={run.start}>
        {run.checking ? <RotateCw aria-hidden="true" /> : <Play aria-hidden="true" />}{run.label}
      </DropdownMenuItem>}
      {canDuplicateSchedule(plan) && <DropdownMenuItem disabled={disabled} onClick={() => openEditor(true)}>
        <Copy aria-hidden="true" />{t("duplicatePlan")}
      </DropdownMenuItem>}
      <DropdownMenuItem variant="destructive" disabled={disabled} aria-haspopup="dialog" onClick={() => {
        if (!trigger.current || disabled) return
        handoff.current = true
        remove(plan, trigger.current)
      }}><Trash2 aria-hidden="true" />{t("remove")}</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
}

function PlanCard({ plan, open, controls, feedback }: { plan: SchedulePlan; open: (button: HTMLButtonElement) => void; controls: ReactNode; feedback: ReactNode }) {
  const { t, i18n } = useTranslation("schedule")
  const zone = plan.displayZone || plan.zone
  const scheduled = plan.enabled && plan.next > 0
  const frequency = [
    plan.originSession && t("fromChat"),
    scheduleRule(plan.rule, i18n.language),
    !plan.originSession && !scheduled && !plan.rule.startsWith("interval:") && scheduleClockLabel(plan.clock, i18n.language),
  ].filter(Boolean).join(" ")
  return <ScheduleCard name={plan.name} prompt={plan.prompt} tint={planTint(plan.color)} frequency={frequency}
    timeHint={scheduled ? new Date(plan.next).toLocaleString(i18n.language, { timeZone: zone }) + " · " + zone : zone}
    nextLabel={scheduled ? t("next") : undefined} open={open} controls={controls} feedback={feedback}
    next={!plan.enabled ? t("paused") : scheduled ? nextScheduleTime(plan.next, zone, Date.now(), i18n.language) : t("noNext")} />
}

export function DeviceSchedulesPage({ source, reminders, phase, navigation, deviceName, workspace, chatDetail, access }: {
  source?: DeviceSchedules
  access?: ReactNode
  chatDetail?: { id: string; opener: HTMLButtonElement | null; origin?: DeviceSchedules; close: () => void }
  reminders?: ReadReminders
  workspace: ScheduleWorkspace
  deviceName: string
  phase: ConnectionPhase
  navigation: ReactNode
}) {
  const { t, i18n } = useTranslation("schedule")
  const { showToast } = useAppToast()
  const [pending, setPending] = useState("")
  const [issues, setIssues] = useState(new Map<string, ToggleIssue>())
  const lock = useRef<symbol | null>(null)
  useLayoutEffect(() => {
    setPending("")
    setIssues(new Map())
    return () => { lock.current = null }
  }, [source])
  function toggleIssue(plan: SchedulePlan) {
    const issue = issues.get(plan.id)
    return issue?.revision === plan.revision ? issue.reason : undefined
  }
  function setIssue(plan: SchedulePlan, reason?: ToggleIssue["reason"]) {
    setIssues(previous => {
      const next = new Map(previous)
      if (reason) next.set(plan.id, { revision: plan.revision, reason })
      else next.delete(plan.id)
      return next
    })
  }
  async function changeEnabled(plan: SchedulePlan, readOnly = false) {
    if (!source || listing.resuming || lock.current || (!readOnly && (!canTogglePlan(plan) || toggleIssue(plan) === "toggleUnconfirmed"))) return
    const attempt = Symbol()
    lock.current = attempt
    setPending(plan.id)
    try {
      const refresh = () => lock.current === attempt ? retry() : undefined
      const result = await (readOnly ? checkToggle(plan, refresh) : submitToggle(source, plan, refresh))
      if (lock.current !== attempt) return
      if (result === "enabledStatus" || result === "paused") {
        setIssue(plan)
        if (readOnly || (!task && filter !== "all")) {
          showToast({ status: readOnly ? "info" : "success", title: t(result), description: plan.name })
        }
      } else if (result === "missingPlan" || result === "conflict") {
        setIssue(plan)
        showToast({ status: "error", title: t(result), description: plan.name })
      } else {
        setIssue(plan, result)
      }
    } finally {
      if (lock.current === attempt) {
        lock.current = null
        setPending("")
      }
    }
  }
  function toggle(plan: SchedulePlan) {
    if (!canTogglePlan(plan)) return null
    const updating = pending === plan.id
    return <span className="relative z-10 inline-flex shrink-0 items-center gap-2">
      {updating && <Spinner small />}
      <Switch checked={plan.enabled} disabled={listing.resuming || !!pending || toggleIssue(plan) === "toggleUnconfirmed"} aria-busy={updating}
        aria-label={t("enabled") + " · ⁨" + plan.name + "⁩"} onCheckedChange={() => void changeEnabled(plan)} />
    </span>
  }
  const location = useLocation()
  const navigate = useNavigate()
  const opener = useRef<HTMLButtonElement>(null)
  const listTab = useRef<HTMLButtonElement>(null)
  const planSearch = useRef<HTMLInputElement>(null)
  // 从回执查看时保留原聊天和草稿；进入任务历史时不携带聊天的 session、schedule 或 run。
  const params = new URLSearchParams(chatDetail ? "view=schedules" : location.search)
  const history = params.get("tab") === "runs"
  const task = chatDetail?.id ?? params.get("task")
  const filter = filters.find(key => key === params.get("filter")) ?? "all"
  const query = params.get("q") ?? ""
  const [layout, setLayout] = useState(preferredLayout)
  const [focus, setFocus] = useState<{ id: string; due: number }>()
  const [editor, setEditor] = useState<{ source: DeviceSchedules; plan: SchedulePlan; copyFrom?: SchedulePlan; adjustValidity?: boolean }>()
  const week = !chatDetail && weekVisible(params, layout, !!source?.options.calendar)
  const day = selectedDay(params.get("day"))
  const { start, end } = week ? scheduleWeek(day) : {}
  const historyPlan = history ? params.get("plan") || "" : undefined
  // 启停尚未确认时切到全部历史也需要目录，不能用仅含运行记录的快照核对任务。
  const requirePlans = historyPlan === "" && !task && !!(editor || pending)
  const readPage = useCallback((device: DeviceSchedules, signal: AbortSignal) => historyPlan !== undefined
    ? readScheduleHistory(device, signal, historyPlan, requirePlans)
    : readScheduleList(device, signal, start !== undefined && end !== undefined ? { start, end } : undefined),
  [historyPlan, requirePlans, start, end])
  // 弹窗下保留列表位置与打开按钮，但不继续轮询周历或全部历史。
  const listing = useScheduleRead<PageData>(source, readPage, task ? "paused" : "visible")
  const exact = task ? scheduleDetailRun(new URLSearchParams(location.search), task) : undefined
  const origin = chatDetail?.origin
  const readDetail = useCallback((device: DeviceSchedules, signal: AbortSignal) =>
    readScheduleDetail(device, signal, task!, exact, origin), [task, exact, origin])
  const detail = useScheduleRead<PageData>(task ? source : undefined, readDetail)
  const { data, failed, retry: refresh } = task ? detail : listing
  const detailSource = scheduleReceiptSource(chatDetail?.origin, source, !!data?.plans)
  const plans = detailSource ? data?.plans : undefined, slots = listing.data?.slots
  function retry() {
    return refresh()?.then(value => value?.plans)
  }
  function choose(key: string) {
    setFocus(undefined)
    const next = new URLSearchParams(location.search)
    next.set("day", key)
    navigate({ search: next.toString() }, { replace: true, state: location.state })
  }
  const switchLabel = t(week ? "cardsView" : "weekView")
  function switchLayout() {
    const value = week ? "cards" : "week"
    setLayout(value)
    setFocus(undefined)
    try { localStorage.setItem(layoutKey, value) } catch { /* 仍可通过当前链接切换 */ }
    const next = new URLSearchParams(location.search)
    next.set("layout", value)
    navigate({ search: next.toString() }, { replace: true, state: location.state })
  }
  function listFilter(key: PlanFilter, q: string) {
    const next = new URLSearchParams(location.search)
    if (key === "all") next.delete("filter"); else next.set("filter", key)
    if (q) next.set("q", q); else next.delete("q")
    navigate({ search: next.toString() }, { replace: true, state: location.state })
  }
  function clearFilters() {
    // 周历只使用关键词，不改卡片页的启停筛选和历史条件。
    listFilter(week ? filter : "all", "")
    planSearch.current?.focus()
  }
  function switchTab(runs: boolean, plan?: SchedulePlan) {
    const next = scheduleTabSearch(params.toString(), runs, plan?.id)
    navigate({ search: next.toString() }, { state: { ...location.state, fromTaskList: undefined } })
  }
  const records = (plan: SchedulePlan) => switchTab(true, plan)
  const manual = useScheduleRun(detailSource, records)
  const tracking = week && !task && plans?.find(plan => plan.id === manual.planId)
  const selected = plans?.find(plan => plan.id === task)
  const run = selected && manual.control(selected)
  function openDetail(id: string, button: HTMLButtonElement, slot?: ScheduleSlot) {
    opener.current = button
    navigate({ search: slotSearch(location.search, id, slot) }, { state: { ...location.state, fromTaskList: true } })
  }
  function replaceWithList() {
    navigate({ search: scheduleListSearch(location.search) }, {
      replace: true, state: { ...location.state, fromTaskList: undefined },
    })
  }
  function closeDetail() {
    if (chatDetail) return chatDetail.close()
    if (location.state?.fromTaskList) return navigate(-1)
    replaceWithList()
  }
  const heading = useRef<HTMLHeadingElement>(null)
  const [removal, setRemoval] = useState<{
    action: ReturnType<typeof scheduleRemoval>; opener: HTMLButtonElement; source: DeviceSchedules; key: string
  }>()
  useLayoutEffect(() => { setRemoval(undefined) }, [source, location.key])
  function remove(plan: SchedulePlan, button: HTMLButtonElement) {
    if (!source || lock.current) return
    manual.stop()
    setRemoval({ action: scheduleRemoval(source, plan), opener: button, source, key: location.key })
  }
  function removed() {
    setRemoval(undefined)
    if (chatDetail) chatDetail.close()
    else if (task) replaceWithList()
    showToast({ status: "success", title: t("removedPlan") })
  }
  const editing = editor?.plan
  const editorSource = editor && scheduleEditorSource(editor.source, detailSource, !!plans)
  const imagePlan = editor?.copyFrom ?? editing
  const images = useScheduleImages(editor ? editorSource : detailSource, imagePlan ?? selected)
  const editorOpener = useRef<HTMLButtonElement>(null)
  function edit(plan: SchedulePlan, button: HTMLButtonElement, copyFrom?: SchedulePlan, adjustValidity = false) {
    if (!source?.scopeReady || listing.resuming || lock.current) return
    if (!manual.repairable(plan)) manual.stop()
    editorOpener.current = button
    setEditor({ source, plan, copyFrom, adjustValidity })
  }
  function editButton(plan: SchedulePlan) {
    return <Button type="button" variant="outline" size="sm" className="h-auto min-h-8 max-w-full whitespace-normal"
      disabled={!!pending || !source} aria-haspopup="dialog" aria-label={t("edit") + " · ⁨" + plan.name + "⁩"}
      onClick={event => edit(plan, event.currentTarget)}><Pencil />{t("edit")}</Button>
  }
  function detailToggle(plan: SchedulePlan) {
    const control = toggle(plan)
    if (control) return control
    const action = toggleRecovery("noFuture", plan, !!source?.options.planFields)
    return <Button variant="outline" size="sm" className="h-auto min-h-8 whitespace-normal" disabled={!!pending} aria-haspopup="dialog"
      onClick={event => edit(plan, event.currentTarget, undefined, action === "adjustValidity")}>{t(action)}</Button>
  }
  function feedback(plan: SchedulePlan) {
    const reason = toggleIssue(plan)
    if (!reason) return manual.feedback(plan, editButton)
    const action = toggleRecovery(reason, plan, !!source?.options.planFields)
    const opensEditor = action === "adjustValidity" || action === "edit"
    return <>
      <div className="relative z-10 flex flex-wrap items-center gap-1.5 rounded-lg bg-muted p-2 text-xs">
        <span role="alert" className="min-w-0 flex-1 basis-36 [overflow-wrap:anywhere]">{t(reason)}</span>
        <Button variant="outline" size="sm" className="h-auto min-h-8 max-w-full whitespace-normal" disabled={!!pending}
          aria-haspopup={opensEditor ? "dialog" : undefined} aria-label={t(action) + " · ⁨" + plan.name + "⁩"}
          onClick={event => {
            if (opensEditor) edit(plan, event.currentTarget, undefined, action === "adjustValidity")
            else if (action === "taskRecords") records(plan)
            else void changeEnabled(plan, true)
          }}>
          {opensEditor ? <Pencil /> : action === "taskRecords" ? <History /> : <RotateCw />}{t(action)}
        </Button>
        {action !== "checkToggle" && <Button variant="ghost" size="icon-sm" aria-label={t("close")} disabled={!!pending}
          onClick={() => setIssue(plan)}><X /></Button>}
      </div>
      {manual.feedback(plan, editButton)}
    </>
  }
  function menu(plan: SchedulePlan) {
    return <PlanActions plan={plan} disabled={listing.resuming || !!pending || !source} edit={edit} remove={remove}
      records={records} run={task ? undefined : manual.control(plan)} />
  }
  function create(button: HTMLButtonElement, preset?: SchedulePreset) {
    if (!source?.scopeReady || lock.current) return
    const draft = blankSchedule(source.options, plans?.find(p => p.displayZone)?.displayZone, Date.now(),
      params.has("day") ? dayKey(day) : undefined)
    if (!draft) {
      showToast({ status: failed || data ? "error" : "info", title: t(failed ? "failedRead" : data ? "deviceZoneUnavailable" : "loading") })
      return
    }
    edit({ ...draft, ...preset }, button)
  }
  function saved(plan: SchedulePlan) {
    if (manual.planId === plan.id) manual.stop()
    setEditor(undefined)
    if (!editing?.revision && !task && !chatDetail) {
      const created = createdScheduleView(location.search, plan, layout, !!source?.options.calendar)
      if (history) editorOpener.current = listTab.current
      setFocus(created.focus)
      if (created.search !== params.toString()) navigate({ search: created.search }, {
        replace: true, state: { ...location.state, fromTaskList: undefined },
      })
    } else if (filter !== "all" || (!editing?.revision && query)) listFilter("all", editing?.revision ? query : "")
    if (editing?.revision) {
      showToast({ status: "success", title: t("saved") })
      return
    }
    if (editor?.copyFrom && !plan.enabled) {
      showToast({ status: "success", title: t("duplicatedPlan") })
      return
    }
    const next = plan.enabled && plan.next > 0 ? new Date(plan.next).toLocaleString(i18n.language, {
      timeZone: plan.zone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    }) : ""
    showToast({ status: "success", title: next ? t("createdNext", { time: next }) : t("created") })
  }
  if (!chatDetail && !editor && !source) {
    // 不用暂时不可读取的详情弹窗挡住授权与重连，也不丢掉原地址中的任务和轮次。
    if (reminders) return <>{access}<ScheduleReminders read={reminders} navigation={navigation} /></>
    return <div className="min-h-0 flex-1 overflow-y-auto p-4">
      <header className="mb-4 flex flex-wrap items-center gap-3">{navigation}<h2 className="text-lg font-semibold">{t("title")}</h2></header>
      {access ?? <p role="status" className="py-16 text-center text-sm text-muted-foreground">
        {t(phase === "failed" ? "disconnected" : phase === "connecting" ? "loading" : "unsupported")}
      </p>}
    </div>
  }
  const dialogs = <>
    <ScheduleDetail task={task} plan={selected} images={images(selected)} tint={planTint(selected?.color)} source={detailSource}
      unavailable={source && data?.plans && !detailSource ? <p role="status">{t("receiptOtherDevice")}</p> :
        !source && !editor ? access ?? (phase === "failed" ? <p role="status">{t("disconnected")}</p> : undefined) : undefined}
      feedback={selected && feedback(selected)}
      repairAction={selected && !manual.repairable(selected) && editButton(selected)}
      controls={selected && <>
        {run && <Button size="sm" className="min-w-0 shrink" loading={run.busy} disabled={!!pending} onClick={run.start}>
          {!run.busy && (run.checking ? <RotateCw /> : <Play />)}<span className="truncate">{run.label}</span>
        </Button>}
        {menu(selected)}
      </>}
      toggle={selected && detailToggle(selected)}
      loading={!data?.plans && !failed && (phase === "connecting" || !!source)} failed={failed}
      runs={detailSource ? detail.data?.runs : undefined} retry={retry}
      opener={chatDetail ? { current: chatDetail.opener } : opener} onClose={closeDetail} />
    {removal && removal.source === source && removal.key === location.key && <ScheduleRemovalDialog
      action={removal.action} deviceName={deviceName} plans={plans} refresh={retry}
      finalFocus={() => removal.opener.isConnected ? removal.opener : heading.current ?? true}
      close={() => setRemoval(undefined)} removed={removed} />}
    {editing && <ScheduleEditor key={editing.id + ":" + editing.revision} initial={editing} copyFrom={editor?.copyFrom}
      images={images(imagePlan)} deviceName={deviceName} source={editorSource} workspace={workspace} adjustValidity={editor?.adjustValidity}
      opener={editorOpener} close={() => setEditor(undefined)} refresh={retry} saved={saved}
      reload={plan => { if (editorSource) setEditor({ source: editorSource, plan }) }} />}
  </>
  if (chatDetail) return dialogs
  const pagePlans = listing.data?.plans
  const { matches, counts } = filterPlans(pagePlans ?? [], filter, query)
  return (
    <div aria-busy={listing.resuming} className={cn("min-h-0 flex-1 overflow-y-auto p-4 lg:px-[clamp(18px,3vw,48px)] lg:py-6 [container-type:inline-size]",
      week && !!pagePlans?.length && "flex flex-col [&>header]:shrink-0",
      !history && pagePlans?.length === 0 && "flex flex-col [&>*]:shrink-0")}>
      <header className="mb-3.5 flex min-h-11 flex-wrap items-center gap-3 border-b">
        {navigation}
        <h2 ref={heading} tabIndex={-1} className="sr-only">{t("title")}</h2>
        <div className="flex flex-wrap gap-3 sm:gap-[22px]" role="group" aria-label={t("title")}>
          {(["taskList", "history"] as const).map(key => {
            const active = history === (key === "history")
            return <Button key={key} ref={key === "taskList" ? listTab : undefined} size="sm" variant="ghost" aria-pressed={active}
              className="h-11 rounded-none border-0 border-b-2 border-transparent px-0 text-base font-normal text-muted-foreground hover:bg-transparent hover:text-foreground aria-pressed:border-foreground aria-pressed:font-medium aria-pressed:text-foreground dark:hover:bg-transparent"
              onClick={() => { if (!active) switchTab(!history) }}>{t(key)}</Button>
          })}
        </div>
        {source && <div className="ms-auto flex items-center gap-2">
          <DesktopNotifications />
          {history && !task && <Button size="sm" disabled={!!pending || !source.scopeReady || listing.resuming} loading={!source.scopeReady && !failed && !data}
            aria-haspopup="dialog" onClick={event => create(event.currentTarget)}>
            <Plus aria-hidden="true" />{t("new")}
          </Button>}
        </div>}
      </header>
      {history && source ? (
        <ScheduleHistory source={source} plans={pagePlans} rows={listing.resuming ? undefined : listing.data?.runs} failed={listing.failed || (!!listing.data && !listing.data.runs)}
          retry={listing.retry} open={manual.open} deviceName={deviceName} />
      ) : !source ? (
        <p role="status" className="py-16 text-center text-sm text-muted-foreground">
          {t(phase === "failed" ? "disconnected" : phase === "connecting" ? "loading" : "unsupported")}
        </p>
      ) : (
        <>
          <div className="mb-5 flex shrink-0 flex-wrap items-center justify-between gap-3">
            <div role="group" aria-label={t("taskList")} className="flex flex-wrap items-center gap-1">
              {source.options.calendar && <Button size="icon-sm" variant="outline" title={switchLabel} aria-label={switchLabel} onClick={switchLayout}>
                {week ? <LayoutGrid /> : <CalendarDays />}
              </Button>}
              {week ? <WeekDate day={day} choose={choose} /> : pagePlans && filters.map(key => (
                <Button key={key} size="sm" variant={key === filter ? "secondary" : "ghost"}
                  className="px-2 text-xs" aria-pressed={key === filter} onClick={() => listFilter(key, query)}>
                  {t(key)} ({counts[key].toLocaleString(i18n.language)})
                </Button>
              ))}
            </div>
            <div className="flex min-w-0 flex-[1_1_18rem] items-center justify-end gap-2">
              <label className="relative min-w-0 flex-1 [@container(min-width:560px)]:max-w-64">
                <Search className="absolute start-2.5 top-2 size-4 text-muted-foreground" aria-hidden="true" />
                <Input ref={planSearch} type="search" aria-label={t("searchPlans")} placeholder={t("searchPlans")}
                  className="h-8 ps-8" value={query} onChange={e => listFilter(filter, e.target.value)} />
              </label>
              <Button size="sm" disabled={!!pending || !pagePlans || !!task || listing.resuming} aria-haspopup="dialog" onClick={event => create(event.currentTarget)}>
                <Plus aria-hidden="true" />{t("newShort")}
              </Button>
            </div>
          </div>
          {tracking && <div className="mb-2 flex shrink-0 flex-wrap items-center gap-2 text-sm">
            <bdi className="max-w-60 truncate">{tracking.name}</bdi>{manual.feedback(tracking, editButton)}
          </div>}
          {listing.failed || (week && !!pagePlans?.length && !slots) ? (
            <div role="alert" className="flex flex-wrap items-center justify-center gap-3 py-16 text-sm">
              {t("failedRead")}<Button variant="outline" size="sm" onClick={listing.retry}>{t("refresh")}</Button>
            </div>
          ) : !pagePlans ? (
            <p role="status" className="py-16 text-center text-sm text-muted-foreground">{t("loading")}</p>
          ) : !pagePlans.length ? (
            <ScheduleStarters options={source.options} disabled={!!pending || listing.resuming} create={create} />
          ) : week && slots ? (
            <ScheduleWeek day={day} choose={choose} slots={slots} plans={pagePlans} query={query} clearFilters={clearFilters}
              open={openDetail} menu={menu} focus={focus} />
          ) : matches.length ? (
            <div className="grid grid-cols-1 gap-4 [@container(min-width:700px)]:grid-cols-2">
              {matches.map(plan => <PlanCard key={plan.id} plan={plan} controls={<>{toggle(plan)}{menu(plan)}</>}
                feedback={!task && feedback(plan)} open={button => openDetail(plan.id, button)} />)}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 py-16 text-sm text-muted-foreground">
              <Clock size={30} strokeWidth={1.5} aria-hidden="true" />
              <p role="status">{t("noMatch")}</p>
              <Button size="sm" variant="outline" onClick={clearFilters}>{t("resetFilters")}</Button>
            </div>
          )}
        </>
      )}
      {reminders && !task && !history && !week && <ScheduleReminders read={reminders} embedded />}
      {dialogs}
    </div>
  )
}
