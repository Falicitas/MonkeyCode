import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
  type ReactNode,
} from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"
import { GoalIcon, GoalPanel, type GoalControl } from "./device-goal"
import { ArrowUp02Icon, Cancel01Icon, Maximize01Icon, Minimize01Icon, StopIcon, Tick02Icon } from "@hugeicons/core-free-icons"
import "./device-composer.css"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import type { PlanStep } from "@/lib/device-workspace"
import type { ComposerKnowledge } from "@/lib/composer-knowledge"
import { ComposerKnowledgeMenu } from "./composer-knowledge-picker"
import type { DeviceChannel } from "@/lib/device-connection"
import { DeviceQueue, type QueueActions, type QueueDispatch, type QueueEdit } from "./device-queue"
import type { ChatArrival } from "./device-queue-row"
import { DeviceTaskPlan } from "./device-task-plan"
import { ComposerQuote } from "./composer-quotes"
import { ComposerFile } from "./composer-file"
import type { ChatFileActions } from "./device-chat-files"
import { validateFile, type DraftFile } from "@/lib/device-uploads"
import type { MessageQuote } from "@/lib/device-message-quotes"
import { DeviceModelPicker } from "./device-model-picker"
import { insertSkill, leadingCommand, slashQuery, type ComposerSkill, type DraftSkill, type SkillChoices } from "@/lib/device-skills"
import { useComposerSkillPlacement } from "./use-composer-skill-placement"
import { WorkspaceSettings } from "./workspace-settings"
import { useComposerExperts } from "./composer-experts"
import { ComposerRules } from "./composer-rules"
import { ComposerConnectors, type ChangeConnector } from "./composer-connectors"
import { useConnectorAccess } from "./composer-connector-access"
import type { ConnectorChange, ConnectorRecovery } from "@/lib/device-connectors"
import type { ConnectorClient } from "@/lib/workspace-connectors"
import type { PendingQuestion } from "@/lib/device-interactions"
import type { RuleChoices } from "@/lib/device-rules"
import { expertFailure } from "@/lib/device-experts"
import { ComposerSkillPicker, type SkillPickerKeys } from "./composer-skill-picker"
import { deviceSkillLibrary } from "@/lib/device-skill-library"
import {
  newModelSelection,
  type NewModelDraft,
  type Selection,
} from "@/lib/device-models"
import { useDeviceModelCatalog } from "./use-device-model-catalog"
import {
  ComposerTools,
  PermissionControl,
} from "./composer-controls"
import type { ComposerConfig } from "@/lib/device-composer-options"
import { pauseTurnGoal, stopTarget, stopTurn, type Turn } from "@/lib/device-turn"
import { activityLabels, composerActivity, type Awaiting, type SubmissionPhase } from "@/lib/device-composer-state"

type StopAttempt = {
  channel: DeviceChannel
  id: string
  goal: boolean
  result: "waiting" | "unknown" | Awaited<ReturnType<typeof stopTurn>>
}
const stopFeedback = {
  waiting: "正在请求设备停止所选轮次…",
  stopped: "",
  expired: "所选轮次已不再运行，未停止其他轮次。",
  notStopped: "设备匹配到所选轮次，但未确认停止。",
  unknown: "停止结果未确认，请核对会话状态。",
}

const touchQuery = "(pointer: coarse)"
function watchTouch(callback: () => void) {
  const media = matchMedia(touchQuery)
  media.addEventListener("change", callback)
  return () => media.removeEventListener("change", callback)
}
const touchInput = () => matchMedia(touchQuery).matches
const noSkillUpdates = () => () => {}
const noSkillVersion = () => 0
const ignoreActiveSkill = () => {}

export type ComposerTranscript = {
  connectorRequest?: PendingQuestion
  connectorRecovery?: ConnectorRecovery
  opening?: boolean
  queueSource?: DeviceChannel
  onQueueRead?: () => void
  inputHistory?: readonly string[]
  replyActive?: boolean
  hasInputStage?: boolean
  submittingInChat?: boolean
  toolProgress?: string
  awaiting?: Awaiting
  syncing?: boolean
}

