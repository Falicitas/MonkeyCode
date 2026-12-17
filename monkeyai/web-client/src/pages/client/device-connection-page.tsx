import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { friendlyError } from "@/lib/device-chat-errors"
import { deferredInput } from "@/lib/device-steer"
import { changeGoal, goalCommand, goalInputIssue, type GoalAction, type GoalReceipt } from "@/lib/device-goal"
import { QueueRecovery } from "./queue-recovery"
import { bindComposerSkill, leadingCommand } from "@/lib/device-skills"
import { connectorClient } from "@/lib/workspace-connectors"
import type { ConnectorChange } from "@/lib/device-connectors"
import { deviceSkillLibrary } from "@/lib/device-skill-library"
import { bindDraftKnowledge, knowledgeSendIssue } from "@/lib/composer-knowledge"
import { sameKnowledge, sameKnowledgeIds, selectKnowledge, type KnowledgeEdit, type KnowledgeScope } from "@/lib/device-knowledge"
import { HugeiconsIcon } from "@hugeicons/react"
import { Folder01Icon, SidebarLeftIcon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { CircleCheck, CircleAlert, KeyRound, LoaderCircle } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import {
  connectWorkspaceDevice,
  type ConnectionStatus,
  type DeviceChannel,
} from "@/lib/device-connection"
import {
  createDeviceProject,
  createSession,
  readHistory,
  recentTranscripts,
  directory,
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
  usableDeviceGrant,
  validMachineId,
} from "@/lib/workspace-oauth"
import { DeviceConversation } from "./device-conversation"
import { DeviceFilesPanel } from "./device-files-panel"
import { resolveChatFile, saveDeviceBlob, type ChatFile, type FilePanelRequest } from "@/lib/device-chat-files"
import type { ChatFileActions } from "./device-chat-files"
import { DeviceNavigation } from "./device-navigation"
import { DeviceSidebarRail, useSidebarLayout } from "./device-sidebar-layout"
import {
  SidebarRemoteConnection,
  type DeviceDirectorySnapshot,
} from "./device-sidebar-remote"
import { sidebarActivity } from "@/lib/device-sidebar-activity"
import { sidebarStatus, type SidebarStatus } from "@/lib/device-sidebar-status"
import {
  applySidebarAction,
  createDeviceFolder,
  readSidebarFolder,
  type SidebarAction,
} from "@/lib/device-sidebar-actions"
import { DeviceComposer, type ComposerTranscript } from "./device-composer"
import { DeviceBackgroundMenu } from "./device-task-plan"
import { backgroundActivity, type ComposerTasks, type SubmissionPhase } from "@/lib/device-composer-state"
import type { QueueDispatch } from "./device-queue"
import { chatEntry, readQueueRow, reconcileChatArrival, type ChatArrival, type ChatStart } from "./device-queue-row"
import { WorkspaceControl } from "./composer-controls"
import { DeviceProjectDialog } from "./device-project-dialog"
import {
  configureComposer,
  type ComposerChoice,
} from "@/lib/device-composer-options"
import { composerDrafts, draftKey } from "./composer-drafts"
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
import { DeviceSkillContext } from "./device-skill-context"

const starting: ConnectionStatus = {
  phase: "connecting",
  detail: "正在连接设备…",
}
const reason = (e: unknown) =>
  e instanceof Error ? e.message : "操作未完成，请重试。"

type SidebarIndex = Awaited<ReturnType<typeof directory>>
const noSidebarEvents = () => () => {}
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
  const [start, setStart] = useState<ChatStart>()
  const { session, first, key: chatKey } = chatEntry(route, new URLSearchParams(search).get("session") || "", start)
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
  const sidebar = useMemo(() => {
    const marks = new Map<string, SidebarStatus>()
    const sessions = (index?.sessions ?? []).map(s => {
      if (!channel || listedChannel !== channel) return s
      const activity = notices.turns.get(s)
      const request = inbox?.pendingKind(s.id) ?? (activity.styleChoice ? "question" : undefined)
      const mark = sidebarStatus(activity, request, activity.result)
      if (mark) marks.set(s.id, mark)
      return { ...s, status: activity.status, processesRunning: activity.processesRunning, agentsRunning: activity.agentsRunning }
    })
    return { sessions, marks, version: notices.turns.version }
  }, [index, channel, listedChannel, notices, inbox, interactionChange, sidebarRevision])
  const onRead = useCallback((ch: DeviceChannel, id: string, updatedAt: string) => {
    if (ch !== current.current || ch !== notices.ch || !notices.turns.canMarkRead(id, updatedAt)) return
    if (notices.turns.read(id, updatedAt)) setSidebarRevision(n => n + 1)
    if (ch.canWrite) void ch.request("_monkeyai/session/flags", { sessionId: id, read: true }).catch(() => {})
  }, [notices])
  const [listError, setListError] = useState(""),
    [revision, refresh] = useState(0)
  const project = !session && typeof state?.projectId === "string" ? state.projectId : ""
  const key = draftKey(user, machine, session, project)
  const [drafts] = useState(composerDrafts)
  const [, redraw] = useState(0)
  const {
    text: draft,
    expertId: draftExpert = "",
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
  } = drafts.read(key)
  const editor = useRef<HTMLTextAreaElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  function update(change: Parameters<typeof drafts.update>[1]) {
    drafts.update(key, change)
    redraw((n) => n + 1)
  }
  const { body, drawer, menu, setMenu } = useSidebarLayout()
  const [submission, setSubmission] = useState<{
    key: string; session: string; phase: SubmissionPhase | "compacting"; detail?: string
    goal?: string
  }>()
  const [goalBusy, setGoalBusy] = useState(false)
  const sending = !!submission || goalBusy
  const localAction = submission?.key === key ? submission : undefined
  const lock = useRef(false)
  const menuRequest = useRef<DeviceChannel | null>(null)
  const [menuBusy, setMenuBusy] = useState(false)
  const [menuError, setMenuError] = useState("")
  const [menuNotice, setMenuNotice] = useState("")
  const [projectDialog, setProjectDialog] = useState<{
    source: "sidebar" | "composer" | "folder"
    channel: DeviceChannel
    key: string
  } | null>(null)
  const activePage = useRef({ session, project, route })
  useLayoutEffect(() => {
    activePage.current = { session, project, route }
  }, [session, project, route])
  const readFolder = useCallback(
    async (path: string, offset?: number, revision?: string) => {
      if (!channel || current.current !== channel)
        throw new Error("设备未连接。")
      const page = await readSidebarFolder(
        channel,
        user,
        machine,
        path,
        offset,
        revision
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
    if (
      op.kind === "delete" &&
      op.ids.some(
        (id) =>
          !index?.sessions.some((s) => s.id === id && s.status !== "running")
      )
    )
      throw new Error("所选会话已变化或正在运行，请重新选择。")
    menuRequest.current = ch
    setMenuBusy(true)
    setMenuError("")
    setMenuNotice("")
    try {
      const result = await applySidebarAction(ch, op)
      if (current.current !== ch)
        throw new Error("设备连接已更换，请刷新核对结果。")
      const active = activePage.current
      if (op.kind === "delete") result.succeeded.forEach(transcripts.forget)
      if (
        (op.kind === "delete" && result.succeeded.includes(active.session)) ||
        (op.kind === "removeProject" &&
          !active.session &&
          active.project === op.id)
      )
        select("")
      if (op.kind === "flag" || op.kind === "delete") {
        const verb =
          op.kind === "delete"
            ? "删除"
            : (op.value ? "" : "取消") +
              (op.field === "pinned" ? "置顶" : "归档")
        const summary = verb + "成功 " + result.succeeded.length + " 个"
        if (result.failures.length) {
          setMenuError(
            summary +
              "，失败 " +
              result.failures.length +
              " 个：" +
              result.failures[0].reason
          )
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
  const newChoice = { mode: newOptions?.key === key ? newOptions.value.mode : "auto", expertId: draftExpert }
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
  function select(id: string, p = "") {
    setMenu(false)
    if (id && id === session) return
    if (!id) drafts.openProject(draftKey(user, machine, "", p))
    // 新建页的执行权限只针对本次任务，不带到下一个项目或下一次新建。
    setNewOptions(undefined)
    setGoalReceipt(undefined)
    setNotice("")
    navigate(
      {
        pathname,
        search: id ? "?" + new URLSearchParams({ session: id }) : "",
      },
      {
        state: { name, platform: state?.platform, projectId: p },
        replace: true,
      }
    )
  }
  useEffect(() => {
    let active = true
    let stop: (() => void) | undefined
    let canRecover = false
    let wokeAt = 0
    function recover() {
      if (!active || !canRecover || document.hidden || !navigator.onLine) return
      canRecover = false
      wokeAt = 0
      setStatus(starting)
      retry(n => n + 1)
    }
    function wake() {
      if (document.hidden) return
      wokeAt = Date.now()
      recover()
    }
    window.addEventListener("focus", wake)
    window.addEventListener("online", wake)
    document.addEventListener("visibilitychange", wake)
    async function open() {
      if (!validMachineId(machine)) { setStatus({ phase: "failed", detail: "设备地址无效，请返回设备列表。" }); return }
      const grant = await usableDeviceGrant(user)
      if (!active) return
      if (!grant?.canReadSessions) { setStatus({ phase: "failed", detail: "请授权工作台连接设备并访问会话。", needsAuthorization: true }); return }
      stop = connectWorkspaceDevice(user, machine, grant, (s, ch) => {
        canRecover = s.phase === "failed" && !s.needsAuthorization
        if (s.needsAuthorization) {
          setIndex(undefined)
          try { sessionStorage.removeItem(sidebarCacheKey) } catch { /* 存储不可用。 */ }
        }
        if (current.current !== ch) setArrivals([])
        if (ch?.skillConfig && ch.canWrite) deviceSkillLibrary(ch).resumeKnowledgeReviews(interruptedKnowledge)
        current.current = ch
        setChannel(ch)
        setStatus(s)
        // 休眠后的 socket 错误有时晚于回到前台的事件；同一次唤醒最多重连一次。
        if (canRecover && Date.now() - wokeAt < 5000) recover()
      })
    }
    void open().catch(() => {
      if (active) { canRecover = true; setStatus({ phase: "failed", detail: "暂时无法恢复设备连接，请重试。" }) }
    })
    return () => {
      active = false
      window.removeEventListener("focus", wake)
      window.removeEventListener("online", wake)
      document.removeEventListener("visibilitychange", wake)
      current.current = undefined
      stop?.()
    }
  }, [user, machine, attempt, interruptedKnowledge])
  useEffect(() => {
    if (!channel) return
    const listing = refreshedRead(
      async () => {
        const started = notices.turns.version
        const reportsAt = channel.interactions.revision
        return { started, reportsAt, value: await directory(channel) }
      },
      ({ value, started, reportsAt }) => {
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
        setListError("")
      },
      (e) => setListError(reason(e)),
      1500
    )
    const off = channel.listen((method, id, params) => {
      if (method === "_monkeyai/session/state") {
        if (notices.turns.observe(id, params)) setSidebarRevision(n => n + 1)
        // 队列内容不影响侧栏目录，也不需要重新列出设备上的全部项目。
        if (queueOnlyNotice(params)) return
      }
      if (method === "_monkeyai/session/state" || method === "_monkeyai/session/request_cancelled") {
        listing.schedule()
      }
    })
    void listing.run()
    return () => {
      listing.stop()
      off()
    }
  }, [channel, revision, notices, user, machine])
  async function authorize() {
    setAuthorizing(true)
    try {
      location.assign(
        await beginDeviceAuthorization(user, {
          machineId: machine,
          name,
          sessionId: session || undefined,
          projectId: !session && project ? project : undefined,
        })
      )
    } catch (e) {
      setNotice(reason(e))
      setAuthorizing(false)
    }
  }
  const usable =
    !!channel?.canWrite &&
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
  const goalAction = knowledgeIssue ? goalCommand(draft, goalArmed)?.action : undefined
  const holdPrompt = !!knowledgeIssue && (goalAction ? goalAction === "create" : !!files.length || draft.trim() !== "/compact")
  function awaitingChoice(ch: DeviceChannel, id: string) {
    return id && (ch.interactions.current(id) || ch.interactions.reported(id))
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
  }) {
    const receiptSeq = await sendMessage(ch, id, input.text, input.quotes, input.attachments, operationId, input.fileSelections)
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
      awaitingChoice(channel, session) ||
      pending !== undefined ||
      quotes.length > quoteLimit ||
      !usable ||
      lock.current ||
      configRequest.current ||
      !validInput ||
      (!session && selectedProject?.missing)
    )
      return
    const command = goalCommand(draft, goalArmed)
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
    if (!objective && session && draft.trim() === "/compact" && !files.length) {
      if (quotes.length) setNotice("引用消息不能与内置命令一起发送。")
      else await compact(true)
      return
    }
    if (checkKnowledge()) return
    lock.current = true
    const needsSkills = !!enabling || (!objective && (!!skill || !!leadingCommand(draft))) || !!Object.keys(skillChoices ?? {}).length
    const needsRules = !session && !!ruleChoices && !!Object.keys(ruleChoices).length
    const needsConnectors = !session && (!!connectorChoices?.length || !!(channel.skillConfig &&
      deviceSkillLibrary(channel).connectors("", draftExpert).connections.some(c => c.selected && c.authIssue)))
    let preparingResources = needsSkills || needsRules || needsConnectors
    let checkingKnowledge = false
    setSubmission({ key, session, phase: session ? "submitting" : "creating", goal: objective })
    setNotice("")
    let id = session
    let target = key
    let queueAttempted = false
    let operationId: string | undefined
    const uploaded: UploadedFile[] = []
    try {
      const preview = () => readQueueRow({ id: crypto.randomUUID(), text: draft.trim(), quotes, attachments: files.map(({ name }) => ({ name })) }, {})
      const row = !session && !objective ? preview() : undefined
      const arrival = row && { id: row.id, at: Date.now(), optimistic: true, preview: row }
      if (!session) setStart({ from: route, session, arrival, goal: objective })
      const isCurrent = () => current.current === channel && activePage.current.session === session && activePage.current.project === project && drafts.read(key).text === draft
      if (enabling) { await enabling; if (!isCurrent()) throw new Error("草稿或会话已变化。") }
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
        const resourcesCurrent = needsRules || needsConnectors || changes?.length
          ? deviceSkillLibrary(channel).draftResourcesGuard() : undefined
        const currentDraft = () => {
          const latest = drafts.read(key)
          return isCurrent() && activePage.current.route === route && (!resourcesCurrent || resourcesCurrent()) &&
            (latest.expertId ?? "") === draftExpert &&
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
      for (const [i, entry] of files.entries()) {
        if (!channel.upload || !entry.file || current.current !== channel)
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
      if (awaitingChoice(channel, id)) throw new Error("请先处理会话中的授权或提问。")
      drafts.begin(target, draft, quotes, files, operationId)
      redraw((n) => n + 1)
      if (current.current !== channel) throw new Error("连接已变更。")
      queueAttempted = true
      setSubmission({ key: target, session: id, phase: "submitting" })
      await submitArrival(channel, id, operationId, { text: draft.trim(), quotes, attachments: uploaded })
      drafts.settle(target, true)
      for (const { uploadId } of uploaded)
        void channel
          .request("_monkeyai/uploads/cancel", { sessionId: id, uploadId })
          .catch(() => {})
    } catch (e) {
      if (!id) setStart(undefined)
      if (operationId) setArrivals(prev => prev.filter(a => a.id !== operationId))
      if (queueAttempted) drafts.settle(target, false)
      else
        for (const { uploadId } of uploaded)
          void channel
            .request("_monkeyai/uploads/cancel", { sessionId: id, uploadId })
            .catch(() => {})
      if (objective && id && !preparingResources) {
        setNotice(friendlyError(reason(e)), target)
        return
      }
      setNotice(
        reason(e) +
          (preparingResources || checkingKnowledge ? " 消息未发送，草稿已保留。" : files.length && id && !queueAttempted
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
  const title =
    selectedSession?.title ||
    (session ? "当前会话" : "新会话")
  const headerProject = index?.projects.find(p => p.id === selectedSession?.projectId)?.name ||
    (!selectedSession?.isDefaultWorkspace && selectedSession?.cwd.split(/[\/]/).filter(Boolean).pop())
  const activeSession = sidebar.sessions.find(s => s.id === session)
  const mark = sidebar.marks.get(session)
  const headerStatus = activeSession?.status === "error" ? "出错" : mark === "awaitingApproval" ? "待确认" :
    mark === "awaitingInput" ? "待回复" : activeSession?.status === "running" ? "执行中" : activeSession?.status === "interrupted" ? "已中断" : undefined
  const focusAfterDrawer = useRef(false)
  const [focusRequest, focusComposer] = useState(0)
  const directoryCache = useRef<DeviceDirectorySnapshot | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const [filesView, setFilesView] = useState<{ key: string; open: boolean; target?: FilePanelRequest }>({ key: "", open: false })
  const fileNavigation = useRef(0)
  const filesMounted = !!session && filesView.key === key && !!channel?.download
  const filesOpen = filesMounted && filesView.open
  const filesTrigger = useRef<HTMLButtonElement>(null)
  const taskMenu = useRef<{ open(): void }>(null)
  const background = liveReady && backgroundActivity(liveReady.runningTasks, liveReady.taskSummary ?? selectedSession)
  function showFiles(target?: FilePanelRequest) {
    fileNavigation.current++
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
  function openProjectDialog(source: "sidebar" | "composer" | "folder") {
    if (!channel?.canWrite || current.current !== channel || sending || menuBusy) return
    setProjectDialog({ source, channel, key })
  }
  function startProjectDraft(id?: string) {
    focusAfterDrawer.current = drawer
    select("", id)
    focusComposer((n) => n + 1)
  }
  const nav = (
    <DeviceNavigation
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
      onCreateProject={() => openProjectDialog("sidebar")}
      layout={drawer ? "drawer" : collapsed ? "compact" : "expanded"}
      listVisible={drawer ? menu : !collapsed}
      onToggle={() => (drawer ? setMenu(false) : setCollapsed((v) => !v))}
      marks={sidebar.marks}
      projects={index?.projects || []}
      sessions={sidebar.sessions}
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
        if (id && id === session) {
          setMenu(false)
          return
        }
        select(id, p)
      }}
    />
  )
  const composer = (context?: ComposerTranscript) => (
    <DeviceComposer
      {...context}
      focusRequest={focusRequest}
      key={chatKey}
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
            className="dw-drawer-trigger"
            aria-label="项目和会话"
            title="展开侧栏"
          />
        }
      >
        <HugeiconsIcon
          icon={SidebarLeftIcon}
          size={16}
          strokeWidth={2}
          aria-hidden="true"
        />
      </SheetTrigger>
      {/* 关闭时保留项目展开状态和搜索快捷键。 */}
      <SheetContent
        keepMounted
        side="left"
        className="dw-nav-sheet gap-0"
        showCloseButton={false}
        finalFocus={() =>
          focusAfterDrawer.current ? (editor.current ?? true) : true
        }
      >
        <SheetTitle className="sr-only">项目和会话</SheetTitle>
        {nav}
      </SheetContent>
    </Sheet>
  )
  return (
    <DeviceSkillContext.Provider value={channel}><main className="dw-shell" data-files-open={filesOpen || undefined}>
      {projectDialog && channel === projectDialog.channel && key === projectDialog.key && (
        <DeviceProjectDialog
          device={name}
          pickOnly={projectDialog.source === "folder"}
          initialFolder={selectedProject?.cwd ?? folder}
          read={readFolder}
          canBrowse={!!channel.canBrowseFolders}
          createFolder={channel.canCreateFolders ? async (path, folderName) => {
            if (current.current !== channel) throw new Error("设备连接已更换。")
            const created = await createDeviceFolder(channel, user, machine, path, folderName)
            if (current.current !== channel) throw new Error("设备连接已更换，请重新核对目录。")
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
            if (activePage.current.session !== session || activePage.current.project !== project) return
            if (projectDialog.source === "sidebar") startProjectDraft(id)
            else update({ destination: id, folder: undefined })
          }}
        />
      )}
      <div className="dw-body" ref={body} data-drawer={drawer || undefined}>
        {!drawer && <DeviceSidebarRail compact={collapsed}>{nav}</DeviceSidebarRail>}
        <section className="dw-main" aria-label="会话工作区">
          {!session && drawerNav}
          {session && (
            <header className="dw-chat-header">
              {drawerNav}
              <div className="flex min-w-0 flex-1 items-center gap-2">
                {headerProject && headerProject !== title && <><span className="max-w-[min(35%,12rem)] truncate text-xs text-muted-foreground" title={selectedSession?.cwd}>{headerProject}</span><span aria-hidden="true" className="text-muted-foreground/40">/</span></>}
                <h2 className="min-w-0 font-medium" title={headerProject === title ? selectedSession?.cwd : title}>{title}</h2>
                {headerStatus && <Badge variant="secondary" role="status" className="ml-1 h-6 gap-1.5 px-2 font-normal text-muted-foreground">
                  <span aria-hidden="true" className={"size-2 shrink-0 rounded-full " + (headerStatus === "出错" ? "bg-red-500" : headerStatus === "执行中" ? "bg-blue-500" : headerStatus === "已中断" ? "bg-zinc-400" : "bg-amber-500")} />
                  {headerStatus}
                </Badge>}
              </div>
              <div className="flex shrink-0 items-center gap-2">
              {background && <DeviceBackgroundMenu key={session} ref={taskMenu} activity={background} />}
              {channel?.download && (
                <Button ref={filesTrigger} variant="ghost" size="icon" className="size-7 rounded-md text-muted-foreground aria-expanded:bg-muted" aria-expanded={filesOpen}
                  aria-label={filesOpen ? "关闭工作区文件" : "打开工作区文件"} title={filesOpen ? "关闭工作区文件" : "打开工作区文件"} onClick={() => filesOpen ? returnToChat() : showFiles(filesView.key === key ? filesView.target : undefined)}>
                  <HugeiconsIcon icon={Folder01Icon} size={16} aria-hidden="true" />
                </Button>
              )}
              </div>
            </header>
          )}
          {(connectionIssue || unacknowledged || (attempt > 0 && status.phase === "connecting")) && (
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
                <Button size="sm" variant="ghost" onClick={() => {
                  setUnacknowledged(false)
                  setStatus(starting)
                  retry((n) => n + 1)
                }}>重新连接</Button>
              )}
            </div>
          )}
          <QueueRecovery
            drafts={drafts}
            user={user}
            machine={machine}
            channel={channel}
            open={select}
            changed={() => redraw((n) => n + 1)}
            submitting={submission?.phase !== "compacting" ? submission?.session : undefined}
          />
          {session || first ? (
            <>
              <DeviceConversation
                transcripts={transcripts}
                arrivals={first?.arrival ? [first.arrival] : localArrivals}
                onSettled={settleArrivals}
                uploadDetail={localAction?.phase === "uploading" ? localAction.detail : undefined}
                queueDispatch={queueDispatch}
                onViewSource={viewSource}
                fileActions={fileActions}
                renderComposer={composer}
                cwd={selectedSession?.cwd}
                onTrust={
                  channel?.canWrite && config?.mode && config.mode !== "bypassPermissions" &&
                  !configuring && !sending && revisionSeen !== undefined
                    ? () => changeOption({ mode: "bypassPermissions" }, true)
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
          )}
        </section>
      </div>
      {filesMounted && channel?.download && (
        <DeviceFilesPanel key={key} session={session} channel={channel}
          target={filesView.target} onTarget={showFiles} fileActions={fileActions}
          open={filesOpen} download={channel.download} onReturnToChat={returnToChat} />
      )}
    </main></DeviceSkillContext.Provider>
  )
}
