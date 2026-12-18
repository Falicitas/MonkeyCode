import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react"
import { useTranslation } from "react-i18next"
import { HugeiconsIcon } from "@hugeicons/react"
import { Maximize01Icon, Minimize01Icon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { schedulePromptBytes, schedulePromptLimit } from "@/lib/schedule-commands"
import { cn } from "@/lib/utils"
import { ScheduleComposerContext } from "./device-skill-context"
import type { useScheduleCommands } from "./use-schedule-commands"

export function SchedulePrompt({ input, commands, children }: {
  input: RefObject<HTMLTextAreaElement | null>
  commands: ReturnType<typeof useScheduleCommands>
  children: ReactNode
}) {
  const { t, i18n } = useTranslation("schedule")
  const id = useId(), countId = useId()
  const { expanded, toggleExpanded, prompt } = commands
  const label = t(expanded ? "collapseInput" : "expandInput")
  const showCount = prompt.tooLong || prompt.value.length >= schedulePromptLimit * 0.9
  const previous = useRef(expanded)
  useLayoutEffect(() => {
    if (previous.current === expanded) return
    previous.current = expanded
    const field = input.current
    if (!field || field !== field.ownerDocument.activeElement) return
    // 长文在两行与整面板之间切换时，把同一个选区带回视口，不把光标移到结尾。
    field.setSelectionRange(field.selectionStart, field.selectionEnd, field.selectionDirection)
    if (!expanded) field.scrollIntoView({ block: "nearest" })
  }, [expanded, input])
  return <>
    {expanded && <div aria-hidden="true" className="absolute inset-0 z-10 bg-black/20" onClick={() => toggleExpanded(false)} />}
    <div className={cn("schedule-prompt group/prompt flex min-w-0 flex-col rounded-[10px] border border-border bg-card focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50",
      prompt.tooLong && "border-destructive focus-within:border-destructive focus-within:ring-destructive/20",
      expanded && "absolute inset-0 z-20 m-auto h-[min(640px,calc(100%-clamp(24px,8%,96px)))] w-[min(880px,calc(100%-clamp(16px,4%,48px)))] overflow-hidden rounded-2xl shadow-2xl dark:bg-popover")}>
      {/* 同一输入节点保留选区、原生撤销和命令准备；按钮独占一列，不遮挡双向文字。 */}
      <div className={cn("flex min-h-0 items-start", expanded && "flex-1")}>
        <Textarea {...commands.fields} id={id} ref={input} rows={2} aria-label={t("prompt")} placeholder={t("prompt")}
          aria-invalid={prompt.tooLong || undefined} aria-describedby={showCount ? countId : undefined}
          className={cn("min-h-0 min-w-0 flex-1 resize-none overflow-y-auto overscroll-contain rounded-none border-0 bg-transparent px-4 py-4 leading-[1.6] shadow-none [field-sizing:fixed] focus-visible:ring-0 dark:bg-transparent sm:px-6",
            expanded ? "h-full" : "h-[calc(3.2em+32px)]")} />
        <Button type="button" variant="ghost" size="icon-sm" title={label} aria-label={label} aria-expanded={expanded} aria-controls={id}
          className="me-2 mt-2 text-muted-foreground motion-safe:transition-opacity [@media_(hover:hover)]:opacity-0 group-hover/prompt:opacity-100 group-focus-within/prompt:opacity-100 aria-expanded:opacity-100"
          onMouseDown={e => e.preventDefault()} onClick={() => toggleExpanded(!expanded)}>
          <HugeiconsIcon icon={expanded ? Minimize01Icon : Maximize01Icon} size={14} strokeWidth={1.6} aria-hidden="true" />
        </Button>
      </div>
      <ScheduleComposerContext.Provider value={true}>{commands.popup}</ScheduleComposerContext.Provider>
      <div className={expanded ? "max-h-[45%] shrink-0 overflow-y-auto overscroll-contain" : "contents"}>
        {showCount && <div id={countId} className="flex flex-wrap items-center justify-end gap-1 px-3 py-1 text-xs tabular-nums text-muted-foreground">
          {prompt.tooLong ? <span role="alert" className="text-destructive [overflow-wrap:anywhere]">
            {t("instructionLimit", { limit: schedulePromptBytes.toLocaleString(i18n.language) })}
          </span> : <bdi dir="ltr">{prompt.value.length.toLocaleString(i18n.language)} / {schedulePromptLimit.toLocaleString(i18n.language)}</bdi>}
        </div>}
        {(commands.pending || commands.error) && <div className="flex flex-wrap items-center gap-2 px-4 py-1 text-xs">
          {commands.pending ? <span role="status" className="flex items-center gap-1.5 text-muted-foreground">
            <Spinner small />{t("skillPicker.preparing")}
          </span> : <span role="alert" className="text-destructive [overflow-wrap:anywhere]">{commands.error}</span>}
          {commands.error && commands.canChoose && <Button type="button" size="xs" variant="outline" onClick={commands.start}>
            {t("skillPicker.reselect")}
          </Button>}
          <Button type="button" size="xs" variant="ghost" onClick={commands.remove}>{t("skillPicker.remove")}</Button>
        </div>}
        {children}
      </div>
    </div>
  </>
}