export function DeviceComposer({
  focusRequest,
  session,
  opening,
  queueSource,
  onQueueRead,
  inputHistory,
  replyActive,
  hasInputStage,
  submittingInChat,
  toolProgress,
  awaiting,
  syncing,
  project,
  projectUnavailable,
  workspaceControl,
  controlsChannel,
  choice,
  onRecoverExpert,
  optionsDisabled,
  configuring,
  onOption,
  onModelConfirmed,
  draft,
  editor: input,
  quotes,
  files,
  onFiles,
  onRemoveFile,
  onAuthorizeFiles,
  attachmentIssue,
  quoteLimit,
  onViewSource,
  onRemoveQuote,
  onDraft,
  onPickSkill,
  onAuthorizeSkills,
  skillChoices,
  ruleChoices,
  onClearRules,
  connectorApi,
  connectorChoices,
  connectorRequest,
  connectorRecovery,
  onConnector,
  onClearConnectors,
  onResumeConnector,
  onSkillChoice,
  knowledge,
  onSend,
  disabled,
  sending,
  submission,
  uploadDetail,
  compacting,
  onCompact,
  expertSwitchPending,
  pending,
  notice,
  queueChannel,
  arrivals,
  dispatch,
  onDispatch,
  fileActions,
  turn,
  goalControl,
  plan,
  taskStatus,
  background,
}: ComposerTranscript & {
  focusRequest: number
  session: string
  project: string
  projectUnavailable: boolean
  workspaceControl: ReactNode
  controlsChannel?: DeviceChannel
  choice?: ComposerConfig
  onRecoverExpert: () => void
  optionsDisabled: boolean
  configuring: boolean
  onOption: (change: { mode: string } | { expertId: string } | { ruleId: string; enabled: boolean }) => void
  onModelConfirmed: (next: NonNullable<Turn["modelState"]>) => void
  draft: string
  editor: RefObject<HTMLTextAreaElement | null>
  quotes: MessageQuote[]
  files: DraftFile[]
  onFiles: (files: File[]) => void
  onRemoveFile: (id: string) => void
  onAuthorizeFiles?: () => void
  attachmentIssue: string
  quoteLimit: number
  onViewSource: (q: MessageQuote) => void
  onRemoveQuote: (id: string) => void
  onDraft: (text: string) => void
  onPickSkill: (text: string, skill: DraftSkill) => void
  onAuthorizeSkills: () => void
  skillChoices?: SkillChoices
  ruleChoices?: RuleChoices
  onClearRules: () => void
  connectorApi: ConnectorClient
  connectorChoices?: ConnectorChange[]
  onConnector: ChangeConnector
  onClearConnectors: () => void
  onResumeConnector: (onStart: () => void) => Promise<void>
  knowledge: ComposerKnowledge
  onSkillChoice: (id: string, enabled: boolean) => void
  onSend: (selection?: Selection, enabling?: Promise<void>) => void
  disabled: boolean
  sending: boolean
  submission?: SubmissionPhase
  uploadDetail?: string
  compacting: boolean
  onCompact: () => void
  expertSwitchPending: boolean
  pending?: string
  notice: string
  queueChannel?: DeviceChannel
  arrivals: readonly ChatArrival[]
  dispatch?: QueueDispatch
  onDispatch: (value: QueueDispatch | undefined) => void
  fileActions?: ChatFileActions
  turn?: Turn
  goalControl: GoalControl
  plan?: PlanStep[]
  taskStatus?: string
  background?: ReactNode
}) {
  const hint = useId()
  const { t } = useTranslation("goal")
  const picker = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const hasInput = !!draft.trim() || !!files.length
  const mobile = useSyncExternalStore(watchTouch, touchInput)
  const composing = useRef(false)
  const [expanded, setExpanded] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const toggleExpanded = (value: boolean) => {
    setExpanded(value)
    input.current?.focus({ preventScroll: true })
  }
  const queue = useRef<QueueActions>(null)
  const [edit, setEdit] = useState<QueueEdit>()
  const armed = goalControl.armed && !edit
  const currentGoal = goalControl.goal?.is_current ? goalControl.goal : undefined
  const home = !session && !submittingInChat
  const previewingFiles = !!submission && submittingInChat && files.length > 0
  const inputText = edit?.text ?? (previewingFiles ? "" : draft)
  const skillList = useId()
  const library = useMemo(() => controlsChannel?.skillConfig && controlsChannel.canWrite ? deviceSkillLibrary(controlsChannel) : undefined, [controlsChannel])
  const skillVersion = useSyncExternalStore(library?.subscribe ?? noSkillUpdates, library?.snapshot ?? noSkillVersion)
  const [actionsOpen, setActionsOpen] = useState(false)
  const connectors = useMemo(() => library?.connectors(session,choice?.expertId??"",connectorChoices,choice?.revision),[library,session,choice?.expertId,choice?.revision,connectorChoices,skillVersion])
  const experts = useComposerExperts(library, session, choice?.expertId ?? "", choice?.revision, connectors)
  const rules = useMemo(() => library?.rules(session, choice?.expertId ?? "", ruleChoices, choice?.revision), [library, session, choice?.expertId, choice?.revision, ruleChoices, skillVersion])
  const hasDraftRules = !session && !!Object.keys(ruleChoices ?? {}).length
  const refreshRules = () => { void library?.refreshRules(session).catch(() => {}) }
  const skills = useMemo(() => library?.view(session, choice?.expertId ?? "", skillChoices), [library, session, choice?.expertId, skillChoices, skillVersion])
  const skillKeys = useRef<SkillPickerKeys>(null)
  const [skillActive, setSkillActive] = useState<string>()
  const [cursor, setCursor] = useState<[number, number]>([0, 0])
  const [focused, setFocused] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [manageSkills, setManageSkills] = useState(false)
  const [settings, setSettings] = useState<"skills" | "experts" | "connectors" | "rules" | "knowledge">()
  const canBrowseSkills = !!controlsChannel?.canWrite && !edit
  const skillsAllowed = canBrowseSkills && !sending && pending === undefined && !awaiting && !expertSwitchPending && !configuring && !optionsDisabled
  const query = skillsAllowed && focused && !dismissed ? slashQuery(draft, ...cursor, goalControl.available) : null
  const manage = canBrowseSkills && manageSkills
  const skillOpen = query !== null || manage
  // 专家和连接器也依赖资源目录，首屏同步期间只在打开菜单时提前加载。
  const needsResources = !syncing || skillOpen || actionsOpen
  useEffect(() => {
    if (needsResources) return library?.watch(session, choice?.revision)
  }, [library, session, choice?.revision, needsResources])
  useEffect(() => {
    if (!skillOpen) return
    const leave = (event: Event) => {
      if (event.target instanceof Node && !form.current?.contains(event.target)) { setDismissed(true); setManageSkills(false) }
    }
    document.addEventListener("pointerdown", leave, true); document.addEventListener("focusin", leave, true)
    return () => { document.removeEventListener("pointerdown", leave, true); document.removeEventListener("focusin", leave, true) }
  }, [skillOpen])
  const skillPlacement = useComposerSkillPlacement(form, skillOpen, expanded)
  const skillTarget = useMemo(() => ({}), [library, session, project, choice?.expertId])
  const currentSkillTarget = useRef<object | null>(null)
  const enabling = useRef<Promise<void> | undefined>(undefined)
  const [skillIssue, setSkillIssue] = useState("")
  useLayoutEffect(() => {
    currentSkillTarget.current = skillTarget; enabling.current = undefined; setSkillIssue("")
    return () => { currentSkillTarget.current = null }
  }, [skillTarget])
  function closeSkills() { setManageSkills(false); setDismissed(true); input.current?.focus({ preventScroll: true }) }
  function armGoal(fromCommand = false) {
    closeSkills()
    setBrowsing(null)
    goalControl.arm(fromCommand && query !== null
      ? draft.slice(cursor[0]).trimStart()
      : draft.replace(/^\s*\/goal(?:\s+|$)/u, ""))
  }
  function exitGoal() {
    goalControl.exit()
    input.current?.focus({ preventScroll: true })
  }
  function positionEditor(next: string, caret: number, selected?: DraftSkill) {
    if (selected) onPickSkill(next, selected)
    else onDraft(next)
    setDismissed(!!selected); setCursor([caret, caret])
    requestAnimationFrame(() => {
      const el = input.current
      if (!el || el.value !== next) return
      el.focus({ preventScroll: true }); el.setSelectionRange(caret, caret)
    })
  }
  function openSkills() {
    setManageSkills(false)
    const token = leadingCommand(draft)
    if (token || draft.startsWith("/ ") || draft === "/") positionEditor(draft, draft.indexOf("/") + token.length + 1)
    else positionEditor(draft ? "/ " + draft : "/", 1)
  }
  async function chooseSkill(skill: ComposerSkill, stillPicking: () => boolean) {
    if (!library || !skillsAllowed) return
    const current = () => currentSkillTarget.current === skillTarget && !controlsChannel?.connectionSignal?.aborted
    const insert = (text: string, selected: DraftSkill) => positionEditor(insertSkill(text, selected.command), selected.command.length + 2, selected)
    setSkillIssue("")
    if (skill.command) insert(draft, { id: skill.id, command: skill.command })
    if (skill.command && skill.enabled && !skill.prepareId) return
    // 已知命令立即插入；连续启用按顺序写同一会话，提交只等最后一项，不重复写入。
    const previous = enabling.current
    const task = (previous ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (!current()) throw new Error("会话已切换。")
      const resolved = await library.prepare(session, choice?.expertId ?? "", skillChoices, skill, onSkillChoice, current)
      const text = input.current?.value
      if (!skill.command && current() && stillPicking() && text !== undefined && text.trimStart().startsWith("/") && leadingCommand(text) === leadingCommand(draft)) insert(text, resolved)
    })
    enabling.current = task
    try { await task } catch (error) {
      if (current() && !stillPicking()) setSkillIssue(error instanceof Error ? error.message : "设备未能准备技能，草稿已保留。")
      throw error
    } finally { if (enabling.current === task) enabling.current = undefined }
  }
  const hasEditorHeader = !!edit || (!previewingFiles && (!!quotes.length || !!files.length))
  const queueState =
    dispatch?.channel === queueChannel && dispatch?.session === session
      ? dispatch
      : undefined
  const activeDispatch = queueState?.submitting ? queueState : undefined
  const [editIssue, setEditIssue] = useState("")
  useEffect(() => setEditIssue(""), [edit?.editId])
  const kept = edit?.original.parts.filter(p => p.kind === "file" && !edit.removed.includes(p.file.target)) ?? []
  function addFiles(incoming: File[]) {
    if (!edit) return onFiles(incoming)
    if (!incoming.length || sending || pending !== undefined || queueState?.editLocked) return
    const limits = queueChannel?.uploads
    if (attachmentIssue || !limits || !queueChannel.fileGrant) {
      setEditIssue(attachmentIssue || "当前连接不能上传附件。")
      return
    }
    try {
      if (incoming.length + edit.files.length > 32) throw new Error("一次最多添加 32 个附件。")
      const added = incoming.map(file => {
        validateFile(file, limits)
        return { id: crypto.randomUUID(), name: file.name, size: file.size, file }
      })
      setEdit({ ...edit, files: [...edit.files, ...added] })
      setEditIssue("")
    } catch (error) {
      setEditIssue(error instanceof Error ? error.message : "无法添加附件。")
    }
  }
  const [modelBusy, setModelBusy] = useState(false)
  const inputBlocked = !!awaiting || expertSwitchPending
  const recovery = choice?.mode === "plan" ? undefined : connectorRecovery
  const accessScope = useMemo(()=>({}),[skillTarget,connectorRequest,recovery?.call])
  const access = useConnectorAccess({library,view:connectors,session,request:connectorRequest,recovery,change:onConnector,scope:accessScope,
    disabled:!!(optionsDisabled||syncing||configuring||modelBusy||sending||compacting||expertSwitchPending||edit||awaiting&&!connectorRequest),
    manage:()=>setSettings("connectors"),refreshExpert:()=>{if(choice?.expertId)void experts.refresh()},resume:onResumeConnector,authorize:onAuthorizeSkills})
  const canSend = !syncing && !inputBlocked && !experts.blocked && !access.blocked &&
    !connectors?.writing && !connectors?.unconfirmed && !rules?.writing && !rules?.unconfirmed &&
    !modelBusy && !configuring && !queueState?.editingBusy &&
    (edit ? !!queueState?.canSaveEdit : !disabled && !knowledge.sendIssue)
  function submit(fromPlainEnter = false) {
    if (!canSend || composing.current || (skillOpen && !fromPlainEnter)) return
    if (edit) queue.current?.save()
    else onSend(selection, enabling.current)
  }
  const running = turn?.status === "running" || !!activeDispatch
  // 状态推送可早于包含执行 ID 的历史快照；只用于显示，停止动作仍校验原快照里的目标。
  const displayStatus = taskStatus ?? turn?.status
  const displayRunning = displayStatus === "running" || !!activeDispatch
  const skillReadOnlyHint = displayRunning ? "本轮回复结束或停止后，可修改设置。"
    : configuring || modelBusy ? "正在应用设置，完成后可修改。"
    : !skillsAllowed || compacting || queueState?.editingBusy ? "当前操作完成后，可修改设置。" : undefined
  const recallEnabled = !!(
    queueChannel?.canWrite &&
    inputHistory?.length &&
    queueState &&
    !queueState.hasMessages &&
    !activeDispatch &&
    !sending &&
    pending === undefined &&
    !files.length &&
    !configuring &&
    !inputBlocked && !modelBusy && !edit && !queueState.editingBusy &&
    !quotes.length
  )
  const [browsing, setBrowsing] = useState<{
    entries: readonly string[]
    index: number
    channel: DeviceChannel
  } | null>(null)
  if (
    browsing &&
    (!recallEnabled ||
      browsing.channel !== queueChannel ||
      draft !== browsing.entries[browsing.index])
  )
    setBrowsing(null)
  const [attempt, setAttempt] = useState<StopAttempt>()
  const stopLock = useRef(false)
  const catalog = useDeviceModelCatalog(controlsChannel)
  const [modelDraft, setModelDraft] = useState<NewModelDraft>({})
  const selection = session
    ? undefined
    : newModelSelection(catalog.models, { ...modelDraft, model: modelDraft.model ?? experts.view.listed?.model })
  function changeModelDraft(change: Selection) {
    const model = change.model ?? selection?.model
    setModelDraft((prior) => ({
      ...prior,
      ...(change.model || change.thinking ? { model } : {}),
      ...(model && change.thinking
        ? { depths: { ...prior.depths, [model]: change.thinking } }
        : {}),
      ...(change.mediaModels
        ? { mediaModels: { ...prior.mediaModels, ...change.mediaModels } }
        : {}),
    }))
  }
  const target = stopTarget(
    queueChannel,
    session,
    turn,
    activeDispatch?.preparation
  )
  const sameChannel = attempt && attempt.channel === queueChannel
  const goal = queueChannel?.canWrite && running ? turn?.goalPause : undefined
  const targetId = goal ? "goal:" + goal.id + ":" + goal.generation : target?.id
  const canStop = !!targetId && running
  const waiting = sameChannel && attempt.result === "waiting"
  if (sameChannel && !waiting && targetId && attempt.id !== targetId) setAttempt(undefined)
  const handled =
    sameChannel &&
    attempt.id === targetId &&
    (attempt.result === "stopped" || attempt.result === "expired")
  const stopDisabled = !!waiting || !!handled || expertSwitchPending || (!!goal && (sending || configuring || modelBusy))
  async function stop() {
    if (!targetId || !canStop || !queueChannel || (!goal && !target) || stopDisabled || stopLock.current) return
    if (goal && currentGoal) {
      if (goal.id === currentGoal.goal_id && goal.generation === currentGoal.generation) await goalControl.action("pause")
      return
    }
    stopLock.current = true
    const selected = { channel: queueChannel, id: targetId, goal: !!goal }
    setAttempt({ ...selected, result: "waiting" })
    try {
      const result = goal ? await pauseTurnGoal(queueChannel, session, goal) : await stopTurn(queueChannel, session, target!)
      setAttempt({ ...selected, result })
    } catch {
      setAttempt({ ...selected, result: "unknown" })
    } finally {
      stopLock.current = false
    }
  }
  const feedback = attempt && (!targetId || attempt.id === targetId) && (
    attempt.goal ? attempt.result === "unknown" || (attempt.result === "waiting" && !sameChannel)
      ? "未确认目标暂停，请核对目标状态。" : ""
    : attempt.result === "waiting" && !sameChannel ? stopFeedback.unknown : stopFeedback[attempt.result]
  )
  const compositionEnd = useRef(-Infinity)
  useLayoutEffect(() => {
    const el = input.current
    if (el) {
      el.style.height = "auto"
      if (!expanded) el.style.height = el.scrollHeight + "px"
    }
  }, [inputText, expanded, input, hasEditorHeader, armed])
  useEffect(() => {
    if (!mobile && !opening) input.current?.focus({ preventScroll: true })
  }, [session, project, mobile, opening, focusRequest, input, edit?.id])
  const hasPlan = !!plan?.length
  const activity = composerActivity({ awaiting, dispatch: activeDispatch, submission, status: displayStatus, goal: currentGoal, compacting, configuring: configuring || modelBusy })
  const activityLabel = awaiting && syncing ? "正在同步会话…" : activity && activityLabels[activity]
  const backgroundSlot = !displayRunning && background
  const suppressActivity = hasInputStage || (activity === "running" && replyActive) ||
    (submittingInChat && (activity === "uploading" || activity === "preparing" || activity === "running"))
  const toolSummary = !!toolProgress && !suppressActivity
  const label = suppressActivity ? undefined : toolSummary && (!activity || activity === "running") ? toolProgress : activityLabel
  const staticDot = toolSummary ? !displayRunning || activity !== "running" : !!awaiting || activity === "error" || activity === "interrupted"
  const sendBusy = !!submission || (!!session && !!(syncing || compacting || configuring || modelBusy || queueState?.editingBusy))
  const showStop = canStop && !hasInput && !edit && !submission
  const showStopLink = canStop && !goal && !showStop
  const stopLabel = goal ? t("pause") : "停止"
  const stopTitle = stopLabel + (expanded ? "" : " · Esc")
  const sendLabel = armed ? t("start") : edit ? "保存" : home ? "开始" : running ? "加入待发送" : "发送"
  const canSendNext = running && !armed && !edit && !inputBlocked && !sending && !modelBusy && !configuring && !waiting && pending === undefined && !hasInput && !quotes.length && queueState?.canSendNext
  const keyboardHint = syncing ? "正在同步会话…"
    : inputBlocked ? (awaiting ? activityLabel : "专家切换待确认")
    : edit ? (mobile ? "点勾号保存修改" : "Enter 保存修改 · Esc 取消")
    : knowledge.sendIssue ? "可继续编辑草稿，确认选库后再发送"
    : mobile ? (showStop ? "点按钮" + stopLabel : "换行后，点箭头发送。")
    : recallEnabled && !draft ? "↑ 浏览输入历史 · Enter 发送"
    : canSendNext ? "Enter 插队发送下一条待发送消息"
    : running ? "Enter 加入待发送" + (canStop ? " · Esc " + stopLabel : "")
    : "Enter 发送 · Shift Enter 换行"
  const failure = expertFailure(notice)
  const message = failure?.message || notice || skillIssue || knowledge.sendIssue
  const noticeLine = message && (
    <p role="status" className="dw-feedback">
      {message}
      {failure?.section && <Button type="button" variant="link" size="xs" onClick={() => setSettings(failure.section)}>{failure.section === "connectors" ? "管理连接器" : "管理专家"}</Button>}
    </p>
  )
  const permission = (
    <PermissionControl
      mode={choice?.mode}
      disabled={optionsDisabled || configuring || modelBusy}
      home={home}
      onChange={(mode) => onOption({ mode })}
    />
  )
  const footer = (
    <div className={home ? "dc-composer-footer dc-environment" : "dc-composer-footer"}>
      {home && workspaceControl}
      <p
        id={hint}
        className={awaiting && label && !backgroundSlot && !browsing && !expanded ? "sr-only" : "dw-footnote"}
        data-browsing={!!browsing || undefined}
        data-warning={(home && projectUnavailable) || undefined}
      >
        {home && projectUnavailable
          ? "项目目录不可用，请选择其他工作区。"
          : browsing
            ? "历史 " +
              (browsing.index + 1) +
              "/" +
              browsing.entries.length +
              " · ↑ 更早 · ↓ " +
              (browsing.index ? "更新" : "返回空草稿")
            : expanded
              ? "Esc 收起输入框"
              : keyboardHint}
      </p>
      {home && permission}
    </div>
  )
  return (
    <>
      {access.dialog}
      {settings && <WorkspaceSettings startAt={settings} onClose={() => { if (settings === "connectors") access.refresh(); setSettings(undefined); requestAnimationFrame(() => input.current?.focus({ preventScroll: true })) }} />}
      {!!session && experts.view.deleted && <p role="status" className="mb-2 text-sm text-muted-foreground">当前选择的专家已被删除</p>}
      {(backgroundSlot || hasPlan || label || showStopLink) && (
        <div className="dc-composer-status" inert={expanded}>
          <div className="dc-composer-status-content">
            {backgroundSlot || (hasPlan ? (
              <DeviceTaskPlan
                key={displayRunning ? "running" : "rest"}
                plan={plan}
                running={displayRunning}
                activity={activity === "running" || activity === "configuring" ? undefined : activityLabel}
              />
            ) : label && (
              <div className="dc-composer-activity" data-activity={activity} data-tool-summary={toolSummary || undefined} role="status" aria-live="polite" aria-atomic="true">
                {staticDot && <span className={toolSummary ? "dc-plan-dot" : "dc-composer-dot"} aria-hidden="true" />}
                <span className={!toolSummary && !staticDot && activity !== "running" ? "dc-activity-verb" : undefined} title={activity === "uploading" ? uploadDetail || label : label}>
                  {label}
                </span>
              </div>
            ))}
          </div>
          {showStopLink && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="dc-stop-link"
              disabled={stopDisabled}
              title={stopTitle}
              onClick={() => void stop()}
            >
              <HugeiconsIcon icon={StopIcon} size={12} aria-hidden="true" />
              停止
            </Button>
          )}
        </div>
      )}
      {expanded && (
        <div
          className="dc-scrim"
          aria-hidden="true"
          onClick={() => toggleExpanded(false)}
        />
      )}
      <form
        ref={form}
        data-expanded={expanded || undefined}
        data-skill-open={skillOpen || undefined}
        aria-label={expanded ? "展开的任务输入框" : "任务输入框"}
        onKeyDown={(e) => {
          if (
            !expanded ||
            e.defaultPrevented ||
            !form.current?.contains(e.target as Node) ||
            composing.current ||
            e.nativeEvent.isComposing ||
            e.keyCode === 229
          )
            return
          if (e.key === "Escape") {
            if (
              form.current.querySelector(
                '[aria-haspopup="menu"][aria-expanded="true"]'
              )
            )
              return
            e.preventDefault()
            toggleExpanded(false)
          }
          if (e.key === "Tab") {
            const els = Array.from(
              form.current.querySelectorAll<HTMLElement>(
                'button:not(:disabled),textarea:not(:disabled),summary,[tabindex="0"]'
              )
            ).filter((el) => el.getClientRects().length > 0)
            const edge = e.shiftKey ? els[0] : els.at(-1)
            if (edge === document.activeElement) {
              e.preventDefault()
              ;(e.shiftKey ? els.at(-1) : els[0])?.focus()
            }
          }
        }}
        className="dw-composer"
        onDragEnter={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return
          e.preventDefault()
          dragDepth.current++
          setDragging(true)
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault()
            e.dataTransfer.dropEffect =
              armed || (edit && queueState?.editLocked) || attachmentIssue || sending || pending !== undefined
                ? "none"
                : "copy"
          }
        }}
        onDragLeave={(e) => {
          if (!dragDepth.current) return
          e.preventDefault()
          if (--dragDepth.current === 0) setDragging(false)
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return
          e.preventDefault()
          dragDepth.current = 0
          setDragging(false)
          addFiles(Array.from(e.dataTransfer.files))
        }}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {!home && noticeLine}
        {access.feedback}
        {rules?.unconfirmed && <div role="status" className="dw-feedback flex items-center gap-2">会话规则待确认，已暂停发送。<Button type="button" size="xs" variant="link" loading={rules.loading} onClick={refreshRules}>重新确认</Button></div>}
        {expertSwitchPending ? <div role="status" className="dw-feedback flex flex-wrap items-center gap-2">上次专家切换的结果尚未确认。确认状态前暂停发送。
          <Button type="button" variant="outline" size="xs" loading={configuring} disabled={!controlsChannel?.canWrite} onClick={onRecoverExpert}>重新确认</Button>
        </div> : experts.checking ? <p role="status" className="dw-feedback">正在核对专家资源…</p> : !session && experts.problem && <div role="status" className="dw-feedback flex flex-wrap items-center gap-2">
          <span>{experts.problem}</span>
          <Button type="button" size="xs" variant="link" onClick={() => setSettings(experts.repair ? "connectors" : "experts")}>{experts.repair ? "管理连接器" : "管理专家"}</Button>
          <Button type="button" size="xs" variant="link" loading={experts.loading} onClick={() => void experts.refresh()}>刷新</Button>
          <Button type="button" size="xs" variant="outline" disabled={optionsDisabled || displayRunning || configuring || modelBusy || inputBlocked} onClick={() => onOption({expertId:""})}>改用通用助理</Button>
        </div>}
        {skillOpen && controlsChannel && <ComposerSkillPicker key={JSON.stringify([session, project, choice?.expertId, manage])} keys={skillKeys} id={skillList}
          channel={controlsChannel} session={session} query={query ?? ""} style={skillPlacement}
          library={library} view={skills} manage={manage} choices={skillChoices} onChoice={onSkillChoice} onUseCommand={openSkills}
          readOnlyHint={manage ? skillReadOnlyHint : undefined} onManage={() => { setManageSkills(false); setDismissed(true); setSettings("skills") }}
          onSelectSkills={() => { setDismissed(true); setManageSkills(true) }}
          onActive={setSkillActive} onAuthorize={onAuthorizeSkills} onDismiss={closeSkills}
          onGoal={!manage && goalControl.available ? () => armGoal(true) : undefined}
          onChoose={chooseSkill} onCompact={() => positionEditor(insertSkill(draft, "compact"), 9)} />}
        {goalControl.goal && <GoalPanel key={goalControl.goal.goal_id} goal={goalControl.goal}
          disabled={!queueChannel?.canWrite || sending || configuring || modelBusy || expertSwitchPending}
          busy={goalControl.busy} action={goalControl.action} />}
        <div className="dw-frame">
          <input
            type="file"
            multiple
            hidden
            ref={picker}
            aria-label="选择附件"
            onChange={(e) => {
              addFiles(Array.from(e.currentTarget.files ?? []))
              e.currentTarget.value = ""
            }}
          />
          {queueSource && (
            <DeviceQueue
              key={session}
              ref={queue}
              edit={edit}
              onEdit={setEdit}
              channel={queueSource}
              onRead={onQueueRead}
              arrivals={arrivals}
              session={session}
              blocked={queueSource !== queueChannel || sending || pending !== undefined || expertSwitchPending}
              running={running}
              fileActions={fileActions}
              onViewSource={(q) => { setExpanded(false); onViewSource(q) }}
              onDispatch={onDispatch}
            />
          )}
          <div className="dc-editor" data-with-header={hasEditorHeader || undefined} data-goal-armed={armed || undefined}>
            {dragging && (
              <div className="dc-file-drop" aria-hidden="true">
                {armed ? t("noAttachments") : attachmentIssue || "松开以添加附件"}
              </div>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="dc-expand"
              aria-label={expanded ? "收起输入框" : "展开输入框"}
              title={expanded ? "收起输入框" : "展开输入框"}
              aria-expanded={expanded}
              onClick={() => toggleExpanded(!expanded)}
            >
              <HugeiconsIcon
                icon={expanded ? Minimize01Icon : Maximize01Icon}
                size={14}
                strokeWidth={1.6}
                className="size-3.5"
                aria-hidden="true"
              />
            </Button>
            {edit && <div className="dc-editing" role="status">
              <span>编辑待发送消息{edit.original.quoted ? " · 保留引用" : ""}</span>
              <Button type="button" size="icon-xs" variant="ghost" aria-label="取消编辑" title="取消编辑"
                disabled={!queueState?.canCancelEdit}
                onClick={() => queue.current?.cancel()}>
                <HugeiconsIcon icon={Cancel01Icon} size={13} aria-hidden="true" />
              </Button>
            </div>}
            {edit && (!!kept.length || !!edit.files.length || editIssue) && (
              <div className="dq-quotes" aria-label="待发送消息的附件">
                {kept.map((part, index) => part.kind === "file" && (
                  <div key={index} className="dq-quote" title={part.file.title}>
                    <span className="dq-quote-title flex-1">{part.file.title}</span>
                    {edit.original.removable && <button type="button" className="dq-quote-remove"
                      disabled={queueState?.editLocked} aria-label={"移除附件：" + part.file.title}
                      onClick={() => setEdit({ ...edit, removed: [...edit.removed, part.file.target] })}>×</button>}
                  </div>
                ))}
                {edit.files.map(f => <ComposerFile key={f.id} entry={f} disabled={!!queueState?.editLocked}
                  onRemove={() => { setEdit({ ...edit, files: edit.files.filter(item => item !== f) }); setEditIssue("") }} />)}
                {editIssue && <span role="alert" className="dq-quote-warning">{editIssue}</span>}
              </div>
            )}
            {!edit && hasEditorHeader && (
              <div className="dq-quotes" aria-label="已添加的附件与引用">
                {files.map((f) => (
                  <ComposerFile
                    key={f.id}
                    entry={f}
                    disabled={sending}
                    onRemove={() => onRemoveFile(f.id)}
                  />
                ))}
                {files.some((f) => !f.file) && (
                  <p className="dq-quote-warning" role="status">
                    刷新后需重新选择原文件，或移除附件后发送。
                  </p>
                )}
                {quotes.map((q) => (
                  <ComposerQuote
                    key={q.messageId}
                    quote={q}
                    disabled={sending}
                    onRemove={() => onRemoveQuote(q.messageId)}
                    onViewSource={() => {
                      setExpanded(false)
                      onViewSource(q)
                    }}
                  />
                ))}
                {quotes.length > quoteLimit && (
                  <p className="dq-quote-warning" role="status">
                    当前连接不支持发送这些引用。引用和草稿已保留。
                  </p>
                )}
              </div>
            )}
            {armed && <Button type="button" variant="ghost" size="xs" className="dc-goal-prefix" aria-pressed="true"
              aria-label={t("exitMode")} title={t("exitMode")} disabled={sending} onClick={exitGoal}>
              <GoalIcon /><span>{t("label")}</span><HugeiconsIcon icon={Cancel01Icon} size={12} aria-hidden="true" />
            </Button>}
            <textarea
              ref={input}
              rows={2}
              aria-label={armed ? t("label") : edit ? "编辑待发送消息" : "任务内容"}
              aria-describedby={hint}
              aria-autocomplete="list"
              aria-controls={skillOpen ? skillList : undefined}
              aria-activedescendant={skillOpen && !manage ? skillActive : undefined}
              placeholder={armed ? t("placeholder") : home ? "描述你想完成的任务…" : "继续这条会话…"}
              value={inputText}
              readOnly={queueState?.editingBusy || goalControl.starting || (sending && (!session || !!files.length))}
              onPaste={(e) => {
                const pasted = Array.from(e.clipboardData.files)
                if (pasted.length) {
                  e.preventDefault()
                  addFiles(pasted)
                }
              }}
              enterKeyHint={mobile ? "enter" : undefined}
              onCompositionStart={() => {
                composing.current = true
              }}
              onCompositionEnd={() => {
                composing.current = false
                compositionEnd.current = performance.now()
              }}
              onPointerDown={() => { setBrowsing(null); if (manage) { setManageSkills(false); setDismissed(true) } }}
              onFocus={() => setFocused(true)}
              onSelect={e => setCursor([e.currentTarget.selectionStart, e.currentTarget.selectionEnd])}
              onBlur={e => {
                setBrowsing(null)
                if (!(e.relatedTarget instanceof Element && e.relatedTarget.closest("[data-skill-picker]"))) setFocused(false)
              }}
              onChange={(e) => {
                setBrowsing(null)
                setManageSkills(false)
                setDismissed(false); setCursor([e.currentTarget.selectionStart, e.currentTarget.selectionEnd])
                if (edit) setEdit({ ...edit, text: e.target.value })
                else onDraft(e.target.value)
              }}
              onKeyDown={(e) => {
                if (
                  e.defaultPrevented ||
                  composing.current ||
                  e.nativeEvent.isComposing ||
                  e.keyCode === 229 ||
                  performance.now() - compositionEnd.current <= 50
                )
                  return
                const modified =
                  e.altKey || e.ctrlKey || e.metaKey || e.shiftKey
                if (!modified && skillOpen && skillKeys.current?.handle(e.key)) { e.preventDefault(); return }
                if (skillOpen && e.key === "Enter" && !modified) setDismissed(true)
                const field = e.currentTarget
                if (
                  browsing &&
                  (modified ||
                    field.selectionStart !== draft.length ||
                    field.selectionEnd !== draft.length ||
                    [
                      "ArrowLeft",
                      "ArrowRight",
                      "Home",
                      "End",
                      "PageUp",
                      "PageDown",
                    ].includes(e.key))
                ) {
                  setBrowsing(null)
                } else if (
                  recallEnabled &&
                  queueChannel &&
                  inputHistory &&
                  !modified &&
                  (e.key === "ArrowUp" || e.key === "ArrowDown") &&
                  (browsing || (!draft && e.key === "ArrowUp"))
                ) {
                  if (e.repeat && !browsing) return
                  e.preventDefault()
                  if (e.repeat) return
                  // 进入时固定快照，实时回复或翻页不会挪动正在浏览的条目。
                  const entries = browsing?.entries ?? inputHistory
                  const i = browsing?.index ?? -1
                  const index =
                    e.key === "ArrowUp"
                      ? Math.min(i + 1, entries.length - 1)
                      : i - 1
                  setBrowsing(
                    index < 0 ? null : { entries, index, channel: queueChannel }
                  )
                  onDraft(index < 0 ? "" : entries[index])
                  return
                }
                if (e.key === "Escape" && dragging) {
                  e.preventDefault()
                  if (!e.repeat) { dragDepth.current = 0; setDragging(false) }
                  return
                }
                if (e.key === "Escape" && expanded) {
                  e.preventDefault()
                  if (!e.repeat) toggleExpanded(false)
                  return
                }
                if (e.key === "Escape" && edit) {
                  e.preventDefault()
                  if (!e.repeat) queue.current?.cancel()
                  return
                }
                if (e.key === "Escape" && armed) {
                  e.preventDefault()
                  if (!e.repeat && !sending) exitGoal()
                  return
                }
                if (e.key === "Escape" && canStop && !stopDisabled) {
                  e.preventDefault()
                  if (!e.repeat) void stop()
                  return
                }
                if (!mobile && e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault()
                  if (e.repeat) return
                  if (canSendNext) queue.current?.next()
                  else submit(!manage)
                }
              }}
            />
          </div>
          <div className="dw-tools" data-actions-open={actionsOpen || undefined}>
            <ComposerTools
              onActionsOpen={setActionsOpen}
              connectorCount={connectors && !connectors.error ? connectors.connections.filter(c=>c.selected).length : undefined}
              connectorPanel={canBrowseSkills ? close => <ComposerConnectors
                key={JSON.stringify([session,project,choice?.expertId])} view={connectors} library={library} session={session} api={connectorApi}
                hint={skillReadOnlyHint || (running || syncing ? "当前操作完成后，可修改设置。" : undefined)}
                onChange={onConnector} onConfigure={item=>{close();access.configure(item)}}
                onClear={!session && connectorChoices?.length ? onClearConnectors : undefined}
                onAuthorize={()=>{close();onAuthorizeSkills()}} onManage={()=>{close();setSettings("connectors")}}/> : undefined}
              ruleCount={rules && !rules.error ? rules.items.filter(item => item.selected).length : undefined}
              rulePanel={canBrowseSkills ? close => <ComposerRules
                key={JSON.stringify([session, project, choice?.expertId])}
                library={library} session={session}
                view={rules} hint={skillReadOnlyHint || (running || syncing ? "当前操作完成后，可修改设置。" : undefined)}
                onRefresh={refreshRules} onChange={(ruleId, enabled) => onOption({ruleId, enabled})}
                onClear={hasDraftRules ? onClearRules : undefined}
                onManage={() => { close(); setManageSkills(false); setDismissed(true); setSettings("rules") }}
                onAuthorize={() => { close(); onAuthorizeSkills() }}
              /> : undefined}
              expertPicker={{
                id: choice?.expertId, view: experts.view, client: experts.client, loading: experts.loading,
                disabled: optionsDisabled || modelBusy || configuring || displayRunning || running || inputBlocked || compacting || !!edit || pending !== undefined,
                onRefresh: library ? experts.refresh : undefined,
                onAuthorize: !library && controlsChannel?.canWrite ? onAuthorizeSkills : undefined,
                onSelect: expertId => { onOption({expertId}); requestAnimationFrame(() => input.current?.focus({preventScroll:true})) },
                onManage: () => { setManageSkills(false); setDismissed(true); setSettings("experts") },
              }}
              onGoal={goalControl.available && !currentGoal && !displayRunning && !running && !inputBlocked && !edit &&
                !sending && !modelBusy && !configuring && pending === undefined ? () => armGoal() : undefined}
              goalChip={currentGoal && <span className="dc-goal-chip" title={t("mode")}><GoalIcon /><span>{t("mode")}</span></span>}
              skillPanel={canBrowseSkills && controlsChannel ? close => (<ComposerSkillPicker key={JSON.stringify([session, project, choice?.expertId, manage])} embedded keys={null} id={skillList}
          channel={controlsChannel} session={session} query=""
          library={library} view={skills} manage choices={skillChoices} onChoice={onSkillChoice} onUseCommand={() => { close(); openSkills() }}
          readOnlyHint={skillReadOnlyHint} onManage={() => { close(); setManageSkills(false); setDismissed(true); setSettings("skills") }}
          onSelectSkills={() => { setDismissed(true); setManageSkills(true) }}
          onActive={ignoreActiveSkill} onAuthorize={onAuthorizeSkills} onDismiss={close}
          onChoose={chooseSkill} onCompact={() => positionEditor(insertSkill(draft, "compact"), 9)} />) : undefined}
              skillCount={skills?.catalog?.catalog.filter(s => !s.fixed && s.enabled).length}
              knowledgeMenu={(close, open, onOpenChange) => <ComposerKnowledgeMenu key={JSON.stringify([knowledge.user, session, project, choice?.expertId])}
                open={open} onOpenChange={onOpenChange}
                knowledge={knowledge} library={library} session={session} choice={choice}
                readOnlyHint={!controlsChannel ? "正在连接设备，暂时只能浏览。" : !controlsChannel.canWrite ? "当前连接只读，无法修改选库。"
                  : expertSwitchPending ? "正在确认专家切换，暂时不能修改选库。" : running || syncing ? "当前操作完成后，可修改选库。" : skillReadOnlyHint}
                onAuthorize={controlsChannel && !sending && !configuring && !edit ? () => { close(); onAuthorizeSkills() } : undefined}
                onManage={() => { close(); setManageSkills(false); setDismissed(true); setSettings("knowledge") }} />}
              fileHint={
                armed ? undefined : onAuthorizeFiles
                  ? "添加附件（需授权）"
                  : attachmentIssue
                    ? "添加附件（暂不可用）"
                    : undefined
              }
              pickFiles={
                armed || (edit && (queueState?.editLocked || attachmentIssue)) || sending || pending !== undefined
                  ? undefined
                  : (onAuthorizeFiles ??
                    (attachmentIssue
                      ? undefined
                      : () => picker.current?.click()))
              }
            />
            <div className="dc-actions">
              {!home && permission}
              {controlsChannel && (
                <DeviceModelPicker
                  channel={controlsChannel}
                  catalog={catalog}
                  session={session}
                  snapshot={turn?.modelState}
                  draft={selection}
                  onDraft={changeModelDraft}
                  blocked={
                    running
                      ? "running"
                      : sending ||
                          configuring ||
                          pending !== undefined ||
                          target
                        ? "readonly"
                        : inputBlocked ? "readonly" : false
                  }
                  onBusy={setModelBusy}
                  onCompact={onCompact}
                  onConfirmed={onModelConfirmed}
                />
              )}
              {showStop && (
                <Button
                  key={targetId}
                  type="button"
                  size="icon-sm"
                  variant="default"
                  className="dw-turn-action rounded-full"
                  disabled={stopDisabled}
                  aria-label={stopLabel}
                  aria-busy={!!waiting}
                  title={stopTitle}
                  onClick={() => void stop()}
                >
                  <span className="dc-stop-icon" aria-hidden="true" />
                </Button>
              )}
              {!showStop && (
                <Button
                  type="submit"
                  size="icon-sm"
                  className="dw-turn-action rounded-full"
                  disabled={!canSend || skillOpen}
                  aria-label={sendLabel}
                  aria-busy={sendBusy}
                  title={!edit && knowledge.sendIssue ? knowledge.sendIssue : mobile ? sendLabel : sendLabel + " · Enter"}
                >
                  {sendBusy ? (
                    <Spinner />
                  ) : (
                    <HugeiconsIcon icon={edit ? Tick02Icon : ArrowUp02Icon} size={19} strokeWidth={2} aria-hidden="true" />
                  )}
                </Button>
              )}
            </div>
          </div>
          {home && footer}
        </div>
        {!home && footer}
        {home && noticeLine}
        {feedback && (
          <p role="status" className="dw-feedback">
            {feedback}
          </p>
        )}
      </form>
    </>
  )
}
