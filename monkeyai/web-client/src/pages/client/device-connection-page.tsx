import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { Provider } from "react-redux"
import { deviceConfigStore } from "@/lib/device-config-store"
import { useTranslation } from "react-i18next"
import { useAppToast } from "@/components/animated-toast-provider"
import { friendlyError } from "@/lib/device-chat-errors"
import { designId } from "@/lib/device-experts"
import { requireDesign, supportsCategory } from "@/lib/device-design"
import { deferredInput } from "@/lib/device-steer"
import { changeGoal, goalCommand, goalInputIssue, type GoalAction, type GoalReceipt } from "@/lib/device-goal"
import { QueueRecovery, useRecoveryScope } from "./queue-recovery"
import { bindComposerSkill, leadingCommand } from "@/lib/device-skills"
import { connectorClient } from "@/lib/workspace-connectors"
import type { ConnectorChange } from "@/lib/device-connectors"
import { deviceSkillLibrary } from "@/lib/device-skill-library"
import { bindDraftKnowledge, knowledgeSendIssue } from "@/lib/composer-knowledge"
import { sameKnowledge, sameKnowledgeIds, selectKnowledge, type KnowledgeEdit, type KnowledgeScope } from "@/lib/device-knowledge"
import { HugeiconsIcon } from "@hugeicons/react"
import { Folder01Icon, SidebarLeftIcon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { CircleCheck, CircleAlert, KeyRound, LoaderCircle, PanelsTopLeft } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import {
  maintainDeviceConnection,
  type ConnectionStatus,
  type DeviceChannel,
} from "@/lib/device-connection"
import {
  createDeviceProject,
  createSession,
  readHistory,
  recentTranscripts,
  directory,
  ensureForkSession,
  refreshedRead,
  queueOnlyNotice,
  sendMessage,
  type Message,
  type ReferencedFile,
  type SessionSnapshot,
} from "@/lib/device-workspace"
import {
  beginDeviceAuthorization,
  restoreDeviceGrant,
  validMachineId,
} from "@/lib/workspace-oauth"
import { DeviceConversation } from "./device-conversation"
import { DeviceFilesPanel } from "./device-files-panel"
import { DesignCanvasPanel } from "./design-canvas-panel"
import type { LaunchInput } from "@/lib/canvas-manuscript-flow"
import { canvasReferences, prepareCanvasInput, refreshCanvasPicks, syncCanvasSelection, type CanvasPick, type CanvasReference } from "@/lib/canvas-selection"
import { canvasSnapshot, type CanvasItem } from "@/lib/device-canvas"
import { canvasRevealTarget, canvasRevealTracker, matchesCanvas, type CanvasActivity } from "@/lib/canvas-activity"
import { resolveChatFile, saveDeviceBlob, type ChatFile, type FilePanelRequest } from "@/lib/device-chat-files"
import type { ChatFileActions } from "./device-chat-files"
import { DeviceNavigation } from "./device-navigation"
import { DeviceSchedulesPage, ScheduleAccess } from "./device-schedules-page"
import { deviceAuthorizationTarget, restoredScheduleReceipt } from "@/lib/device-authorization-route"
import { localScheduleZone, type DeviceSchedules } from "@/lib/device-schedules"
import { chatSchedule, followUpTarget, matchesFollowUp, scheduleJump, selectedRunFromQuery, type ScheduleRunRef } from "@/lib/schedule-chat"
import { scheduleSessionSearch } from "@/lib/schedule-manual"
import { RetryDestination, ScheduleFollowUp, ScheduleRunPicker, useChatRuns } from "./schedule-run-picker"
import { scheduleNotifications, type RequestRow } from "./schedule-notifications"
import type { InteractionAlert } from "@/lib/device-interactions"
import type { ScheduleNotice } from "@/lib/schedule-notices"
import { resultReplies, retryMatches, submissionIssue } from "./schedule-result-reply"
import { replyProgress, requestInbox, type ReplyProgress, type RunningRow } from "./schedule-reply-progress"
import { DeviceSidebarRail, useSidebarLayout } from "./device-sidebar-layout"
import { archivedScheduleProject } from "./device-sidebar-groups"
import {
  SidebarRemoteConnection,
  type DeviceDirectorySnapshot,
} from "./device-sidebar-remote"
import { sidebarActivity } from "@/lib/device-sidebar-activity"
import { chatHeaderStatus, sidebarStatus, type SidebarStatus } from "@/lib/device-sidebar-status"
import {
  applySidebarAction,
  sidebarDeleteIssue,
  createDeviceFolder,
  readSidebarFolder,
  type SidebarAction,
} from "@/lib/device-sidebar-actions"
import { DeviceComposer, type ComposerTranscript } from "./device-composer"
import { useSessionDesign } from "./use-session-design"
import { DeviceBackgroundMenu } from "./device-background-menu"
import { backgroundActivity, composerTaskFeed, type ComposerTasks, type SubmissionPhase } from "@/lib/device-composer-state"
import type { QueueDispatch } from "./device-queue"
import { chatEntry, readQueueRow, reconcileChatArrival, type ChatArrival, type ChatStart } from "./device-queue-row"
import { WorkspaceControl } from "./composer-controls"
import { DeviceProjectDialog } from "./device-project-dialog"
import { scheduleProjectCreation } from "@/lib/schedule-project"
import {
  configureComposer,
  type ComposerChoice,
} from "@/lib/device-composer-options"
import { chooseDesignTemplate, composerDrafts, draftKey, toggleDesignCategory } from "./composer-drafts"
import { createModelPreference } from "./model-preference"
import { validateFile, type UploadedFile } from "@/lib/device-uploads"
import { appendQuote, type MessageQuote } from "@/lib/device-message-quotes"
import { BrandLogo } from "@/components/brand-logo"
import {
  Sheet,
  SheetTrigger,
  SheetContent,
  SheetTitle,
} from "@/components/ui/sheet"
import { useBranding } from "@/hooks/use-branding"
import "./device-workspace.css"
import { DeviceSkillContext, ModelPreferenceContext } from "./device-skill-context"
import { ForkDialog, ForkMenu } from "./device-chat-fork"
import { forkable, type ForkResult, type ForkRow } from "@/lib/device-chat-fork"

const starting: ConnectionStatus = {
  phase: "connecting",
  detail: "正在连接设备…",
}
const reason = (e: unknown) =>
  e instanceof Error ? e.message : "操作未完成，请重试。"

type ProjectDialogSource = "sidebar" | "composer" | "folder" | {
  kind: "schedule"
  route: string
  registration: ReturnType<typeof scheduleProjectCreation>
  onCreated: (id: string) => void
}

type SidebarIndex = Awaited<ReturnType<typeof directory>>
const noSidebarEvents = () => () => {}
const noResults = () => undefined
const sidebarCacheKey = "monkeyai.web.sidebar-index.v1"

function cachedSidebar(
  user: string,
  machine: string
): SidebarIndex | undefined {
  try {
    const grant = restoreDeviceGrant(user)
    if (!grant?.canReadSessions) return
    const saved = JSON.parse(sessionStorage.getItem(sidebarCacheKey) || "null")
    if (
      saved?.user === user &&
      saved.machine === machine &&
      saved.expiresAt === grant.expiresAt &&
      Array.isArray(saved.index?.projects) &&
      Array.isArray(saved.index.sessions)
    )
      return saved.index
  } catch {
    /* 缓存不可用时等待设备返回目录。 */
  }
}

// Safari 软键盘会平移可视视口，固定布局本身并不会跟着缩小。
function trackChatViewport(shell: HTMLElement | null) {
  const viewport = window.visualViewport
  if (!shell || !viewport || !window.matchMedia("(any-pointer: coarse)").matches) return
  const sync = () => {
    // 手动双指缩放时保留浏览器原生平移。
    if (viewport.scale !== 1) return
    shell.style.top = `calc(${viewport.offsetTop}px / var(--workspace-scale, 1))`
    shell.style.height = `calc(${viewport.height}px / var(--workspace-scale, 1))`
  }
  sync()
  viewport.addEventListener("resize", sync)
  viewport.addEventListener("scroll", sync)
  return () => {
    viewport.removeEventListener("resize", sync)
    viewport.removeEventListener("scroll", sync)
  }
}

export function DeviceConnectionPage({
  user,
  machine,
}: {
  user: string
  machine: string
}) {
  const { state, search, pathname, key: route } = useLocation(),
    navigate = useNavigate()
  const { t } = useTranslation("goal")
  const { t: steerText } = useTranslation("steer")
  const { t: scheduleText, i18n } = useTranslation("schedule")
  const [start, setStart] = useState<ChatStart>()
  const modelPreference = useMemo(() => createModelPreference(user, machine), [user, machine])
  const query = new URLSearchParams(search)
  const { session, first, key: chatKey } = chatEntry(route, query.get("session") || "", start)
  const schedulesOpen = !session && !first && query.get("view") === "schedules"
  useEffect(() => {
    if (start && !first) setStart(undefined)
  }, [start, first])
  const name =
    typeof state?.name === "string" && state.name ? state.name : machine
  const [status, setStatus] = useState<ConnectionStatus>(starting)
  const [channel, setChannel] = useState<DeviceChannel>()
  const transcripts = useMemo(recentTranscripts, [channel])
  const readOnly = !!channel && !channel.canWrite
  const connectionIssue = status.phase === "failed" || readOnly
  // 自动重连可能发生在后台；保留已恢复的通知，直到用户确认看过。
  const [unacknowledged, setUnacknowledged] = useState(false)
  const styleWait = useRef<{ channel: DeviceChannel; session: string } | undefined>(undefined)
  const onStylePrompt = useCallback((waiting: boolean) => {
    styleWait.current = waiting && channel ? { channel, session } : undefined
  }, [channel, session])
  useEffect(() => {
    if (connectionIssue) setUnacknowledged(true)
  }, [connectionIssue])
  const restored = status.phase === "connected" && !readOnly
  const requiresGrant = status.needsAuthorization || readOnly
  const TipIcon = restored ? CircleCheck : requiresGrant ? KeyRound : status.phase === "connecting" ? LoaderCircle : CircleAlert
  const notices = useMemo(
    () => ({ ch: channel, turns: sidebarActivity() }),
    [channel]
  )
  const [listedChannel, setListedChannel] = useState<DeviceChannel>()
  const [sidebarRevision, setSidebarRevision] = useState(0)
  const inbox = channel?.interactions
  const interactionChange = useSyncExternalStore(inbox?.subscribe ?? noSidebarEvents, () => inbox?.change ?? 0)
  const current = useRef<DeviceChannel | undefined>(undefined)
  const interruptedKnowledge = useMemo(() => new Set<string>(), [user, machine])
  const knowledgeSource = session && channel?.skillConfig && channel.canWrite ? deviceSkillLibrary(channel) : undefined
  const checkKnowledge = () => knowledgeSendIssue(knowledgeSource, session, interruptedKnowledge)
  const knowledgeIssue = useSyncExternalStore(knowledgeSource?.subscribe ?? noSidebarEvents, checkKnowledge)
  const [queueDispatch, setQueueDispatch] = useState<QueueDispatch>()
  const [arrivals, setArrivals] = useState<(ChatArrival & { channel: DeviceChannel; session: string })[]>([])
  const localArrivals = useMemo(() => arrivals.filter(a => a.channel === channel && a.session === session), [arrivals, channel, session])
  const settleArrivals = useCallback((ch: DeviceChannel, sid: string, ids: readonly string[]) => {
    setArrivals(prev => {
      const next = prev.filter(a => a.channel !== ch || a.session !== sid || !ids.includes(a.id))
      return next.length === prev.length ? prev : next
    })
  }, [])
  const updateQueue = useCallback((value: QueueDispatch | undefined) => {
    setQueueDispatch(value)
    if (!value) return
    setArrivals(prev => {
      let changed = false
      const next = prev.flatMap(a => {
        if (a.channel !== value.channel || a.session !== value.session) return [a]
        const updated = reconcileChatArrival(a, value)
        if (updated !== a) changed = true
        return updated ? [updated] : []
      })
      return changed ? next : prev
    })
  }, [])
  const [ready, setReady] = useState<
    SessionSnapshot & {
      ch: DeviceChannel
      id: string
    }
  >()
  const onReady = useCallback(
    (
      ch: DeviceChannel,
      id: string,
      snapshot: SessionSnapshot,
      updatedAt: string
    ) => {
      if (ch !== notices.ch) return
      const { turn, config, plan, runningTasks, taskSummary, taskStatus } = snapshot
      notices.turns.history(id, snapshot, updatedAt)
      setSidebarRevision(n => n + 1)
      setReady((prior) => ({
        ch,
        id,
        canvasId: snapshot.canvasId ?? (prior?.ch === ch && prior.id === id ? prior.canvasId : undefined),
        goal: snapshot.goal,
        goalModeAvailable: snapshot.goalModeAvailable,
        turn:
          prior?.ch === ch &&
          prior.id === id &&
          (prior.turn.modelState?.revision ?? -1) >
            (turn.modelState?.revision ?? -1)
            ? { ...turn, modelState: prior.turn.modelState }
            : turn,
        plan,
        tasks: snapshot.tasks,
        runningTasks,
        taskSummary,
        taskStatus,
        config:
          prior?.ch === ch &&
          prior.id === id &&
          (prior.config.revision ?? -1) > (config.revision ?? -1)
            ? prior.config
            : config,
      }))
    },
    [notices]
  )
  const [attempt, retry] = useState(0),
    [authorizing, setAuthorizing] = useState(false)
  const [goalReceipt, setGoalReceipt] = useState<GoalReceipt>()
  const onPatch = useCallback((ch: DeviceChannel, id: string, patch: ComposerTasks | Pick<SessionSnapshot, "goal" | "turn">) => {
    if (ch !== notices.ch) return
    if ("goal" in patch) {
      notices.turns.goal(id, patch.goal)
      setSidebarRevision(n => n + 1)
    }
    setReady(prior => {
      if (prior?.ch !== ch || prior.id !== id) return prior
      if ("turn" in patch) return { ...prior, goal: patch.goal, turn: { ...patch.turn, modelState: prior.turn.modelState } }
      return { ...prior, ...patch }
    })
  }, [notices])
  const [index, setIndex] = useState<SidebarIndex | undefined>(() =>
    cachedSidebar(user, machine)
  )
  const untitled = scheduleText("sidebar.newSession")
  const sidebar = useMemo(() => {
    const marks = new Map<string, SidebarStatus>()
    const requests: RequestRow[] = []
    const running: RunningRow[] = []
    const sessions = (index?.sessions ?? []).map(item => {
      const s = item.untitled ? { ...item, title: untitled } : item
      if (!channel || listedChannel !== channel) return s
      const activity = notices.turns.get(s)
      const alert = inbox?.alert(s.id)
      const scheduled = !!(s.scheduledSession || activity.requestPlan)
      if (alert) requests.push({ alert, name: s.title, scheduled, turn: activity.running, plan: activity.requestPlan })
      if (activity.running && !activity.styleChoice) running.push({ running: activity.running, name: s.title, scheduled, updatedAt: activity.updatedAt })
      const request = alert?.kind ?? (activity.styleChoice ? "question" : undefined)
      const mark = sidebarStatus(activity, request, activity.result)
      if (mark) marks.set(s.id, mark)
      return { ...s, status: activity.status, processesRunning: activity.processesRunning, agentsRunning: activity.agentsRunning }
    })
    return { sessions, marks, requests, running, version: notices.turns.version }
  }, [index, channel, listedChannel, notices, inbox, interactionChange, sidebarRevision, untitled])
  const onRead = useCallback((ch: DeviceChannel, id: string, updatedAt: string) => {
    if (ch !== current.current || ch !== notices.ch || !notices.turns.canMarkRead(id, updatedAt)) return
    if (notices.turns.read(id, updatedAt)) setSidebarRevision(n => n + 1)
    if (ch.canWrite) void ch.request("_monkeyai/session/flags", { sessionId: id, read: true }).catch(() => {})
  }, [notices])
  const [revision, refresh] = useState(0)
  const [forkPoint, setForkPoint] = useState<{ source: string; answer?: string }>()
  useLayoutEffect(() => setForkPoint(undefined), [channel, route])
  const [listResult, setListResult] = useState<{ channel: DeviceChannel; revision: number; error: string }>()
  const listError = listResult?.channel === channel ? listResult?.error ?? "" : ""
  // 侧栏可保留上一次列表；任务的新项目选择和文件引用要等本次刷新确认。
  const workspaceLoading = !!channel && (listResult?.channel !== channel || listResult.revision !== revision)
  const project = !session && typeof state?.projectId === "string" ? state.projectId : ""
  const key = draftKey(user, machine, session, project)
  const [drafts] = useState(composerDrafts)
  const [, redraw] = useState(0)
  const toast = useAppToast()
  const openReplyChat = useRef<((id: string) => void) | undefined>(undefined)
  const progress = useMemo(() => channel?.schedules?.results && replyProgress(channel), [channel])
  const activeProgress = useRef<ReplyProgress>(undefined)
  useLayoutEffect(() => {
    activeProgress.current = progress
    const stop = progress?.connect()
    return () => { activeProgress.current = undefined; stop?.() }
  }, [progress])
  const [replies] = useState(() => resultReplies(drafts, user, machine, () => redraw(n => n + 1), (ch, row, id, ref, operation, seq) => {
    if (current.current !== ch || ch.interactions.deleted(id)) return
    activeProgress.current?.track(id, operation, row, seq, ref)
    toast.showToast({ status: "success", title: i18n.t(ref ? "replyQueued" : "messageQueued", { ns: "schedule" }),
      description: row && ("notice" in row ? row.notice.name : row.name),
      ...(!ref && { action: { label: i18n.t("view", { ns: "schedule" }), onClick: () => {
        if (current.current === ch) openReplyChat.current?.(id)
      } } }),
    })
    refresh(n => n + 1)
  }, ch => current.current === ch ? activeProgress.current?.snapshot() ?? [] : []))
  const storedDraft = drafts.read(key)
  const retryDraft = storedDraft.retry
  const protectedDraft = retryDraft && submissionIssue(channel, user, machine, { pendingServer: retryDraft.server }, false)
  const retryScope = useRecoveryScope(protectedDraft === "loading" ? channel?.schedules : undefined, () => redraw(n => n + 1))
  const {
    text: draft,
    expertId: draftExpert = "",
    designShortcut,
    designPreferences,
    goalArmed = false,
    skill,
    skillChoices,
    ruleChoices,
    connectorChoices,
    knowledgeIds,
    quotes = [],
    files = [],
    pending,
    destination = project,
    folder = "",
  } = protectedDraft ? { ...storedDraft, text: "", files: undefined, quotes: undefined, skill: undefined, pending: "" } : storedDraft
  const editor = useRef<HTMLTextAreaElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  function update(change: Parameters<typeof drafts.update>[1]) {
    const retry = drafts.read(key).retry
    if (protectedDraft || (retry && submissionIssue(current.current, user, machine, { pendingServer: retry.server }, false))) return
    drafts.update(key, change)
    redraw((n) => n + 1)
  }
  const { body, drawer, menu, setMenu } = useSidebarLayout()
  const [submission, setSubmission] = useState<{
    key: string; session: string; phase: SubmissionPhase | "compacting"; detail?: string
    goal?: string
  }>()
  const [goalBusy, setGoalBusy] = useState(false)
  const sending = !!submission || goalBusy || !!replies.sending
  const localAction = submission?.key === key ? submission : undefined
  const lock = useRef(false)
  const menuRequest = useRef<DeviceChannel | null>(null)
  const [menuBusy, setMenuBusy] = useState(false)
  const [menuError, setMenuError] = useState("")
  const [menuNotice, setMenuNotice] = useState("")
  const [projectDialog, setProjectDialog] = useState<{
    source: ProjectDialogSource
    channel: DeviceChannel
    key: string
  } | null>(null)
  const [receipt, setReceipt] = useState<{
    id: string; opener: HTMLButtonElement | null; origin?: DeviceSchedules; session: string; route: string
  } | undefined>(() => {
    const id = restoredScheduleReceipt(state, user, machine, session)
    return id ? { id, opener: null, session, route } : undefined
  })
  // 与任务页一样，临时断线不卸载编辑器。只有离开本次聊天导航才撤下回执。
  const chatDetail = receipt && receipt.session === session && receipt.route === route ? receipt : undefined
  const activePage = useRef({ session, project, route })
  const liveDirectory = useRef<SidebarIndex>(undefined)
  useLayoutEffect(() => {
    liveDirectory.current = channel && listedChannel === channel ? index : undefined
  }, [channel, listedChannel, index])
  useLayoutEffect(() => {
    activePage.current = { session, project, route }
    setReceipt(previous => {
      if (!previous || previous.session !== session || previous.route !== route) return
      return !previous.origin && channel?.schedules ? { ...previous, origin: channel.schedules } : previous
    })
    setProjectDialog(dialog => dialog && typeof dialog.source === "object" &&
      (dialog.source.route !== route || dialog.channel !== channel) ? null : dialog)
  }, [session, project, route, channel])
  const readFolder = useCallback(
    async (path: string, offset?: number, revision?: string, signal?: AbortSignal) => {
      if (!channel || current.current !== channel)
        throw new Error("设备未连接。")
      const page = await readSidebarFolder(
        channel,
        user,
        machine,
        path,
        offset,
        revision,
        signal
      )
      if (current.current !== channel)
        throw new Error("设备连接已更换，请重新打开目录。")
      return page
    },
    [channel, user, machine]
  )
  async function act(op: SidebarAction) {
    const ch = current.current
    if (!ch?.canWrite || ch !== channel)
      throw new Error("当前连接不能修改设备数据。")
    if (menuRequest.current === ch || lock.current)
      throw new Error("另一个操作尚未完成。")
    const from = activePage.current
    if (op.kind === "flag" && (!liveDirectory.current || listedChannel !== ch))
      throw new Error(scheduleText("chatReadFailed"))
    if (op.kind === "delete") {
      const live = listedChannel === ch && notices.ch === ch && !ch.connectionSignal?.aborted &&
        !workspaceLoading && !listError && from.route === route
      const issue = sidebarDeleteIssue(op.ids, live ? liveDirectory.current?.sessions : undefined,
        row => ch.interactions.deleted(row.id) ? "" : notices.turns.get(row).status)
      if (issue) throw new Error(scheduleText(issue))
    }
    menuRequest.current = ch
    setMenuBusy(true)
    setMenuError("")
    setMenuNotice("")
    try {
      const result = await applySidebarAction(ch, op)
      if (current.current !== ch)
        throw new Error("设备连接已更换，请刷新核对结果。")
      const active = activePage.current
      if (op.kind === "delete") {
        result.succeeded.forEach(transcripts.forget)
        const removed = new Set(result.succeeded)
        if (removed.size) setIndex(prev => prev && { ...prev, sessions: prev.sessions.filter(s => !removed.has(s.id)) })
        ch.schedules?.results?.forgetSessions(result.succeeded)
        ch.followUpInputs?.forgetSessions(result.succeeded)
        ch.interactions.forgetSessions(result.succeeded)
        if (current.current === ch) activeProgress.current?.forgetSessions(result.succeeded)
      }
      if (
        (op.kind === "delete" && active === from && result.succeeded.includes(active.session)) ||
        (op.kind === "removeProject" &&
          !active.session &&
          active.project === op.id)
      )
        select("")
      if (op.kind === "flag" || op.kind === "delete") {
        // 比较页面实例而非仅比较会话编号：等待时离开再返回也不能被迟到的回执带走。
        if (from === active && from.route === route) {
          const destination = archivedScheduleProject(op, result, selectedSession, liveDirectory.current, runSession)
          if (destination !== undefined) startProjectDraft(destination)
        }
        const verb = op.kind === "delete" ? "delete" : op.field === "pinned" ? (op.value ? "pin" : "unpin")
          : op.value ? "archive" : "unarchive"
        const summary = scheduleText("sidebar." + verb) + " · " + result.succeeded.length + "/" + op.ids.length
        if (result.failures.length) {
          const failure = result.failures[0]
          setMenuError(summary + " · " + (failure.unconfirmed ? scheduleText("failedWrite") : failure.reason))
        } else if (op.ids.length > 1) setMenuNotice(summary)
      }
      return result
    } finally {
      if (current.current === ch) refresh((n) => n + 1)
      if (menuRequest.current === ch) {
        menuRequest.current = null
        setMenuBusy(false)
      }
    }
  }
  const [feedback, setFeedback] = useState<{ key: string; text: string; knowledge?: boolean }>()
  const notice = feedback?.key === key ? feedback.text : ""
  function setNotice(text: string, forKey = key, knowledge = false) {
    setFeedback({ key: forKey, text, knowledge })
  }
  const selectedProject = index?.projects.find((p) => p.id === destination)
  const [newOptions, setNewOptions] = useState<{
    key: string
    value: ComposerChoice
  }>()
  const newChoice = {
    mode: newOptions?.key === key ? newOptions.value.mode : "auto",
    expertId: draftExpert,
    designCategory: designShortcut?.category,
    designTemplate: designShortcut?.template,
    designPreferences,
  }
  const [configuring, setConfiguring] = useState(false)
  const configRequest = useRef<symbol | null>(null)
  // 等路由或通道实际切换再清理，避免旧卡片还在显示时先撤掉会话设置。
  useLayoutEffect(
    () => () => {
      setReady(undefined)
      if (configRequest.current !== null) {
        configRequest.current = null
        setConfiguring(false)
      }
    },
    [session, channel]
  )
  const liveReady =
    channel && ready?.ch === channel && ready.id === session ? ready : undefined
  const config = liveReady?.config
  const goalAvailable = !!channel?.canWrite && (session
    ? !!liveReady?.goalModeAvailable && config?.mode !== "plan"
    : !!channel.goalMode && newChoice.mode !== "plan")
  const goalRunning = liveReady?.turn.status === "running" || liveReady?.taskStatus === "running" ||
    !!(queueDispatch?.channel === channel && queueDispatch?.session === session && queueDispatch.submitting)
  function armGoal(text: string) {
    if (lock.current || pending !== undefined) return
    const issue = goalInputIssue(goalAvailable, !!liveReady?.goal?.is_current, goalRunning, files.length, quotes.length)
    if (issue) { setNotice(t(issue)); return }
    setNotice("")
    update({ text, goalArmed: true })
    requestAnimationFrame(() => {
      const field = editor.current
      if (field && field.value === text) {
        field.focus({ preventScroll: true })
        field.setSelectionRange(text.length, text.length)
      }
    })
  }
  async function controlGoal(action: Exclude<GoalAction, "create">, objective?: string) {
    if (!channel?.canWrite || current.current !== channel || !liveReady || !session || lock.current || configRequest.current || config?.pendingExpertSwitch) return false
    lock.current = true
    setGoalBusy(true)
    setNotice("")
    try {
      await changeGoal(channel, session, liveReady.goal, action, objective, setGoalReceipt)
      return true
    } catch (error) {
      setNotice(friendlyError(reason(error)))
      return false
    } finally {
      lock.current = false
      setGoalBusy(false)
    }
  }
  const quoteLimit = liveReady?.ch.quoteLimit ?? 0
  function addQuote(quote: MessageQuote) {
    if (goalArmed) { setNotice(t("noCommand")); return }
    if (
      !liveReady ||
      !channel?.canWrite ||
      current.current !== channel ||
      !quoteLimit ||
      lock.current ||
      pending !== undefined ||
      session !== quote.sessionId
    )
      return
    try {
      update({
        quotes: appendQuote(
          drafts.read(key).quotes ?? [],
          quote,
          session,
          quoteLimit
        ),
      })
      setNotice("")
      editor.current?.focus({ preventScroll: true })
    } catch (e) {
      setNotice(reason(e))
    }
  }
  function viewSource(quote: MessageQuote) {
    if (quote.sessionId !== session) return
    const row = transcript.current?.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(quote.messageId)}"]`
    )
    if (!row) {
      setNotice("原文不在当前已加载的消息中，请先加载更早的消息。")
      return
    }
    row.scrollIntoView({ block: "center" })
    row.focus({ preventScroll: true })
  }
  const selectedSession = index?.sessions.find((s) => s.id === session)
  const followUp = selectedRunFromQuery(query, session, channel?.schedules?.options.runFollowUp)
  const runNeedsGrant = !!channel?.scheduleGrantMissing && selectedRunFromQuery(query, session, true) !== undefined
  const retrySupported = !!channel?.schedules?.options.runFollowUp &&
    (retryDraft?.creatorTimeZone !== undefined) === !!channel.schedules.options.fixedTimeZone
  const retryMoved = retryDraft && (!retrySupported || !retryMatches(retryDraft, session, followUp))
  const schedule = channel?.schedules && followUp !== null ? chatSchedule(query, session, listedChannel === channel ? selectedSession : undefined) : undefined
  const runHistory = useChatRuns(channel?.schedules, schedule?.plan ?? "", schedule?.selected, followUp ? session : undefined)
  const replyTarget = followUpTarget(session, followUp, runHistory)
  const activeRun = useRef(replyTarget?.run)
  useLayoutEffect(() => {
    activeRun.current = replyTarget?.run
    return () => { activeRun.current = undefined }
  }, [replyTarget?.run])
  const jump = schedule && scheduleJump(route, query, session, schedule.plan, runHistory.data?.runs, replyTarget?.run)
  const runSession = !runHistory.failed ? (jump?.run ?? replyTarget?.run)?.session : undefined
  const unsentReply = session && (followUp && replyTarget?.run ? replies.unsent(session, followUp)
    : !query.has("schedule") && !query.has("run") && replies.unsent(session))
  const revisionSeen =
    config?.revision ??
    (selectedSession?.revision === 0
      ? 0
      : undefined)
  const connectorApi = useMemo(() => connectorClient(() => restoreDeviceGrant(user)?.token), [user])
  async function changeOption(
    change: { mode: string } | { expertId: string } | { ruleId: string; enabled: boolean } |
      { connector: ConnectorChange; requiredTool?: string; current?: () => boolean } | "recover",
    propagate = false
  ) {
    if (
      lock.current ||
      configRequest.current ||
      !channel?.canWrite ||
      current.current !== channel
    ) {
      if (propagate) throw new Error("当前无法更改会话设置。")
      return
    }
    if (!session && change === "recover") return
    if (!session && change !== "recover" && !("connector" in change)) {
      if ("ruleId" in change) {
        const view = deviceSkillLibrary(channel).rules("", draftExpert)
        if (view.loading || view.error || !view.items.some(item => item.id === change.ruleId && !item.required)) return
        update({ ruleChoices: { ...drafts.read(key).ruleChoices, [change.ruleId]: change.enabled } })
        setNotice("")
      } else if ("expertId" in change) update({expertId: change.expertId || undefined})
      else setNewOptions({ key, value: { ...newChoice, ...change } })
      return
    }
    if (session && (!liveReady || (change !== "recover" && revisionSeen === undefined) || !!config?.pendingExpertSwitch !== (change === "recover"))) {
      if (propagate) throw new Error("尚未同步会话设置。")
      return
    }
    return applySessionConfig(channel, async isCurrent => {
      // 只让设备核对已记录的切换意图；不能重发上一次 expert/set。
      if (change === "recover") await channel.request("session/load", { sessionId: session, cwd: "", mcpServers: [] })
      else if ("connector" in change) {
        const valid = () => isCurrent() && (change.current?.() ?? true) &&
          (!!session || (drafts.read(key).expertId ?? "") === draftExpert)
        const next = await deviceSkillLibrary(channel).changeConnector(
          session, session ? config?.expertId ?? "" : draftExpert, connectorChoices ?? [], revisionSeen ?? 0,
          change.connector, connectorApi, valid, change.requiredTool
        )
        if (!valid()) throw new Error("会话已切换。")
        if (!session && next) update({ connectorChoices: next })
      } else if (revisionSeen !== undefined) {
        if ("ruleId" in change) await deviceSkillLibrary(channel).changeRule(session, change.ruleId, change.enabled, revisionSeen)
        else await configureComposer(channel, session, revisionSeen, change)
      }
    }, propagate, change === "recover" || "expertId" in change)
  }
  async function changeKnowledge(base: KnowledgeScope, edit: KnowledgeEdit) {
    if (!channel?.skillConfig || !channel.canWrite || current.current !== channel || activePage.current.route !== route ||
      lock.current || configRequest.current || goalRunning || config?.pendingExpertSwitch || pending !== undefined || awaitingChoice(channel, session))
      throw new Error("当前不能更改知识库，请稍后再试。")
    const library = deviceSkillLibrary(channel)
    if (!session) {
      const { knowledgeIds: choices, expertId = "" } = drafts.read(key)
      const view = library.knowledge("", expertId, choices)
      if (expertId !== draftExpert || view.loading || !sameKnowledge(view.scope, base) || (!Array.isArray(edit) && !choices))
        throw new Error("草稿或专家已变化，请重新核对知识库。")
      if (edit === "inherit" && !library.knowledge("", expertId).scope)
        throw new Error("未能确认设备默认知识库，请刷新后重试。")
      update({ knowledgeIds: edit === "inherit" ? edit : selectKnowledge(base, edit).ids })
      setFeedback(previous => previous?.key === key && previous.knowledge ? undefined : previous)
      return
    }
    if (!Array.isArray(edit) || !liveReady || revisionSeen === undefined || base.revision === undefined || base.revision < revisionSeen)
      throw new Error("尚未同步会话的知识库选择，请刷新后重试。")
    await applySessionConfig(channel, async () => {
      const revision = await library.changeKnowledge(session, base, edit)
      // 只对可确认的单步升版沿用原模式和模型；其他并发变化由下方历史快照确认。
      if (revision === revisionSeen + 1) setReady(prior => {
        if (prior?.ch !== channel || prior.id !== session || (prior.config.revision ?? 0) !== revisionSeen) return prior
        const model = prior.turn.modelState
        return { ...prior, config: { ...prior.config, revision }, turn: model?.revision === revisionSeen
          ? { ...prior.turn, modelState: { ...model, revision } } : prior.turn }
      })
    }, true)
  }
  async function applySessionConfig(
    channel: DeviceChannel,
    apply: (isCurrent: () => boolean) => Promise<void>,
    propagate: boolean,
    refreshExpert = false
  ) {
    const request = Symbol()
    configRequest.current = request
    const isCurrent = () =>
      configRequest.current === request && current.current === channel && activePage.current.session === session && activePage.current.project === project
    setConfiguring(true)
    setNotice("")
    try {
      await apply(isCurrent)
    } catch (e) {
      if (propagate) throw e
      if (isCurrent()) setNotice(reason(e))
    } finally {
      try {
        if (session && isCurrent()) {
          const page = await readHistory(channel, session)
          if (isCurrent() && refreshExpert) refresh(n => n + 1)
          if (isCurrent())
            setReady((prior) =>
              prior?.ch === channel &&
              prior.id === session &&
              (prior.config.revision ?? -1) <= (page.config.revision ?? -1)
                ? {
                    ...prior,
                    config: page.config,
                    turn: { ...prior.turn, modelState: page.turn.modelState },
                  }
                : prior
            )
        }
      } catch {
        if (isCurrent()) {
          setReady(undefined)
          setNotice("未确认会话设置，请刷新后核对。")
        }
      }
      if (configRequest.current === request) {
        configRequest.current = null
        setConfiguring(false)
      }
    }
  }
  function select(id: string, p = "", run?: ScheduleRunRef) {
    setMenu(false)
    const leaveRun = query.has("schedule") || query.has("run")
    if (id && id === session) {
      // 从运行深链点回同一会话只退出这次运行，不重置会话草稿或目标回执。
      if (!leaveRun && !run) return
    } else {
      if (!id) drafts.openProject(draftKey(user, machine, "", p))
      // 新建页的执行权限只针对本次任务，不带到下一个项目或下一次新建。
      setNewOptions(undefined)
      setGoalReceipt(undefined)
      setNotice("")
    }
    navigate(
      {
        pathname,
        search: run ? scheduleSessionSearch({ session: id, plan: run.plan, id: run.run })
          : id ? "?" + new URLSearchParams({ session: id }) : "",
      },
      {
        state: { name, platform: state?.platform, projectId: p },
        replace: !run && !leaveRun && !schedulesOpen,
      }
    )
  }
  useLayoutEffect(() => {
    openReplyChat.current = id => { if (canOpenActivity(id)) select(id) }
    return () => { openReplyChat.current = undefined }
  })
  const notifications = useRef<ReturnType<typeof scheduleNotifications> | undefined>(undefined)
  const results = channel?.schedules?.results
  const resultItems = useSyncExternalStore(results?.subscribe ?? noSidebarEvents, results?.snapshot ?? noResults)
  const activities = useSyncExternalStore(progress?.subscribe ?? noSidebarEvents, progress?.snapshot ?? noResults)
  const noticePage = useEffectEvent(() => ({
    text: (key: string) => scheduleText(key, { action: scheduleText("run") }),
    canOpen: canOpenActivity,
    hasSession: (id: string) => !!channel && !channel.interactions.deleted(id) &&
      (session === id || (listedChannel === channel && !!index?.sessions.some(s => s.id === id))),
    openRequest,
    finished: (notice: ScheduleNotice) => {
      if (notices.turns.scheduleEnded(notice)) setSidebarRevision(n => n + 1)
    },
    open: (id: string, run?: ScheduleRunRef) => {
      if (channel && current.current === channel) {
        if (filesOpen && id === session) returnToChat()
        select(id, "", run)
      }
    },
  }))
  useLayoutEffect(() => {
    if (!channel?.schedules || channel.connectionSignal?.aborted) return
    const scope = scheduleNotifications(channel.schedules, toast, () => noticePage(), channel.connectionSignal)
    const offReady = channel.schedules.onSessionReady(run => {
      notices.turns.scheduleReady(run)
      setSidebarRevision(n => n + 1)
    })
    notifications.current = scope
    return () => { notifications.current = undefined; offReady(); scope.stop() }
  }, [channel, toast, notices])
  useLayoutEffect(() => () => notifications.current?.invalidate(), [route])
  useEffect(() => {
    const stop = maintainDeviceConnection(user, machine, (s, ch) => {
      if (s.needsAuthorization) {
        setIndex(undefined)
        try { sessionStorage.removeItem(sidebarCacheKey) } catch { /* 存储不可用。 */ }
      }
      if (current.current !== ch) setArrivals([])
      if (ch?.skillConfig && ch.canWrite) deviceSkillLibrary(ch).resumeKnowledgeReviews(interruptedKnowledge)
      current.current = ch
      setChannel(ch)
      setStatus(s)
    })
    return () => {
      current.current = undefined
      stop()
    }
  }, [user, machine, attempt, interruptedKnowledge])
  useEffect(() => {
    if (!channel) return
    const listing = refreshedRead(
      async signal => {
        const started = notices.turns.version
        const reportsAt = channel.interactions.revision
        return { started, reportsAt, value: await directory(channel, signal) }
      },
      ({ value: snapshot, started, reportsAt }) => {
        // 目录读取开始后可能已收到其他端删除聊天的广播，旧页不再恢复侧栏入口和缓存。
        const value = { ...snapshot, sessions: snapshot.sessions.filter(row => !channel.interactions.deleted(row.id)) }
        channel.interactions.applyList(value.sessions, reportsAt)
        notices.turns.list(value.sessions, started)
        setListedChannel(channel)
        setIndex(value)
        try {
          const grant = restoreDeviceGrant(user)
          if (grant?.canReadSessions)
            sessionStorage.setItem(
              sidebarCacheKey,
              JSON.stringify({
                user,
                machine,
                expiresAt: grant.expiresAt,
                index: value,
              })
            )
        } catch {
          /* 写入失败不影响当前列表。 */
        }
        setListResult({ channel, revision, error: "" })
      },
      (e) => setListResult({ channel, revision, error: reason(e) || "无法读取项目或会话列表。" }),
      1500,
      document
    )
    const off = channel.listen((method, id, params) => {
      if (method === "_monkeyai/session/deleted" && current.current === channel) {
        transcripts.forget(id)
        setIndex(previous => previous && { ...previous, sessions: previous.sessions.filter(row => row.id !== id) })
        listing.schedule()
        return
      }
      if (method === "_monkeyai/session/state") {
        if (notices.turns.observe(id, params)) setSidebarRevision(n => n + 1)
        // 队列内容不影响侧栏目录，也不需要重新列出设备上的全部项目。
        if (queueOnlyNotice(params)) return
      }
      if (method === "_monkeyai/session/state" || method === "_monkeyai/session/request_cancelled") {
        listing.schedule()
      }
    })
    const offSchedules = channel.schedules?.onChange(sessionListChanged => {
      if (sessionListChanged) listing.schedule()
    })
    void listing.run()
    return () => {
      listing.stop()
      offSchedules?.()
      off()
    }
  }, [channel, revision, notices, user, machine, transcripts])
  const authorization = useRef<AbortController>(undefined)
  useLayoutEffect(() => {
    setAuthorizing(false)
    function cancel() {
      authorization.current?.abort()
      authorization.current = undefined
    }
    // 从授权页后退时浏览器可能直接恢复整页内存，不能沿用跳转前的忙碌态或再次发起授权。
    function resume(event: PageTransitionEvent) {
      if (!event.persisted) return
      cancel()
      setAuthorizing(false)
    }
    window.addEventListener("pageshow", resume)
    return () => {
      window.removeEventListener("pageshow", resume)
      cancel()
    }
  }, [route, channel, chatDetail?.id])
  async function authorize() {
    if (authorization.current || current.current !== channel || activePage.current.route !== route || lock.current) return
    const controller = new AbortController()
    authorization.current = controller
    setAuthorizing(true)
    try {
      const target = deviceAuthorizationTarget({ machineId: machine, name, sessionId: session || undefined,
        projectId: !session && project ? project : undefined, scheduleReceipt: chatDetail?.id }, query, state?.from)
      const url = await beginDeviceAuthorization(user, target, false, controller.signal)
      if (!controller.signal.aborted) location.assign(url)
    } catch (e) {
      if (controller.signal.aborted) return
      authorization.current = undefined
      if (schedulesOpen || runNeedsGrant || chatDetail) toast.showToast({ status: "error", title: scheduleText("scheduleAuthFailed") })
      else setNotice(reason(e))
      setAuthorizing(false)
    }
  }
  const designMode = useSyncExternalStore(channel?.design?.subscribe ?? noSidebarEvents, () => channel?.design?.mode() ?? false)
  const designSelected = (session ? config?.expertId : draftExpert) === designId
  const sessionDesign = useSessionDesign(designSelected && designMode && !config?.pendingExpertSwitch ? liveReady?.ch : undefined, session, goalRunning)
  const canvasId = liveReady && channel?.design?.supports("canvas_get")
    ? liveReady.canvasId ?? sessionDesign.canvasId ?? selectedSession?.canvasId : undefined
  const canvasKey = canvasId && JSON.stringify([key, canvasId])
  const [canvasSelection, setCanvasSelection] = useState<{ key: string; picks: CanvasPick[] }>()
  const picks = protectedDraft ? [] : retryDraft ? storedDraft.retryCanvas?.picks ?? [] :
    canvasSelection && canvasSelection.key === canvasKey ? canvasSelection.picks : []
  const updateCanvasReferences = useCallback((items: CanvasItem[]) => {
    setCanvasSelection(previous => {
      if (!previous || previous.key !== canvasKey) return previous
      const next = refreshCanvasPicks(previous.picks, items)
      return next === previous.picks ? previous : { ...previous, picks: next }
    })
  }, [canvasKey])
  const selectable = !!canvasKey && !!channel?.design?.supports("canvas_select")
  function selectCanvas(next: CanvasPick[]) {
    if (!channel || !canvasKey || current.current !== channel || lock.current || pending !== undefined) return
    if (retryDraft) update({ retry: undefined, uploads: undefined })
    setCanvasSelection({ key: canvasKey, picks: next })
    // 界面先响应，实际发送前再等待设备确认最终选区。
    if (selectable) void syncCanvasSelection(channel, session, next).catch(() => {})
  }
  const usable =
    !!channel?.canWrite &&
    !sessionDesign.busy &&
    (!designSelected || supportsCategory(designMode, designShortcut?.category)) &&
    (!session || !channel.interactions.deleted(session)) &&
    !config?.pendingExpertSwitch &&
    (session || !destination || !!selectedProject) &&
    (!session || (ready?.ch === channel && ready.id === session))
  const attachmentIssue = !channel?.canWrite
    ? "需要会话控制授权。"
    : !channel.fileGrant
      ? "请通过「添加附件」授权上传文件。"
      : !channel.uploads
        ? "当前设备不支持附件上传。"
        : ""
  function addFiles(incoming: File[]) {
    if (lock.current || pending !== undefined) return
    if (goalArmed) { setNotice(t("noAttachments")); return }
    if (attachmentIssue || !channel?.uploads) {
      setNotice(attachmentIssue)
      return
    }
    try {
      const next = [...(drafts.read(key).files || [])]
      for (const file of incoming) {
        validateFile(file, channel.uploads)
        const missing = next.findIndex(
          (f) => !f.file && f.name === file.name && f.size === file.size
        )
        if (missing >= 0) next[missing] = { ...next[missing], file }
        else
          next.push({
            id: crypto.randomUUID(),
            name: file.name,
            size: file.size,
            file,
          })
      }
      update({ files: next })
      setNotice("")
    } catch (e) {
      setNotice(reason(e))
    }
  }
  const validInput =
    (draft.trim() || (files.length && !quotes.length)) &&
    (!files.length || (!attachmentIssue && files.every((f) => f.file)))
  // 允许停止、清除目标和压缩等已有控制；新目标和普通提问都要等选库确认。
  const goalAction = retryDraft ? undefined : goalCommand(draft, goalArmed)?.action
  const promptTarget = !goalAction && (retryDraft || files.length || draft.trim() !== "/compact") ? replyTarget : undefined
  const holdPrompt = !!knowledgeIssue && (goalAction ? goalAction === "create" : !!files.length || draft.trim() !== "/compact")
  function awaitingChoice(ch: DeviceChannel, id: string) {
    return id && (ch.interactions.current(id) || ch.interactions.reported(id) ||
      (styleWait.current?.channel === ch && styleWait.current.session === id))
  }
  async function compact(fromDraft = false) {
    if (!channel || current.current !== channel || !liveReady || !usable || !session ||
        pending !== undefined || awaitingChoice(channel, session) || lock.current || configRequest.current) return
    if (liveReady.turn.status === "running" || (queueDispatch?.channel === channel && queueDispatch.session === session && queueDispatch.submitting)) {
      setNotice("任务执行中不能压缩上下文，请先停止。")
      return
    }
    lock.current = true
    setSubmission({ key, session, phase: "compacting" })
    setNotice("")
    try {
      const reply = await channel.request("_monkeyai/session/compact", { sessionId: session })
      if (current.current !== channel || !reply || typeof reply !== "object" || !("skipped" in reply) || typeof reply.skipped !== "boolean")
        throw new Error("未确认压缩结果，请核对会话记录。")
      if (fromDraft && drafts.read(key).text === draft) update({ text: "" })
      if (reply.skipped) setNotice("上下文未达到压缩阈值，无需压缩。")
      if ("context" in reply && reply.context && typeof reply.context === "object" && "used" in reply.context && "window" in reply.context) {
        const { used, window: size } = reply.context
        if (typeof used === "number" && typeof size === "number" && Number.isFinite(used) && Number.isFinite(size))
          setReady(prev => prev?.ch === channel && prev.id === session && prev.turn.modelState
            ? { ...prev, turn: { ...prev.turn, modelState: { ...prev.turn.modelState, context: { used, size } } } } : prev)
      }
    } catch (e) {
      setNotice(reason(e))
    } finally {
      lock.current = false
      setSubmission(undefined)
    }
  }
  function startArrival(ch: DeviceChannel, id: string, preview: ChatArrival["preview"], at = Date.now()) {
    const queue = queueDispatch?.channel === ch && queueDispatch.session === id ? queueDispatch : undefined
    const optimistic = !session || (liveReady?.turn.status !== "running" && !queue?.submitting && !queue?.hasMessages && !queue?.needsReview)
    const arrival = { channel: ch, session: id, id: preview.id, at, optimistic, preview }
    setArrivals(prev => [...prev, arrival])
  }
  async function submitArrival(ch: DeviceChannel, id: string, operationId: string, input: {
    text: string; quotes: MessageQuote[]; attachments: (UploadedFile | ReferencedFile)[]; fileSelections?: Record<string, unknown>[]
    canvasNodes?: CanvasReference[]
    scheduleRun?: ScheduleRunRef
    creatorTimeZone?: string
  }) {
    const receiptSeq = await sendMessage(ch, id, input.text, input.quotes, input.attachments, operationId,
      input.fileSelections, input.scheduleRun, input.creatorTimeZone, input.canvasNodes)
    if (current.current !== ch) throw new Error("连接已变更。")
    setArrivals(prev => prev.map(a => a.id === operationId ? { ...a, receiptSeq } : a))
    refresh(n => n + 1)
  }
  async function resumeConnector(onStart: () => void) {
    const issue = checkKnowledge()
    if (issue) throw new Error(issue)
    if (!channel?.canWrite || !usable || current.current !== channel || !session || activePage.current.session !== session ||
      lock.current || configRequest.current || pending !== undefined || awaitingChoice(channel, session) ||
      queueDispatch?.hasMessages || queueDispatch?.submitting || queueDispatch?.needsReview)
      throw new Error("请先核对当前会话与待发送队列。")
    const text = "连接器已重新验证。请继续本会话原任务。先查询上次操作的结果；不要重发结果未知的写入、生成或扣费请求。"
    const operationId = crypto.randomUUID()
    lock.current = true
    setSubmission({ key, session, phase: "submitting" })
    try {
      onStart()
      startArrival(channel, session, readQueueRow({ id: operationId, text }, {}))
      await submitArrival(channel, session, operationId, { text, quotes: [], attachments: [] })
    } catch {
      settleArrivals(channel, session, [operationId])
      throw new Error("续办消息结果未确认，请核对会话，勿重复发送。")
    } finally { lock.current = false; setSubmission(undefined) }
  }
  async function resend(message: Message) {
    if (!channel || !usable || current.current !== channel || activePage.current.session !== session ||
        lock.current || configRequest.current || pending !== undefined || awaitingChoice(channel, session) || checkKnowledge()) return
    const input = deferredInput(channel, session, message)
    if (!input) { setNotice(steerText("unavailable")); return }
    const operationId = crypto.randomUUID()
    lock.current = true
    setSubmission({ key, session, phase: "submitting" })
    setNotice("")
    try {
      // 不经过输入框的命令解析与草稿结算，原消息和正在编辑的草稿都保持不变。
      startArrival(channel, session, readQueueRow({ id: operationId, ...input }, {}))
      await submitArrival(channel, session, operationId, input)
    } catch (e) {
      settleArrivals(channel, session, [operationId])
      setNotice(friendlyError(reason(e)) + " " + steerText("unconfirmed"), key)
    } finally {
      lock.current = false
      setSubmission(undefined)
    }
  }
  async function send(selection?: import("@/lib/device-models").Selection, enabling?: Promise<void>) {
    if (
      !channel ||
      current.current !== channel ||
      (session && channel.interactions.deleted(session)) ||
      awaitingChoice(channel, session) ||
      pending !== undefined ||
      retryMoved ||
      quotes.length > quoteLimit ||
      !usable ||
      lock.current ||
      configRequest.current ||
      !validInput ||
      (!session && selectedProject?.missing)
    )
      return
    const command = retryDraft ? undefined : goalCommand(draft, goalArmed)
    if (picks.length && (command || draft.trim() === "/compact")) {
      setNotice("画布引用不能与内置命令一起发送。")
      return
    }
    if (command?.action === "arm") { armGoal(""); return }
    if (command && command.action !== "create") {
      if (quotes.length || files.length || !session) {
        setNotice(t(quotes.length ? "noCommand" : files.length ? "noAttachments" : "unavailable"))
        return
      }
      if (await controlGoal(command.action) && drafts.read(key).text === draft) update({ text: "", goalArmed: undefined })
      return
    }
    const objective = command?.objective
    if (objective) {
      const issue = goalInputIssue(goalAvailable, !!liveReady?.goal?.is_current, goalRunning, files.length, quotes.length, objective)
      if (issue) { setNotice(t(issue)); return }
    }
    if (!retryDraft && !objective && session && draft.trim() === "/compact" && !files.length) {
      if (quotes.length) setNotice("引用消息不能与内置命令一起发送。")
      else await compact(true)
      return
    }
    if (checkKnowledge()) return
    if (!objective && runNeedsGrant) return
    // 关联只跟随这次用户发送。不能从目录、上一条消息或异步准备结束后的地址补出目标。
    const scheduleRun = objective ? undefined : followUp
    if (scheduleRun === null || (scheduleRun && !matchesFollowUp(activeRun.current, session, scheduleRun))) return
    lock.current = true
    const needsSkills = !retryDraft && (!!enabling || (!objective && (!!skill || !!leadingCommand(draft))) || !!Object.keys(skillChoices ?? {}).length)
    const needsRules = !session && !!ruleChoices && !!Object.keys(ruleChoices).length
    let needsConnectors = !session && (!!connectorChoices?.length || !!(channel.skillConfig &&
      deviceSkillLibrary(channel).connectors("", draftExpert).connections.some(c => c.selected && c.authIssue)))
    let preparingResources = needsSkills || needsRules || needsConnectors
    let checkingKnowledge = false
    setSubmission({ key, session, phase: session ? "submitting" : "creating", goal: objective })
    setNotice("")
    let id = session
    let target = key
    let queueAttempted = false
    let operationId: string | undefined
    let uploaded: UploadedFile[] = []
    let retryCanvas: Awaited<ReturnType<typeof prepareCanvasInput>> | undefined
    try {
      const preview = () => readQueueRow({ id: retryDraft?.id ?? crypto.randomUUID(), text: draft.trim(), quotes, scheduleRun,
        canvasNodes: canvasReferences(picks), attachments: files.map(({ name }) => ({ name })) }, {})
      const row = !session && !objective ? preview() : undefined
      const arrival = row && { id: row.id, at: Date.now(), optimistic: true, preview: row }
      if (!session) setStart({ from: route, session, arrival, goal: objective })
      const isCurrent = () => current.current === channel && activePage.current.route === route &&
        (!session || !channel.interactions.deleted(session)) &&
        activePage.current.session === session && activePage.current.project === project && drafts.read(key).text === draft &&
        drafts.read(key).retry?.id === retryDraft?.id &&
        (!scheduleRun || matchesFollowUp(activeRun.current, session, scheduleRun))
      if (enabling) { await enabling; if (!isCurrent()) throw new Error("草稿或会话已变化。") }
      if (!session && channel.skillConfig && (draftExpert || preparingResources || knowledgeIds !== undefined)) {
        const library = deviceSkillLibrary(channel)
        const refresh = library.refreshDirtyCatalog()
        if (refresh) {
          await refresh
          if (!isCurrent()) throw new Error("草稿或会话已变化。")
          needsConnectors ||= library.connectors("", draftExpert).connections.some(c => c.selected && c.authIssue)
        }
      }
      if (retryDraft) {
        if (!scheduleRun) return
        const result = await replies.prepareRetry(channel, session, scheduleRun, retryDraft, isCurrent)
        if (!result) return
        if (typeof result === "string") {
          setNotice(scheduleText(result), target)
          if (result === "receiptDone") refresh(n => n + 1)
          return
        }
        if (!isCurrent() || channel.schedules?.scope[2] !== retryDraft.server) return
        uploaded = result.uploads
        retryCanvas = result.canvas
      }
      const chosenSkills = session ? undefined : drafts.read(key).skillChoices
      const changes = needsSkills ? await bindComposerSkill(channel, session, (session ? config : newChoice)?.expertId ?? "", objective ? undefined : skill, objective ? "" : draft, chosenSkills, isCurrent, channel.skillConfig ? deviceSkillLibrary(channel) : undefined) : undefined
      if (needsRules && !channel.skillConfig) throw new Error("请在「＋ → 规则」中授权或清除草稿规则选择。")
      const ruleChanges = needsRules ? await deviceSkillLibrary(channel).draftRules(ruleChoices) : []
      if (needsConnectors && !channel.skillConfig) throw new Error("请在「＋ → 连接器」中授权或清除草稿选择。")
      const connectorChanges = needsConnectors
        ? await deviceSkillLibrary(channel).draftConnectors(draftExpert, connectorChoices ?? [], connectorApi) : []
      if (needsConnectors && ((drafts.read(key).expertId ?? "") !== draftExpert ||
        JSON.stringify(drafts.read(key).connectorChoices) !== JSON.stringify(connectorChoices)))
        throw new Error("连接器选择已变化，请重新核对。")
      if (preparingResources && (!isCurrent() || (needsRules && JSON.stringify(drafts.read(key).ruleChoices) !== JSON.stringify(ruleChoices)))) throw new Error("草稿或会话已变化。")
      preparingResources = false
      let initial: Pick<SessionSnapshot, "goal" | "goalModeAvailable"> | undefined = liveReady
      if (!id) {
        checkingKnowledge = true
        // 选库核对可能跨页；等待期间任一资源被改选，都不能按之前的草稿创建会话。
        const resourcesCurrent = draftExpert || needsRules || needsConnectors || changes?.length
          ? deviceSkillLibrary(channel).draftResourcesGuard() : undefined
        const currentDraft = () => {
          const latest = drafts.read(key)
          return isCurrent() && (!resourcesCurrent || resourcesCurrent()) &&
            (latest.expertId ?? "") === draftExpert &&
            latest.designShortcut?.category === newChoice.designCategory &&
            JSON.stringify(latest.designShortcut?.template?.ref) === JSON.stringify(newChoice.designTemplate?.ref) &&
            JSON.stringify(latest.designPreferences) === JSON.stringify(designPreferences) &&
            JSON.stringify(latest.skillChoices) === JSON.stringify(chosenSkills) &&
            JSON.stringify(latest.ruleChoices) === JSON.stringify(ruleChoices) &&
            JSON.stringify(latest.connectorChoices) === JSON.stringify(connectorChoices) &&
            (latest.knowledgeIds === undefined || knowledgeIds === undefined
              ? latest.knowledgeIds === knowledgeIds : sameKnowledgeIds(latest.knowledgeIds, knowledgeIds))
        }
        const knowledge = await bindDraftKnowledge(channel, user, draftExpert, knowledgeIds, currentDraft)
        if (!currentDraft()) throw new Error("草稿或会话已变化。")
        checkingKnowledge = false
        const resources = [...(changes ?? []), ...ruleChanges, ...connectorChanges, ...(knowledge ? [knowledge] : [])]
        const created = await createSession(channel, selectedProject, newChoice, selection, folder, resources, meta => { initial = meta })
        if (current.current !== channel) throw new Error("连接已变更。")
        id = created
        target = draftKey(user, machine, id, "")
        drafts.update(target, { text: draft, files, skill, goalArmed })
        drafts.update(key, {
          text: "",
          expertId: undefined,
          goalArmed: undefined,
          skillChoices: undefined,
          ruleChoices: undefined,
          connectorChoices: undefined,
          knowledgeIds: undefined,
          files: undefined,
          destination: undefined,
          folder: undefined,
        })
        if (activePage.current.route === route) {
          setStart({ from: route, session: id })
          select(id)
        }
        refresh((n) => n + 1)
      }
      if (current.current !== channel) throw new Error("连接已变更。")
      if (designSelected) requireDesign(channel, newChoice.designCategory)
      if (objective) {
        if (!initial?.goalModeAvailable) throw new Error("goal_mode_unavailable")
        if (awaitingChoice(channel, id)) throw new Error("请先处理会话中的授权或提问。")
        setSubmission({ key: target, session: id, phase: "submitting", goal: objective })
        await changeGoal(channel, id, initial.goal, "create", objective, setGoalReceipt)
        if (drafts.read(target).text === draft) drafts.update(target, { text: "", goalArmed: undefined })
        refresh(n => n + 1)
        return
      }
      const message = arrival?.preview ?? preview()
      operationId = message.id
      startArrival(channel, id, message, arrival?.at)
      if (!retryDraft) for (const [i, entry] of files.entries()) {
        if (!channel.upload || !entry.file || current.current !== channel || channel.interactions.deleted(id))
          throw new Error("附件来源或连接已变更。")
        const progress = (n: number) =>
          setSubmission({
            key: target,
            session: id,
            phase: i + 1 < files.length || n < entry.size ? "uploading" : "submitting",
            detail: `正在上传附件 ${i + 1}/${files.length} · ${entry.name} · ${entry.size ? Math.floor((n * 100) / entry.size) : 100}%`,
          })
        progress(0)
        uploaded.push(await channel.upload(id, entry.file, progress))
      }
      if (current.current !== channel) throw new Error("连接已变更。")
      if (channel.interactions.deleted(id)) throw new Error(scheduleText("session_unavailable"))
      if (awaitingChoice(channel, id)) throw new Error("请先处理会话中的授权或提问。")
      if (designSelected) requireDesign(channel, newChoice.designCategory)
      const canvasInput = !retryDraft && session && canvasId && (selectable || picks.length)
        ? await prepareCanvasInput(channel, session, canvasId, picks) : retryCanvas
      if (canvasInput && (!isCurrent() || awaitingChoice(channel, id))) throw new Error("会话或草稿已变化，消息未发送。")
      const attachments = [...uploaded, ...(canvasInput?.attachments ?? [])]
      if (canvasInput && attachments.length > 32) throw new Error("附件和画布图片合计不能超过 32 个。")
      if (session && !isCurrent()) throw new Error("草稿或会话已变化。")
      // 设备端将创建者时区也计入摘要，跨时区重试不能让连接层重新推断。
      const creatorTimeZone = retryDraft ? retryDraft.creatorTimeZone :
        scheduleRun && channel.schedules?.options.fixedTimeZone ? localScheduleZone() ?? "" : undefined
      drafts.begin(target, draft, quotes, files, operationId, scheduleRun, scheduleRun ? channel.schedules?.scope[2] : undefined,
        uploaded, creatorTimeZone, canvasInput && { ...canvasInput, picks })
      redraw((n) => n + 1)
      if (current.current !== channel) throw new Error("连接已变更。")
      queueAttempted = true
      setSubmission({ key: target, session: id, phase: "submitting" })
      await submitArrival(channel, id, operationId, { text: draft.trim(), quotes, attachments, scheduleRun, creatorTimeZone, canvasNodes: canvasInput?.canvasNodes })
      drafts.settle(target, true)
      for (const { uploadId } of uploaded)
        void channel
          .request("_monkeyai/uploads/cancel", { sessionId: id, uploadId })
          .catch(() => {})
    } catch (e) {
      if (!id) setStart(undefined)
      if (operationId) setArrivals(prev => prev.filter(a => a.id !== operationId))
      if (queueAttempted) drafts.settle(target, false)
      else if (!retryDraft)
        for (const { uploadId } of uploaded)
          void channel
            .request("_monkeyai/uploads/cancel", { sessionId: id, uploadId })
            .catch(() => {})
      // 上传或准备技能时该轮可能已失效。还未入队，目标栏已提供重查或切回普通聊天，不显示“发送结果未知”。
      if (scheduleRun && !queueAttempted && !matchesFollowUp(activeRun.current, session, scheduleRun)) return
      if (objective && id && !preparingResources) {
        setNotice(friendlyError(reason(e)), target)
        return
      }
      setNotice(
        reason(e) +
          (preparingResources || checkingKnowledge || (canvasId && !queueAttempted) ? " 消息未发送，草稿已保留。" : files.length && id && !queueAttempted
            ? " 消息未发送，附件和草稿已保留。"
            : id
              ? " 请核对会话记录；不会自动重发。"
              : " 未确认会话是否创建，原文已保留。"), target, checkingKnowledge
      )
    } finally {
      lock.current = false
      setSubmission(undefined)
    }
  }
  const activeSession = sidebar.sessions.find(s => s.id === session)
  const title = activeSession?.title || (session ? "当前会话" : untitled)
  const headerProject = index?.projects.find(p => p.id === selectedSession?.projectId)?.name ||
    (!selectedSession?.isDefaultWorkspace && selectedSession?.cwd.split(/[\\/]/).filter(Boolean).pop())
  const headerStatus = chatHeaderStatus(activeSession?.status, sidebar.marks.get(session))
  const headerLabel = headerStatus && scheduleText(headerStatus === "interrupted" ? "status_interrupted" : "sidebar." + headerStatus)
  const focusAfterDrawer = useRef(false)
  const [focusRequest, focusComposer] = useState(0)
  const directoryCache = useRef<DeviceDirectorySnapshot | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const [filesView, setFilesView] = useState<{ key: string; open: boolean; target?: FilePanelRequest }>({ key: "", open: false })
  const fileNavigation = useRef(0)
  const filesMounted = !!session && filesView.key === key && !!channel?.download
  const filesOpen = filesMounted && filesView.open
  const viewing = chatDetail || filesOpen || projectDialog ? "" : session
  const attention = useMemo(() => progress && activities && requestInbox(sidebar.requests, activities, viewing,
    progress.requestVisible, sidebar.running.filter(row => progress.runningVisible(row.running))),
    [progress, activities, sidebar.requests, sidebar.running, viewing])
  const resultCount = (resultItems?.length ?? 0) + (attention ? attention.activities.length + attention.menu.length + attention.running.length : 0)
  useLayoutEffect(() => {
    notifications.current?.updateRequests(attention?.requests ?? [], viewing)
  }, [attention, viewing, channel, toast])
  // 通知查证期间可能打开编辑器。进入前和查证后均检查，不能让迟到的导航卸掉未保存草稿。
  function canOpenActivity(id: string) {
    return !!channel && current.current === channel && !channel.connectionSignal?.aborted && !channel.interactions.deleted(id) &&
      activePage.current.route === route && !lock.current && !menuRequest.current && !configRequest.current &&
      !sending && !projectDialog && !chatDetail &&
      !Array.from(document.querySelectorAll('[data-slot="dialog-content"], [role="alertdialog"]')).some(el => el.getClientRects().length)
  }
  function openActivity(id: string) {
    if (!canOpenActivity(id) || !liveDirectory.current?.sessions.some(s => s.id === id)) return false
    notifications.current?.invalidate()
    if (filesOpen && id === session) returnToChat()
    select(id)
    return true
  }
  function openRequest(alert: InteractionAlert) {
    return !!progress?.requestVisible(alert) && openActivity(alert.session)
  }
  const filesTrigger = useRef<HTMLButtonElement>(null)
  const canvasTrigger = useRef<HTMLButtonElement>(null)
  const [canvasView, setCanvasView] = useState<{ key: string; automatic: boolean }>()
  const canvasOpen = !!canvasKey && canvasView?.key === canvasKey
  const canvasTurns = useMemo(canvasRevealTracker, [user, machine])
  const [canvasNotice, setCanvasNotice] = useState<string>()
  const [activity, setActivity] = useState<{ key: string; channel: DeviceChannel; value: CanvasActivity; running: boolean }>()
  const designActive = designSelected && !!designMode && !config?.pendingExpertSwitch
  const productionAllowed = !!(channel && usable && designActive && session && canvasId && !configuring && !goalRunning && !goalArmed &&
    !knowledgeIssue && pending === undefined && !awaitingChoice(channel, session) && queueDispatch?.channel === channel &&
    queueDispatch.session === session && !queueDispatch.hasMessages && !queueDispatch.needsReview && !queueDispatch.editingBusy)
  // 本次提交也会锁住队列编辑。只在点击前检查编辑锁，回读期间仍检查真实队列与会话状态。
  const productionReady = productionAllowed && !queueDispatch?.editLocked && !sending
  const productionScope = useRef<{ channel?: DeviceChannel; session: string; canvas?: string; ready: boolean } | null>(null)
  useLayoutEffect(() => {
    productionScope.current = { channel, session, canvas: canvasId, ready: productionAllowed }
    return () => { productionScope.current = null }
  }, [channel, session, canvasId, productionAllowed])
  async function launchManuscript(input?: LaunchInput) {
    if (!channel?.styleWriter || !canvasId || !session || lock.current || current.current !== channel || configRequest.current)
      throw new Error("会话未就绪")
    const allowed = () => {
      const scope = productionScope.current
      return !!scope?.ready && scope.channel === channel && scope.session === session && scope.canvas === canvasId &&
        current.current === channel && activePage.current.session === session && !configRequest.current &&
        !awaitingChoice(channel, session) && !checkKnowledge()
    }
    if (input && (!productionReady || !allowed())) throw new Error("当前会话无法开始制作")
    lock.current = true
    setSubmission({ key, session, phase: "submitting" })
    try {
      const status = await channel.styleWriter.manuscript.run(session, canvasId, {
        allowed,
        send: async (id, text) => {
          // 指令有独立队列身份，不经草稿结算，不上传正在编辑的附件或附加画布选区。
          startArrival(channel, session, readQueueRow({ id, text }, {}))
          try { await submitArrival(channel, session, id, { text, quotes: [], attachments: [] }) }
          catch (error) { settleArrivals(channel, session, [id]); throw error }
        },
      }, input)
      if (status === "failed") throw new Error("制作请求未保存")
      if (status === "pending") throw new Error("制作结果尚未确认")
    } finally { lock.current = false; setSubmission(undefined) }
  }
  const onCanvasActivity = useCallback((value: CanvasActivity | undefined, running: boolean) => {
    if (!channel || !canvasKey || current.current !== channel || activePage.current.session !== session) return
    if (!value) { setActivity(undefined); return }
    setActivity(prev => prev?.key === canvasKey && prev.channel === channel && prev.running === running &&
      prev.value.signature === value.signature ? prev : { key: canvasKey, channel, value, running })
  }, [canvasKey, channel, session])
  const currentActivity = activity && designActive && activity.channel === channel && activity.key === canvasKey ? activity : undefined
  useEffect(() => {
    if (!currentActivity || !channel?.readDesign || !canvasId || !canvasKey) return
    const { value, running } = currentActivity
    if (!canvasTurns.observe(canvasKey, value.turn, running)) return
    const controller = new AbortController()
    const reveal = () => {
      if (controller.signal.aborted || current.current !== channel || activePage.current.session !== session ||
        !canvasTurns.consume(canvasKey, value.turn)) return
      // 文件工具和窄屏画布会遮住对话，保留用户当前的工作面。
      const target = canvasRevealTarget(canvasOpen, filesOpen, matchMedia("(max-width: 1050px)").matches)
      if (target === "notice") setCanvasNotice(canvasKey)
      if (target === "panel") setCanvasView({ key: canvasKey, automatic: true })
    }
    if (value.direct) reveal()
    else if (value.targets.length || value.html.length) {
      // 媒体与文件工具也可能只写工作区；命中真实画布节点后才展开。
      void channel.readDesign("canvas_get", { sessionId: session }, controller.signal).then(result => {
        if (!controller.signal.aborted && matchesCanvas(value, canvasSnapshot(result, canvasId).items)) reveal()
      }).catch(() => { /* 未确认归属时保留原视图。 */ })
    }
    return () => controller.abort()
  }, [currentActivity, channel, session, canvasId, canvasKey, canvasTurns, canvasOpen, filesOpen])
  function toggleCanvas() {
    if (!canvasKey) return
    fileNavigation.current++
    setCanvasNotice(undefined)
    if (canvasOpen) {
      canvasTurns.consume(canvasKey)
      setCanvasView(undefined)
      requestAnimationFrame(() => canvasTrigger.current?.focus({ preventScroll: true }))
    } else {
      setFilesView(view => ({ ...view, open: false }))
      setCanvasView({ key: canvasKey, automatic: false })
    }
  }
  const taskMenu = useRef<{ open(): void }>(null)
  const taskFeed = useMemo(composerTaskFeed, [channel, session])
  const background = liveReady && backgroundActivity(liveReady.runningTasks, liveReady.taskSummary ?? selectedSession)
  function showFiles(target?: FilePanelRequest) {
    fileNavigation.current++
    if (canvasOpen && canvasKey) canvasTurns.consume(canvasKey)
    setCanvasView(undefined)
    setFilesView({ key, open: true, target })
  }
  function requireSource() {
    if (!channel || current.current !== channel || activePage.current.session !== session) throw new Error("会话已切换，请重新选择文件。")
  }
  const thumbnail = useCallback(async (file: ChatFile) => {
    if (!channel?.download || current.current !== channel || activePage.current.session !== session) return
    const path = await resolveChatFile(channel, session, file)
    if (current.current !== channel || activePage.current.session !== session) return
    const format = /\.(png|jpe?g|gif|webp|bmp|avif)$/i.exec(path)?.[1].toLowerCase()
    if (!format) return
    // ACP 只传文件引用；图片走 HTTP，并沿用设备的 12 MiB 预览上限。
    const blob = await channel.download(session, path, 12 * 1024 * 1024)
    if (current.current === channel && activePage.current.session === session)
      return blob.slice(0, blob.size, "image/" + (format === "jpg" ? "jpeg" : format))
  }, [channel, session])
  const fileActions: ChatFileActions | undefined = channel?.download ? {
    thumbnail,
    async open(file: ChatFile) {
      requireSource()
      const navigation = ++fileNavigation.current
      const path = await resolveChatFile(channel, session, file)
      requireSource()
      if (navigation === fileNavigation.current) showFiles({ path })
    },
    async download(file: ChatFile) {
      requireSource()
      const path = await resolveChatFile(channel, session, file)
      requireSource()
      const blob = await channel.download!(session, path)
      requireSource()
      saveDeviceBlob(blob, path)
    },
    showAll(files) { requireSource(); showFiles({ files }) },
  } : undefined
  function returnToChat() {
    fileNavigation.current++
    setFilesView(view => ({ ...view, open: false }))
    requestAnimationFrame(() => filesTrigger.current?.focus({ preventScroll: true }))
  }
  const { branding } = useBranding()
  function openProjectDialog(source: ProjectDialogSource) {
    if (!channel?.canWrite || current.current !== channel || sending || menuBusy) return
    setProjectDialog({ source, channel, key })
  }
  function startProjectDraft(id?: string) {
    focusAfterDrawer.current = drawer
    select("", id)
    focusComposer((n) => n + 1)
  }
  // 搜索淡出期间目录可以重排；只在同一路由、原连接的最新目录中按编号打开。
  const searchScope = useMemo(() => channel && listedChannel === channel ? {
    current(kind: "project" | "session", id: string) {
      if (current.current !== channel || activePage.current.route !== route || lock.current || menuRequest.current ||
          (kind === "session" && channel.interactions.deleted(id))) return false
      const rows = kind === "session" ? liveDirectory.current?.sessions : liveDirectory.current?.projects
      return !!rows?.some(row => row.id === id)
    },
  } : undefined, [channel, listedChannel, route])
  function forkRow(row: SidebarIndex["sessions"][number]): ForkRow {
    const recent = transcripts.get(row.id)
    const updatedAt = notices.turns.get(row).updatedAt
    return {
      id: row.id, cwd: row.cwd, isDefaultWorkspace: row.isDefaultWorkspace, status: row.status, updatedAt,
      missing: index?.projects.some(p => p.id === row.projectId && p.cwd === row.cwd && p.missing),
      lastAnswer: updatedAt && recent?.updatedAt === updatedAt ? forkable(recent.messages.at(-1)) : undefined,
    }
  }
  const menuSource = forkPoint && !forkPoint.answer ? sidebar.sessions.find(s => s.id === forkPoint.source) : undefined
  const nav = (
    <DeviceNavigation
      searchScope={searchScope}
      forkMenu={channel?.chatFork ? (row, disabled) => (
        <ForkMenu key={row.id} source={row.id} session={forkRow(row)} channel={channel} disabled={disabled || !searchScope} enter={enterFork}
          showDialog={drawer ? () => { setMenu(false); setForkPoint({ source: row.id }) } : undefined} />
      ) : undefined}
      deleteReady={!!searchScope && !workspaceLoading && !listError && !channel?.connectionSignal?.aborted}
      remoteConnection={
        <SidebarRemoteConnection
          cache={directoryCache}
          user={user}
          machine={machine}
          name={name}
          platform={typeof state?.platform === "string" ? state.platform : ""}
          compact={!drawer && collapsed}
          busy={sending || menuBusy}
        />
      }
      onNewSession={startProjectDraft}
      runSession={runSession}
      schedulesOpen={schedulesOpen}
      hasScheduleHistory={!!channel?.schedules}
      onSchedules={channel?.schedules || channel?.reminders || schedulesOpen ? () => {
        setMenu(false)
        if (!schedulesOpen) navigate({ pathname, search: "?view=schedules" }, { state: { name, platform: state?.platform } })
      } : undefined}
      onCreateProject={() => openProjectDialog("sidebar")}
      layout={drawer ? "drawer" : collapsed ? "compact" : "expanded"}
      listVisible={drawer ? menu : !collapsed}
      onToggle={() => (drawer ? setMenu(false) : setCollapsed((v) => !v))}
      marks={sidebar.marks}
      projects={index?.projects || []}
      sessions={sidebar.sessions}
      currentConfig={config}
      loaded={!!index}
      connected={!!channel}
      writable={!!channel?.canWrite}
      canBrowseFolders={!!channel?.canBrowseFolders}
      menuBusy={menuBusy}
      onAction={act}
      onReadFolder={readFolder}
      onMenuError={setMenuError}
      busy={sending}
      session={session}
      project={project}
      error={[menuError, listError].filter(Boolean).join(" ")}
      notice={menuNotice}
      onRefresh={() => refresh((n) => n + 1)}
      onSelect={(id, p) => {
        if (channel && channel === current.current && channel === notices.ch && sidebar.marks.get(id) === "success" &&
          notices.turns.consumeSuccess(id, sidebar.version)) {
          setSidebarRevision(n => n + 1)
          if (channel.canWrite) void channel.request("_monkeyai/session/flags", { sessionId: id, read: true }).catch(() => {})
        }
        select(id, p)
      }}
    />
  )
  function reconnect() {
    setUnacknowledged(false)
    setStatus(starting)
    retry(n => n + 1)
  }
  function enterFork(id: string, result: ForkResult) {
    if (!channel || current.current !== channel || channel.connectionSignal?.aborted ||
        activePage.current.route !== route || channel.interactions.deleted(id)) return false
    setForkPoint(undefined)
    setIndex(previous => ({
      projects: previous?.projects ?? [],
      sessions: ensureForkSession(previous?.sessions ?? [], id, result),
    }))
    refresh(n => n + 1)
    select(id)
    return true
  }
  function closeReceipt() {
    setReceipt(undefined)
    if (state?.scheduleReceipt) navigate({ pathname, search }, { replace: true, state: { ...state, scheduleReceipt: undefined } })
  }
  const scheduleAccess = ((schedulesOpen || chatDetail) && (status.needsAuthorization || channel?.scheduleGrantMissing)) || runNeedsGrant
    ? <ScheduleAccess authorize={() => void authorize()} loading={authorizing} disabled={sending || configuring || menuBusy}
        leave={runNeedsGrant && !chatDetail ? () => select(session) : undefined} /> : undefined
  const composer = (context?: ComposerTranscript) => (
    <DeviceComposer
      {...context}
      focusRequest={focusRequest}
      runContext={runNeedsGrant ? {
        blocked: true, protected: !!protectedDraft || !!storedDraft.invalidRecovery, content: scheduleAccess,
      } : storedDraft.invalidRecovery ? {
        blocked: true, protected: true,
        content: <div role="alert" className="mx-3 mt-2 text-xs text-destructive">{scheduleText("checkReplyFailed")}</div>,
      } : retryDraft && (protectedDraft || retryMoved) ? {
        blocked: true,
        protected: !!protectedDraft,
        content: <RetryDestination issue={protectedDraft} retryScope={retryScope} disabled={sending || configuring}
          original={retrySupported ? () => { if (!lock.current && activePage.current.route === route) select(session, "", retryDraft.ref) } : undefined}
          detach={() => {
            if (lock.current || activePage.current.route !== route || drafts.read(key).retry?.id !== retryDraft.id) return
            update({ retry: undefined, uploads: undefined })
            if (followUp !== undefined) select(session)
            focusComposer(n => n + 1)
          }} />,
      } : promptTarget && {
        blocked: !!promptTarget.issue,
        retrying: !!retryDraft,
        content: <ScheduleFollowUp key={route} target={promptTarget} retry={runHistory.retry} retrying={!!retryDraft}
          disabled={sending || configuring} leave={() => {
            if (activePage.current.route !== route || lock.current) return
            select(session)
            focusComposer(n => n + 1)
          }} />,
      }}
      key={chatKey}
      modelPreference={modelPreference}
      queueChannel={liveReady?.ch}
      arrivals={localArrivals}
      dispatch={queueDispatch}
      onDispatch={updateQueue}
      fileActions={fileActions}
      turn={liveReady?.turn}
      goalControl={{
        available: goalAvailable,
        goal: ready?.id === session ? ready.goal : undefined,
        armed: goalArmed && !localAction?.goal,
        starting: !!localAction?.goal,
        busy: goalBusy,
        arm: armGoal,
        exit: () => { update({ goalArmed: undefined }); setNotice("") },
        action: controlGoal,
      }}
      plan={liveReady?.plan}
      taskStatus={liveReady?.taskStatus}
      background={background && <button type="button" className="dc-composer-activity dc-background-trigger" aria-haspopup="dialog"
        aria-live="polite" title="查看正在跑的子代理与后台命令" onClick={() => taskMenu.current?.open()}>
        <span className="dc-activity-verb">{background.label}</span>
      </button>}
      session={session}
      project={destination}
      projectUnavailable={!!destination && (!selectedProject || selectedProject.missing)}
      workspaceControl={!session && <WorkspaceControl
        project={destination}
        folder={folder}
        projects={index?.projects ?? []}
        loading={!index && !listError}
        error={listError}
        disabled={sending}
        onProject={(id) => update({ destination: id, folder: undefined })}
        onCreate={channel?.canWrite && !menuBusy ? () => openProjectDialog("composer") : undefined}
        onPickFolder={channel?.canBrowseFolders && !menuBusy ? () => openProjectDialog("folder") : undefined}
      />}
      controlsChannel={session ? liveReady?.ch : channel}
      choice={session ? config : newChoice}
      canvasPicks={picks}
      onDismissCanvas={id => selectCanvas(picks.filter(item => item.id !== id))}
      sessionDesign={sessionDesign}
      onDesignTemplate={item => {
        if (session || lock.current || configRequest.current || !channel || current.current !== channel) return
        const latest = drafts.read(key)
        if (!designShortcut || latest.designShortcut?.category !== designShortcut.category) return
        if (item && !supportsCategory(channel.design?.mode() ?? false, designShortcut.category)) return
        update(chooseDesignTemplate(latest, item))
      }}
      onDesignResource={(kind, item) => {
        if (lock.current || configRequest.current || current.current !== channel || !channel?.design?.available()) return
        if (session) {
          if (!awaitingChoice(channel, session)) void sessionDesign.select(kind, item)
          return
        }
        const latest = drafts.read(key)
        if (latest.expertId === designId) update({ designPreferences: { ...latest.designPreferences, [kind]: item } })
      }}
      onDesignCategory={category => {
        if (session || lock.current || configRequest.current || !channel || current.current !== channel) return
        if (category !== designShortcut?.category && !supportsCategory(channel.design?.mode() ?? false, category)) return
        update(toggleDesignCategory(drafts.read(key), category))
      }}
      onRecoverExpert={() => void changeOption("recover")}
      optionsDisabled={
        !channel?.canWrite || !!config?.pendingExpertSwitch ||
        sending ||
        (!!session && (!liveReady || revisionSeen === undefined))
      }
      configuring={configuring}
      onOption={(change) => void changeOption(change)}
      onModelConfirmed={(next) =>
        setReady((prior) =>
          prior &&
          prior.ch === channel &&
          prior.id === session &&
          (prior.config.revision ?? -1) <= next.revision
            ? {
                ...prior,
                config: { ...prior.config, revision: next.revision },
                turn: { ...prior.turn, modelState: next },
              }
            : prior
        )
      }
      sending={sending}
      submission={localAction?.phase !== "compacting" ? localAction?.phase : undefined}
      uploadDetail={localAction?.phase === "uploading" ? localAction.detail : undefined}
      compacting={localAction?.phase === "compacting"}
      onCompact={() => void compact()}
      expertSwitchPending={!!config?.pendingExpertSwitch}
      notice={notice}
      draft={localAction?.goal || first?.arrival ? "" : draft}
      files={files}
      onFiles={addFiles}
      onRemoveFile={(id) => update({ files: files.filter((f) => f.id !== id) })}
      onAuthorizeFiles={
        channel?.canWrite && !channel.fileGrant && !authorizing
          ? () => void authorize()
          : undefined
      }
      attachmentIssue={attachmentIssue}
      editor={editor}
      quotes={quotes}
      quoteLimit={quoteLimit}
      onViewSource={viewSource}
      onRemoveQuote={(id) =>
        update({ quotes: quotes.filter((q) => q.messageId !== id) })
      }
      pending={sending ? undefined : pending}
      onDraft={(text) => update({ text })}
      onPickSkill={(text, selected) => update({ text, skill: selected })}
      skillChoices={skillChoices}
      ruleChoices={ruleChoices}
      connectorApi={connectorApi} connectorChoices={connectorChoices}
      onResumeConnector={resumeConnector}
      onConnector={(connector,requiredTool,current) => changeOption({connector,requiredTool,current},true)}
      onClearConnectors={()=>{if(!session&&!lock.current&&!configRequest.current){update({connectorChoices:undefined});setNotice("")}}}
      onClearRules={() => { if (!session && !lock.current) { update({ ruleChoices: undefined }); setNotice("") } }}
      knowledge={{ user, choices: knowledgeIds, onChange: changeKnowledge, sendIssue: holdPrompt ? knowledgeIssue : "" }}
      onSkillChoice={(id, enabled) => update({ skillChoices: { ...drafts.read(key).skillChoices, [id]: enabled } })}
      onAuthorizeSkills={() => void authorize()}
      onSend={(selection, enabling) => void send(selection, enabling)}
      disabled={
        configuring ||
        quotes.length > quoteLimit ||
        !validInput ||
        sending ||
        pending !== undefined ||
        !usable ||
        (!session && !!selectedProject?.missing)
      }
    />
  )
  const drawerNav = drawer && (
    <Sheet
      open={menu}
      onOpenChange={(open) => {
        if (open) focusAfterDrawer.current = false
        setMenu(open)
      }}
    >
      <SheetTrigger
        render={
          <Button
            variant={session ? "ghost" : "outline"}
            size="icon-lg"
            className="dw-drawer-trigger relative"
            aria-label={scheduleText("projectsAndChats") + (resultCount ? " · " + scheduleText(attention?.running.length ? "activityCount" :
              attention?.menu.length ? "inboxCount" : "resultCount", { count: resultCount }) : "")}
            title={scheduleText("expandSidebar")}
          />
        }
      >
        <HugeiconsIcon
          icon={SidebarLeftIcon}
          size={16}
          strokeWidth={2}
          aria-hidden="true"
        />
        {!!resultCount && <span aria-hidden="true" className="absolute end-1 top-1 size-2 rounded-full bg-primary ring-2 ring-background" />}
      </SheetTrigger>
      {/* 关闭时保留项目展开状态和搜索快捷键。 */}
      <SheetContent
        keepMounted
        side={i18n.dir() === "rtl" ? "right" : "left"}
        className="dw-nav-sheet gap-0"
        showCloseButton={false}
        finalFocus={() =>
          focusAfterDrawer.current ? (editor.current ?? true) : true
        }
      >
        <SheetTitle className="sr-only">{scheduleText("projectsAndChats")}</SheetTitle>
        {nav}
      </SheetContent>
    </Sheet>
  )
  return (
    <Provider store={deviceConfigStore(channel)}>
    <ModelPreferenceContext.Provider value={modelPreference}>
    <DeviceSkillContext.Provider value={channel}><main ref={trackChatViewport} className="dw-shell" data-files-open={filesOpen || canvasOpen || undefined}>
      {channel && forkPoint && (forkPoint.answer || menuSource) && <ForkDialog channel={channel} {...forkPoint}
        session={menuSource && forkRow(menuSource)} disabled={sending || menuBusy}
        close={() => setForkPoint(undefined)} enter={enterFork} />}
      {projectDialog && channel === projectDialog.channel && key === projectDialog.key && (
        <DeviceProjectDialog
          device={name}
          registration={typeof projectDialog.source === "object" ? projectDialog.source.registration : undefined}
          pickOnly={projectDialog.source === "folder"}
          initialFolder={typeof projectDialog.source === "object" ? "" : selectedProject?.cwd ?? folder}
          read={readFolder}
          canBrowse={!!channel.canBrowseFolders}
          createFolder={channel.canCreateFolders ? async (path, folderName) => {
            if (current.current !== channel || (typeof projectDialog.source === "object" && !projectDialog.source.registration.current()))
              throw new Error("设备连接已更换。")
            const created = await createDeviceFolder(channel, user, machine, path, folderName)
            if (current.current !== channel || (typeof projectDialog.source === "object" && !projectDialog.source.registration.current()))
              throw new Error("设备连接已更换，请重新核对目录。")
            return created
          } : undefined}
          onClose={() => setProjectDialog(null)}
          onPick={(cwd) => {
            const match = index?.projects.find((p) => p.cwd === cwd)
            update({ destination: match?.id ?? "", folder: match ? undefined : cwd })
          }}
          onCreate={async (name, cwd) => {
            if (current.current !== channel || !channel.canWrite) throw new Error("设备连接已更换。")
            const created = await createDeviceProject(channel, name, cwd)
            if (current.current !== channel) throw new Error("设备连接已更换，请重新核对项目列表。")
            setIndex((prev) => ({
              projects: [...(prev?.projects ?? []).filter((p) => p.id !== created.id), created],
              sessions: prev?.sessions ?? [],
            }))
            refresh((n) => n + 1)
            return created.id
          }}
          onCreated={(id) => {
            if (typeof projectDialog.source === "object") {
              // 在任务编辑器中新建项目只回填原草稿，不切换聊天或覆盖聊天的工作区。
              if (projectDialog.source.registration.current()) {
                refresh(n => n + 1)
                projectDialog.source.onCreated(id)
              }
              return
            }
            if (activePage.current.session !== session || activePage.current.project !== project) return
            if (projectDialog.source === "sidebar") startProjectDraft(id)
            else update({ destination: id, folder: undefined })
          }}
        />
      )}
      <div className="dw-body" ref={body} data-drawer={drawer || undefined}>
        {!drawer && <DeviceSidebarRail compact={collapsed}>{nav}</DeviceSidebarRail>}
        <section className="dw-main" aria-label={schedulesOpen ? scheduleText("title") : "会话工作区"}>
          {!session && !schedulesOpen && drawerNav}
          {session && (
            <header className="dw-chat-header">
              {drawerNav}
              <div className="flex min-w-0 flex-1 items-center gap-2">
                {headerProject && headerProject !== title && <><span className="max-w-[min(35%,12rem)] truncate text-xs text-muted-foreground" title={selectedSession?.cwd}>{headerProject}</span><span aria-hidden="true" className="text-muted-foreground/40">/</span></>}
                <h2 className="min-w-0 font-medium" title={headerProject === title ? selectedSession?.cwd : title}>{title}</h2>
                {headerStatus && <Badge variant="secondary" role="status" title={headerLabel} className="ms-1 h-6 min-w-0 max-w-[55%] shrink gap-1.5 px-2 font-normal text-muted-foreground">
                  <span aria-hidden="true" className={"size-2 shrink-0 rounded-full " + (headerStatus === "error" ? "bg-red-500" : headerStatus === "running" ? "bg-blue-500" : headerStatus === "interrupted" ? "bg-zinc-400" : headerStatus === "success" ? "bg-emerald-500" : "bg-amber-500")} />
                  <span className="truncate">{headerLabel}</span>
                </Badge>}
              </div>
              <div className="flex shrink-0 items-center gap-2">
              {followUp === null ? <Button type="button" variant="outline" size="sm" disabled={sending}
                onClick={() => select(session)}>{scheduleText("plainChat")}</Button>
                : channel?.schedules && schedule && <ScheduleRunPicker key={route} history={runHistory}
                  canOpen={channel.schedules.canOpenSession}
                  plan={schedule.plan} selected={followUp ? replyTarget?.run?.id : schedule.selected} disabled={sending}
                  leaveRun={followUp ? () => select(session) : undefined} />}
              {liveReady && (background || liveReady.tasks?.length || liveReady.taskSummary?.settled) ? (
                <DeviceBackgroundMenu key={session} ref={taskMenu} channel={liveReady.ch} session={session}
                  tasks={background && !background.tasks ? undefined : liveReady.tasks}
                  onReceipt={(original, next) => {
                    const patch = taskFeed.receipt(original, next)
                    if (patch) onPatch(liveReady.ch, session, patch)
                  }} />
              ) : null}
              {canvasId && (
                <Button ref={canvasTrigger} variant="ghost" size="icon" className="relative size-7 rounded-md text-muted-foreground aria-expanded:bg-muted"
                  aria-expanded={canvasOpen} aria-label={canvasOpen ? "关闭设计画布" : canvasNotice === canvasKey ? "打开设计画布，有新内容" : "打开设计画布"} onClick={toggleCanvas}>
                  <PanelsTopLeft aria-hidden="true" />
                  {!canvasOpen && canvasNotice === canvasKey && <span aria-hidden="true" className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-primary" />}
                </Button>
              )}
              {channel?.download && (
                <Button ref={filesTrigger} variant="ghost" size="icon" className="size-7 rounded-md text-muted-foreground aria-expanded:bg-muted" aria-expanded={filesOpen}
                  aria-label={filesOpen ? "关闭工作区文件" : "打开工作区文件"} title={filesOpen ? "关闭工作区文件" : "打开工作区文件"} onClick={() => filesOpen ? returnToChat() : showFiles(filesView.key === key ? filesView.target : undefined)}>
                  <HugeiconsIcon icon={Folder01Icon} size={16} aria-hidden="true" />
                </Button>
              )}
              </div>
            </header>
          )}
          {!scheduleAccess && (connectionIssue || unacknowledged || (attempt > 0 && status.phase === "connecting")) && (
            <div className="dw-connection-tip">
              <TipIcon size={17} aria-hidden="true" className={restored ? "text-emerald-500" : "text-amber-500"} />
              <div role="status" aria-atomic="true" className="min-w-0 flex-1">
                <strong>{restored ? "设备已重新连接" : authorizing ? "正在打开授权…" : requiresGrant ? (readOnly ? "会话只读" : "需要设备授权")
                  : status.phase === "connecting" ? "正在重新连接…" : status.detail === "与设备的连接已断开。" ? "设备已断连" : "无法连接设备"}</strong>
                <p title={status.detail}>{status.phase === "failed" && !requiresGrant && status.detail !== "与设备的连接已断开。" ? status.detail : name}</p>
              </div>
              {restored ? (
                <Button size="sm" variant="ghost" onClick={() => setUnacknowledged(false)}>知道了</Button>
              ) : requiresGrant ? (
                <Button size="sm" variant="ghost" disabled={authorizing || sending} onClick={() => { setUnacknowledged(false); void authorize() }}>
                  {readOnly ? "授权发送" : "重新授权"}
                </Button>
              ) : status.phase === "failed" && validMachineId(machine) && (
                <Button size="sm" variant="ghost" onClick={reconnect}>重新连接</Button>
              )}
            </div>
          )}
          <QueueRecovery
            drafts={drafts}
            replies={replies}
            user={user}
            machine={machine}
            channel={channel}
            open={(id, run) => select(id, "", run)}
            changed={() => redraw((n) => n + 1)}
            submitting={submission?.phase !== "compacting" ? submission?.session : undefined}
          />
          {(schedulesOpen || chatDetail) && (
            <DeviceSchedulesPage key={chatDetail ? "receipt:" + chatDetail.id : "schedules"}
              access={scheduleAccess ?? (chatDetail && status.phase === "failed" && validMachineId(machine) ?
                <div className="flex flex-wrap items-center gap-2 text-sm"><span role="status">{scheduleText("disconnected")}</span>
                  <Button type="button" variant="outline" size="sm" onClick={reconnect}>{scheduleText("retry")}</Button>
                </div> : undefined)}
              chatDetail={chatDetail && { ...chatDetail, close: closeReceipt }}
              source={channel?.schedules} reminders={channel?.reminders} deviceName={name} phase={status.phase} navigation={drawerNav}
              workspace={{
                projects: channel && listedChannel === channel ? index?.projects ?? [] : [],
                originChat: id => channel && listedChannel === channel ? sidebar.sessions.find(s => s.id === id) : undefined,
                loading: workspaceLoading,
                error: workspaceLoading ? "" : listError,
                refresh: () => refresh(n => n + 1),
                create: channel?.canWrite && !menuBusy && !sending
                  ? (onCreated, editing) => openProjectDialog({
                      kind: "schedule", route, onCreated,
                      registration: scheduleProjectCreation(channel, () =>
                        current.current === channel && activePage.current.route === route && editing()),
                    }) : undefined,
              }} />
          )}
          {!schedulesOpen && (session || first ? (
            <>
              {unsentReply && <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1 text-xs">
                <span className="text-muted-foreground">{scheduleText(followUp ? "runFollowUp" : "chatMessage")}</span>
                <bdi className="min-w-12 flex-1 truncate" title={unsentReply}>{unsentReply}</bdi>
                <Button type="button" size="sm" variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal"
                  disabled={!channel?.canWrite || sending || configuring || !!chatDetail} onClick={() => {
                    if (!channel || current.current !== channel || activePage.current.route !== route || lock.current) return
                    const issue = replies.restore(channel, session, followUp ?? undefined)
                    if (issue) setNotice(scheduleText(issue))
                    else { setNotice(""); editor.current?.focus() }
                  }}>{scheduleText("restoreDraft")}</Button>
              </div>}
              <DeviceConversation
                designActive={designActive}
                emptyHtml={picks.filter(p => p.nodeType === "html" && p.empty).map(p => p.id)}
                onStylePrompt={onStylePrompt}
                onStyleSaved={sessionDesign.refresh}
                onFork={channel?.chatFork && session
                  ? answer => setForkPoint({ source: session, answer }) : undefined}
                canvasId={canvasId}
                onCanvasActivity={onCanvasActivity}
                jump={jump ?? (channel?.schedules && query.has("run") ? { key: route } : undefined)}
                replyProgress={progress}
                activities={activities}
                resultItems={!menu && !filesOpen && !chatDetail && !projectDialog &&
                  (!query.has("run") || jump) && query.getAll("session").length === 1 ? resultItems : undefined}
                transcripts={transcripts}
                tasks={taskFeed}
                arrivals={first?.arrival ? [first.arrival] : localArrivals}
                onSettled={settleArrivals}
                uploadDetail={localAction?.phase === "uploading" ? localAction.detail : undefined}
                queueDispatch={queueDispatch}
                onViewSource={viewSource}
                onViewSchedule={(id, opener) => {
                  if (channel && current.current === channel && activePage.current.route === route &&
                      !channel.connectionSignal?.aborted && !channel.interactions.deleted(session))
                    setReceipt({ id, opener, origin: channel.schedules, session, route })
                }}
                fileActions={fileActions}
                renderComposer={composer}
                cwd={selectedSession?.cwd}
                onTrust={
                  channel?.canWrite && config?.mode && config.mode !== "bypassPermissions" &&
                  !configuring && !sending && revisionSeen !== undefined
                    ? async () => {
                        if (activePage.current.session !== session || activePage.current.route !== route || channel.connectionSignal?.aborted) return
                        await changeOption({ mode: "bypassPermissions" }, true)
                      }
                    : undefined
                }
                transcript={transcript}
                onQuote={
                  channel?.canWrite &&
                  quoteLimit > 0 &&
                  pending === undefined &&
                  !sending
                    ? addQuote
                    : undefined
                }
                key={chatKey}
                session={session}
                newSession={!!first}
                channel={session ? channel : undefined}
                onReady={onReady}
                onRead={onRead}
                onPatch={onPatch}
                goalReceipt={goalReceipt}
                pendingGoal={first?.goal ?? localAction?.goal ?? (first && channel && goalReceipt?.channel === channel &&
                  goalReceipt.session === session && !goalReceipt.previous?.is_current && goalReceipt.goal?.is_current
                  ? goalReceipt.goal.objective : undefined)}
                compacting={localAction?.phase === "compacting"}
                onResend={usable && !sending && !configuring && !knowledgeIssue && pending === undefined ? resend : undefined}
                onReuse={
                  channel?.canWrite && !sending && pending === undefined
                    ? (text) => {
                        if (lock.current) return
                        update({
                          text: draft.trim()
                            ? draft.trimEnd() + "\n" + text
                            : text,
                        })
                        const input = editor.current
                        input?.focus({ preventScroll: true })
                        requestAnimationFrame(() => {
                          if (input && document.activeElement === input)
                            input.setSelectionRange(
                              input.value.length,
                              input.value.length
                            )
                        })
                      }
                    : undefined
                }
              />
            </>
          ) : (
            <div className="dw-home">
              <div className="dw-home-inner">
                <h2>
                  <BrandLogo alt="" />
                  <span>{branding.product_name}</span>
                </h2>
                {composer()}
              </div>
            </div>
          ))}
        </section>
      </div>
      {canvasOpen && channel && canvasId && <DesignCanvasPanel key={canvasKey} channel={channel}
        onLaunch={designActive && channel.design?.supports("canvas_production") ? launchManuscript : undefined}
        productionReady={productionReady}
        automatic={!!canvasView?.automatic}
        activity={currentActivity?.value}
        agentRunning={goalRunning}
        imageModelId={liveReady?.turn.modelState?.mediaModels?.image}
        videoModelId={liveReady?.turn.modelState?.mediaModels?.video}
        onSnapshot={updateCanvasReferences}
        deck={sessionDesign.type === "slide_deck"}
        prototype={sessionDesign.type === "prototype"}
        picks={picks} onSelect={selectable ? selectCanvas : undefined} disabled={sending || pending !== undefined || goalArmed}
        session={session} canvas={canvasId} thumbnail={thumbnail} onClose={toggleCanvas} />}
      {filesMounted && channel?.download && (
        <DeviceFilesPanel key={key} session={session} channel={channel}
          target={filesView.target} onTarget={showFiles} fileActions={fileActions}
          open={filesOpen} download={channel.download} onReturnToChat={returnToChat} />
      )}
    </main></DeviceSkillContext.Provider>
    </ModelPreferenceContext.Provider>
    </Provider>
  )
}
