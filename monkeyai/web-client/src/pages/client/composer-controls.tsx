import { useEffect, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip"
import { Button } from "@/components/ui/button"
import { ComposerExpertPanel, ExpertChip, type PickerProps } from "./composer-experts"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowDown01Icon,
  FlashIcon,
  ShieldPlusIcon,
} from "@hugeicons/core-free-icons"
import { ChevronDown, Folder, FolderX, LockKeyhole, Plus, RefreshCw } from "lucide-react"
import { Spinner } from "@/components/ui/spinner"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { ComposerActionsMenu, type KnowledgeMenu } from "./composer-actions-menu"
import type { Project } from "@/lib/device-workspace"

const modes: Record<string, string> = {
  auto: "按需确认",
  bypassPermissions: "完全信任",
  default: "逐项确认",
  plan: "仅规划",
}
const modeIcon = (id?: string) =>
  id === "bypassPermissions" ? FlashIcon : ShieldPlusIcon
const help: Record<string, string> = {
  default: "执行操作前向你请求确认。",
  plan: "先分析任务并制定计划。",
  auto: "常规操作自动执行，受保护的操作会先征求你的确认。",
  bypassPermissions: "文件修改和命令自动执行，跳过常规授权确认。",
}
export function WorkspaceControl({
  projects,
  project,
  folder,
  loading,
  error,
  disabled,
  locked,
  onProject,
  onCreate,
  onPickFolder,
  onRefresh,
}: {
  projects: Project[]
  project: string
  folder?: string
  loading: boolean
  error: string
  disabled: boolean
  locked?: boolean
  onProject: (v: string) => void
  onCreate?: () => void
  onPickFolder?: () => void
  onRefresh?: () => void
}) {
  // 定时任务只接受设备登记的项目编号，不能把独立目录当项目保存。
  const projectOnly = folder === undefined
  const { t } = useTranslation("schedule")
  const [open, setOpen] = useState(false)
  useEffect(() => { if (disabled || locked) setOpen(false) }, [disabled, locked])
  const active = projects.find((p) => p.id === project)
  const unavailable = projectOnly && !!project && !loading && !error && (!active || active.missing)
  const select = projectOnly ? t("projectMenu.select") : "选择项目"
  const none = projectOnly ? t("projectMenu.none") : "不关联项目"
  const noProject = projectOnly ? "" : "__no_project__"
  const folderLabel = folder?.split(/[\\/]/).filter(Boolean).at(-1) || folder || "选择项目"
  function currentLabel() {
    if (!projectOnly) return active?.name || (project ? "项目不可用" : folderLabel)
    if (!project) return locked ? none : select
    if (loading) return t("projectMenu.loading")
    if (error) return t("projectMenu.failed")
    if (!active) return t("projectMenu.notListed")
    return active.missing ? t("projectMenu.missing") + " · " + active.name : active.name
  }
  const label = currentLabel()
  const title = active?.cwd || folder || (projectOnly && project) || select
  if (locked) return <>
    <span className="inline-flex min-h-[34px] min-w-0 max-w-full items-center gap-1.5 px-2 text-xs text-muted-foreground" title={title}>
      <LockKeyhole size={14} className="shrink-0" aria-hidden="true" />
      <bdi className={unavailable ? "truncate text-destructive" : "truncate"}>{label}</bdi>
    </span>
    {unavailable && onRefresh && <Button type="button" size="xs" variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal"
      disabled={disabled} onClick={onRefresh}><RefreshCw />{t("projectMenu.refresh")}</Button>}
  </>
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={value => setOpen(!disabled && value)}>
      <DropdownMenuTrigger
        type="button"
        className="dc-chip dc-workspace"
        disabled={disabled}
        aria-label={!projectOnly ? "选择工作区" : !project ? select : select + ": " + label}
        aria-busy={(projectOnly && loading) || undefined}
        title={title}
      >
        {projectOnly && loading ? <Spinner small /> : unavailable || (projectOnly && error)
          ? <FolderX size={14} aria-hidden="true" className="text-destructive" /> : <Folder size={14} aria-hidden="true" />}
        <span dir="auto">{label}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="bottom"
        sideOffset={7}
        className="dc-menu dc-project-options"
        aria-label={projectOnly ? select : undefined}
        data-schedule={projectOnly || undefined}
      >
        <DropdownMenuRadioGroup value={project || (folder ? "" : noProject)} onValueChange={id => {
          if (disabled) return
          if (id === noProject) onProject("")
          else if (!projectOnly || (!loading && !error && projects.some(p => p.id === id && !p.missing))) onProject(id)
        }}>
          <DropdownMenuRadioItem value={noProject} closeOnClick>
            {none}
          </DropdownMenuRadioItem>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>{projectOnly ? t("projectMenu.projects") : "项目"}</DropdownMenuLabel>
            {onRefresh && <DropdownMenuItem disabled={loading || disabled} closeOnClick={false} onClick={onRefresh}>
              <RefreshCw size={15} aria-hidden="true" />{t("projectMenu.refresh")}
            </DropdownMenuItem>}
            {unavailable && !active && <DropdownMenuRadioItem value={project} disabled>
              <span className="grid min-w-0 gap-0.5">{t("projectMenu.notListed")}<bdi className="truncate text-xs">{project}</bdi></span>
            </DropdownMenuRadioItem>}
            {projects.map((p) => (
              <DropdownMenuRadioItem
                key={p.id}
                value={p.id}
                label={projectOnly ? p.name : undefined}
                disabled={projectOnly && p.missing}
                closeOnClick
                title={p.cwd}
              >
                {projectOnly ? <span className="grid min-w-0 gap-0.5">
                  <bdi className="truncate">{p.name}</bdi>
                  {p.missing && <span className="text-xs">{t("projectMenu.missing")}</span>}
                  {p.name !== p.cwd && <bdi dir="ltr" className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{p.cwd}</bdi>}
                </span> : <span className="truncate">
                  {p.name}
                  {p.missing && "（目录不可用）"}
                </span>}
              </DropdownMenuRadioItem>
            ))}
            {!projects.length && loading && <DropdownMenuItem disabled><span role="status">{projectOnly ? t("projectMenu.loading") : "正在读取项目…"}</span></DropdownMenuItem>}
            {error && <p role="alert" className="px-3 py-1 text-xs text-destructive">{projectOnly ? t("projectMenu.failed") : error}</p>}
            <DropdownMenuItem disabled={disabled || !onCreate} onClick={onCreate}><Plus size={15} aria-hidden="true" />{projectOnly ? t("projectMenu.create") : "创建项目"}</DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuRadioGroup>
        {!projectOnly && <>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!onPickFolder} onClick={onPickFolder}><Folder size={15} />选择其他文件夹…</DropdownMenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
export function PermissionControl({
  mode,
  disabled,
  home,
  onChange,
}: {
  mode?: string
  disabled: boolean
  home: boolean
  onChange: (v: string) => void
}) {
  const name = mode ? (modes[mode] ?? mode) : "权限未确认"
  const label = "执行权限：" + name
  const rows =
    mode && !["auto", "bypassPermissions"].includes(mode)
      ? [mode, "auto", "bypassPermissions"]
      : ["auto", "bypassPermissions"]
  if (!home) {
    const next = mode === "auto" ? "bypassPermissions" : "auto"
    const hint = "点击切换为「" + modes[next] + "」"
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="dc-chip dc-mode"
              data-trusted={mode === "bypassPermissions" || undefined}
              disabled={disabled || !mode}
              aria-label={label + " · " + hint}
              onClick={() => {
                if (!disabled && mode) onChange(next)
              }}
            />
          }
        >
          <HugeiconsIcon
            icon={modeIcon(mode)}
            size={16}
            className="composer-permission-icon size-4"
            strokeWidth={1.6}
            aria-hidden="true"
          />
          <span className="dc-mode-label">{name}</span>
        </TooltipTrigger>
        <TooltipContent
          side="top"
          align="center"
          sideOffset={8}
          className="dc-mode-bubble"
        >
          <div>
            <dl>
              {rows.map((id) => (
                <div key={id} data-current={id === mode || undefined}>
                  <dt className="dc-mode-heading">
                    <HugeiconsIcon
                      icon={modeIcon(id)}
                      size={14}
                      className="size-3.5"
                      strokeWidth={1.6}
                      aria-hidden="true"
                    />
                    {modes[id] ?? id}
                    {id === mode && (
                      <span className="dc-current-mode">当前</span>
                    )}
                  </dt>
                  <dd className="dc-mode-description">{help[id]}</dd>
                </div>
              ))}
            </dl>
            <p className="dc-mode-instruction">{hint}</p>
          </div>
        </TooltipContent>
      </Tooltip>
    )
  }
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        disabled={disabled || !mode}
        aria-label={label}
        data-trusted={mode === "bypassPermissions" || undefined}
        render={
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="dc-chip dc-permission"
          />
        }
      >
        <HugeiconsIcon
          icon={modeIcon(mode)}
          size={14}
          className="composer-permission-icon size-3.5"
          strokeWidth={1.6}
          aria-hidden="true"
        />
        <span>{name}</span>
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          size={11}
          className="size-[11px]"
          strokeWidth={1.8}
          aria-hidden="true"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="bottom"
        align="end"
        sideOffset={7}
        className="dc-menu dc-mode-options"
        aria-label="执行权限"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel>执行权限</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={mode}
            onValueChange={(v) => {
              if (!disabled && v !== mode) onChange(v)
            }}
          >
            {rows.map((id) => (
              <DropdownMenuRadioItem
                key={id}
                value={id}
                label={modes[id] ?? id}
                disabled={disabled}
                closeOnClick
              >
                <HugeiconsIcon
                  icon={modeIcon(id)}
                  size={15}
                  className="size-[15px]"
                  strokeWidth={1.6}
                  aria-hidden="true"
                />
                <span className="dc-mode-copy">
                  <span>{modes[id] ?? id}</span>
                  <small>{help[id]}</small>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

type Options = {
  expertPicker: PickerProps
  designControls?: ReactNode
  pickFiles?: () => void
  onMention?: () => void
  onGoal?: () => void
  goalChip?: ReactNode
  skillPanel?: (close: () => void) => ReactNode
  skillCount?: number
  onActionsOpen?: (open: boolean) => void
  knowledgeMenu: KnowledgeMenu
  rulePanel?: (close: () => void) => ReactNode
  ruleCount?: number
  connectorPanel?: (close: () => void) => ReactNode
  connectorCount?: number
  fileHint?: string
}
export function ComposerTools({expertPicker,designControls,goalChip,...actions}: Options) {
  return (
    <div className="dc-tools-left">
      <ComposerActionsMenu
        {...actions}
        expertPanel={close => <ComposerExpertPanel {...expertPicker} close={close} />}
      />
      <ExpertChip {...expertPicker} />
      {designControls}
      {goalChip}
    </div>
  )
}
