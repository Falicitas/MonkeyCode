import { Fragment, useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type Ref } from "react"
import { BookOpen, Check, RefreshCw, X } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { DropdownMenuCheckboxItem, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { Spinner } from "@/components/ui/spinner"
import type { DeviceChannel } from "@/lib/device-connection"
import type { ComposerSkill, SkillChoices } from "@/lib/device-skills"
import type { deviceSkillLibrary } from "@/lib/device-skill-library"

type Library = ReturnType<typeof deviceSkillLibrary>
const compact: ComposerSkill = { id: "builtin/compact", title: "compact", command: "compact", description: "压缩上下文，释放空间以继续对话", fixed: true, enabled: true, invokable: true }

export type SkillPickerKeys = { handle(key: string): boolean }

export function ComposerSkillPicker({ embedded = false, id, keys, channel, session, query, manage, choices, library, view, style, readOnlyHint, onManage, onSelectSkills, onChoice, onUseCommand, onChoose, onCompact, onGoal, onDismiss, onAuthorize, onActive } : {
  onGoal?: () => void
  embedded?: boolean; id: string; keys: Ref<SkillPickerKeys>; channel: DeviceChannel; session: string; query: string
  library?: Library; view?: ReturnType<Library["view"]>; style?: CSSProperties
  readOnlyHint?: string; onManage(): void; onSelectSkills(): void
  manage: boolean; choices?: SkillChoices; onChoice(id: string, enabled: boolean): void; onUseCommand(): void
  onChoose(skill: ComposerSkill, stillPicking: () => boolean): Promise<void>; onCompact(): void; onDismiss(): void; onAuthorize(): void; onActive(id?: string): void
}) {
  const { t } = useTranslation("goal")
  const goal = useMemo<ComposerSkill>(() => ({ ...compact, id: "builtin/goal", title: "goal", command: "goal", description: t("description") }), [t])
  const { catalog, loading = false, error: readError = "" } = view ?? {}
  const [search, setSearch] = useState("")
  const [error, setError] = useState("")
  const [preparing, setPreparing] = useState("")
  const [index, setIndex] = useState(0)
  const [limit, setLimit] = useState(30)
  const list = useRef<HTMLDivElement>(null)
  const initiallyEnabled = useRef(new Map<string, boolean>())
  const attempt = useRef(0)
  const locked = useRef(false)
  useEffect(() => () => { attempt.current++; locked.current = false }, [channel, session])
  const selected = (s: ComposerSkill) => !session && !s.fixed ? (choices?.[s.id] ?? s.enabled) : s.enabled
  const needle = (manage ? search.trim() : query).toLowerCase()
  const filtered = useMemo(() => {
    const items = manage ? catalog?.catalog.filter(s => !s.fixed) ?? []
      : [...(onGoal ? [goal] : []), ...(session && catalog ? [compact] : []), ...(catalog?.items ?? [])]
    for (const s of items) if (!initiallyEnabled.current.has(s.id)) initiallyEnabled.current.set(s.id, s.enabled)
    const name = (s: ComposerSkill) => (s.command || s.lookupName || s.title).toLowerCase()
    const rank = (s: ComposerSkill) => name(s) === needle ? 0 : name(s).startsWith(needle) ? 1 : 2
    return items.filter(s => (s.search ?? [s.command, s.title, s.description].join(" ").toLowerCase()).includes(needle))
      .sort((a, b) => manage ? Number(initiallyEnabled.current.get(b.id)) - Number(initiallyEnabled.current.get(a.id)) || a.title.localeCompare(b.title) : rank(a) - rank(b) || name(a).localeCompare(name(b)))
  }, [manage, catalog, needle, session, goal, onGoal])
  const active = Math.min(index, Math.max(0, filtered.length - 1))
  const activeId = filtered.length ? id + "-" + active : undefined
  const feedback = error || readError || (manage ? catalog?.state?.error : "")
  useEffect(() => { setIndex(0); setLimit(30); list.current?.scrollTo(0, 0) }, [needle])
  useEffect(() => { onActive(activeId); return () => onActive(undefined) }, [activeId, onActive])
  useEffect(() => { if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" }) }, [activeId])

  async function choose(skill: ComposerSkill) {
    if (locked.current) return
    if (skill === compact) { onCompact(); return }
    if (skill === goal) { onGoal?.(); return }
    locked.current = true
    const generation = ++attempt.current
    setError(""); if (!skill.command && skill.prepareId) setPreparing(skill.id)
    try {
      await onChoose(skill, () => generation === attempt.current)
    } catch (reason) {
      if (generation === attempt.current) setError(reason instanceof Error ? reason.message : "设备未能准备此技能。")
    } finally {
      if (generation === attempt.current) { locked.current = false; setPreparing("") }
    }
  }
  async function toggle(skill?: ComposerSkill) {
    if (locked.current || readOnlyHint || !library || !catalog || skill?.fixed || (session && !catalog.state)) return
    locked.current = true
    const generation = ++attempt.current
    setPreparing(skill?.id ?? "confirm"); setError("")
    try {
      if (!session && skill) await library.changeDraft(skill, !selected(skill), onChoice)
      else await library.change(session, skill ? { id: skill.id, enabled: !selected(skill) } : "confirm")
    } catch (reason) {
      if (generation === attempt.current) setError((reason instanceof Error ? reason.message : "未确认技能选择。") + " 请核对当前状态。")
    } finally {
      if (generation === attempt.current) { locked.current = false; setPreparing("") }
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
  return <div data-skill-picker="" style={style} onKeyDown={e => { if (!embedded && e.key === "Escape") { e.preventDefault(); if (!manage || !locked.current) onDismiss() } }} className={embedded ? "flex min-h-0 flex-col" : "dc-skill-popover rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-md"}>
    {!embedded && <div className="flex items-center justify-between gap-2 px-2 text-xs text-muted-foreground">
      <span className="flex flex-1 items-center gap-1.5">{manage && <BookOpen size={13} aria-hidden="true" />}{manage ? "本次对话的技能" : "斜杠命令"}</span>
      {!manage && activeId && <span className="hidden whitespace-nowrap sm:inline">{filtered[active] === goal ? t("pickHint") : "↑↓ 选择 · Enter 插入"}</span>}
      {loading && catalog && <small role="status">正在同步…</small>}
      {channel.skillConfig && <Button type="button" variant="ghost" size="icon-xs" aria-label="刷新设备技能" title="刷新设备技能" disabled={loading || !!preparing}
        onMouseDown={e => e.preventDefault()} onClick={() => { setError(""); library?.refresh(session) }}><RefreshCw size={12} /></Button>}
      <Button type="button" variant="ghost" size="icon-xs" aria-label="收起技能列表" disabled={manage && !!preparing} onMouseDown={e => e.preventDefault()} onClick={onDismiss}><X size={12} /></Button>
    </div>}
    {!channel.skillConfig && <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-1.5">
      <span className="text-xs text-muted-foreground">需要设备资源授权，才能读取和准备技能。</span>
      <Button type="button" size="xs" variant="outline" onClick={onAuthorize}>授权使用技能</Button></div>}
    {(channel.skillConfig || filtered.length > 0) && <>
      {manage && <input autoFocus={!embedded} onKeyDown={e => { if (embedded && e.key !== "Escape" && e.key !== "Tab") { e.stopPropagation(); if (e.key === "ArrowDown") { e.preventDefault(); list.current?.querySelector<HTMLElement>('[role="menuitemcheckbox"]:not([aria-disabled="true"])')?.focus() } } }} className="my-1 w-full rounded-md border bg-background px-2 py-1.5 text-sm" placeholder="搜索技能" aria-label="搜索会话技能" value={search} onChange={e => setSearch(e.target.value)} />}
      {manage && readOnlyHint && <p role="status" className="px-2 py-1 text-xs text-muted-foreground">{readOnlyHint}</p>}
      {manage && catalog?.state?.review && <p className="flex items-center justify-between gap-2 px-2 py-1 text-xs">旧会话需要确认当前技能选择。<Button type="button" size="xs" disabled={!!preparing || !!readOnlyHint} onClick={() => void toggle()}>确认已选技能</Button></p>}
      {feedback && <p role="alert" className="px-2 py-1 text-xs text-destructive">{feedback}</p>}
      {loading && !catalog && <p role="status" className="p-2 text-xs text-muted-foreground">正在读取设备技能…</p>}
      {!loading && !feedback && catalog && (needle || manage || onGoal ? !filtered.length : !catalog.items.length) && (
        <div className="flex items-center justify-between gap-2 p-2 text-xs text-muted-foreground">
          <span role="status">{needle ? (manage ? "没有匹配的技能。" : "没有匹配的命令。")
            : !catalog.catalog.length ? "暂无技能。" : manage ? "没有可选技能。" : "暂无可直接调用的技能命令。"}</span>
          {!needle && !manage && (!catalog.catalog.length || catalog.catalog.some(skill => !skill.fixed)) && (
            <Button type="button" size="xs" variant="outline" onClick={catalog.catalog.length ? onSelectSkills : onManage}>
              {catalog.catalog.length ? "选择技能" : "打开技能库"}
            </Button>
          )}
        </div>
      )}
      <div ref={list} id={id} role={manage ? "group" : "listbox"} aria-label={manage ? "会话技能选择" : "斜杠命令"} aria-busy={loading || !!preparing} className="min-h-0 overflow-y-auto overscroll-contain"
        onScroll={e => { const el = e.currentTarget; if (el.scrollHeight - el.scrollTop - el.clientHeight < 32 && limit < filtered.length) setLimit(limit + 30) }}>
        {filtered.slice(0, Math.max(limit, active + 1)).map((s, i) => <Fragment key={s.id}>
          {manage && initiallyEnabled.current.get(s.id) && i === 0 && <p className="px-2 py-1 text-xs text-muted-foreground">已选技能</p>}
          {manage && i > 0 && !initiallyEnabled.current.get(s.id) && initiallyEnabled.current.get(filtered[i - 1].id) && <p className="px-2 py-1 text-xs text-muted-foreground">其他技能</p>}
          {(() => {
            const disabled = !!preparing || (manage && (!!readOnlyHint || s.fixed || !!catalog?.state?.review))
            const contents = <>
          {manage && <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded bg-muted text-xs">{Array.from(s.title)[0]}</span>}
          <span className="min-w-0 flex-1"><span className="flex min-w-0 items-baseline gap-1.5 font-medium">
            <span className="truncate">{!s.command || (manage && s.title !== s.command) ? s.title : "/" + s.command}</span>
            {s.command && s.title !== s.command && <small className={manage ? "max-w-[40%] truncate rounded bg-muted px-1 font-mono text-muted-foreground" : "truncate font-normal text-muted-foreground"}>{manage ? "/" + s.command : s.title}</small>}
          </span>
            {s.description && <span className="block truncate text-xs text-muted-foreground">{s.description}</span>}
            {manage && s.originLabel && <small className="block truncate text-muted-foreground">{s.originLabel}</small>}</span>
          {preparing === s.id && <small role="status" className="inline-flex shrink-0 items-center gap-1 rounded border px-1"><Spinner small />{manage ? "应用中…" : "准备中…"}</small>}
          {manage && preparing !== s.id && (s.issue || !s.invokable) && <small className="shrink-0 text-muted-foreground">{s.issue || "仅按需使用"}</small>}
          {manage && !embedded && selected(s) && <Check size={14} aria-hidden="true" />}
            </>
            return embedded ? <DropdownMenuCheckboxItem checked={selected(s)} disabled={disabled || loading} closeOnClick={false} aria-label={s.title} onCheckedChange={() => void toggle(s)}>{contents}</DropdownMenuCheckboxItem>
              : <button type="button" id={id + "-" + i} role={manage ? "checkbox" : "option"} aria-selected={manage ? undefined : i === active} aria-checked={manage ? selected(s) : undefined} tabIndex={manage ? 0 : -1} disabled={disabled} aria-busy={preparing === s.id || undefined} title={s.description} onMouseMove={() => { if (!manage && !locked.current) setIndex(i) }} onMouseDown={e => { if (!manage) e.preventDefault() }} onClick={() => manage ? void toggle(s) : void choose(s)} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted aria-selected:bg-muted">{contents}</button>
          })()}</Fragment>)}
      </div>
      {embedded ? <><DropdownMenuSeparator /><DropdownMenuItem disabled={!!preparing || !!readOnlyHint} onClick={onUseCommand}>使用技能… <kbd className="ms-auto">/</kbd></DropdownMenuItem><DropdownMenuItem disabled={!!preparing || !!readOnlyHint} onClick={onManage}>管理技能</DropdownMenuItem></> : manage && <div className="mt-1 flex items-center justify-between gap-2 border-t px-2 pt-1 text-xs text-muted-foreground"><Button type="button" size="xs" variant="ghost" disabled={!!preparing || !!readOnlyHint} onClick={onUseCommand}>使用技能… <kbd>/</kbd></Button><Button type="button" size="xs" variant="ghost" disabled={!!preparing || !!readOnlyHint} onClick={onManage}>管理技能</Button></div>}
    </>}
  </div>
}
