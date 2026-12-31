import { Fragment, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type Ref } from "react"
import { BookOpen, Check, RefreshCw, X } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { DropdownMenuCheckboxItem, DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { DEFAULT_LANGUAGE, matchSupportedLanguage } from "@/i18n/language"
import scheduleText from "@/i18n/schedule.json"
import type { DeviceChannel } from "@/lib/device-connection"
import { orderSkillChoices, type ComposerSkill, type SkillChoices } from "@/lib/device-skills"
import type { deviceSkillLibrary } from "@/lib/device-skill-library"
import type { DeviceConfigPreview } from "@/lib/device-config-cache"
import { ComposerResourcePreview } from "./composer-resource-preview"
import { ScheduleComposerContext, useResourceTarget } from "./device-skill-context"

type Library = ReturnType<typeof deviceSkillLibrary>
const compact: ComposerSkill = { id: "builtin/compact", title: "compact", command: "compact", description: "压缩上下文，释放空间以继续对话", fixed: true, enabled: true, invokable: true }

export type SkillPickerKeys = { handle(key: string): boolean }

export function ComposerSkillPicker({ embedded = false, updating = false, id, keys, channel, session, query, manage, choices, library, view, cached, style, readOnlyHint, onManage, onSelectSkills, onChoice, onPrefetchFailure, onUseCommand, onChoose, onCompact, onGoal, onDismiss, onAuthorize, onActive } : {
  cached?: DeviceConfigPreview
  onPrefetchFailure?: (skill: ComposerSkill) => void
  onGoal?: () => void
  updating?: boolean
  embedded?: boolean; id: string; keys: Ref<SkillPickerKeys>; channel: DeviceChannel; session: string; query: string
  library?: Library; view?: ReturnType<Library["view"]>; style?: CSSProperties
  readOnlyHint?: string; onManage(): void; onSelectSkills?(): void
  manage: boolean; choices?: SkillChoices; onChoice(id: string, enabled: boolean): void; onUseCommand?(): void
  onChoose?(skill: ComposerSkill, stillPicking: () => boolean): Promise<void>; onCompact?(): void; onDismiss(): void; onAuthorize(): void; onActive?(id?: string): void
}) {
  const { t, i18n } = useTranslation("goal")
  const language = useContext(ScheduleComposerContext) ? matchSupportedLanguage(i18n.language) ?? DEFAULT_LANGUAGE : undefined
  const labels = language && scheduleText[language].skillPicker
  const target = useResourceTarget()
  const commands = labels?.commands ?? "斜杠命令"
  const searchLabel = labels?.search ?? "搜索技能名称或用途"
  const actionsDisabled = !!readOnlyHint || !!(labels && updating)
  const goal = useMemo<ComposerSkill>(() => ({ ...compact, id: "builtin/goal", title: "goal", command: "goal", description: t("description") }), [t])
  const { catalog, loading = false, error: readError = "" } = view ?? {}
  const [search, setSearch] = useState("")
  const [error, setError] = useState("")
  const [preparing, setPreparing] = useState("")
  const [draftWrites, setDraftWrites] = useState<ReadonlySet<string>>(() => new Set())
  const writes = session ? library?.pendingSkills(session) : draftWrites
  const [index, setIndex] = useState(0)
  const [limit, setLimit] = useState(30)
  const list = useRef<HTMLDivElement>(null)
  const initiallyEnabled = useRef(new Map<string, boolean>())
  const attempt = useRef(0)
  const locked = useRef(false)
  useEffect(() => {
    setPreparing("")
    setDraftWrites(old => old.size ? new Set() : old)
    setError("")
    return () => { attempt.current++; locked.current = false }
  }, [channel, session])
  const selected = (s: ComposerSkill) => !session && !s.fixed ? (choices?.[s.id] ?? s.enabled) : s.enabled
  const needle = (manage ? search.trim() : query).toLowerCase()
  const filtered = useMemo(() => {
    const items = manage ? catalog?.catalog ?? []
      : [...(onGoal ? [goal] : []), ...(session && catalog ? [compact] : []), ...(catalog?.items ?? [])]
    if (manage) {
      for (const s of items) if (!initiallyEnabled.current.has(s.id)) initiallyEnabled.current.set(s.id, s.enabled)
      return orderSkillChoices(items, needle, initiallyEnabled.current, language)
    }
    const name = (s: ComposerSkill) => (s.command || s.lookupName || s.title).toLowerCase()
    const rank = (s: ComposerSkill) => name(s) === needle ? 0 : name(s).startsWith(needle) ? 1 : 2
    return items.filter(s => (s.search ?? [s.command, s.title, s.description].join(" ").toLowerCase()).includes(needle))
      .sort((a, b) => rank(a) - rank(b) || name(a).localeCompare(name(b), language))
  }, [manage, catalog, needle, session, goal, onGoal, language])
  const active = Math.min(index, Math.max(0, filtered.length - 1))
  const activeId = filtered.length ? id + "-" + active : undefined
  const feedback = error || (readError && (labels?.loadFailed ?? readError)) || (manage ? catalog?.state?.error : "")
  // 会话摘要可能先于写入回执到达。补读时可以排队，但只能在资源库核对最新版后写入。
  const canQueue = manage && !labels && !readError && !!catalog && (session
    ? !!catalog.state && !catalog.state.review && !catalog.state.error && library?.checkingSkillSelection(session)
    : draftWrites.size > 0)
  const pending = updating || !!preparing || (loading && !canQueue)
  const busy = pending || loading || !!writes?.size
  useEffect(() => { setIndex(0); setLimit(30); list.current?.scrollTo(0, 0) }, [needle])
  useEffect(() => { onActive?.(activeId); return () => onActive?.(undefined) }, [activeId, onActive])
  useEffect(() => {
    // 只滚动候选列表，不让 scrollIntoView 连带移动会话和顶栏。
    const container = list.current, item = activeId && document.getElementById(activeId)
    if (!container || !item || !container.contains(item)) return
    const box = container.getBoundingClientRect(), row = item.getBoundingClientRect()
    const scale = box.height / container.offsetHeight || 1
    if (row.top < box.top) container.scrollTop += (row.top - box.top) / scale
    else if (row.bottom > box.bottom) container.scrollTop += (row.bottom - box.bottom) / scale
  }, [activeId])

  async function choose(skill: ComposerSkill) {
    if (locked.current || (labels && pending)) return
    if (skill === compact) { onCompact?.(); return }
    if (skill === goal) { onGoal?.(); return }
    locked.current = true
    const generation = ++attempt.current
    setError(""); if (!skill.command && skill.prepareId) setPreparing(skill.id)
    try {
      await onChoose?.(skill, () => generation === attempt.current)
    } catch (reason) {
      if (generation === attempt.current) setError(labels?.failed ?? (reason instanceof Error ? reason.message : "设备未能准备此技能。"))
    } finally {
      if (generation === attempt.current) { locked.current = false; setPreparing("") }
    }
  }
  async function toggle(skill?: ComposerSkill) {
    if (locked.current || pending || readOnlyHint || !library || !catalog || skill?.fixed || (session && !catalog.state) ||
        (skill ? writes?.has(skill.id) : writes?.size)) return
    // 确认旧会话和定时任务编辑仍独占操作；聊天勾选只占用对应行。
    const exclusive = !skill || !!labels
    const generation = attempt.current
    if (exclusive) { locked.current = true; setPreparing(skill?.id ?? "confirm") }
    else if (!session) setDraftWrites(old => new Set(old).add(skill.id))
    setError("")
    try {
      if (!session && skill) await library.changeDraft(skill, !selected(skill), onChoice)
      else await library.change(session, skill ? { id: skill.id, enabled: !selected(skill) } : "confirm")
    } catch (reason) {
      if (generation === attempt.current) setError(labels?.failed ?? ((reason instanceof Error ? reason.message : "未确认技能选择。") + " 请核对当前状态。"))
      else if (!session && skill?.prepareId) onPrefetchFailure?.(skill)
    } finally {
      if (generation === attempt.current) {
        if (exclusive) { locked.current = false; setPreparing("") }
        else if (!session) setDraftWrites(old => { const next = new Set(old); next.delete(skill.id); return next })
      }
    }
  }
  useImperativeHandle(keys, () => ({ handle(key) {
    if (key === "Escape") { if (!manage || !locked.current) onDismiss(); return true }
    if (manage) return false
    if (key === "ArrowDown" || key === "ArrowUp") {
      if (filtered.length && !locked.current) setIndex((active + filtered.length + (key === "ArrowDown" ? 1 : -1)) % filtered.length)
      return true
    }
    if (key !== "Enter" && key !== "Tab") return false
    if (key === "Tab" && !filtered.length) return false
    if (filtered[active]) void choose(filtered[active])
    return Boolean(filtered.length || !query || preparing || !channel.skillConfig || (!catalog && loading) || error || readError)
  } }))
  return <div data-skill-picker="" style={style} onKeyDown={e => {
    if (!embedded && e.key === "Escape") {
      e.preventDefault()
      if (labels) e.stopPropagation()
      if (!manage || !locked.current) onDismiss()
    }
  }} className={embedded ? "contents" : "dc-skill-popover rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-md"}>
    {!embedded && <div className="flex items-center justify-between gap-2 px-2 text-xs text-muted-foreground">
      <span className="flex min-w-0 flex-1 items-center gap-1.5">{manage && <BookOpen size={13} aria-hidden="true" />}{manage ? labels?.title ?? target + "的技能" : commands}</span>
      {!labels && !manage && activeId && <span className="hidden whitespace-nowrap sm:inline">{filtered[active] === goal ? t("pickHint") : "↑↓ 选择 · Enter 插入"}</span>}
      {channel.skillConfig && <Button type="button" variant="ghost" size="icon-xs" className="dc-refresh" aria-label={labels?.refresh ?? "刷新设备技能"} aria-busy={loading} disabled={busy}
        onMouseDown={e => e.preventDefault()} onClick={() => { setError(""); library?.refresh(session) }}><RefreshCw size={12} /></Button>}
      <Button type="button" variant="ghost" size="icon-xs" aria-label={labels ? t("schedule:close") : "收起技能列表"} disabled={manage && !!preparing} onMouseDown={e => e.preventDefault()} onClick={onDismiss}><X size={12} /></Button>
    </div>}
    {!channel.skillConfig && <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-1.5">
      <Button type="button" size="xs" variant="outline" onClick={onAuthorize}>授权使用技能</Button></div>}
    {(channel.skillConfig || filtered.length > 0) && <>
      {manage && catalog?.state?.review && <Button type="button" size="xs" disabled={busy || !!readOnlyHint} onClick={() => void toggle()}>确认已选技能</Button>}
      {feedback && <div role="alert" className="flex items-center gap-2 px-2 py-1 text-xs text-destructive">
        <span className="min-w-0 flex-1">{feedback}</span>
        {embedded && <Button type="button" size="xs" variant="ghost" disabled={busy}
          onClick={() => { setError(""); library?.refresh(session) }}>{labels ? t("schedule:refresh") : "重试"}</Button>}
      </div>}
      {manage && <Input autoFocus={!embedded} type="search" className={embedded ? "dc-expert-search" : "my-1"}
        placeholder={searchLabel} aria-label={searchLabel} value={search} onChange={e => setSearch(e.target.value)}
        onKeyDown={e => {
          if (labels && e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); return }
          if (!embedded) return
          if (e.nativeEvent.isComposing) { e.stopPropagation(); return }
          if (e.key === "ArrowDown") {
            e.preventDefault()
            const next = list.current?.querySelector<HTMLElement>('[role="menuitemcheckbox"]:not([aria-disabled="true"])')
              ?? list.current?.nextElementSibling?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')
            next?.focus()
          }
          if (e.key !== "Escape" && e.key !== "Tab") e.stopPropagation()
        }} />}
      {!embedded && !loading && !feedback && catalog && (needle || manage || onGoal ? !filtered.length : !catalog.items.length) && (
        <div className="flex items-center justify-between gap-2 p-2 text-xs text-muted-foreground">
          <span role="status">{labels ? (needle ? labels.noMatch : manage || !catalog.catalog.length ? labels.empty : labels.noCommands)
            : needle ? (manage ? "没有匹配的技能。" : "没有匹配的命令。")
            : !catalog.catalog.length ? "暂无技能。" : manage ? "没有可选技能。" : "暂无可直接调用的技能命令。"}</span>
          {!needle && !manage && (!catalog.catalog.length || catalog.catalog.some(skill => !skill.fixed)) && (
            <Button type="button" size="xs" variant="outline" onClick={catalog.catalog.length ? onSelectSkills : onManage}>
              {catalog.catalog.length ? labels?.select ?? "选择技能" : labels?.manage ?? "管理技能"}
            </Button>
          )}
        </div>
      )}
      <div ref={list} id={id} role={manage ? "group" : "listbox"} aria-label={manage ? labels?.title ?? target + "技能选择" : commands} aria-description={readOnlyHint} aria-busy={busy} className={embedded ? "dc-expert-list" : "min-h-0 overflow-y-auto overscroll-contain"}
        onScroll={e => { const el = e.currentTarget; if (el.scrollHeight - el.scrollTop - el.clientHeight <= 48 && limit < filtered.length) setLimit(Math.min(filtered.length, limit + 30)) }}>
        {embedded && !catalog && cached?.skillRows?.length ? (
          <ComposerResourcePreview rows={cached.skillRows} enabled={cached.skills} query={needle} loading={loading} />
        ) : loading && !catalog && !filtered.length && <div className="dc-list-progress"><Spinner /></div>}
        {embedded && (!loading || catalog) && !feedback && !filtered.length && <p className="dc-expert-empty" role="status">
          {needle ? labels?.noMatch ?? "没有找到匹配项" : labels?.empty ?? "暂无可选技能"}
        </p>}
        {filtered.slice(0, Math.max(limit, active + 1)).map((s, i) => <Fragment key={s.id}>
          {manage && initiallyEnabled.current.get(s.id) && i === 0 && <p className="px-2 py-1 text-xs text-muted-foreground">{labels?.chosen ?? "已选技能"}</p>}
          {manage && i > 0 && !initiallyEnabled.current.get(s.id) && initiallyEnabled.current.get(filtered[i - 1].id) && <p className="dc-expert-label">{labels?.more ?? "添加其他技能"}</p>}
          {(() => {
            const saving = manage && !!writes?.has(s.id)
            const disabled = manage ? pending || saving || !!readOnlyHint || s.fixed || !!catalog?.state?.review
              : !!preparing || !!(labels && pending)
            const contents = <>
          {manage && <span aria-hidden="true" className="relative grid size-6 shrink-0 place-items-center rounded bg-muted text-xs">{Array.from(s.title)[0]}
            {(saving || preparing === s.id) && <span className="dc-item-progress"><Spinner small /></span>}
          </span>}
          <span className="min-w-0 flex-1"><span className="flex min-w-0 items-baseline gap-1.5 font-medium">
            <span className="truncate">{!s.command || (manage && s.title !== s.command) ? s.title : "/" + s.command}</span>
            {s.command && s.title !== s.command && <small className={manage ? "max-w-[40%] truncate rounded bg-muted px-1 font-mono text-muted-foreground" : "truncate font-normal text-muted-foreground"}>{manage ? "/" + s.command : s.title}</small>}
          </span>
            {s.description && <span className="block truncate text-xs text-muted-foreground">{s.description}</span>}
            {manage && s.originLabel && <small className="block truncate text-muted-foreground">{s.originLabel}</small>}</span>
          {!manage && preparing === s.id && <Spinner small />}
          {manage && (s.issue || !s.invokable) && <small className={labels ? "max-w-[42%] text-muted-foreground" : "shrink-0 text-muted-foreground"}>{s.issue || labels?.automatic || "仅按需使用"}</small>}
          {manage && !embedded && selected(s) && <Check size={14} aria-hidden="true" />}
            </>
            return embedded ? <DropdownMenuCheckboxItem className="cursor-pointer items-start rounded-[5px] py-2 pe-[30px]" label={s.title} checked={selected(s)} disabled={disabled} data-pending={(saving || pending) && !s.fixed && !catalog?.state?.review} closeOnClick={false} aria-busy={saving || preparing === s.id} aria-label={s.title} aria-description={s.description} onCheckedChange={() => void toggle(s)}>{contents}</DropdownMenuCheckboxItem>
              : <button type="button" id={id + "-" + i} role={manage ? "checkbox" : "option"} aria-selected={manage ? undefined : i === active} aria-checked={manage ? selected(s) : undefined} tabIndex={manage ? 0 : -1} disabled={disabled} aria-busy={saving || preparing === s.id || undefined} title={s.description} onMouseMove={() => { if (!manage && !locked.current) setIndex(i) }} onMouseDown={e => { if (!manage) e.preventDefault() }} onClick={() => manage ? void toggle(s) : void choose(s)} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted aria-selected:bg-muted">{contents}</button>
          })()}</Fragment>)}
      </div>
      {embedded ? <div className="dc-expert-footer flex flex-col gap-1.5">
        {onUseCommand && <DropdownMenuItem disabled={!!preparing || actionsDisabled} data-pending={updating || !!preparing} onClick={onUseCommand}>{labels?.use ?? "使用技能…"} <span className="ms-auto text-xs text-muted-foreground">/</span></DropdownMenuItem>}
        <div className="flex items-center gap-1">
          <DropdownMenuItem className="flex-1" disabled={!!preparing || actionsDisabled} data-pending={updating || !!preparing} onClick={onManage}>{labels?.manage ?? "管理技能"}</DropdownMenuItem>
          {labels && <DropdownMenuItem className="dc-refresh" closeOnClick={false} aria-label={labels.refresh} aria-busy={loading && !preparing}
            disabled={busy} data-pending={busy} onClick={() => { setError(""); library?.refresh(session) }}><RefreshCw size={15} /></DropdownMenuItem>}
        </div>
      </div> : manage && <div className="mt-1 flex flex-wrap items-center justify-between gap-2 border-t px-2 pt-1 text-xs text-muted-foreground">
        <Button type="button" size="xs" variant="ghost" disabled={!!preparing || actionsDisabled} onClick={onUseCommand}>{labels?.use ?? "使用技能…"} <kbd>/</kbd></Button>
        <Button type="button" size="xs" variant="ghost" disabled={!!preparing || actionsDisabled} onClick={onManage}>{labels?.manage ?? "管理技能"}</Button>
      </div>}
    </>}
  </div>
}
