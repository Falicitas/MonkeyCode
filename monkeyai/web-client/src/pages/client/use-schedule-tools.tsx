import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react"
import { useTranslation } from "react-i18next"
import { AtSign } from "lucide-react"
import { useAppToast } from "@/components/animated-toast-provider"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { sameKnowledge } from "@/lib/device-knowledge"
import type { DeviceSchedules, SchedulePlan } from "@/lib/device-schedules"
import { deviceSkillLibrary } from "@/lib/device-skill-library"
import type { ComposerSkill } from "@/lib/device-skills"
import type { Project } from "@/lib/device-workspace"
import { pinnedSchedule, scheduleExpertChoice, validScheduleExpert } from "@/lib/schedule-draft"
import { scheduleExpertMenu } from "@/lib/schedule-experts"
import { scheduleMentionSource } from "@/lib/schedule-mentions"
import { restoreScheduleKnowledge, scheduleConnectorActions, scheduleRuleActions } from "@/lib/schedule-resources"
import { connectorClient } from "@/lib/workspace-connectors"
import { restoreDeviceGrant } from "@/lib/workspace-oauth"
import { useConnectorAccess } from "./composer-connector-access"
import { ComposerConnectors, type ChangeConnector } from "./composer-connectors"
import { ComposerTools } from "./composer-controls"
import { ExpertChip, useExpertDirectory, type PickerProps } from "./composer-experts"
import { ComposerRules } from "./composer-rules"
import { ComposerSkillPicker } from "./composer-skill-picker"
import { DeviceSkillContext } from "./device-skill-context"
import { useScheduleCommands } from "./use-schedule-commands"
import { useScheduleResourceDraft } from "./use-schedule-resource-draft"
import { WorkspaceSettings } from "./workspace-settings"

const noUpdates = () => () => {}
const noVersion = () => 0
type Section = "experts" | "rules" | "connectors" | "skills" | "knowledge"

