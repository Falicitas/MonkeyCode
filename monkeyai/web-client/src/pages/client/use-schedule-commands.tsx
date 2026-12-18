import { useId, useLayoutEffect, useRef, useState, type ComponentProps, type RefObject } from "react"
import { useTranslation } from "react-i18next"
import { Popover, PopoverContent } from "@/components/ui/popover"
import type { DeviceChannel } from "@/lib/device-connection"
import type { SchedulePlan } from "@/lib/device-schedules"
import { skillToken, slashQuery, type ComposerSkill } from "@/lib/device-skills"
import {
  beginScheduleCommand, completeScheduleCommand, prepareScheduleCommand, removeScheduleCommand,
  scheduleCommandRange, scheduleLineBreak, schedulePrompt, schedulePromptKey, type ScheduleSkillSource,
} from "@/lib/schedule-commands"
import type { scheduleMentionSource } from "@/lib/schedule-mentions"
import { ComposerSkillPicker, type SkillPickerKeys } from "./composer-skill-picker"
import { useScheduleMentions } from "./use-schedule-mentions"

export function useScheduleCommands({ input, text: raw, change, scope, source, files }: {
  input: RefObject<HTMLTextAreaElement | null>
  files: ReturnType<typeof scheduleMentionSource>
  text: string
  change: (patch: Partial<SchedulePlan>) => boolean
  scope: object
  source?: ScheduleSkillSource & {
    device: DeviceChannel
    view: ReturnType<ScheduleSkillSource["library"]["view"]>
    onPrefetchFailure: (skill: ComposerSkill) => void
    manage: () => void
  }
}) {
  const { t } = useTranslation("schedule")
  const id = useId()
  const prompt = schedulePrompt(raw)
  const text = prompt.value
  const [expanded, setExpanded] = useState(false)
  function toggleExpanded(value: boolean) {
    setExpanded(value)
    input.current?.focus({ preventScroll: true })
  }
  const keys = useRef<SkillPickerKeys>(null)
  const [active, setActive] = useState<string>()
  const [cursor, setCursor] = useState<[number, number]>([0, 0])
  const [focused, setFocused] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [manage, setManage] = useState(false)
  const [attempt, setAttempt] = useState<{ query: string; state: "pending" | "failed" | "changed" }>()
  const pending = attempt?.state === "pending"
  const error = attempt && attempt.state !== "pending" ? t(attempt.state === "changed" ? "skillPicker.changed" : "skillPicker.failed") : ""
  const request = useRef<{ query: string; resolving: boolean }>(undefined)
  const compositionEnd = useRef(-Infinity)
  const query = source && focused && !dismissed ? slashQuery(text, ...cursor) : null
  const open = !!source && (manage || query !== null)
  useLayoutEffect(() => {
    // 编辑器以任务及版本为 key。换专家或资源时，未确认的命令不能悄悄变成可保存状态。
    if (request.current) {
      setAttempt({ query: request.current.query, state: "changed" })
      request.current = undefined
      setDismissed(true)
    }
  }, [scope])
  useLayoutEffect(() => {
    return () => { request.current = undefined }
  }, [])

  function reset() {
    request.current = undefined
    setAttempt(undefined)
  }
  function close() {
    setManage(false)
    setDismissed(true)
  }
  function dismissSkills() {
    if (request.current?.resolving) reset()
    close()
  }
  function position(edit: { text: string; caret: number; end?: number }, show: boolean, resources?: string, focus = show) {
    if (attempt && skillToken(edit.text)?.query !== attempt.query) reset()
    if (!change({ prompt: edit.text, ...(resources !== undefined && { resources }) })) return false
    const end = edit.end ?? edit.caret
    setCursor([edit.caret, end])
    setManage(false)
    setDismissed(!show)
    requestAnimationFrame(() => {
      const field = input.current
      if (!field || field.value !== edit.text) return
      if (focus) field.focus({ preventScroll: true })
      if (field === field.ownerDocument.activeElement) field.setSelectionRange(edit.caret, end)
    })
    return true
  }
  const start = () => position(beginScheduleCommand(text), true)
  function remove() {
    if (!attempt) return
    const edit = removeScheduleCommand(input.current?.value ?? text, attempt.query)
    reset()
    if (edit) position(edit, false, undefined, true)
  }
  async function choose(skill: ComposerSkill) {
    if (!source || source.view.loading || query === null || request.current) return
    setAttempt(undefined)
    if (skill.command) {
      const edit = completeScheduleCommand(text, query, skill.command)
      if (!edit) return
      if (!position(edit, false, !skill.enabled && !skill.prepareId ? source.choices.toggle(skill.id, true) : undefined)) return
    }
    if (!skill.prepareId) return
    const job = { query: skill.command || query, resolving: !skill.command }
    request.current = job
    const live = () => request.current === job && !source.device.connectionSignal?.aborted
    setAttempt({ query: job.query, state: "pending" })
    try {
      const result = await prepareScheduleCommand(source, skill, query, () => live() ? input.current?.value : undefined)
      if (request.current !== job) return
      if (!live() || !result || !input.current) {
        setAttempt({ query: job.query, state: "changed" })
        return
      }
      const applied = result.edit ? position(scheduleCommandRange(input.current, result.edit), false, result.resources)
        : result.resources === undefined || change({ resources: result.resources })
      setAttempt(applied ? undefined : { query: job.query, state: "changed" })
    } catch {
      if (request.current === job) setAttempt({ query: job.query, state: live() ? "failed" : "changed" })
    } finally {
      if (request.current === job) request.current = undefined
    }
  }

  // 展开时在工具栏上方留 8px，顶部留 12px。附件、反馈和软键盘改变输入区高度时跟随锚点。
  const placement: Pick<ComponentProps<typeof PopoverContent>, "side" | "sideOffset" | "style"> = expanded
    ? { side: "top", sideOffset: ({ anchor }) => 8 - anchor.height,
        style: { maxHeight: "min(280px, var(--available-height), max(40px, calc(var(--anchor-height) - 20px)))" } }
    : { style: { maxHeight: "min(280px, var(--available-height))" } }
  const mentions = useScheduleMentions({ input, text, cursor, files, enabled: focused && !dismissed && !open, position, close, placement })
  const fields: ComponentProps<"textarea"> = {
    value: text, maxLength: prompt.maxLength, dir: text ? "auto" : undefined,
    "aria-autocomplete": "list",
    "aria-controls": !manage && query !== null ? id : mentions.controls,
    "aria-activedescendant": !manage && query !== null ? active : mentions.active,
    "aria-busy": pending || !!mentions.menu?.waiting,
    onPointerDown: () => { if (manage) close() },
    onFocus: () => setFocused(true),
    onBlur: () => {
      setFocused(false)
      if (compositionEnd.current === Infinity) compositionEnd.current = -Infinity
    },
    onCompositionStart: () => { compositionEnd.current = Infinity },
    onCompositionEnd: () => { compositionEnd.current = performance.now() },
    onSelect: e => {
      const { selectionStart, selectionEnd } = e.currentTarget
      if (selectionStart !== cursor[0] || selectionEnd !== cursor[1]) setDismissed(false)
      setCursor([selectionStart, selectionEnd])
    },
    onChange: e => {
      const { value, selectionStart, selectionEnd } = e.currentTarget
      if (attempt && skillToken(value)?.query !== attempt.query) reset()
      setManage(false)
      setDismissed(false)
      setCursor([selectionStart, selectionEnd])
      change({ prompt: value })
    },
    onKeyDown: e => {
      if (e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229 || performance.now() - compositionEnd.current <= 50) {
        if (e.key === "Escape") e.stopPropagation()
        return
      }
      const action = schedulePromptKey(e.nativeEvent, open ? {
        waiting: !!source?.view.loading || pending, managing: manage, handle: keys.current?.handle,
      } : mentions.menu, { windows: /Win/.test(navigator.platform), expanded })
      if (!action) return
      e.preventDefault()
      e.stopPropagation()
      if (action === "newline") {
        const field = e.currentTarget
        const edit = scheduleLineBreak(field)
        // 优先走原生编辑，使 Ctrl+Z 可以撤销；不支持时才手动替换当前选区。
        if (!edit) return
        try {
          if (field.ownerDocument.execCommand?.("insertText", false, "\n")) return
        } catch { /* 部分浏览器禁止脚本触发原生编辑。 */ }
        position(edit, false, undefined, true)
      }
      if (action === "dismiss") { if (open) dismissSkills(); else close() }
      if (action === "collapse") toggleExpanded(false)
      if (action === "submit" && !request.current && !error) e.currentTarget.form?.requestSubmit()
    },
  }
  const popup = open && source && <Popover open modal={false} onOpenChange={(value, details) => {
    if (!value && details.event.target !== input.current) close()
  }}>
    <PopoverContent anchor={input} {...placement} align="start" initialFocus={false} finalFocus={false} aria-label={t("skillPicker.label")}
      className="w-[min(380px,var(--anchor-width),var(--available-width))] p-0 ring-0 [&_[role=group]:not(:empty)]:min-h-12 [&_[role=listbox]:not(:empty)]:min-h-10"
      onMouseDown={e => { if (!manage) e.preventDefault() }}>
      <ComposerSkillPicker key={manage ? null : query} id={id} keys={keys} channel={source.device} library={source.library} session="" updating={pending}
        style={{ position: "static", width: "100%", maxHeight: "inherit", overflowY: "auto", overscrollBehavior: "contain" }}
        view={source.view} query={query ?? ""} manage={manage} choices={source.choices.skills}
        onActive={setActive} onChoose={choose} onSelectSkills={() => setManage(true)} onUseCommand={start}
        onChoice={(key, enabled) => change({ resources: source.choices.toggle(key, enabled) })} onPrefetchFailure={source.onPrefetchFailure}
        onDismiss={() => { dismissSkills(); input.current?.focus({ preventScroll: true }) }}
        onManage={() => { close(); source.manage() }} onAuthorize={source.manage} />
    </PopoverContent>
  </Popover>
  return { fields, prompt, expanded, toggleExpanded, popup: popup || mentions.popup, start, mention: mentions.start, pending, error, remove, canChoose: !!source }
}
