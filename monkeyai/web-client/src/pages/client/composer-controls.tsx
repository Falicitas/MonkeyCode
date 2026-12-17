import type { ReactNode } from "react"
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
import { ChevronDown, Folder, Plus } from "lucide-react"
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
  onProject,
  onCreate,
  onPickFolder,
}: {
  projects: Project[]
  project: string
  folder: string
  loading: boolean
  error: string
  disabled: boolean
  onProject: (v: string) => void
  onCreate?: () => void
  onPickFolder?: () => void
}) {
  const active = projects.find((p) => p.id === project)
  const label = active?.name || (project ? "项目不可用" : folder.split(/[\\/]/).filter(Boolean).at(-1) || folder || "选择项目")
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        type="button"
        className="dc-chip dc-workspace"
        disabled={disabled}
        aria-label="选择工作区"
        title={active?.cwd || folder || "选择项目"}
      >
        <Folder size={14} />
        <span>{label}</span>
        <ChevronDown size={12} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="bottom"
        sideOffset={7}
        className="dc-menu dc-project-options"
      >
        <DropdownMenuRadioGroup value={project || (folder ? "" : "__no_project__")} onValueChange={(id) => onProject(id === "__no_project__" ? "" : id)}>
          <DropdownMenuRadioItem value="__no_project__" closeOnClick>
            不关联项目
          </DropdownMenuRadioItem>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>项目</DropdownMenuLabel>
            {projects.map((p) => (
              <DropdownMenuRadioItem
                key={p.id}
                value={p.id}
                closeOnClick
                title={p.cwd}
              >
                <span className="truncate">
                  {p.name}
                  {p.missing && "（目录不可用）"}
                </span>
              </DropdownMenuRadioItem>
            ))}
            {!projects.length && loading && <DropdownMenuItem disabled>正在读取项目…</DropdownMenuItem>}
            {error && <p role="alert" className="px-2 text-xs text-destructive">{error}</p>}
            <DropdownMenuItem disabled={!onCreate} onClick={onCreate}><Plus size={15} />创建项目</DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!onPickFolder} onClick={onPickFolder}><Folder size={15} />选择其他文件夹…</DropdownMenuItem>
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
  pickFiles?: () => void
  onGoal?: () => void
  goalChip?: ReactNode
  skillPanel?: (close: () => void) => ReactNode
  skillCount?: number
  onActionsOpen: (open: boolean) => void
  knowledgeMenu?: KnowledgeMenu
  rulePanel?: (close: () => void) => ReactNode
  ruleCount?: number
  connectorPanel?: (close: () => void) => ReactNode
  connectorCount?: number
  fileHint?: string
}
export function ComposerTools({expertPicker,goalChip,...actions}: Options) {
  return (
    <div className="dc-tools-left">
      <ComposerActionsMenu
        {...actions}
        expertPanel={close => <ComposerExpertPanel {...expertPicker} close={close} />}
      />
      <ExpertChip {...expertPicker} />
      {goalChip}
    </div>
  )
}