export function useScheduleTools({ source, draft, initial, originExpert, originRevision, refreshOrigin, project, disabled, change: edit, input, focusPrompt }: {
  source?: DeviceSchedules
  project?: Project
  draft: SchedulePlan
  initial: SchedulePlan
  originExpert?: string
  originRevision?: number
  refreshOrigin: () => void
  disabled: boolean
  change: (patch: Partial<SchedulePlan>) => void
  input: RefObject<HTMLTextAreaElement | null>
  focusPrompt: () => void
}) {
  const { t, i18n } = useTranslation("schedule")
  const { showToast } = useAppToast()
  const device = useContext(DeviceSkillContext)
  const library = source && device?.schedules === source && device.skillConfig && device.canWrite && !device.connectionSignal?.aborted
    ? deviceSkillLibrary(device) : undefined
  const version = useSyncExternalStore(library?.subscribe ?? noUpdates, library?.snapshot ?? noVersion)
  useEffect(() => library?.watch(""), [library])
  const [settings, manage] = useState<Section | { source: DeviceSchedules; onClose: () => void }>()
  const skillList = useId()
  const pinned = pinnedSchedule(draft)
  const resources = useScheduleResourceDraft({ device, source, library, version, draft, initial, originExpert, originRevision, refreshOrigin, disabled, edit })
  const { choices, frozen, snapshot, change } = resources
  const restoredBooks = useMemo(() => restoreScheduleKnowledge(resources.raw, resources.base), [resources.raw, resources.base])
  const choice = scheduleExpertChoice(draft, initial, originExpert)
  const expert = choice.active ?? ""
  const experts = useExpertDirectory(library, expert)
  const { account } = experts
  const display = useMemo(() => scheduleExpertMenu(choice, experts.view, i18n.language),
    [choice.value, choice.active, choice.inherit, originExpert, experts.view, i18n.language])
  const expertValid = validScheduleExpert(draft, initial, experts.view)
  const picker: PickerProps = {
    id: choice.value, view: display.view, order: display.order, client: experts.client,
    loading: experts.loading, updating: false, disabled: disabled || pinned || !library,
    onRefresh: experts.refresh, onManage: () => manage("experts"),
    onSelect: id => { if (!disabled && !pinned) { change({ expert: id }); focusPrompt() } },
  }
  // 空会话只读目录。计划编号和来源会话都不能用作聊天写入目标。
  const views = useMemo(() => {
    if (!library || pinned || !choices || choice.active === undefined) return
    return {
      rules: library.rules("", expert, choices.rules, 0, frozen),
      skills: library.view("", expert, choices.skills, frozen || choices.replaceSkills, {
        language: display.order.language, local: t("skillPicker.local"), shared: name => t("skillPicker.shared", { name }),
      }),
      connectors: library.connectors("", expert, choices.connectors, 0, frozen),
    }
  }, [library, version, pinned, expert, choice.active, choices, frozen, display.order.language, t])
  const api = useMemo(() => connectorClient(() => account ? restoreDeviceGrant(account)?.token : undefined), [account])
  const scope = useMemo(() => ({}), [library, account, draft.id, draft.project, choice.value, choice.active, pinned, frozen, disabled, resources.inherit])
  // 同步凭据或技能时目录可短暂不可用。只按实际草稿与来源快照隔离，提交时另核对投影。
  const commandScope = useMemo(() => ({}), [scope, resources.preview, draft.resources])
  const selection = useMemo(() => ({ scope, choices, commandScope }), [scope, choices, commandScope])
  const owner = useRef<typeof selection>(undefined)
  useLayoutEffect(() => {
    if (!disabled && !pinned) owner.current = selection
    return () => { owner.current = undefined }
  }, [selection, disabled, pinned])
  const changeConnector: ChangeConnector = async (item, required, current) => {
    const live = () => owner.current?.commandScope === commandScope && (current?.() ?? true)
    try {
      if (!library || !source || !account || !choices || !live() || !resources.canEditResources()) throw new Error()
      await library.changeConnector("", expert, choices.connectors, 0, item, api, live, required, frozen, {
        source, user: account,
        apply(next) {
          if (!live() || !resources.canEditResources() || !change({ resources: choices.setConnectors(next) })) return false
          if (item.kind === "connector_credential") showToast({ status: "success", title: t("connectorPicker.remembered") })
          return true
        },
      })
    } catch (error) {
      if (!live()) return
      if (current || item.kind !== "connector_credential") throw error
      // 连接检查可以在菜单收起后结束，凭据操作仍须反馈到编辑器。
      showToast({ status: "error", title: t(error instanceof Error && error.message === "schedule_credential_unconfirmed"
        ? "connectorPicker.unconfirmed" : "connectorPicker.saveFailed") })
      throw error
    }
  }
  const connectors = views?.connectors
  const access = useConnectorAccess({
    library, view: connectors, session: "", change: changeConnector, scope, disabled: picker.disabled, plan: true,
    manage: () => manage("connectors"), authorize: () => manage("connectors"),
    refreshExpert: () => { if (expert) void experts.refresh() },
  })
  function open(close: () => void, section: Section) {
    return () => { close(); manage(section) }
  }
  // 勾选先作用于任务草稿，预取不再修改选择。菜单已关闭时只反馈仍属当前草稿的失败。
  function onPrefetchFailure(skill: ComposerSkill) {
    const current = owner.current
    if (current?.scope !== scope || !current.choices?.skills[skill.id] || device?.connectionSignal?.aborted) return
    const row = library?.view("", expert, current.choices.skills, frozen || current.choices.replaceSkills).catalog?.catalog.find(s => s.id === skill.id)
    if (row && (!row.prepareId || row.version !== skill.version)) return
    showToast({ status: "error", title: t("skillPicker.failed"), description: skill.title })
  }
  const commands = useScheduleCommands({
    input, text: draft.prompt, change, scope: commandScope,
    files: disabled ? undefined : scheduleMentionSource(device, source, project),
    source: !disabled && library && device && account && choices && views && !connectors?.writing
      ? { device, library, expert, frozen, choices, view: views.skills, onPrefetchFailure, manage: () => manage("skills") } : undefined,
  })
  const updating = !!library?.connectorUpdating || commands.pending
  let menu = <>
    {commands.mention && <Button type="button" size="icon-sm" variant="ghost" aria-label={t("projectMenu.mention")} title={t("projectMenu.mention")} onClick={commands.mention}>
      <AtSign aria-hidden="true" />
    </Button>}
    {(!pinned || originExpert !== undefined) && <ExpertChip {...picker} />}
  </>
  if (library && device && account && choices && views && connectors) {
    const { rules, skills } = views
    const toggle = (id: string, enabled: boolean) => change({ resources: choices.toggle(id, enabled) })
    const applyResources = (view: typeof rules | typeof connectors, resources: string) => {
      if (owner.current !== selection || library.snapshot() !== version || device.connectionSignal?.aborted ||
          updating || view.loading || view.error || view.writing) return
      change({ resources })
    }
    menu = <ComposerTools expertPicker={picker} onMention={commands.mention}
      ruleCount={rules.error ? undefined : rules.items.filter(item => item.selected).length}
      rulePanel={close => <ComposerRules library={library} session="" updating={updating} view={rules}
        onChange={(id, enabled) => {
          if (rules.items.some(item => item.id === id && !item.required)) applyResources(rules, choices.toggle(id, enabled))
        }} onRefresh={() => { void library.refreshRules().catch(() => {}) }}
        plan={{ inheritExpert: frozen && !!expert, apply: next => applyResources(rules, next), actions: scheduleRuleActions(resources.raw, resources.base, rules, snapshot) }}
        onManage={open(close, "rules")} onAuthorize={open(close, "rules")} />}
      skillCount={skills.catalog?.catalog.filter(s => !s.fixed && s.enabled).length}
      skillPanel={close => <ComposerSkillPicker embedded manage id={skillList} keys={null} channel={device}
        library={library} session="" updating={updating} view={skills} query="" choices={choices.skills}
        onUseCommand={() => { close(); commands.start() }}
        onChoice={toggle} onPrefetchFailure={onPrefetchFailure} onDismiss={close} onManage={open(close, "skills")} onAuthorize={open(close, "skills")} />}
      connectorCount={connectors.error || !connectors.catalogReady ? undefined : connectors.connections.filter(c => c.selected).length}
      connectorPanel={close => <ComposerConnectors library={library} session="" updating={updating} view={connectors}
        api={api} onChange={changeConnector} onConfigure={item => { close(); access.configure(item) }}
        plan={{ frozen, apply: next => applyResources(connectors, next), actions: scheduleConnectorActions(resources.raw, resources.base, connectors) }}
        onManage={open(close, "connectors")} onAuthorize={open(close, "connectors")} />}
      knowledgeMenu={close => ({
        scopeKey: JSON.stringify([account, draft.id, expert]), session: "", choice: { expertId: expert, mode: "" },
        library, updating, onManage: open(close, "knowledge"),
        knowledge: {
          user: account, choices: choices.knowledge, canRestore: restoredBooks !== undefined,
          onPlanChange(base, edit) {
            const view = library.knowledge("", expert, choices.knowledge)
            if (owner.current !== selection || view.loading || !sameKnowledge(view.scope, base) ||
                (edit === "inherit" && !library.knowledge("", expert).scope)) throw new Error("知识库范围已变化")
            const next = edit === "restore" ? restoredBooks : choices.setKnowledge(edit)
            if (next === undefined || !change({ resources: next })) throw new Error("知识库范围已变化")
          },
        },
      })} />
  }
  // 所有设置弹窗都挂在任务表单之外，避免设置里的提交事件冒泡到计划保存。
  const manageModels = !pinned && source?.modelSettings && device?.schedules === source && !device.connectionSignal?.aborted
    ? (onClose: () => void) => manage({ source, onClose }) : undefined
  const modelSettings = typeof settings === "object" ? settings : undefined
  const dialog = settings ? (!modelSettings || (manageModels && modelSettings.source === source)) && <WorkspaceSettings startAt={typeof settings === "string" ? settings : "models"} onClose={() => {
    if (settings === "connectors") access.refresh()
    manage(undefined)
    if (modelSettings) modelSettings.onClose()
    else focusPrompt()
  }} /> : access.dialog
  const problem = !pinned && !!expert && (!expertValid || display.view.deleted || display.view.unavailable || display.view.listed?.issue)
  const feedback = problem && <div role="status" className="flex flex-wrap items-center gap-2 px-3 pb-2 text-xs text-muted-foreground">
    {experts.loading ? <><Spinner small />{t("loading")}</> : <>
      <span className="[overflow-wrap:anywhere]">{display.issue ?? t("expertPicker.unavailable")}</span>
      {library && <Button type="button" variant="outline" size="xs" onClick={experts.refresh}>{t("retry")}</Button>}
      {choice.value && <Button type="button" variant="outline" size="xs" className="h-auto min-h-7 max-w-full whitespace-normal" onClick={() => picker.onSelect("")}>
        {t(choice.inherit === "" ? "expertPicker.original" : "expertPicker.useGeneral")}
      </Button>}
    </>}
  </div>
  return { menu, dialog, commands, manageModels, updating, expertValid, resourcesValid: resources.valid, capture: resources.capture,
    feedback: <>{resources.controls(updating)}{feedback}</>,
    needsOrigin: choice.active === undefined || (resources.inherit && !!source?.originResources && originExpert === undefined) }
}
