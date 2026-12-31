import { useContext, useRef, useState, type ReactNode } from "react"
import { AtSign } from "lucide-react"
import { ScheduleComposerContext } from "./device-skill-context"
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

import { ComposerKnowledgeMenu, useKnowledgeSelection } from "./composer-knowledge-picker"

export type KnowledgeMenu = (close: () => void) => Parameters<typeof useKnowledgeSelection>[0] & { scopeKey: string }

export function ComposerActionsMenu({
  pickFiles,
  onMention,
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
  onMention?: () => void
  onGoal?: () => void
  skillPanel?: (close: () => void) => ReactNode
  rulePanel?: (close: () => void) => ReactNode
  ruleCount?: number
  connectorPanel?: (close: () => void) => ReactNode
  connectorCount?: number
  expertPanel?: (close: () => void) => ReactNode
  skillCount?: number
  onActionsOpen?: (open: boolean) => void
  knowledgeMenu: KnowledgeMenu
  fileHint?: string
}) {
  const planEditor = useContext(ScheduleComposerContext)
  const markdown = useUserMarkdown()
  const { t } = useTranslation("goal")
  const connectorLabel = t("schedule:connectorPicker.label")
  const ruleLabel = planEditor ? t("schedule:rulePicker.label") : "规则"
  const expertLabel = planEditor ? t("schedule:expertPicker.label") : "专家"
  const skillLabel = planEditor ? t("schedule:skillPicker.label") : "技能"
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
  function close() { handoff.current = true; setPanel(undefined); setOpen(false); onActionsOpen?.(false) }
  const { scopeKey, ...knowledge } = knowledgeMenu(close)
  const selection = useKnowledgeSelection(knowledge, panel === "knowledge", scopeKey)
  const count = (ruleCount ?? 0) + (skillCount ?? 0) + (connectorCount ?? 0) + selection.count
  const actionsLabel = planEditor ? t("schedule:menu") : "更多操作"
  const hint = count ? (planEditor ? t("schedule:configured", { count }) : "已配置 " + count + " 项") : actionsLabel
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={v => { setOpen(v); onActionsOpen?.(v); if (v) handoff.current = false; else setPanel(undefined) }}>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              aria-label={count ? actionsLabel + " · " + hint : hint}
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="dc-chip dc-plus"
                  data-has-resources={count ? "" : undefined}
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
          {count > 0 && <span className="dc-plus-count" aria-hidden="true">{count}</span>}
        </TooltipTrigger>
        <TooltipContent align="start" side="top" sideOffset={8}>
          {hint}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={8}
        aria-label={actionsLabel}
        className="dc-menu dc-plus-menu"
        finalFocus={() => !handoff.current}
      >
        {(!planEditor || pickFiles) && <DropdownMenuItem
          disabled={!pickFiles}
          onClick={pickFiles}
          title={fileHint}
        >
          <HugeiconsIcon icon={Attachment01Icon} size={16} />
          {fileHint || "添加附件"}
        </DropdownMenuItem>}
        {!planEditor && <DropdownMenuItem disabled={!onGoal} onClick={() => { close(); onGoal?.() }}>
          <GoalIcon /><span>{t("label")}</span>
        </DropdownMenuItem>}
        {onMention && <DropdownMenuItem onClick={() => { close(); onMention() }}>
          <AtSign size={16} aria-hidden="true" /><span>{planEditor ? t("schedule:projectMenu.mention") : "添加引用"}</span>
        </DropdownMenuItem>}
        {(!planEditor || pickFiles || onMention) && <DropdownMenuSeparator />}
        <DropdownMenuSub open={rules} onOpenChange={v => toggle("rules",v)}>
          <DropdownMenuSubTrigger ref={ruleTrigger} label={ruleLabel} aria-label={ruleCount ? (planEditor ? t("schedule:rulePicker.selected", { count: ruleCount }) : "规则，已选 " + ruleCount + " 条") : ruleLabel} disabled={!rulePanel} openOnHover delay={140} closeDelay={120} onClick={() => { if (rulePanel) setPanel("rules") }}>
            <HugeiconsIcon icon={Shield01Icon} size={16} /><span className="min-w-0 flex-1 truncate">{ruleLabel}</span>
            {!!ruleCount && <bdi dir="ltr" aria-hidden="true" className="shrink-0 text-xs tabular-nums text-muted-foreground">{ruleCount}</bdi>}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent aria-label={ruleLabel} side={compact ? "top" : "right"} align="start" alignOffset={-6} sideOffset={6} className="dc-menu dc-expert-menu dc-rule-menu">
            {compact && <DropdownMenuItem closeOnClick={false} onClick={() => { setPanel(undefined); ruleTrigger.current?.focus() }}>{planEditor ? t("schedule:connectorPicker.backToActions") : "返回更多操作"}</DropdownMenuItem>}
            {rulePanel?.(close)}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub open={experts} onOpenChange={v => toggle("experts",v)}>
          <DropdownMenuSubTrigger ref={expertTrigger} label={expertLabel} aria-label={expertLabel} disabled={!expertPanel} openOnHover delay={140} closeDelay={120} onClick={() => { if (expertPanel) setPanel("experts") }}>
            <HugeiconsIcon icon={GraduationCapIcon} size={16} /><span>{expertLabel}</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent aria-label={expertLabel} side={compact ? "top" : "right"} align="start" alignOffset={-6} sideOffset={6} className="dc-menu dc-expert-menu">
            {compact && <DropdownMenuItem closeOnClick={false} onClick={() => { setPanel(undefined); expertTrigger.current?.focus() }}>{planEditor ? t("schedule:connectorPicker.backToActions") : "返回更多操作"}</DropdownMenuItem>}
            {expertPanel?.(close)}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub open={skills} onOpenChange={v => toggle("skills",v)}>
        <DropdownMenuSubTrigger ref={trigger} label={skillLabel} aria-label={skillCount ? (planEditor ? t("schedule:skillPicker.selected", { count: skillCount }) : "技能，已选 " + skillCount + " 个") : skillLabel} disabled={!skillPanel} openOnHover delay={140} closeDelay={120} onClick={() => { if (skillPanel) setPanel("skills") }}>
          <HugeiconsIcon icon={BookOpen01Icon} size={16} /><span className="min-w-0 flex-1 truncate">{skillLabel}</span>
          {!!skillCount && <bdi dir="ltr" aria-hidden="true" className="shrink-0 text-xs tabular-nums text-muted-foreground">{skillCount}</bdi>}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent aria-label={skillLabel} side={compact ? "top" : "right"} align="start" alignOffset={-6} sideOffset={6} className="dc-menu dc-expert-menu rounded-2xl">
          {compact && <DropdownMenuItem closeOnClick={false} onClick={() => { setPanel(undefined); trigger.current?.focus() }}>{planEditor ? t("schedule:connectorPicker.backToActions") : "返回更多操作"}</DropdownMenuItem>}
          {skillPanel?.(close)}
        </DropdownMenuSubContent></DropdownMenuSub>
        <ComposerKnowledgeMenu key={scopeKey} {...knowledge} selection={selection}
          open={panel === "knowledge"} onOpenChange={v => toggle("knowledge", v)} />
        <DropdownMenuSub open={panel === "connectors"} onOpenChange={v => toggle("connectors",v)}>
          <DropdownMenuSubTrigger ref={connectorTrigger} label={connectorLabel} aria-label={connectorCount ? t("schedule:connectorPicker.selected", { count: connectorCount }) : connectorLabel} disabled={!connectorPanel} openOnHover delay={140} closeDelay={120} onClick={() => { if (connectorPanel) setPanel("connectors") }}>
            <HugeiconsIcon icon={McpServerIcon} size={16} /><span className="min-w-0 flex-1 truncate">{connectorLabel}</span>
            {!!connectorCount && <bdi dir="ltr" aria-hidden="true" className="shrink-0 text-xs tabular-nums text-muted-foreground">{connectorCount}</bdi>}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent aria-label={connectorLabel} side={compact ? "top" : "right"} align="start" alignOffset={-6} sideOffset={6} className="dc-menu dc-expert-menu dc-connector-menu">
            {compact && <DropdownMenuItem closeOnClick={false} onClick={() => { setPanel(undefined); connectorTrigger.current?.focus() }}>{t("schedule:connectorPicker.backToActions")}</DropdownMenuItem>}
            {connectorPanel?.(close)}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={markdown}
          onCheckedChange={setUserMarkdown}
          closeOnClick={false}
          title={planEditor ? undefined : "气泡里显示标题、加粗、行内代码和代码块，已发送的也跟着变。不改变发出去的原文。"}
        >
          <HugeiconsIcon icon={CodeIcon} size={16} />
          {planEditor ? t("schedule:chatMarkdown") : "Markdown 排版"}
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
