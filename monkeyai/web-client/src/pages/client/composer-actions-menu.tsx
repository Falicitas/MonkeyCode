import { useRef, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { GoalIcon } from "./device-goal"
import { useIsMobile } from "@/hooks/use-mobile"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Attachment01Icon,
  BookOpen01Icon,
  CodeIcon,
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

export function ComposerActionsMenu({
  pickFiles,
  onGoal,
  skillPanel,
  skillCount,
  onActionsOpen,
  fileHint,
}: {
  pickFiles?: () => void
  onGoal?: () => void
  skillPanel?: (close: () => void) => ReactNode
  skillCount?: number
  onActionsOpen: (open: boolean) => void
  fileHint?: string
}) {
  const markdown = useUserMarkdown()
  const { t } = useTranslation("goal")
  const [open, setOpen] = useState(false), [skills, setSkills] = useState(false)
  const compact = useIsMobile(), trigger = useRef<HTMLDivElement>(null)
  const handoff = useRef(false)
  function close() { handoff.current = true; setSkills(false); setOpen(false); onActionsOpen(false) }
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={v => { setOpen(v); onActionsOpen(v); if (v) handoff.current = false; else setSkills(false) }}>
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
        <DropdownMenuSub open={skills} onOpenChange={setSkills}>
        <DropdownMenuSubTrigger ref={trigger} label="技能" aria-label="技能" disabled={!skillPanel} openOnHover delay={140} closeDelay={120} onClick={() => { if (skillPanel) setSkills(true) }}>
          <HugeiconsIcon icon={BookOpen01Icon} size={16} /><span>技能</span>{!!skillCount && <small className="ml-auto text-muted-foreground" aria-label={"已选 " + skillCount + " 个技能"}>{skillCount}</small>}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent aria-label="技能" side={compact ? "top" : "right"} align="start" alignOffset={-6} sideOffset={6} className="flex max-h-[min(28rem,70dvh)] w-80 max-w-[calc(100vw-1rem)] flex-col overflow-hidden">
          {compact && <DropdownMenuItem closeOnClick={false} onClick={() => { setSkills(false); trigger.current?.focus() }}>返回更多操作</DropdownMenuItem>}
          {skills && skillPanel?.(close)}
        </DropdownMenuSubContent></DropdownMenuSub>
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
