import { useRef, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { GoalIcon } from "./device-goal"
import { useIsMobile } from "@/hooks/use-mobile"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Attachment01Icon,
  BookOpen01Icon,
  CodeIcon,
  GraduationCapIcon,
  McpServerIcon,
  Shield01Icon,
  PlusSignIcon,
} from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useUserMarkdown, setUserMarkdown } from "./user-markdown-preference"

export type KnowledgeMenu = (close: () => void, open: boolean, onOpenChange: (open: boolean) => void) => ReactNode

export function ComposerActionsMenu({
  pickFiles,
  onGoal,
  skillPanel,
  rulePanel,
  ruleCount,
  connectorPanel,
  connectorCount,
  expertPanel,
  skillCount,
  onActionsOpen,
  knowledgeMenu,
  fileHint,
}: {
  pickFiles?: () => void
  onGoal?: () => void
  skillPanel?: (close: () => void) => ReactNode
  rulePanel?: (close: () => void) => ReactNode
  ruleCount?: number
  connectorPanel?: (close: () => void) => ReactNode
  connectorCount?: number
  expertPanel?: (close: () => void) => ReactNode
  skillCount?: number
  onActionsOpen: (open: boolean) => void
  knowledgeMenu?: KnowledgeMenu
  fileHint?: string
}) {
  const markdown = useUserMarkdown()
  const { t } = useTranslation("goal")
  const [open, setOpen] = useState(false)
  const [panel, setPanel] = useState<"rules" | "skills" | "experts" | "connectors" | "knowledge">()
  const connectorTrigger = useRef<HTMLDivElement>(null)
  const rules=panel==="rules", skills=panel==="skills", experts=panel==="experts"
  function toggle(name: NonNullable<typeof panel>, value:boolean) {
    setPanel(current=>value?name:current===name?undefined:current)
  }
  const ruleTrigger = useRef<HTMLDivElement>(null)
  const expertTrigger = useRef<HTMLDivElement>(null)
  const compact = useIsMobile(), trigger = useRef<HTMLDivElement>(null)
  const handoff = useRef(false)
  function close() { handoff.current = true; setPanel(undefined); setOpen(false); onActionsOpen(false) }
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={v => { setOpen(v); onActionsOpen(v); if (v) handoff.current = false; else setPanel(undefined) }}>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              aria-label="更多操作"
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="dc-chip dc-plus"
                />
              }
            />
          }
        >
          <HugeiconsIcon
            icon={PlusSignIcon}
            size={16}
            strokeWidth={1.8}
            className="dc-plus-icon size-4"
            aria-hidden="true"
          />
        </TooltipTrigger>
        <TooltipContent align="start" side="top" sideOffset={8}>
          更多操作
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={8}
        aria-label="更多操作"
        className="dc-menu dc-plus-menu"
        finalFocus={() => !handoff.current}
      >
        <DropdownMenuItem
          disabled={!pickFiles}
          onClick={pickFiles}
          title={fileHint}
        >
          <HugeiconsIcon icon={Attachment01Icon} size={16} />
          {fileHint || "添加附件"}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!onGoal} onClick={() => { close(); onGoal?.() }}>
          <GoalIcon /><span>{t("label")}</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuSub open={rules} onOpenChange={v => toggle("rules",v)}>
          <DropdownMenuSubTrigger ref={ruleTrigger} label="规则" aria-label={ruleCount?"规则，已选 "+ruleCount+" 条":"规则"} disabled={!rulePanel} openOnHover delay={140} closeDelay={120} onClick={() => { if (rulePanel) setPanel("rules") }}>
            <HugeiconsIcon icon={Shield01Icon} size={16} /><span>规则</span>{!!ruleCount && <small className="ml-auto text-muted-foreground">{ruleCount}</small>}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent aria-label="规则" side={compact ? "top" : "right"} align="start" alignOffset={-6} sideOffset={6} className="dc-menu dc-expert-menu">
            {compact && <DropdownMenuItem closeOnClick={false} onClick={() => { setPanel(undefined); ruleTrigger.current?.focus() }}>返回更多操作</DropdownMenuItem>}
            {rules && rulePanel?.(close)}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub open={experts} onOpenChange={v => toggle("experts",v)}>
          <DropdownMenuSubTrigger ref={expertTrigger} label="专家" aria-label="专家" disabled={!expertPanel} openOnHover delay={140} closeDelay={120} onClick={() => { if (expertPanel) setPanel("experts") }}>
            <HugeiconsIcon icon={GraduationCapIcon} size={16} /><span>专家</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent aria-label="专家" side={compact ? "top" : "right"} align="start" alignOffset={-6} sideOffset={6} className="dc-menu dc-expert-menu">
            {compact && <DropdownMenuItem closeOnClick={false} onClick={() => { setPanel(undefined); expertTrigger.current?.focus() }}>返回更多操作</DropdownMenuItem>}
            {experts && expertPanel?.(close)}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub open={skills} onOpenChange={v => toggle("skills",v)}>
        <DropdownMenuSubTrigger ref={trigger} label="技能" aria-label="技能" disabled={!skillPanel} openOnHover delay={140} closeDelay={120} onClick={() => { if (skillPanel) setPanel("skills") }}>
          <HugeiconsIcon icon={BookOpen01Icon} size={16} /><span>技能</span>{!!skillCount && <small className="ml-auto text-muted-foreground" aria-label={"已选 " + skillCount + " 个技能"}>{skillCount}</small>}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent aria-label="技能" side={compact ? "top" : "right"} align="start" alignOffset={-6} sideOffset={6} className="flex max-h-[min(28rem,70dvh)] w-80 max-w-[calc(100vw-1rem)] flex-col overflow-hidden">
          {compact && <DropdownMenuItem closeOnClick={false} onClick={() => { setPanel(undefined); trigger.current?.focus() }}>返回更多操作</DropdownMenuItem>}
          {skills && skillPanel?.(close)}
        </DropdownMenuSubContent></DropdownMenuSub>
        <DropdownMenuSub open={panel === "connectors"} onOpenChange={v => toggle("connectors",v)}>
          <DropdownMenuSubTrigger ref={connectorTrigger} label="连接器" aria-label={connectorCount ? "连接器，已选 "+connectorCount+" 个" : "连接器"} disabled={!connectorPanel} openOnHover delay={140} closeDelay={120} onClick={() => { if (connectorPanel) setPanel("connectors") }}>
            <HugeiconsIcon icon={McpServerIcon} size={16} /><span>连接器</span>{!!connectorCount && <small className="ml-auto text-muted-foreground">{connectorCount}</small>}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent aria-label="连接器" side={compact ? "top" : "right"} align="start" alignOffset={-6} sideOffset={6} className="dc-menu dc-expert-menu">
            {compact && <DropdownMenuItem closeOnClick={false} onClick={() => { setPanel(undefined); connectorTrigger.current?.focus() }}>返回更多操作</DropdownMenuItem>}
            {panel === "connectors" && connectorPanel?.(close)}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {knowledgeMenu?.(close, panel === "knowledge", v => toggle("knowledge", v))}
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={markdown}
          onCheckedChange={setUserMarkdown}
          closeOnClick={false}
          title="气泡里显示标题、加粗、行内代码和代码块，已发送的也跟着变。不改变发出去的原文。"
        >
          <HugeiconsIcon icon={CodeIcon} size={16} />
          Markdown 排版
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
