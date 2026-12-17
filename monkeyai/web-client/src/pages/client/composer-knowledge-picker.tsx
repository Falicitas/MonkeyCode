import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { ArrowLeft01Icon, LibraryIcon, RefreshIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenuCheckboxItem, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { useIsMobile } from "@/hooks/use-mobile"
import { availableBook, knowledgeAfterCleanup, knowledgeLimitIssue, knowledgeSelectionSummary, pickerBookHints, selectedBooks, unavailablePersonalBindings, type ComposerKnowledge } from "@/lib/composer-knowledge"
import type { ComposerConfig } from "@/lib/device-composer-options"
import { confirmsKnowledge, knowledgeSelectionLimit, type KnowledgeEdit } from "@/lib/device-knowledge"
import type { deviceSkillLibrary } from "@/lib/device-skill-library"
import { knowledgePageSize, knowledgeUnavailable } from "@/lib/knowledge"
import { accountKnowledge, knowledgeFirstPages, knowledgeRevision, subscribeKnowledge } from "@/lib/knowledge-first-pages"
import { BookIcon, useRead } from "../knowledge/shared"
import { useKnowledgePage } from "../knowledge/use-knowledge-page"
import "./composer-knowledge-picker.css"

type Library = ReturnType<typeof deviceSkillLibrary>
type Props = {
  knowledge: ComposerKnowledge
  session: string
  choice?: ComposerConfig
  library?: Library
  readOnlyHint?: string
  onAuthorize?: () => void
  onManage: () => void
}

function useSelection(props: Props, open: boolean) {
  const { knowledge: { user, choices }, session, choice, library } = props
  const view = library?.knowledge(session, choice?.expertId ?? "", choices, choice?.revision)
  const revision = useSyncExternalStore(subscribeKnowledge, knowledgeRevision)
  const account = knowledgeFirstPages(user)
  const hints = useMemo(() => pickerBookHints(user), [account, library, revision, user])
  const ids = view?.scope?.ids ?? []
  const key = JSON.stringify(ids)
  const force = useRef(false)
  const load = useCallback((signal: AbortSignal) => {
    const refresh = force.current
    force.current = false
    return selectedBooks(user, JSON.parse(key), signal, refresh, hints)
  }, [hints, key, user])
  const check = useRead(load, !ids.length || (!!session && !open))
  const summary = knowledgeSelectionSummary(view?.scope, check.value)
  const label = summary.label || (ids.length ? check.error ? "未能核对已选范围" : "正在核对选库…" : "")
  function refresh() {
    force.current = true
    check.refresh()
    library?.refreshKnowledge(session)
  }
  useEffect(() => { if (!open || !ids.length) hints.clear() }, [open, hints, ids.length])
  return { view, check, summary, label, refresh, hints }
}

export function ComposerKnowledgeMenu({ open, onOpenChange: setOpen, ...props }: Props & {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const trigger = useRef<HTMLDivElement>(null)
  const compact = useIsMobile()
  const selection = useSelection(props, open)
  const { summary, label } = selection
  return <DropdownMenuSub open={open} onOpenChange={setOpen}>
    <DropdownMenuSubTrigger ref={trigger} label="知识库" aria-label={label ? "知识库，" + label : "知识库"}
      aria-description={props.readOnlyHint} openOnHover delay={140} closeDelay={120} onClick={() => setOpen(true)}>
      <HugeiconsIcon icon={LibraryIcon} size={16} aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">知识库</span>
      {summary.badge && <span aria-hidden="true" title={label} className="shrink-0 text-xs tabular-nums text-muted-foreground">{summary.badge}</span>}
    </DropdownMenuSubTrigger>
    <DropdownMenuSubContent aria-label="知识库" side={compact ? "top" : "right"} align="start" sideOffset={6} alignOffset={-6}
      className="dc-menu dc-knowledge-menu">
      {compact && <DropdownMenuItem closeOnClick={false} onClick={() => { setOpen(false); trigger.current?.focus() }}>
        <HugeiconsIcon icon={ArrowLeft01Icon} size={14} aria-hidden="true" />返回更多操作
      </DropdownMenuItem>}
      {open && <KnowledgePanel {...props} selection={selection} />}
    </DropdownMenuSubContent>
  </DropdownMenuSub>
}

function focusFirstBook(list: HTMLDivElement | null) {
  const first = list?.querySelector<HTMLElement>('[role="menuitemcheckbox"]:not([aria-disabled="true"])')
    ?? list?.querySelector<HTMLElement>('[role="menuitemcheckbox"]')
  first?.focus()
}

function KnowledgePanel({ knowledge, session, choice, library, selection, readOnlyHint, onAuthorize, onManage }: Props & {
  selection: ReturnType<typeof useSelection>
}) {
  const { view, check, summary, label } = selection
  const scope = view?.scope, ids = scope?.ids ?? [], required = scope?.required ?? []
  const client = useMemo(() => accountKnowledge(knowledge.user), [knowledge.user])
  const [search, setSearch] = useState(""), [query, setQuery] = useState(""), [page, setPage] = useState(1)
  const [composing, setComposing] = useState(false), [onlySelected, setOnlySelected] = useState(false)
  const [pending, setPending] = useState(false), [error, setError] = useState("")
  const saving = useRef(false), list = useRef<HTMLDivElement>(null)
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
  const cleaned = summary.unavailable ? knowledgeAfterCleanup(scope, known) : undefined
  const overlaps = knowledge.choices && !session ? unavailablePersonalBindings(scope, known) : []
  const selected = ids.map((id, i) => {
    const book = known?.get(id)
    const name = book?.name ?? ((required.includes(id) ? "专家关联的知识库 " : "不可用的知识库 ") + (i + 1))
    return { id, book, name }
  }).filter(({ name, book }) => (name + " " + (book?.description ?? "")).toLowerCase().includes(query.toLowerCase()))
  const start = (page - 1) * knowledgePageSize
  const rows = onlySelected ? selected.slice(start, start + knowledgePageSize) : (result.value?.knowledge_bases ?? [])
    .filter(book => book.has_effective_content !== false && book.permissions?.can_read === true)
    .map(book => ({ id: book.id.toLowerCase(), book, name: book.name }))
  const total = onlySelected ? selected.length : result.value?.total_count
  const pages = Math.max(1, Math.ceil((total ?? 0) / knowledgePageSize))
  useEffect(() => { if (!filtering && total !== undefined && page > pages) setPage(pages) }, [filtering, total, page, pages])
  useEffect(() => { if (list.current) list.current.scrollTop = 0 }, [onlySelected, query, page])

  const busy = pending || view?.saving
  const locked = !scope || !!readOnlyHint || view?.loading || busy
  const loading = filtering || (onlySelected ? check.loading : result.loading)
  const auth = (!library && !!onAuthorize) || check.needsAuth || (!onlySelected && result.needsAuth)
  const failure = view?.error || (!onlySelected && result.error) || check.error
  const unsupported = failure === knowledgeUnavailable
  const sessionError = session && error
  const full = ids.length >= knowledgeSelectionLimit
  const inherited = !session && knowledge.choices === undefined
  const canInherit = !session && !inherited && !!library?.knowledge("", choice?.expertId ?? "").scope
  const limitIssue = scope && knowledgeLimitIssue(scope, inherited, known)
  const waitingForRows = !!(loading || check.loading || view?.loading || busy)
  // 防抖和读取期间按下的 ↓ 只对本次搜索有效，不能在用户离开后夺回焦点。
  useEffect(() => {
    if (waitingForRows || !enterResults.current) return
    enterResults.current = false
    const input = searchBox.current
    if (!failure && !auth && input && input.ownerDocument.activeElement === input) focusFirstBook(list.current)
  }, [waitingForRows, failure, auth])
  function refresh() {
    setError("")
    if (!onlySelected) result.refresh()
    selection.refresh()
  }
  async function choose(next: KnowledgeEdit) {
    if (saving.current || locked || !scope) return
    saving.current = true
    setPending(true); setError("")
    try {
      await knowledge.onChange(scope, next)
      if (next === "inherit") searchBox.current?.focus()
    }
    catch (cause) {
      const latest = session ? library?.knowledge(session, "") : undefined
      if (latest?.review || (Array.isArray(next) && confirmsKnowledge(latest?.scope, scope, next))) return
      const message = cause instanceof Error ? cause.message : ""
      setError(message.includes("知识库") ? message : "未确认本次选择，请刷新后核对。")
    } finally { saving.current = false; setPending(false) }
  }
  return <>
    <div className="flex shrink-0 items-center gap-1">
      <Input ref={searchBox} type="search" value={search} placeholder={onlySelected ? "搜索已选知识库" : "搜索知识库"} aria-label="搜索知识库"
        className="h-8 rounded-lg bg-background shadow-none md:h-7 md:text-xs" autoComplete="off"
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
            else focusFirstBook(list.current)
          }
        }} />
      <Button type="button" size="icon-xs" variant="ghost" title="刷新知识库" aria-label="刷新知识库" onClick={refresh}
        disabled={busy || loading || view?.loading || check.loading}>
        <HugeiconsIcon icon={RefreshIcon} size={14} aria-hidden="true" />
      </Button>
    </div>
    <div className="shrink-0 space-y-1 px-2 text-xs leading-relaxed text-muted-foreground">
      {scope && <div className="flex items-center justify-between gap-1">
        <span role="status">{busy ? "正在保存选择…" : !ids.length ? (inherited ? "设备默认" : "") + "未选知识库，本次对话不检索知识库。"
          : !summary.label ? label : label + (inherited ? " · 跟随设备默认" : "") + (required.length ? " · 专家必选 " + required.length + " 个" : "")}</span>
        {ids.length > 0 && <Button type="button" variant="ghost" size="xs" disabled={busy} aria-pressed={onlySelected}
          onClick={() => showSelected(!onlySelected)}>{onlySelected ? "查看全部" : "查看已选"}</Button>}
      </div>}
      {view?.loading && !scope && <p role="status">正在读取设备选择…</p>}
      {readOnlyHint && !busy && <p role="note">{readOnlyHint}</p>}
      {scope?.missing && <p role="status">专家关联的部分知识库无权访问，本次对话无法使用。</p>}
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
      {/* 刷新目录不会重试写入草稿。保存失败时保留原勾选，提示用户重新选择。 */}
      {!session && error && <p role="alert" className="text-destructive [overflow-wrap:anywhere]">{error}</p>}
      {auth ? <div role="status" className="flex items-center justify-between gap-2">
        <span>{!library ? "需要设备资源授权才能确认选库。" : "工作台授权已失效。"}</span>
        {onAuthorize && <Button type="button" size="xs" variant="outline" disabled={busy} onClick={onAuthorize}>重新授权</Button>}
      </div> : (sessionError || (!unsupported && failure) || view?.issue || view?.review) && <div role="alert" className="flex items-center justify-between gap-2">
        <span className="min-w-0 text-destructive [overflow-wrap:anywhere]">{sessionError || failure || (view?.review
          ? "上次修改未获确认，勾选以设备返回为准。" : "设备报告会话资源异常，请刷新后核对。")}</span>
        <Button type="button" size="xs" variant="outline" disabled={busy || loading || view?.loading || check.loading} onClick={refresh}>
          {view?.review ? "刷新核对" : "重试"}
        </Button>
      </div>}
    </div>
    <div ref={list} className="dc-knowledge-list" aria-busy={loading || busy}>
      {unsupported ? <div role="status" className="flex flex-col items-center gap-2 px-4 py-5 text-center text-sm">
        <span className="grid size-11 place-items-center rounded-xl bg-muted text-muted-foreground"><HugeiconsIcon icon={LibraryIcon} size={24} aria-hidden="true" /></span>
        <span>{knowledgeUnavailable}</span><Button type="button" size="xs" variant="outline" disabled={loading} onClick={refresh}>重试</Button>
      </div> : (filtering || (loading && (!rows.length || (onlySelected && !known)))) ? <div role="status" className="flex items-center justify-center gap-2 py-5 text-xs text-muted-foreground">
        <Spinner />正在加载知识库…
      </div> : onlySelected && !known ? null : rows.length ? rows.map(({ id, book, name }, index) => {
        const checked = ids.includes(id), fixed = required.includes(id)
        // 已有会话不能提交仍包含失效项的中间范围；仅剩一项时仍可直接取消它。
        const leavesUnavailable = !!session && cleaned && (summary.unavailable > 1 || !checked || cleaned.includes(id))
        const disabled = locked || fixed || auth || loading || (!onlySelected && result.readOnly) || check.loading || !!check.error || leavesUnavailable ||
          (!checked && (full || !availableBook(book)))
        return <DropdownMenuCheckboxItem key={id} label={name} checked={checked} closeOnClick={false} disabled={disabled}
          onKeyDown={event => {
            if (index !== 0 || event.key !== "ArrowUp") return
            event.preventDefault(); event.stopPropagation()
            searchBox.current?.focus()
          }}
          onCheckedChange={next => {
            if (disabled) return
            if (next && book) remember(book)
            void choose(next ? [...ids, id] : ids.filter(value => value !== id))
          }}>
          <span className="mt-px grid size-6 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground" aria-hidden="true">
            <BookIcon client={client} book={book} size={16} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1"><span className="truncate" title={name}>{name}</span>
              {fixed && <span className="shrink-0 text-xs text-muted-foreground">专家必选</span>}
            </span>
            {overlaps.includes(id) && <span className="dc-knowledge-detail">个人选择不可用</span>}
            {book?.description && <span className="dc-knowledge-detail" title={book.description}>{book.description}</span>}
            {!book ? <span className="dc-knowledge-detail">{fixed ? "当前账号无法查看，范围由设备确认" : "已移除或无权访问"}</span>
              : !availableBook(book) ? <span className="dc-knowledge-detail">已停用</span>
              : book.document_count > 0 && <span className="dc-knowledge-detail">已学习 {book.learned_count} / {book.document_count} 篇</span>}
          </span>
        </DropdownMenuCheckboxItem>
      }) : !failure && <p role="status" className="px-3 py-6 text-center text-sm text-muted-foreground">
        {query ? "没有匹配的知识库" : total ? "本页没有已发布的知识库" : "暂无可用的知识库"}
      </p>}
    </div>
    {(pages > 1 || page > 1) && <div className="flex shrink-0 items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
      <Button type="button" size="xs" variant="ghost" disabled={loading || page === 1} onClick={() => setPage(page - 1)}>上一页</Button>
      <span className="tabular-nums">{page}{total !== undefined && " / " + pages} 页</span>
      <Button type="button" size="xs" variant="ghost" disabled={loading || page >= pages} onClick={() => setPage(page + 1)}>下一页</Button>
    </div>}
    <div className="flex shrink-0 flex-col gap-1 border-t pt-1.5">
      {overlaps.length > 0 && <DropdownMenuItem closeOnClick={false} disabled={locked || auth || check.loading || !!failure}
        onClick={() => void choose({ releasePersonal: overlaps })}>仅保留专家绑定</DropdownMenuItem>}
      {cleaned && <DropdownMenuItem closeOnClick={false} disabled={locked || auth || check.loading || !!failure || view?.review}
        aria-description="只调整本次对话的选库，保留其他选择，不删除知识库。"
        onClick={() => { searchBox.current?.focus(); void choose(cleaned) }}>移除 {summary.unavailable} 个失效项</DropdownMenuItem>}
      {(cleaned ?? ids).some(id => !required.includes(id)) && <DropdownMenuItem closeOnClick={false} disabled={locked}
        onClick={() => void choose(required)}>{required.length ? "清空非必选项" : "清空选择"}</DropdownMenuItem>}
      {canInherit && <DropdownMenuItem closeOnClick={false} disabled={locked || auth}
        title="仅恢复当前草稿的选库，保留专家必选项。" onClick={() => void choose("inherit")}>跟随设备默认</DropdownMenuItem>}
      <DropdownMenuItem disabled={busy || !!readOnlyHint || view?.loading || unsupported} onClick={onManage}>管理知识库</DropdownMenuItem>
    </div>
  </>
}
