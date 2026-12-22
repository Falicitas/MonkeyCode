import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { useTranslation } from "react-i18next"
import { ChevronLeft, ChevronRight, Undo2 } from "lucide-react"
import { ArrowLeft01Icon, LibraryIcon, RefreshIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenuCheckboxItem, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { useIsMobile } from "@/hooks/use-mobile"
import { availableBook, knowledgeAfterCleanup, knowledgeLimitIssue, knowledgeSelectionSummary, pickerBookHints, selectedBooks, unavailablePersonalBindings, type ComposerKnowledge } from "@/lib/composer-knowledge"
import type { ComposerConfig } from "@/lib/device-composer-options"
import { confirmsKnowledge, knowledgeSelectionLimit, type KnowledgeEdit, type KnowledgeScope } from "@/lib/device-knowledge"
import type { deviceSkillLibrary } from "@/lib/device-skill-library"
import { knowledgePageSize, knowledgeUnavailable } from "@/lib/knowledge"
import { accountKnowledge, knowledgeFirstPages, knowledgeRevision, subscribeKnowledge } from "@/lib/knowledge-first-pages"
import { scheduleKnowledgeOptions, type ScheduleKnowledge } from "@/lib/schedule-knowledge"
import { BookIcon, useRead } from "../knowledge/shared"
import { useKnowledgePage } from "../knowledge/use-knowledge-page"
import { useResourceTarget } from "./device-skill-context"
import "./composer-knowledge-picker.css"

type Library = ReturnType<typeof deviceSkillLibrary>
type Props = {
  knowledge: ComposerKnowledge | ScheduleKnowledge
  session: string
  choice?: ComposerConfig
  library?: Library
  preview?: KnowledgeScope
  updating: boolean
  readOnlyHint?: string
  onAuthorize?: () => void
  onManage: () => void
}

export function useKnowledgeSelection(props: Props, open: boolean, scopeKey: string) {
  const { knowledge: { user, choices }, session, choice, library } = props
  const plan = "onPlanChange" in props.knowledge
  const { t, i18n } = useTranslation("schedule")
  const current = library?.knowledge(session, choice?.expertId ?? "", choices, choice?.revision)
  const view = current && props.preview ? { ...current, scope: props.preview, error: "", loading: true } : current
  const revision = useSyncExternalStore(subscribeKnowledge, knowledgeRevision)
  const account = knowledgeFirstPages(user)
  const hints = useMemo(() => pickerBookHints(user), [account, library, revision, user, scopeKey])
  const ids = view?.scope?.ids ?? []
  const key = JSON.stringify(ids)
  const force = useRef(false)
  const load = useCallback((signal: AbortSignal) => {
    const refresh = force.current
    force.current = false
    return selectedBooks(user, JSON.parse(key), signal, refresh, hints)
  }, [hints, key, user])
  const check = useRead(load, !ids.length || !!props.preview || (!!session && !open))
  // 任务选库每次打开时重新核实，面板内连续勾选仍复用本轮摘要。授权失败后只允许手动重试。
  const opened = useRef(false)
  useEffect(() => {
    if (plan && open && !opened.current && ids.length && !check.loading && !check.error) {
      force.current = true
      check.refresh()
    }
    opened.current = open
  }, [plan, open, ids.length, check.loading, check.error, check.refresh])
  const summary = knowledgeSelectionSummary(view?.scope, check.value)
  function refresh() {
    force.current = true
    check.refresh()
    if (!plan || view?.error) library?.refreshKnowledge(session)
  }
  useEffect(() => { if (!open || !ids.length) hints.clear() }, [open, hints, ids.length])
  const count = session ? ids.length : check.value ? ids.length - summary.unavailable - summary.hiddenRequired - summary.disabledRequired : 0
  const label = !plan ? summary.label || (ids.length && check.error ? "未能核对已选范围" : "")
    : check.error ? t("knowledgePicker.failed") : !summary.badge ? ""
    : count === ids.length ? t("knowledgePicker.selected", { value: count.toLocaleString(i18n.language) })
    : t("knowledgePicker.partial", { available: count.toLocaleString(i18n.language), total: ids.length.toLocaleString(i18n.language) })
  // 草稿选库逐项核对期间只保留上次确认的数字，不复用旧权限、书名或可写范围。
  const last = useRef<{ hints: typeof hints; count: number; badge: string; label: string } | undefined>(undefined)
  useEffect(() => {
    if (!open || !ids.length || session || check.error) last.current = undefined
    else if (check.value && !check.loading) last.current = { hints, count, badge: summary.badge, label }
  }, [open, session, ids.length, hints, check.value, check.error, check.loading, count, summary.badge, label])
  const previous = open && !session && ids.length && check.loading && !check.error && last.current?.hints === hints ? last.current : undefined
  const currentAccess = () => account?.active() && account === knowledgeFirstPages(user) && revision === knowledgeRevision()
  return { view, check, summary, label: previous?.label ?? label, refresh, hints, currentAccess,
    count: previous?.count ?? count, badge: previous?.badge ?? summary.badge }
}

export function ComposerKnowledgeMenu({ open, onOpenChange: setOpen, selection, ...props }: Props & {
  selection: ReturnType<typeof useKnowledgeSelection>
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const trigger = useRef<HTMLDivElement>(null)
  const compact = useIsMobile()
  const { badge, label } = selection
  const { t } = useTranslation("schedule")
  const plan = "onPlanChange" in props.knowledge
  const title = plan ? t("knowledgePicker.label") : "知识库"
  return <DropdownMenuSub open={open} onOpenChange={setOpen}>
    <DropdownMenuSubTrigger ref={trigger} label={title} aria-label={label ? title + " · " + label : title}
      disabled={!!props.readOnlyHint} aria-description={props.readOnlyHint} openOnHover delay={140} closeDelay={120}
      onClick={() => { if (!props.readOnlyHint) setOpen(true) }}>
      <HugeiconsIcon icon={LibraryIcon} size={16} aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {badge && <bdi dir="ltr" aria-hidden="true" className="shrink-0 text-xs tabular-nums text-muted-foreground">{badge}</bdi>}
    </DropdownMenuSubTrigger>
    <DropdownMenuSubContent aria-label={title} side={compact ? "top" : "inline-end"} align="start" sideOffset={6} alignOffset={-6} data-schedule={plan || undefined}
      className="dc-menu dc-knowledge-menu">
      {compact && <DropdownMenuItem closeOnClick={false} onClick={() => { setOpen(false); trigger.current?.focus() }}>
        <HugeiconsIcon icon={ArrowLeft01Icon} size={14} className="rtl:rotate-180" aria-hidden="true" />{plan ? t("connectorPicker.backToActions") : "返回更多操作"}
      </DropdownMenuItem>}
      <KnowledgePanel {...props} selection={selection} />
    </DropdownMenuSubContent>
  </DropdownMenuSub>
}

function firstBook(list: HTMLDivElement | null, plan: boolean) {
  const first = list?.querySelector<HTMLElement>('[role="menuitemcheckbox"]:not([aria-disabled="true"]):not([data-disabled])')
  return first ?? (plan ? undefined : list?.querySelector<HTMLElement>('[role="menuitemcheckbox"]'))
}

function KnowledgePanel({ knowledge, session, choice, library, selection, updating, readOnlyHint, onAuthorize, onManage }: Props & {
  selection: ReturnType<typeof useKnowledgeSelection>
}) {
  const { view, check, summary, badge } = selection
  const plan = "onPlanChange" in knowledge
  const { t, i18n } = useTranslation("schedule")
  const number = (n: number) => n.toLocaleString(i18n.language)
  const scope = view?.scope, ids = scope?.ids ?? [], required = scope?.required ?? []
  const targetLabel = useResourceTarget()
  const client = useMemo(() => accountKnowledge(knowledge.user), [knowledge.user])
  const [search, setSearch] = useState(""), [query, setQuery] = useState(""), [page, setPage] = useState(1)
  const [composing, setComposing] = useState(false), [onlySelected, setOnlySelected] = useState(false)
  const [pending, setPending] = useState<string>(), [error, setError] = useState("")
  const saving = useRef(false), list = useRef<HTMLDivElement>(null)
  const footer = useRef<HTMLDivElement>(null)
  const searchBox = useRef<HTMLInputElement>(null), enterResults = useRef(false)
  const term = search.trim()
  const filtering = composing || query !== term
  useEffect(() => {
    if (composing || term === query) return
    const commit = () => { setQuery(term); setPage(1) }
    if (!term) return commit()
    const timer = setTimeout(commit, 250)
    return () => clearTimeout(timer)
  }, [composing, term, query])
  function showSelected(value: boolean) {
    setOnlySelected(value); setSearch(""); setQuery(""); setComposing(false); setPage(1)
  }
  useEffect(() => {
    if (scope && !ids.length && onlySelected) showSelected(false)
  }, [scope, ids.length, onlySelected])
  const result = useKnowledgePage(client, knowledge.user, "all", query, page, onlySelected || filtering)
  const remember = useMemo(() => selection.hints.forList(), [selection.hints, result.value])
  const known = check.value
  const visibleBooks = known ?? (onlySelected && check.loading && !check.error ? selection.hints.preview(ids) : undefined)
  const cleaned = summary.unavailable ? knowledgeAfterCleanup(scope, known) : undefined
  const overlaps = knowledge.choices && !session ? unavailablePersonalBindings(scope, known) : []
  const inherited = !session && knowledge.choices === undefined
  const options = plan && scope ? scheduleKnowledgeOptions(scope, inherited, known) : undefined
  const searchLabel = plan ? t(onlySelected ? "knowledgePicker.searchSelected" : "knowledgePicker.search")
    : onlySelected ? "搜索已选知识库" : "搜索知识库"
  const normalize = (text: string) => plan ? text.normalize("NFKC").toLocaleLowerCase(i18n.language) : text.toLowerCase()
  const selected = ids.map((id, i) => {
    const book = visibleBooks?.get(id)
    const name = book?.name ?? (plan ? t("knowledgePicker.label") + " " + number(i + 1)
      : (required.includes(id) ? "专家关联的知识库 " : "不可用的知识库 ") + (i + 1))
    return { id, book, name }
  }).filter(({ name, book }) => normalize(name + " " + (book?.description ?? "")).includes(normalize(query)))
  const start = (page - 1) * knowledgePageSize
  const rows = onlySelected ? selected.slice(start, start + knowledgePageSize) : (result.value?.knowledge_bases ?? [])
    .filter(book => book.has_effective_content !== false && book.permissions?.can_read === true)
    .map(book => ({ id: book.id.toLowerCase(), book, name: book.name }))
  const total = onlySelected ? selected.length : result.value?.total_count
  const pages = Math.max(1, Math.ceil((total ?? 0) / knowledgePageSize))
  useEffect(() => { if (!filtering && total !== undefined && page > pages) setPage(pages) }, [filtering, total, page, pages])
  useEffect(() => { if (list.current) list.current.scrollTop = 0 }, [onlySelected, query, page])

  const busy = !!pending || !!view?.saving
  const locked = !scope || !!readOnlyHint || view?.loading || busy || updating
  const loading = filtering || (onlySelected ? check.loading || (!known && !!view?.loading) : result.loading)
  const auth = (!library && !!onAuthorize) || check.needsAuth || (!onlySelected && result.needsAuth)
  const failure = view?.error || (!onlySelected && result.error) || check.error
  const unsupported = failure === knowledgeUnavailable
  const sessionError = session && error
  const full = (options?.ids ?? ids).length >= knowledgeSelectionLimit
  const canInherit = !session && !inherited && !!library?.knowledge("", choice?.expertId ?? "").scope
  const limitIssue = scope && knowledgeLimitIssue(scope, inherited, known)
  const waitingForRows = !!(loading || check.loading || view?.loading || busy || updating)
  function enterList() {
    const first = firstBook(list.current, plan)
    if (first || !plan) first?.focus()
    else footer.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"]):not([data-disabled])')?.focus()
  }
  // 防抖和读取期间按下的 ↓ 只对本次搜索有效，不能在用户离开后夺回焦点。
  useEffect(() => {
    if (waitingForRows || !enterResults.current) return
    enterResults.current = false
    const input = searchBox.current
    if ((!failure && !auth || plan) && input && input.ownerDocument.activeElement === input) enterList()
  }, [waitingForRows, failure, auth])
  function refresh() {
    setError("")
    if (!onlySelected) result.refresh()
    selection.refresh()
  }
  async function choose(next: KnowledgeEdit | "empty" | "restore" | "clearOptional", target = "selection") {
    if (saving.current || locked || !scope) return
    saving.current = true
    setPending(target); setError("")
    try {
      if (plan && options) {
        if ((typeof next !== "string" || (inherited && next === "clearOptional")) && !selection.currentAccess()) throw new Error("知识库权限已变化")
        knowledge.onPlanChange(scope, next === "restore" ? next : options.change(next))
        if (target !== "mode" && (target === "selection" || onlySelected)) searchBox.current?.focus({ preventScroll: true })
      } else if (!plan && next !== "empty" && next !== "restore" && next !== "clearOptional") {
        await knowledge.onChange(scope, next)
        if (next === "inherit") searchBox.current?.focus()
      }
    }
    catch (cause) {
      const latest = session ? library?.knowledge(session, "") : undefined
      if (latest?.review || (Array.isArray(next) && confirmsKnowledge(latest?.scope, scope, next))) return
      const message = cause instanceof Error ? cause.message : ""
      setError(plan ? t("knowledgePicker.changed") : message.includes("知识库") ? message : "未确认本次选择，请刷新后核对。")
    } finally { saving.current = false; setPending(undefined) }
  }
  return <>
    <Input ref={searchBox} type="search" value={search} placeholder={searchLabel} aria-label={searchLabel}
      className="dc-expert-search" autoComplete="off"
      onBlur={() => { enterResults.current = false }}
      onCompositionStart={() => { enterResults.current = false; setComposing(true) }} onCompositionEnd={() => setComposing(false)}
      onChange={event => { enterResults.current = false; setSearch(event.target.value) }} onKeyDown={event => {
        enterResults.current = false
        if (event.key === "Escape" || event.key === "Tab") return
        event.stopPropagation()
        if (composing || event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === "Enter") event.preventDefault()
        if (event.key === "ArrowDown") {
          event.preventDefault()
          if (waitingForRows) enterResults.current = true
          else enterList()
        }
      }} />
    <div className="shrink-0 space-y-1 px-2 py-[3px] text-xs leading-[17px] text-muted-foreground empty:hidden">
      {plan ? <>
        {scope?.missing && <p role="status">{t("expertPicker.missingKnowledge")}</p>}
        {full && <p role="status">{t("knowledgePicker.limit", { limit: number(knowledgeSelectionLimit) })}</p>}
        {check.loading && <p role="status" className="sr-only">{t("loading")}</p>}
      </> : <>
        {scope?.missing && <p role="status">专家关联的部分知识库无权访问，{targetLabel}无法使用。</p>}
        {summary.hiddenRequired > 0 && <p role="status">{summary.hiddenRequired} 个专家必选库不在当前账号目录中，访问权限由设备确认。</p>}
        {summary.disabledRequired > 0 && <p role="status">{summary.disabledRequired} 个专家必选库已停用。</p>}
        {overlaps.length > 0 && <p role="status">有 {overlaps.length} 个必选库无法单独使用。「仅保留专家绑定」会移除这些库的个人选择，其他库不变。</p>}
        {cleaned && <p role="status">{summary.unavailable} 个非必选库已停用或无权访问。{session && summary.unavailable > 1
          ? "请一次移除失效项，再调整其他选择。" : "移除失效项会保留其他选择。"}</p>}
        {full && <p role="status">{limitIssue || (required.length === knowledgeSelectionLimit
          ? "专家必选库已占满 " + knowledgeSelectionLimit + " 个名额。"
          : inherited && ids.length > knowledgeSelectionLimit
            ? "最多可选 " + knowledgeSelectionLimit + " 个知识库。设备会跳过失效的默认库，并核对专家必选项。"
            : "已选满 " + knowledgeSelectionLimit + " 个知识库。要添加其他库，请先移除非必选项。")}</p>}
      </>}
      {/* 刷新目录不会重试写入草稿。保存失败时保留原勾选，提示用户重新选择。 */}
      {!session && error && <p role="alert" className="text-destructive [overflow-wrap:anywhere]">{error}</p>}
      {auth && plan ? <div role="alert" className="flex flex-wrap items-center justify-between gap-2">
        {t("knowledgePicker.auth")}<Button type="button" size="xs" variant="outline" disabled={waitingForRows} onClick={refresh}>{t("retry")}</Button>
      </div> : auth ? <div role="status" className="flex items-center justify-between gap-2">
        <span>{!library ? "需要设备资源授权才能确认选库。" : "工作台授权已失效。"}</span>
        {onAuthorize && <Button type="button" size="xs" variant="outline" disabled={busy} onClick={onAuthorize}>重新授权</Button>}
      </div> : (sessionError || (!unsupported && failure) || view?.issue || view?.review) && <div role="alert" className="flex items-center justify-between gap-2">
        <span className="min-w-0 text-destructive [overflow-wrap:anywhere]">{plan ? t("knowledgePicker.failed") : sessionError || failure || (view?.review
          ? "上次修改未获确认，勾选以设备返回为准。" : "设备报告会话资源异常，请刷新后核对。")}</span>
        <Button type="button" size="xs" variant="outline" disabled={busy || loading || view?.loading || check.loading} onClick={refresh}>
          {plan ? t("retry") : view?.review ? "刷新核对" : "重试"}
        </Button>
      </div>}
    </div>
    <div className="dc-knowledge-results">
    <div ref={list} className="dc-knowledge-list" aria-busy={waitingForRows} aria-description={readOnlyHint}>
      {unsupported ? <div role="status" className="flex flex-col items-center px-6 py-7 text-center">
        <span className="mb-3 grid size-11 place-items-center rounded-xl bg-muted text-muted-foreground"><HugeiconsIcon icon={LibraryIcon} size={24} strokeWidth={1.5} aria-hidden="true" /></span>
        <p className="text-sm font-medium">{plan ? t("knowledgePicker.unavailable") : "知识库暂未开放"}</p>
        {!plan && <p className="mt-1.5 max-w-64 text-xs leading-relaxed text-muted-foreground">当前服务器尚未提供此功能。<br />请联系管理员升级后使用。</p>}
      </div> : (loading && (!rows.length || (onlySelected && !visibleBooks))) ? <div className="dc-list-progress">
        <Spinner />
      </div> : onlySelected && !visibleBooks ? null : rows.length ? rows.map(({ id, book, name }, index) => {
        const checked = ids.includes(id), fixed = required.includes(id)
        // 已有会话不能提交仍包含失效项的中间范围；仅剩一项时仍可直接取消它。
        const leavesUnavailable = !!session && cleaned && (summary.unavailable > 1 || !checked || cleaned.includes(id))
        const disabled = locked || fixed || auth || loading || (!onlySelected && result.readOnly) || check.loading || !!check.error || leavesUnavailable ||
          (!checked && (full || !availableBook(book)))
        return <DropdownMenuCheckboxItem key={id} label={name} checked={checked} closeOnClick={false} disabled={disabled}
          aria-busy={pending === id} data-pending={waitingForRows && !fixed && !auth && !failure && !leavesUnavailable && (checked || (!full && availableBook(book)))}
          onKeyDown={event => {
            if (event.key !== "ArrowUp" || (index !== 0 && (!plan || event.currentTarget !== firstBook(list.current, plan)))) return
            event.preventDefault(); event.stopPropagation()
            searchBox.current?.focus()
          }}
          onCheckedChange={next => {
            if (disabled) return
            if (next && book) remember(book)
            void choose(next ? [...ids, id] : ids.filter(value => value !== id), id)
          }}>
          <span className="relative mt-px grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground" aria-hidden="true">
            <BookIcon client={client} book={book} size={16} menu />
            {pending === id && <span className="dc-item-progress"><Spinner small /></span>}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-1 leading-5"><bdi className="truncate">{name}</bdi>
              {fixed && <span>· {plan ? t("knowledgePicker.required") : "专家必选"}</span>}
            </span>
            {overlaps.includes(id) && <span className="dc-knowledge-detail">{plan ? t("knowledgePicker.personalDenied") : "个人选择不可用"}</span>}
            {book?.description && <span className="dc-knowledge-detail" dir="auto">{book.description}</span>}
            {!book ? <span className="dc-knowledge-detail">{plan ? t(fixed ? "knowledgePicker.hidden" : "knowledgePicker.denied")
              : fixed ? "当前账号无法查看，范围由设备确认" : "已移除或无权访问"}</span>
              : !availableBook(book) ? <span className="dc-knowledge-detail">{plan ? t("knowledgePicker.disabled") : "已停用"}</span>
              : book.document_count > 0 && (!plan || (Number.isSafeInteger(book.document_count) && Number.isSafeInteger(book.learned_count) && book.learned_count >= 0)) && <span className="dc-knowledge-detail">{plan
                ? t("knowledgePicker.counts", { learned: number(book.learned_count), total: number(book.document_count) })
                : <>{book.learned_count} / {book.document_count} 篇已学习</>}</span>}
          </span>
        </DropdownMenuCheckboxItem>
      }) : !failure && <p role="status" className="dc-expert-empty">
        {plan ? t(query ? "skillPicker.noMatch" : "knowledgePicker.empty") : query ? "没有找到匹配项" : total ? "本页没有已发布的知识库" : "暂无知识库"}
      </p>}
    </div>
    {!unsupported && (pages > 1 || page > 1) && <div className="dc-knowledge-pages flex shrink-0 items-center justify-between gap-2 px-3 py-2 text-xs text-muted-foreground">
      <Button type="button" size={plan ? "icon-xs" : "xs"} variant="ghost" disabled={loading || page === 1} onClick={() => setPage(page - 1)}
        aria-label={plan ? t("folderPicker.previous") : undefined}>{plan ? <ChevronLeft className="rtl:rotate-180" aria-hidden="true" /> : "上一页"}</Button>
      <span className="tabular-nums">{plan ? <bdi dir="ltr">{number(page)} / {number(pages)}</bdi> : <>第 {page} 页{total !== undefined && " · 共 " + total + " 条"}</>}</span>
      <Button type="button" size={plan ? "icon-xs" : "xs"} variant="ghost" disabled={loading || page >= pages} onClick={() => setPage(page + 1)}
        aria-label={plan ? t("folderPicker.next") : undefined}>{plan ? <ChevronRight className="rtl:rotate-180" aria-hidden="true" /> : "下一页"}</Button>
    </div>}
    </div>
    <div ref={footer} className="flex shrink-0 flex-col gap-1.5 border-t pt-1.5 empty:hidden">
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
        {scope && !unsupported && <Button type="button" variant={onlySelected ? "secondary" : "ghost"} size="xs"
          className="min-w-16 shrink-0 tabular-nums" aria-pressed={onlySelected} disabled={busy || !ids.length} data-pending={busy}
          onClick={() => showSelected(!onlySelected)}>{plan ? onlySelected ? t("knowledgePicker.all")
            : t("knowledgePicker.selected", { value: badge || (ids.length ? "–" : "0") })
            : onlySelected ? "查看全部" : "已选 " + (badge || (ids.length ? "–" : "0"))}</Button>}
        <Button type="button" size="icon-xs" variant="ghost" className="dc-refresh" aria-label={plan ? t("refresh") : "刷新知识库"} onClick={refresh}
          disabled={waitingForRows} data-pending={waitingForRows} aria-busy={waitingForRows && !busy && !updating}>
          <HugeiconsIcon icon={RefreshIcon} size={14} aria-hidden="true" />
        </Button>
      </div>
      {overlaps.length > 0 && <DropdownMenuItem closeOnClick={false} disabled={locked || auth || check.loading || !!failure}
        onClick={() => void choose({ releasePersonal: overlaps })}>{plan ? t("knowledgePicker.release", { value: number(overlaps.length) }) : "仅保留专家绑定"}</DropdownMenuItem>}
      {cleaned && <DropdownMenuItem closeOnClick={false} disabled={locked || auth || check.loading || !!failure || view?.review}
        aria-description={plan ? undefined : "只调整" + targetLabel + "的选库，保留其他选择，不删除知识库。"}
        onClick={() => { searchBox.current?.focus(); void choose(cleaned) }}>{plan ? t("knowledgePicker.remove", { value: number(summary.unavailable) }) : <>移除 {summary.unavailable} 个失效项</>}</DropdownMenuItem>}
      {plan ? <>
        {options && <DropdownMenuRadioGroup value={options.mode} aria-label={t("knowledgePicker.label")} onValueChange={mode => {
          if (mode === options.mode) return
          if (mode === "inherit" || mode === "empty") void choose(mode, "mode")
          if (mode === "custom" && options.canPin) void choose(options.ids, "mode")
        }}>
          <DropdownMenuRadioItem closeOnClick={false} value="inherit" disabled={locked || (!inherited && !canInherit)}>{t("knowledgePicker.inherit")}</DropdownMenuRadioItem>
          {options.independent.length > 0 && (!inherited || known) && <DropdownMenuRadioItem closeOnClick={false} value="custom"
            disabled={locked || (inherited && (!options.canPin || check.loading || !!failure || auth))}>
            {t("knowledgePicker.custom", { value: number(options.independent.length) })}
          </DropdownMenuRadioItem>}
          <DropdownMenuRadioItem closeOnClick={false} value="empty" disabled={locked}>{t("knowledgePicker.none")}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>}
        {knowledge.canRestore && <DropdownMenuItem closeOnClick={false} disabled={locked} onClick={() => void choose("restore")}>
          <Undo2 aria-hidden="true" />{t("knowledgePicker.restore")}
        </DropdownMenuItem>}
        {options?.canClearOptional && <DropdownMenuItem closeOnClick={false} disabled={locked || (inherited && (check.loading || !!failure || auth))}
          onClick={() => void choose("clearOptional")}>{t("knowledgePicker.clearOptional")}</DropdownMenuItem>}
        {!unsupported && <DropdownMenuItem disabled={busy || updating} onClick={onManage}>{t("knowledgePicker.manage")}</DropdownMenuItem>}
      </> : !unsupported && <div className="flex flex-wrap items-center gap-1">
        <DropdownMenuItem className="flex-1" data-pending={waitingForRows} disabled={busy || !!readOnlyHint || view?.loading} onClick={onManage}>管理知识库</DropdownMenuItem>
        {(cleaned ?? ids).some(id => !required.includes(id)) && <DropdownMenuItem closeOnClick={false} disabled={locked} data-pending={waitingForRows}
          onClick={() => void choose(required)}>{required.length ? "清空非必选项" : "清空选择"}</DropdownMenuItem>}
        {(canInherit || (inherited && scope)) && <DropdownMenuItem closeOnClick={false} disabled={inherited || locked || auth} data-pending={!inherited && waitingForRows}
          aria-description="保留专家必选项" onClick={() => void choose("inherit")}>{inherited ? "跟随设备默认" : "恢复默认"}</DropdownMenuItem>}
      </div>}
    </div>
  </>
}
