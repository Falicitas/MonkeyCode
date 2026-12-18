import {
  Fragment,
  type Dispatch,
  type DragEvent,
  type SetStateAction,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Csv01Icon,
  Doc01Icon,
  DocumentCodeIcon,
  File01Icon,
  FileImageIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  Folder01Icon,
  Image01Icon,
  Image02Icon,
  Pdf01Icon,
  Presentation01Icon,
  SourceCodeSquareIcon,
  VectorSquareIcon,
  Xls01Icon,
} from "@hugeicons/core-free-icons"
import {
  ArrowLeft,
  Ellipsis,
  FolderSearch,
  Info,
  ListFilter,
  RefreshCw,
  Upload,
  Plus,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
} from "lucide-react"
import {
  RevisionConflict,
  Unconfirmed,
  batchLimit,
  canDropIntoFolder,
  deletionScope,
  directoryCounts,
  directoryFileName,
  directoryOrder,
  directoryPageFor,
  directoryResultPage,
  directoryRows,
  directoryTreeRows,
  documentFormat,
  documentPageSize,
  orderApplied,
  planDirectoryMove,
  reconcileSelection,
  reflectLearning,
  type DirectoryOrder,
  type DocumentLearning,
  type DocumentNode,
  type Operation,
} from "@/lib/knowledge"
import type { AccountKnowledge } from "@/lib/knowledge-first-pages"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu"
import { BookForm, type BookWritePolicy } from "./book-form"
import { Sharing } from "./sharing"
import { BookIcon, SearchBox, Feedback, FormDialog, RefreshFailure, useRead, date, scheduleLearningRefresh, type EditorPane } from "./shared"
import { Editor, Reader, learningStatuses, status } from "./documents"
import { ImportDialog } from "./import"

const documentIcons = new Map<string, [typeof File01Icon, string]>([
  ["txt", [FileTextIcon, "text-muted-foreground"]],
  ["md", [DocumentCodeIcon, "text-blue-700 dark:text-blue-300"]],
  ["docx", [Doc01Icon, "text-blue-700 dark:text-blue-300"]],
  ["csv", [Csv01Icon, "text-success"]],
  ["xls", [Xls01Icon, "text-success"]],
  ["xlsx", [FileSpreadsheetIcon, "text-success"]],
  ["html", [SourceCodeSquareIcon, "text-warning"]],
  ["pptx", [Presentation01Icon, "text-warning"]],
  ["pdf", [Pdf01Icon, "text-destructive"]],
  ["svg", [VectorSquareIcon, "text-violet-700 dark:text-violet-300"]],
  ["jpg", [Image01Icon, "text-violet-700 dark:text-violet-300"]],
  ["png", [FileImageIcon, "text-violet-700 dark:text-violet-300"]],
  ["webp", [Image02Icon, "text-violet-700 dark:text-violet-300"]],
])

function nodeSubtitle(node: DocumentNode, children: Map<string, number>) {
  if (node.node_type === "folder") return (children.get(node.id) ?? 0).toLocaleString("zh-CN") + " 项"
  const name = directoryFileName(node)
  if (name && name !== node.title) return name
  const format = documentFormat(node)
  if (format === "md") return "Markdown 文档"
  if (format === "txt") return "文本文档"
  return documentIcons.has(format) ? format.toUpperCase() : "文档"
}

function NodeIcon({ node, compact = false }: { node: DocumentNode; compact?: boolean }) {
  const folder = node.node_type === "folder"
  const format = documentFormat(node)
  const mark = folder ? undefined : documentIcons.get(format)
  const label = folder ? "文件夹" : mark ? format.toUpperCase() : "文档"
  return (
    <span className={compact ? "mt-0.5 shrink-0" : "shrink-0"} title={label}>
      <HugeiconsIcon
        aria-hidden="true"
        icon={folder ? Folder01Icon : mark?.[0] ?? File01Icon}
        size={compact ? 16 : 20}
        strokeWidth={1.6}
        className={folder ? "text-primary" : mark?.[1] ?? "text-muted-foreground"}
      />
      <span className="sr-only">{label}：</span>
    </span>
  )
}

type LocationTarget = Pick<DocumentNode, "id" | "node_type"> & { revision?: number; order?: DirectoryOrder }
type DropTarget = { id: string | null; position: "inside" | "before" | "after" }
type CreateKind = "folder" | "document" | "import"
type FolderLocation = { parent: string | null; path: DocumentNode[] }
type View =
  | { create: CreateKind; target: FolderLocation }
  | "settings"
  | "sharing"
  | "remove"
  | { reader: string; edit: boolean }
  | { rename: DocumentNode }
  | { order: DirectoryOrder }
  | { op: Operation; nodes: DocumentNode[]; reasons?: ReadonlyMap<string, string> }
const labels = { move: "移动", delete: "删除", restudy: "重新学习" }
const dragType = "application/x-knowledge-node"
const filters = { ...learningStatuses, failed: "学习异常", processing: "等待或学习中" } as const
type Filter = keyof typeof filters
function parents(id: string | null, byId: Map<string, DocumentNode>) {
  const seen = new Set<string>()
  const result: DocumentNode[] = []
  while (id && !seen.has(id)) {
    const node = byId.get(id)
    if (!node) break
    seen.add(id)
    result.unshift(node)
    id = node.parent_id ?? null
  }
  return result
}
function folderLocation(parent: string | null | undefined, byId: Map<string, DocumentNode>): FolderLocation | undefined {
  // 根目录是 null，undefined 表示阅读详情尚未确认位置，不能退回搜索前的文件夹。
  if (parent === undefined) return
  const path = parents(parent, byId)
  if (parent !== null && (!path.length || path[0].parent_id || path.some(n => n.node_type !== "folder"))) return
  return { parent, path }
}
function FolderPath({ path }: { path: DocumentNode[] }) {
  return (
    <bdi dir="ltr" className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">
      {path.map((folder, index) => (
        <Fragment key={folder.id}>
          {index > 0 && " / "}
          <bdi dir="auto">{folder.title}</bdi>
        </Fragment>
      ))}
    </bdi>
  )
}

const treeRowHeight = 32
function DirectoryTree({ byId, counts, selected, located, matches, disabledReason, choose, collapse }: {
  byId: Map<string, DocumentNode>
  counts: Map<string, number>
  selected: string | null
  located?: string
  matches?: DocumentNode[]
  disabledReason?: string
  choose: (node: DocumentNode | null) => void
  collapse: [Set<string>, Dispatch<SetStateAction<Set<string>>>]
}) {
  const tree = useRef<HTMLDivElement>(null)
  const prefix = useId()
  const disabled = Boolean(disabledReason)
  const filtered = Boolean(matches)
  const highlighted = located ?? selected
  const [collapsed, setCollapsed] = collapse
  const [cursor, point] = useState(highlighted)
  const [start, setStart] = useState(0)
  const branch = useRef("")
  useLayoutEffect(() => {
    // 仅在切换阅读目标或实际路径变化时展开祖先，轮询不打断手动折叠。
    const path = parents(highlighted, byId).map(n => n.id)
    const key = JSON.stringify([selected, filtered, path])
    if (key === branch.current) return
    branch.current = key
    point(highlighted)
    if (filtered || !highlighted) return
    const ancestors = path.slice(0, -1)
    setCollapsed(previous => {
      if (!ancestors.some(id => previous.has(id))) return previous
      const next = new Set(previous)
      for (const id of ancestors) next.delete(id)
      return next
    })
  }, [selected, highlighted, filtered, byId])
  const items = useMemo(() => directoryTreeRows(byId, collapsed, matches), [byId, collapsed, matches])
  const active = useMemo(() => Math.max(0, items.findIndex(r => r.node.id === cursor)), [items, cursor])
  const reveal = useCallback(() => {
    const el = tree.current
    if (!el) return
    const top = active * treeRowHeight
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + treeRowHeight > el.scrollTop + el.clientHeight)
      el.scrollTop = top + treeRowHeight - el.clientHeight
    setStart(Math.max(0, Math.floor(el.scrollTop / treeRowHeight) - 6))
  }, [active])
  useLayoutEffect(reveal, [reveal, cursor, filtered])
  function toggle(id: string) {
    if (matches) return
    setCollapsed(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  function open(node: DocumentNode, hasChildren: boolean) {
    if (disabled) return
    point(node.id)
    if (hasChildren && !filtered) toggle(node.id)
    if (node.id !== selected || located || filtered) choose(node)
  }
  // 目录可跨越很多页，仅挂载滚动窗口附近的行，并保留键盘活动项。
  const first = Math.min(start, Math.max(0, items.length - 40))
  const indexes = Array.from({ length: Math.min(40, items.length) }, (_, i) => first + i)
  if (active < first) indexes.unshift(active)
  if (active >= first + 40) indexes.push(active)
  return (
    <aside aria-label="知识库目录" className="flex min-h-0 min-w-0 flex-col gap-1 rounded-lg border bg-muted/30 p-2">
      <h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">{matches ? "匹配目录" : "目录"}</h3>
      <Button type="button" size="sm" variant="ghost" disabled={disabled}
        aria-current={!matches && !highlighted ? "page" : undefined}
        className="w-full shrink-0 justify-start aria-[current=page]:bg-accent"
        onClick={() => choose(null)}>
        <HugeiconsIcon icon={Folder01Icon} size={16} aria-hidden />全部文档
      </Button>
      {items.length ? (
        <div ref={tree} role="tree" aria-label="文档目录" aria-disabled={disabled}
          aria-describedby={disabled ? prefix + "hint" : undefined}
          aria-activedescendant={prefix + active} tabIndex={disabled ? -1 : 0}
          className="kb-tree min-h-0 flex-1 overflow-auto overscroll-contain rounded-md outline-none aria-disabled:opacity-60"
          onFocus={e => { if (e.currentTarget.matches(":focus-visible")) reveal() }}
          onScroll={e => setStart(Math.max(0, Math.floor(e.currentTarget.scrollTop / treeRowHeight) - 6))}
          onKeyDown={e => {
            if (disabled || e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return
            const { node, expanded: openBranch } = items[active]
            const rtl = getComputedStyle(e.currentTarget).direction === "rtl"
            const key = e.key
            if (key === "Enter" || key === " ") { if (!e.repeat) open(node, openBranch !== undefined) }
            else if (key === "Home") point(items[0].node.id)
            else if (key === "End") point(items[items.length - 1].node.id)
            else if (key === "ArrowDown" || key === "ArrowUp")
              point(items[active + (key === "ArrowDown" ? 1 : -1)]?.node.id ?? node.id)
            else if (key === (rtl ? "ArrowLeft" : "ArrowRight")) {
              if (openBranch === false) toggle(node.id)
              else if (openBranch) point(items[active + 1].node.id)
            } else if (key === (rtl ? "ArrowRight" : "ArrowLeft")) {
              if (openBranch && !matches) toggle(node.id)
              else if (node.parent_id) point(node.parent_id)
            } else return
            e.preventDefault()
          }}>
          <div role="none" className="relative" style={{ height: items.length * treeRowHeight }}>
            {indexes.map(i => {
              const { node, level, size, index, expanded: openBranch } = items[i]
              return (
                <div key={node.id} role="treeitem" id={prefix + i} title={node.title}
                  aria-level={level} aria-posinset={index + 1} aria-setsize={size} aria-expanded={openBranch}
                  aria-selected={highlighted === node.id} data-active={active === i || undefined}
                  className="absolute inset-x-0 flex cursor-pointer items-center gap-1.5 rounded-md pe-2 text-[13px] hover:bg-muted aria-selected:bg-accent aria-selected:font-medium"
                  style={{ top: i * treeRowHeight, height: treeRowHeight, paddingInlineStart: "min(" + ((level - 1) * 12 + 4) + "px, 30%)" }}
                  onClick={() => {
                    if (disabled) return
                    tree.current?.focus({ preventScroll: true })
                    open(node, openBranch !== undefined)
                  }}>
                  {openBranch === undefined ? <span className="w-3 shrink-0" /> : openBranch
                    ? <ChevronDown className="size-3 shrink-0" aria-hidden />
                    : <ChevronRight className="size-3 shrink-0 rtl:rotate-180" aria-hidden />}
                  <NodeIcon node={node} compact />
                  <bdi className="min-w-0 flex-1 truncate">{node.title}</bdi>
                  {node.node_type === "folder" && (
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {(counts.get(node.id) ?? 0).toLocaleString("zh-CN")}<span className="sr-only"> 项</span>
                    </span>
                  )}
                  {node.node_type === "document" && node.status !== "learned" && (
                    <span className={node.status === "failed" ? "text-destructive" : "text-primary"} title={status(node)}>
                      <span aria-hidden>{node.status === "failed" ? "!" : "•"}</span>
                      <span className="sr-only">{status(node)}</span>
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      ) : <p className="p-2 text-xs text-muted-foreground">{matches ? "没有匹配的项目" : "暂无文档"}</p>}
      {disabledReason && <p id={prefix + "hint"} className="px-2 text-xs text-muted-foreground">{disabledReason}</p>}
    </aside>
  )
}

export function BookDetail({
  client,
  policy,
  id,
  back,
}: {
  client: AccountKnowledge
  policy: BookWritePolicy
  id: string
  back: (note?: string) => void
}) {
  const load = useCallback(
    async (s: AbortSignal) => {
      const book = await client.book(id, s)
      if (!book.permissions?.can_read || book.has_effective_content === false)
        throw new Error("知识库暂不可用，请返回列表检查审批状态或访问权限。")
      return { book, rows: await client.documents(id, s) }
    },
    [client, id],
  )
  const [view, show] = useState<View | null>(null),
    [folder, enter] = useState<string | null>(null),
    [query, find] = useState(""),
    [filter, setFilter] = useState<Filter | null>(null),
    [note, notify] = useState("")
  const [selection, select] = useState<DocumentNode[]>([]),
    [target, move] = useState("")
  const [dragSource, setDragSource] = useState<DocumentNode | null>(null)
  const [dropTarget, setDropTarget] = useState<DropTarget>()
  function endDrag() {
    setDragSource(null)
    setDropTarget(undefined)
  }
  const [page, go] = useState(1)
  const browser = useRef<HTMLDivElement>(null)
  const mainPane = useRef<HTMLDivElement>(null)
  const collapse = useState(() => new Set<string>())
  const [wide, setWide] = useState(false)
  const split = wide && !selection.length
  const reading = split && view && typeof view === "object" && "reader" in view
    ? view.reader : null
  const [readerParent, setReaderParent] = useState<string | null>()
  const creating = view && typeof view === "object" && "create" in view ? view : null
  useLayoutEffect(() => {
    if (!reading && mainPane.current) mainPane.current.scrollTop = 0
  }, [folder, query, filter, page, reading])
  const [stale, setStale] = useState(false)
  const checking = useRef<AbortController | null>(null)
  useEffect(() => () => checking.current?.abort(), [])
  const paging = useRef<HTMLDivElement>(null)
  const focusPage = useRef(false)
  useLayoutEffect(() => {
    if (!focusPage.current) return
    focusPage.current = false
    paging.current?.focus({ preventScroll: true })
    paging.current?.scrollIntoView({ block: "start" })
  }, [page])
  const destinationId = useId()
  const crumb = useRef<HTMLButtonElement>(null)
  const selectAll = useRef<HTMLElement>(null)
  const returnToSelectAll = useRef(false)
  function clearSelection() {
    returnToSelectAll.current = true
    select([])
  }
  useLayoutEffect(() => {
    if (!returnToSelectAll.current) return
    returnToSelectAll.current = false
    selectAll.current?.focus()
  }, [selection])
  const focusPath = useRef(false)
  const [locatedId, setLocatedId] = useState<string>()
  const locatedButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!focusPath.current) return
    focusPath.current = false
    const target = locatedButton.current
    if (target) {
      target.focus({ preventScroll: true })
      target.scrollIntoView({ block: "center" })
    } else crumb.current?.focus()
  }, [folder, query, filter, locatedId, page, view])
  // 打开弹窗时取消在途刷新，避免迟到的失败响应卸载编辑器。
  const { value: loaded, error, refresh, loading } = useRead(load, view !== null, {
    keepOnInterruption: true,
  })
  // 阅读时只同步学习标记。下一次完整目录读取自动取代这些局部变化。
  type Directory = NonNullable<typeof loaded>
  const [observed, setObserved] = useState<{ source: Directory; value: Directory }>()
  const value = observed && observed.source === loaded ? observed.value : loaded
  useEffect(() => setObserved(previous => previous?.source === loaded ? previous : undefined), [loaded])
  const onLearning = useCallback((summary: DocumentLearning) => {
    if (!loaded) return
    setObserved(previous => {
      const base = previous?.source === loaded ? previous.value : loaded
      const rows = reflectLearning(base.rows, summary)
      if (rows === base.rows) return previous
      const learned_count = rows.filter(row => row.node_type === "document" && row.status === "learned").length
      return { source: loaded, value: { rows, book: { ...base.book, learned_count } } }
    })
  }, [loaded])
  const ready = Boolean(value)
  useLayoutEffect(() => {
    const el = browser.current
    if (!el || typeof ResizeObserver === "undefined") return
    // 设置分区宽度受侧栏和界面缩放影响，不能直接用视口宽度判断。
    const measure = () => setWide(el.clientWidth >= 720)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ready])
  const byId = useMemo(
    () => new Map(value?.rows.map((n) => [n.id, n])),
    [value],
  )
  const pendingLocation = useRef<(LocationTarget & { before: typeof value }) | null>(null)
  function cancelLocation() {
    pendingLocation.current = null
  }
  useLayoutEffect(() => {
    const saved = pendingLocation.current
    if (!saved) return
    // 关闭编辑或导入弹窗后会先显示旧目录，只在随后第一次读取完成时定位。
    if (!error && value === saved.before) return
    cancelLocation()
    if (error || !value) return
    const row = byId.get(saved.id)
    if (!row || row.node_type !== saved.node_type ||
      (saved.revision !== undefined && row.revision < saved.revision)) {
      notify((text) => text + " 当前目录尚未显示对应项目，请刷新核对。")
      return
    }
    const parent = row.parent_id || null
    if (saved.order) {
      const applied = orderApplied(value.rows, saved.order)
      notify(applied ? "目录顺序已更新。" : "排序已提交，但最新目录与预期位置不一致，请核对。")
      if (parent !== (saved.order.node.parent_id ?? null)) return
    }
    const nextPage = directoryPageFor(value.rows, parent, row.id)
    if (nextPage === null) return
    focusPath.current = true
    enter(parent)
    go(nextPage)
    setLocatedId(row.id)
  }, [value, error, byId])
  const counts = useMemo(() => directoryCounts(value?.rows ?? []), [value])
  useEffect(() => {
    if (!value || error || loading || view || dragSource || selection.length || !counts.processing) return
    return scheduleLearningRefresh(refresh, 5000)
  }, [value, error, loading, view, dragSource, selection, counts, refresh])
  const exit = (
    <Button
      autoFocus
      variant="ghost"
      size="sm"
      className="-ms-2 justify-self-start text-muted-foreground"
      onClick={() => back()}
    >
      <ArrowLeft />
      知识库
    </Button>
  )
  const interrupted = Boolean(error)
  const rights = interrupted ? undefined : value?.book.permissions
  const write = Boolean(rights?.can_write_content)
  function refreshDirectory() {
    if (reading) close()
    notify("")
    policy.refresh()
    refresh()
  }
  const path = parents(folder, byId),
    current = path[path.length - 1]?.id ?? null
  const needle = query.trim()
  const filterLabel = filter ? filters[filter] : "全部状态"
  function changeFilter(next: Filter | null) {
    if (next === filter) return
    if (reading) close()
    setLocatedId(undefined)
    select([])
    notify("")
    go(1)
    setFilter(next)
  }
  const globalResults = Boolean(needle || filter)
  const visible = useMemo(
    () => directoryRows(value?.rows ?? [], current, needle, filter),
    [value, current, needle, filter],
  )
  const positioned = useMemo(() => visible.length > 1 && visible.every((n) => Number.isFinite(n.position)), [visible])
  const canDrag = write && !loading && !view && !globalResults && !selection.length
  const canSort = canDrag && positioned
  const dragIndex = dragSource ? visible.indexOf(dragSource) : -1
  useEffect(() => {
    if (dragSource && (!canDrag || dragIndex < 0)) endDrag()
  }, [canDrag, dragSource, dragIndex])
  function dropProps(destination: string | null, index?: number) {
    if (!canDrag || !dragSource || dragIndex < 0 || dragSource.id === destination) return {}
    const inside = canDropIntoFolder(dragSource, destination, byId)
    if (!inside && (!canSort || index === undefined)) return {}
    function landing(event: DragEvent<HTMLElement>): { position: DropTarget["position"]; order?: DirectoryOrder } | null {
      if (index === undefined || !canSort) return inside ? { position: "inside" } : null
      const rect = event.currentTarget.getBoundingClientRect()
      const fraction = (event.clientY - rect.top) / rect.height
      if (visible[index].node_type === "folder" && fraction > 0.25 && fraction < 0.75)
        return inside ? { position: "inside" } : null
      const before = fraction < 0.5
      const gap = before ? index : index + 1
      const order = directoryOrder(visible, dragIndex, gap > dragIndex ? gap - 1 : gap)
      return order ? { position: before ? "before" : "after", order } : null
    }
    return {
      "data-kb-drop": dropTarget?.id === destination ? dropTarget.position : undefined,
      onDragOver(event: DragEvent<HTMLElement>) {
        if (!event.dataTransfer.types.includes(dragType)) return
        const drop = landing(event)
        if (!drop) {
          setDropTarget(undefined)
          return
        }
        event.preventDefault()
        event.dataTransfer.dropEffect = "move"
        setDropTarget((active) => active?.id === destination && active.position === drop.position
          ? active : { id: destination, position: drop.position })
      },
      onDragLeave(event: DragEvent<HTMLElement>) {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
        setDropTarget((active) => active?.id === destination ? undefined : active)
      },
      onDrop(event: DragEvent<HTMLElement>) {
        event.preventDefault()
        endDrag()
        if (event.dataTransfer.getData(dragType) !== dragSource.id) return
        const drop = landing(event)
        if (!drop) return
        if (drop.order) return show({ order: drop.order })
        move(destination ?? "")
        show({ op: "move", nodes: [dragSource] })
      },
    }
  }
  const picked = useMemo(
    () => write ? reconcileSelection(visible, selection) : [],
    [write, visible, selection],
  )
  useLayoutEffect(() => {
    // 断网时仅展示旧目录，重试成功后再核对；权限失效则清空。
    if ((value && interrupted) || picked.length === selection.length) return
    select(picked)
    if (write) notify("有 " + (selection.length - picked.length) + " 项已变更或不再匹配，已取消勾选。")
  }, [value, interrupted, picked, selection.length, write])
  if (!value)
    return (
      <section>
        <header>{exit}</header>
        <Feedback error={error} retry={refresh} />
      </section>
    )
  const { book, rows } = value
  const createTarget = folderLocation(reading ? readerParent : current, byId)
  function create(kind: CreateKind) {
    // 打开表单会卸载阅读器，固定点击时的路径，不改动原列表的搜索和分页。
    if (write && createTarget) show({ create: kind, target: createTarget })
  }
  const destination = [book.name, ...(creating?.target.path ?? path).map((p) => p.title)].join(" / ")
  const pages = Math.max(1, Math.ceil(visible.length / documentPageSize))
  const activePage = Math.min(page, pages)
  const start = (activePage - 1) * documentPageSize
  const pageRows = visible.slice(start, start + documentPageSize)
  const selected = new Set(picked.map((n) => n.id))
  const pickedDocuments = picked.filter((n) => n.node_type === "document")
  const pageIds = new Set(pageRows.map((n) => n.id))
  const elsewhere = picked.filter((n) => !pageIds.has(n.id))
  const onPage = picked.length - elsewhere.length
  const canLocate = globalResults && !interrupted && !picked.length
  const exceedsLimit = elsewhere.length + pageRows.length > batchLimit
  const canSelectAcross = write && pages > 1
  const crossPageLabel = visible.length > batchLimit
    ? "跨页选前 " + batchLimit + " 项"
    : "跨页全选 " + visible.length + " 项"
  function turn(next: number) {
    focusPage.current = true
    setLocatedId(undefined)
    go(next)
  }
  const controls = pages > 1 && (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
      <span>
        {start + 1}–{start + pageRows.length} / {visible.length} 项
      </span>
      <div className="flex items-center gap-2">
        <Button
          size="icon-sm"
          variant="outline"
          aria-label="上一页"
          disabled={activePage === 1}
          onClick={() => turn(activePage - 1)}
        >
          <ChevronLeft />
        </Button>
        <span>
          {activePage} / {pages}
        </span>
        <Button
          size="icon-sm"
          variant="outline"
          aria-label="下一页"
          disabled={activePage === pages}
          onClick={() => turn(activePage + 1)}
        >
          <ChevronRight />
        </Button>
      </div>
    </div>
  )
  function close() {
    setStale(false)
    show(null)
    move("")
  }
  function navigate(key: string | null, itemId?: string) {
    const nextPage = itemId ? directoryPageFor(rows, key, itemId) : 1
    if (nextPage === null) {
      notify("未找到该项目，请刷新后重新定位。")
      return
    }
    go(nextPage)
    setLocatedId(itemId)
    focusPath.current = key !== folder || Boolean(query || filter)
    enter(key)
    setFilter(null)
    find("")
    select([])
    notify("")
  }
  function chooseTreeItem(node: DocumentNode | null, leavingEditor = false) {
    if (selection.length || interrupted || dragSource) return
    if (!node || node.node_type === "folder") {
      if (reading || creating?.create === "document") close()
      navigate(node?.id ?? null)
      // 编辑区关闭时它自己的目录树也会卸载，焦点交还给新目录的路径。
      focusPath.current = leavingEditor
      return
    }
    const parent = node.parent_id || null
    const next = globalResults ? directoryResultPage(visible, node.id) : directoryPageFor(rows, parent, node.id)
    if (!next) return
    if (!globalResults) enter(parent)
    go(next)
    notify("")
    setLocatedId(undefined)
    show({ reader: node.id, edit: false })
  }
  function returnToList() {
    if (reading) {
      focusPath.current = true
      setLocatedId(reading)
    }
    close()
  }
  function done(text: string, saved?: LocationTarget) {
    if (saved) {
      pendingLocation.current = { before: value, id: saved.id, node_type: saved.node_type, revision: saved.revision, order: saved.order }
      setLocatedId(undefined)
    }
    close()
    if (!(
      view &&
      typeof view === "object" &&
      "op" in view &&
      view.op === "restudy"
    )) {
      if (query || filter) go(1)
      find("")
      setFilter(null)
    }
    select([])
    notify(text)
  }
  const dialog = { client, kb: id, close, done }
  function renderLocation(node: DocumentNode | undefined, leave = (go: () => void) => go(), busy = false) {
    // 搜索结果里的文档可能不在当前浏览的目录中，路径以实际打开的文档为准。
    const location = node ? folderLocation(node.parent_id ?? null, byId) : creating?.target
    const steps = [{ id: null, title: book.name }, ...(location?.path ?? [])]
    const title = node?.title ?? "新建文档"
    const separator = <ChevronRight aria-hidden className="size-3 shrink-0 rtl:rotate-180" />
    function jump(index: number) {
      if (busy) return
      leave(() => {
        const key = steps[index].id
        const child = steps[index + 1]?.id ?? node?.id
        const row = child ? byId.get(child) : undefined
        close()
        navigate(key, row && (row.parent_id ?? null) === key ? row.id : undefined)
        focusPath.current = true
      })
    }
    function link(index: number) {
      const step = steps[index]
      return (
        <Button type="button" size="xs" variant="ghost" disabled={busy} title={step.title}
          className="min-w-0 max-w-[30%] shrink px-1" onClick={() => jump(index)}>
          <bdi className="truncate">{step.title}</bdi>
        </Button>
      )
    }
    return (
      <nav aria-label="当前文档位置" className="flex min-w-0 max-w-full shrink-0 items-center gap-0.5 text-xs text-muted-foreground">
        {link(0)}
        {steps.length > 2 && (
          <>
            {separator}
            <DropdownMenu>
              <DropdownMenuTrigger disabled={busy} render={
                <Button type="button" size="icon-xs" variant="ghost" aria-label="展开上级文件夹" title="展开上级文件夹" />
              }><Ellipsis aria-hidden /></DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-max max-w-[min(20rem,calc(100vw-2rem))]">
                {steps.slice(1, -1).map((step, index) => (
                  <DropdownMenuItem key={step.id} disabled={busy} onClick={() => jump(index + 1)}>
                    <bdi className="min-w-0 [overflow-wrap:anywhere]">{step.title}</bdi>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
        {!location && <>{separator}<span className="truncate">路径待刷新</span></>}
        {steps.length > 1 && <>{separator}{link(steps.length - 1)}</>}
        {separator}
        <bdi aria-current="page" className="min-w-0 truncate px-1 text-foreground" title={title}>{title}</bdi>
      </nav>
    )
  }
  function renderMoveTarget(value: string, change: (next: string) => void, excluded: DocumentNode[] = []) {
    return (
      <div className="grid min-w-0 grid-cols-1 gap-2">
        <label htmlFor={destinationId}>移至</label>
        <Select value={value} onValueChange={(next) => { if (next !== null) change(next) }}>
          <SelectTrigger id={destinationId} className="min-h-9 w-full min-w-0 data-[size=default]:h-auto">
            <SelectValue className="min-w-0 !line-clamp-none">
              {value ? <FolderPath path={parents(value, byId)} /> : "全部文档"}
            </SelectValue>
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false} align="start">
            <SelectItem value="">全部文档</SelectItem>
            {rows.map((n) => {
              if (n.node_type !== "folder") return null
              const path = parents(n.id, byId)
              if (path.some((p) => excluded.some((s) => s.id === p.id))) return null
              return (
                <SelectItem key={n.id} value={n.id} className="[&>span]:min-w-0">
                  <FolderPath path={path} />
                </SelectItem>
              )
            })}
          </SelectContent>
        </Select>
      </div>
    )
  }
  const treeProps = {
    byId,
    counts: counts.children,
    collapse,
    selected: creating ? creating.target.parent : reading ?? (globalResults ? null : current),
    matches: globalResults ? visible : undefined,
  }
  const pane: EditorPane | undefined = split && write ? {
    container: browser,
    directory: (leave, busy) => (
      <DirectoryTree
        {...treeProps}
        disabledReason={busy ? "正在保存，请稍候" : undefined}
        choose={(node) => {
          if (reading && reading === node?.id) return
          leave(() => chooseTreeItem(node, true))
        }}
      />
    ),
  } : undefined
  const order = view && typeof view === "object" && "order" in view ? view.order : null
  const batch = view && typeof view === "object" && "op" in view ? view : null
  const movePlan = batch?.op === "move" ? planDirectoryMove(batch.nodes, target || null, byId) : undefined
  const batchItems = batch?.op === "move" ? movePlan?.moving ?? [] : batch?.nodes ?? []
  const removal =
    view === "remove"
      ? deletionScope(rows)
      : batch?.op === "delete" &&
          batch.nodes.some((n) => n.node_type === "folder")
        ? deletionScope(rows, batch.nodes)
        : null
  async function checkRemoval() {
    if (!removal) return
    const controller = new AbortController()
    checking.current = controller
    const latest = await client.documents(id, controller.signal)
    if (controller.signal.aborted) throw new Error("已取消")
    if (!removal.matches(latest)) {
      setStale(true)
      select([])
      throw new Error(
        "目录或内容已变化，本次没有删除。请关闭弹窗，核对刷新后的内容再操作。",
      )
    }
  }
  return (
    <section
      className="kb-panel grid gap-4 text-sm"
      data-kb-wide={wide || undefined}
      onPointerDownCapture={cancelLocation}
      onKeyDownCapture={cancelLocation}
      onWheelCapture={cancelLocation}
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" || (view && !reading) || event.defaultPrevented ||
          !event.currentTarget.contains(event.target as Node) ||
          (event.target as Element).closest(".kb-editor-portal")
        ) return
        if (reading) {
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) returnToList()
          return
        }
        // 返回列表或清空勾选后，长按 Esc 不应连带关闭外层设置。
        if (!picked.length && !(event.repeat && (event.target === selectAll.current || event.target === locatedButton.current))) return
        event.stopPropagation()
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        event.preventDefault()
        if (!event.repeat) clearSelection()
      }}
    >
      <header className="flex flex-wrap items-center gap-2">
        {exit}
        <Button
          className="ms-auto"
          size="icon-sm"
          variant="ghost"
          aria-label="刷新文档"
          title="刷新文档"
          aria-busy={loading}
          disabled={loading}
          onClick={refreshDirectory}
        >
          <RefreshCw aria-hidden className={loading ? "motion-safe:animate-spin" : undefined} />
        </Button>
        {rights?.can_manage_permissions && (
          <Button variant="outline" size="sm" onClick={() => show("sharing")}>
            共享
          </Button>
        )}
        {(rights?.can_manage_knowledge_base ||
          rights?.can_delete_knowledge_base) && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="知识库设置"
                />
              }
            >
              <Ellipsis />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {rights.can_manage_knowledge_base && (
                <DropdownMenuItem
                  disabled={
                    !policy.canWrite ||
                    book.review_status === "pending" ||
                    (book.review_status === "rejected" && !book.draft?.name)
                  }
                  onClick={() => show("settings")}
                >
                  {book.review_status === "rejected"
                    ? "修改未通过的申请"
                    : "编辑信息"}
                </DropdownMenuItem>
              )}
              {rights.can_delete_knowledge_base && (
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => show("remove")}
                >
                  删除知识库
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </header>
      {interrupted && <RefreshFailure loading={loading} retry={refreshDirectory} />}
      {rights?.can_manage_knowledge_base && policy.notice && (
        <p role="status" className="text-muted-foreground">{policy.notice}</p>
      )}
      <div className="flex min-w-0 items-center gap-2">
        <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted/60 text-muted-foreground">
          <BookIcon client={client} book={book} />
        </span>
        <h2 className="min-w-0 text-2xl font-semibold [overflow-wrap:anywhere]">
          {book.name}
        </h2>
        {book.description?.trim() && (
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  className="text-muted-foreground"
                  aria-label={"查看「" + book.name + "」的简介"}
                  title="查看知识库简介"
                />
              }
            >
              <Info aria-hidden />
            </PopoverTrigger>
            <PopoverContent
              align="start"
              sideOffset={10}
              className="max-h-[min(22.5rem,var(--available-height))] w-90 max-w-[calc(100vw-2rem)] gap-2.5 overflow-y-auto overscroll-contain select-text [overflow-wrap:anywhere]"
            >
              <PopoverTitle>{book.name}</PopoverTitle>
              <PopoverDescription dir="auto" className="whitespace-pre-wrap leading-relaxed">
                {book.description}
              </PopoverDescription>
            </PopoverContent>
          </Popover>
        )}
      </div>
      <div className="space-y-1 text-muted-foreground [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span>
            {interrupted ? "上次加载" : write ? "可编辑" : "只读"} · {book.document_count} 篇文档 · 已学习{" "}
            {book.learned_count} 篇
          </span>
          {(["failed", "processing"] as const).map((key) =>
            counts[key] || filter === key ? (
              <Button
                key={key}
                variant={filter === key ? "secondary" : "outline"}
                size="xs"
                aria-pressed={filter === key}
                className={
                  key === "failed" ? "text-destructive" : "text-foreground"
                }
                onClick={() => changeFilter(filter === key ? null : key)}
              >
                {filters[key]} {counts[key]} 篇
              </Button>
            ) : null,
          )}
        </div>
      </div>
      {book.review_status && rights?.can_manage_knowledge_base && (
        <div className="grid gap-2 rounded-lg border bg-muted/40 p-3 [overflow-wrap:anywhere]">
          <strong>
            {book.review_status === "pending" ? "修改待审批" : "修改未通过"} ·
            当前信息仍然生效
          </strong>
          {book.reason && <p>未通过原因：{book.reason}</p>}
          {book.draft?.name ? (
            <>
              <details>
                <summary className="cursor-pointer text-muted-foreground">
                  查看申请内容
                </summary>
                <p className="mt-2 whitespace-pre-wrap select-text">
                  {book.draft.name} · {book.draft.description || "暂无简介"}
                </p>
              </details>
              {book.review_status === "rejected" && policy.canWrite && (
                <Button
                  variant="outline"
                  size="sm"
                  className="justify-self-start"
                  onClick={() => show("settings")}
                >
                  修改并重新提交
                </Button>
              )}
            </>
          ) : (
            <p>申请信息不完整，请刷新后核对。</p>
          )}
        </div>
      )}
      <div className="kb-document-tools flex flex-wrap items-center gap-2">
        <div className="kb-document-query flex min-w-0 grow items-center gap-2">
          <SearchBox
            label="搜索全库标题或文件名"
            value={query}
            change={(q) => {
              if (reading) close()
              setLocatedId(undefined)
              select([])
              notify("")
              go(1)
              find(q)
            }}
          />
          <Select<Filter | "all">
            value={filter ?? "all"}
            onValueChange={(next) => {
              if (next !== null) changeFilter(next === "all" ? null : next)
            }}
          >
            <SelectTrigger
              aria-label={"学习状态：" + filterLabel}
              title={"学习状态：" + filterLabel}
              className={filter ? "shrink-0 border-primary/50 bg-accent text-accent-foreground" : "shrink-0 text-muted-foreground"}
            >
              <ListFilter aria-hidden />
              <span className="kb-filter-label">{filterLabel}</span>
            </SelectTrigger>
            <SelectContent align="end" alignItemWithTrigger={false} className="w-max max-w-[var(--available-width)]">
              <SelectItem value="all">全部状态</SelectItem>
              {(Object.keys(filters) as Filter[]).map((key) => (
                <SelectItem key={key} value={key}>{filters[key]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {write && (
          <>
            <DropdownMenu>
              <DropdownMenuTrigger disabled={!createTarget} render={<Button variant="outline" />}>
                <Plus />
                新建
                <ChevronDown />
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuItem disabled={!createTarget} onClick={() => create("document")}>
                  新建文档
                </DropdownMenuItem>
                <DropdownMenuItem disabled={!createTarget} onClick={() => create("folder")}>
                  新建文件夹
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button disabled={!createTarget} onClick={() => create("import")}>
              <Upload />
              导入文件
            </Button>
          </>
        )}
      </div>
      {note && (
        <p
          role="status"
          className="max-h-36 overflow-auto text-sm [overflow-wrap:anywhere]"
        >
          {note}
        </p>
      )}
      <div ref={browser} className="kb-browser min-w-0">
        {wide && (
          <DirectoryTree
            {...treeProps}
            located={!reading && locatedId && pageIds.has(locatedId) ? locatedId : undefined}
            disabledReason={interrupted ? "请刷新成功后再切换目录" : selection.length ? "请先退出多选再切换目录" : undefined}
            choose={chooseTreeItem}
          />
        )}
        <div ref={mainPane} className="kb-browser-main min-w-0">
        <div hidden={Boolean(reading)} className="grid min-w-0 grid-cols-1 gap-4 [&[hidden]]:hidden">
      <nav
        className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground"
        aria-label="文档位置"
      >
        <Button
          ref={!current || globalResults ? crumb : undefined}
          {...dropProps(null)}
          aria-current={!current && !globalResults ? "location" : undefined}
          size="xs"
          variant="ghost"
          onClick={() => navigate(null)}
        >
          全部文档
        </Button>
        {globalResults ? (
          <>
            <span>
              {" "}
              / {filter ? filterLabel : "搜索结果"}（{visible.length}）
            </span>
            <Button
              size="xs"
              variant="ghost"
              className="ms-auto"
              onClick={() => navigate(current)}
            >
              {filter ? "清除筛选" : "清除搜索"}
            </Button>
          </>
        ) : (
          path.map((n) => (
            <span key={n.id} className="flex max-w-full items-center gap-1">
              <ChevronRight size={14} />
              <Button
                ref={current === n.id ? crumb : undefined}
                {...dropProps(n.id)}
                aria-current={current === n.id ? "location" : undefined}
                variant="ghost"
                size="xs"
                className="min-w-0 shrink"
                onClick={() => navigate(n.id)}
              >
                <span className="truncate">{n.title}</span>
              </Button>
            </span>
          ))
        )}
      </nav>
      {!visible.length ? (
        <Feedback
          retry={refresh}
          empty={
            needle
              ? "没有匹配的文档"
              : filter
                ? "暂无符合「" + filterLabel + "」条件的文档。"
                : write
                  ? "这里还没有内容，可新建文档或导入文件。"
                  : "暂无文档"
          }
        />
      ) : (
        <>
          {controls && (
            <div
              ref={paging}
              role="navigation"
              aria-label={
                "文档分页，第 " + activePage + " 页，共 " + pages + " 页"
              }
              tabIndex={-1}
              className="scroll-mt-2 rounded-md focus-visible:outline-ring"
            >
              {controls}
            </div>
          )}
          <div className="kb-list-header sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b bg-background px-2 py-2 text-xs text-muted-foreground">
            {write && (
              <Checkbox
                ref={selectAll}
                aria-label={
                  pages > 1
                    ? "选择本页 " + pageRows.length + " 项"
                    : "选择当前列表（最多 200 项）"
                }
                checked={onPage === pageRows.length}
                indeterminate={onPage > 0 && onPage < pageRows.length}
                disabled={exceedsLimit}
                onCheckedChange={(v) =>
                  select(v ? [...elsewhere, ...pageRows] : elsewhere)
                }
              />
            )}
            {picked.length ? (
              <span role="status" aria-atomic="true" className="min-w-0 tabular-nums">
                <span className="font-medium text-foreground">已选 {picked.length} 项</span>
                {elsewhere.length > 0 && (
                  <span className="block">
                    本页 {onPage} 项 · 其他页 {elsewhere.length} 项
                  </span>
                )}
              </span>
            ) : (
              <span className={canSelectAcross ? undefined : "me-auto"}>
                {pages > 1 ? "本页" : "名称"} · {pageRows.length} 项
              </span>
            )}
            {(picked.length > 0 || canSelectAcross) && (
              <Button
                type="button"
                size="xs"
                variant={picked.length ? "ghost" : "link"}
                className={picked.length ? "ms-auto" : "me-auto px-1"}
                aria-label={picked.length ? "清空选择，共 " + picked.length + " 项" : undefined}
                aria-keyshortcuts={picked.length ? "Escape" : undefined}
                title={picked.length ? "清空选择（Esc）" : "从第 1 页开始，按当前列表顺序" + crossPageLabel}
                disabled={!picked.length && loading}
                onClick={picked.length ? clearSelection : () => select(visible.slice(0, batchLimit))}
              >
                {picked.length ? "清空选择" : crossPageLabel}
              </Button>
            )}
            {picked.length ? (
              <>
                <div className="kb-batch-actions flex flex-wrap gap-2">
                  {(["move", "restudy", "delete"] as const).map((op) => (
                    <Button
                      key={op}
                      variant={op === "delete" ? "destructive" : "outline"}
                      size="sm"
                      disabled={loading || (op === "restudy" && !pickedDocuments.length)}
                      onClick={() =>
                        show({ op, nodes: op === "restudy" ? pickedDocuments : picked })
                      }
                    >
                      {labels[op]}
                      {op === "restudy" && pickedDocuments.length < picked.length &&
                        "（" + pickedDocuments.length + " 篇）"}
                    </Button>
                  ))}
                </div>
                {exceedsLimit && (
                  <span
                    role="status"
                    data-limit=""
                    className="order-last basis-full text-foreground"
                  >
                    {picked.length === batchLimit
                      ? "已选满 200 项，请先取消部分勾选。"
                      : "全选本页将超过 200 项，还可逐项选择 " +
                        (batchLimit - picked.length) +
                        " 项。"}
                  </span>
                )}
              </>
            ) : (
              <>
                <span className="kb-date w-24">更新日期</span>
                <span className="kb-status-heading w-16">学习状态</span>
                {canLocate && <span className="kb-status-heading w-8" />}
                {write && <span className="kb-status-heading w-8" />}
              </>
            )}
          </div>
          <ul className="-mt-4 divide-y">
            {pageRows.map((n, offset) => {
              const dir = n.node_type === "folder",
                checked = selected.has(n.id)
              const index = start + offset
              const up = canSort && directoryOrder(visible, index, index - 1)
              const down = canSort && directoryOrder(visible, index, index + 1)
              const reason = !dir && n.status === "failed" && n.error_message?.trim()
              const subtitle = nodeSubtitle(n, counts.children)
              const location = globalResults
                ? ["全部文档", ...parents(n.parent_id ?? null, byId).map((p) => p.title)].join(" / ")
                : ""
              return (
                <li
                  className="flex items-center gap-3 rounded-md px-2 hover:bg-muted/50 data-[selected=true]:bg-muted/60 focus-within:data-[located=true]:bg-accent focus-within:data-[located=true]:ring-1 focus-within:data-[located=true]:ring-primary/50"
                  key={n.id}
                  data-selected={checked}
                  data-located={locatedId === n.id || undefined}
                  data-kb-dragging={dragSource === n || undefined}
                  {...dropProps(n.id, index)}
                >
                  {write && (
                    <Checkbox
                      aria-label={"选择 " + n.title}
                      checked={checked}
                      disabled={!checked && picked.length >= batchLimit}
                      onCheckedChange={(v) =>
                        select(
                          v
                            ? [...picked, n]
                            : picked.filter((x) => x.id !== n.id),
                        )
                      }
                    />
                  )}
                  <div className="kb-document-target flex min-w-0 flex-1 items-center gap-3">
                    <button
                      ref={locatedId === n.id ? locatedButton : undefined}
                      type="button"
                      disabled={interrupted && !dir}
                      draggable={canDrag}
                      title={canSort ? "拖到行间排序，拖到文件夹中部或上方路径移动" :
                        canDrag ? "拖到文件夹或上方路径，确认后移动" : undefined}
                      onDragStart={(event) => {
                        if (!canDrag) return event.preventDefault()
                        event.dataTransfer.effectAllowed = "move"
                        event.dataTransfer.setData(dragType, n.id)
                        setDragSource(n)
                      }}
                      onDragEnd={endDrag}
                      className="kb-document flex min-w-0 flex-1 items-center gap-3 py-2.5 text-start focus-visible:outline-ring disabled:cursor-not-allowed"
                      onClick={() =>
                        dir ? navigate(n.id) : show({ reader: n.id, edit: false })
                      }
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-2">
                        <NodeIcon node={n} />
                        <span className="min-w-0 flex-1 space-y-0.5">
                          <span
                            className="block truncate font-medium"
                            title={n.title}
                          >
                            {n.title}
                          </span>
                          <bdi className="block truncate text-xs text-muted-foreground" title={subtitle}>
                            {subtitle}
                          </bdi>
                          {location && (
                            <span className="block truncate text-xs text-muted-foreground" title={location}>
                              {location}
                            </span>
                          )}
                        </span>
                      </span>
                      <span className="kb-date w-24 text-xs text-muted-foreground">
                        {date(n.updated_at)}
                      </span>
                      {!reason && (
                        <span
                          className={
                            "w-16 shrink-0 text-xs " +
                            (n.status === "failed"
                              ? "text-destructive"
                              : n.status === "learned"
                                ? "text-muted-foreground"
                                : "text-primary")
                          }
                        >
                          {status(n)}
                        </span>
                      )}
                    </button>
                    {reason && (
                      <Popover>
                        <PopoverTrigger
                          className="kb-error-reason min-h-8 w-16 shrink-0 rounded-sm text-start text-xs text-destructive underline decoration-dotted underline-offset-4 hover:decoration-solid focus-visible:outline-ring"
                          aria-label={status(n) + "，查看「" + n.title + "」的原因"}
                        >
                          {status(n)}
                        </PopoverTrigger>
                        <PopoverContent align="end" className="max-w-[calc(100vw-2rem)] gap-2">
                          <PopoverTitle>{status(n)}</PopoverTitle>
                          <PopoverDescription
                            dir="auto"
                            tabIndex={0}
                            className="max-h-[min(40dvh,16rem)] select-text overflow-y-auto overscroll-contain whitespace-pre-wrap [overflow-wrap:anywhere] focus-visible:outline-ring"
                          >
                            {reason}
                          </PopoverDescription>
                        </PopoverContent>
                      </Popover>
                    )}
                  </div>
                  {canLocate && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="text-muted-foreground"
                      aria-label={"在目录中定位「" + n.title + "」"}
                      title="在目录中定位"
                      onClick={() => navigate(n.parent_id || null, n.id)}
                    >
                      <FolderSearch aria-hidden />
                    </Button>
                  )}
                  {write && (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={"管理 " + n.title}
                          />
                        }
                      >
                        <Ellipsis />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {n.content_editable && !dir && (
                          <DropdownMenuItem onClick={() => show({ reader: n.id, edit: true })}>
                            编辑
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem onClick={() => show({ rename: n })}>
                          重命名
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => show({ op: "move", nodes: [n] })}
                        >
                          移动
                        </DropdownMenuItem>
                        {canSort && (
                          <>
                            <DropdownMenuItem disabled={!up} onClick={() => up && show({ order: up })}>
                              上移一位
                            </DropdownMenuItem>
                            <DropdownMenuItem disabled={!down} onClick={() => down && show({ order: down })}>
                              下移一位
                            </DropdownMenuItem>
                          </>
                        )}
                        {!dir && (
                          <DropdownMenuItem
                            onClick={() => show({ op: "restudy", nodes: [n] })}
                          >
                            重新学习
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() => show({ op: "delete", nodes: [n] })}
                        >
                          删除
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </li>
              )
            })}
          </ul>
          {controls && <nav aria-label="文档底部分页">{controls}</nav>}
        </>
      )}
        </div>
        {view && typeof view === "object" && "reader" in view && (
          <Reader key={view.reader} {...dialog} id={view.reader} write={write} edit={view.edit}
            directoryPage={directoryResultPage(rows, view.reader) ?? 1} onLearning={onLearning} onParent={setReaderParent}
            renderMoveTarget={renderMoveTarget} renderLocation={renderLocation}
            pane={pane} inline={Boolean(reading)} close={returnToList} />
        )}
        </div>
      </div>
      {view === "sharing" && (
        <Sharing {...dialog} bookName={book.name} owner={book.user?.id} />
      )}
      {view === "settings" && (
        <BookForm
          book={book}
          client={client}
          policy={policy}
          close={close}
          done={(result) =>
            done(
              result ? "知识库信息已更新" : "修改申请已提交，审批通过后生效。",
            )
          }
        />
      )}
      {view === "remove" && (
        <FormDialog
          danger
          title="删除知识库？"
          description={
            "将删除「" +
            book.name +
            "」" +
            (removal?.summary ? "及其中的 " + removal.summary : "") +
            "。所有成员将失去访问权限，此操作无法撤销。"
          }
          close={close}
          disabled={stale}
          label="确认删除"
          submit={async () => {
            await checkRemoval()
            await client.remove(book)
            back("知识库已删除")
          }}
        />
      )}
      {creating?.create === "import" && (
        <ImportDialog
          client={client}
          kb={id}
          parent={creating.target.parent}
          destination={destination}
          locate={(id) => done("文件已导入。", { id, node_type: "document" })}
          close={(imported) => {
            if (!imported) return close()
            if (creating.target.parent !== current) {
              enter(creating.target.parent)
              go(1)
              setLocatedId(undefined)
            }
            done("")
          }}
        />
      )}
      {creating && creating.create !== "import" && (
        <Editor
          {...dialog}
          pane={creating.create === "document" ? pane : undefined}
          renderLocation={creating.create === "document" ? renderLocation : undefined}
          close={() => {
            if (creating.create === "document" && pane) {
              focusPath.current = true
              setLocatedId(undefined)
            }
            close()
          }}
          parent={creating.target.parent}
          destination={destination}
          folder={creating.create === "folder"}
        />
      )}
      {view && typeof view === "object" && "rename" in view && write && (
        <Editor
          {...dialog}
          renameOnly
          node={view.rename}
          folder={view.rename.node_type === "folder"}
          parent={view.rename.parent_id ?? null}
          destination=""
        />
      )}
      {order && (
        <FormDialog
          title="调整目录顺序？"
          description={"从第 " + (order.from + 1) + " 项移至第 " + (order.to + 1) + " 项。所有成员可见，所在文件夹不变。"}
          label="确认排序"
          disabled={stale || !write}
          close={close}
          submit={async () => {
            const controller = new AbortController()
            checking.current = controller
            try {
              await client.reorder(id, order, controller.signal)
            } catch (error) {
              if (!(error instanceof RevisionConflict)) throw error
              setStale(true)
              throw new Error("项目或相邻位置已变化，本次没有调整顺序。请关闭弹窗，核对刷新后的目录再操作。")
            }
            done("排序已提交。", { id: order.node.id, node_type: order.node.node_type, order })
          }}
        >
          <div className="grid min-w-0 gap-2">
            <p className="text-xs text-muted-foreground" dir="auto">{destination}</p>
            <ol aria-label="调整后的顺序" className="divide-y rounded-md border">
              {[order.previous, order.node, order.next].map((node, i) => node && (
                <li key={node.id} data-current={i === 1}
                  className="flex items-start gap-2 px-3 py-2 data-[current=true]:bg-accent data-[current=true]:font-medium">
                  <span className="text-muted-foreground tabular-nums">{order.to + i}.</span>
                  <NodeIcon node={node} compact />
                  <bdi className="min-w-0 flex-1">{node.title}</bdi>
                  {i === 1 && <span className="shrink-0 text-xs text-primary">新位置</span>}
                </li>
              ))}
            </ol>
          </div>
        </FormDialog>
      )}
      {batch && (
        <FormDialog
          title={
            removal
              ? "删除 " + removal.summary + "？"
              : batch.op === "restudy"
                ? "重新学习 " + batch.nodes.length + " 篇文档？"
                : batchItems.length ? labels[batch.op] + " " + batchItems.length + " 项？" : "移动项目"
          }
          description={
            batch.op === "delete"
              ? removal
                ? "所选文件夹内的全部内容也会删除。此操作无法撤销。"
                : "删除后，所有成员都将无法访问这些文档。此操作无法撤销。"
              : batch.op === "move"
                ? "请核对所选项目，并选择目标文件夹。"
                : "仅重新学习下列文档，不会展开所选文件夹。"
          }
          label={"确认" + labels[batch.op]}
          danger={batch.op === "delete"}
          close={close}
          disabled={stale || !batchItems.length}
          submit={async () => {
            await checkRemoval()
            const { remaining, reasons } = await client
              .batch(id, batch.op, batchItems, target || null)
              .catch((error) => {
                if (error instanceof Unconfirmed) select([])
                throw error
              })
            if (remaining.length) {
              const count = batchItems.length - remaining.length
              show({ op: batch.op, nodes: remaining, reasons })
              select(remaining)
              const success = batch.op === "restudy" ? "已提交学习任务 " : "已完成 "
              throw new Error((count ? success + count + " 项，" : "") + remaining.length +
                " 项失败。请查看清单中的原因，再次确认只处理失败项。")
            }
            done(
              batch.op === "restudy"
                ? "已提交学习任务"
                : "已" + labels[batch.op],
            )
          }}
        >
          <ul
            key={batch.reasons?.size ?? 0}
            tabIndex={0}
            aria-label={batch.reasons ? labels[batch.op] + "失败原因及影响范围" :
              batch.op === "move" ? "所选项目及移动方式" : "待" + labels[batch.op] + "的项目"}
            className="max-h-[min(30dvh,12rem)] divide-y overflow-y-auto overscroll-contain rounded-md border px-3 focus-visible:outline-ring"
          >
            {(removal && removal.affected.length <= batchLimit
              ? removal.affected
              : batch.nodes
            ).map((node) => (
              <li key={node.id} className="flex items-start gap-2 py-2">
                <NodeIcon node={node} compact />
                <div className="min-w-0">
                  <div><bdi>{node.title}</bdi></div>
                  <div className="text-xs text-muted-foreground">
                    {[
                      "全部文档",
                      ...parents(node.parent_id ?? null, byId).map(
                        (p) => p.title,
                      ),
                    ].join(" / ")}
                  </div>
                  {movePlan?.unchanged.has(node.id) && (
                    <p className="mt-1 text-xs text-muted-foreground">已在目标目录，保持原位</p>
                  )}
                  {movePlan?.nested.has(node.id) && (
                    <p className="mt-1 text-xs text-muted-foreground">保留在所选文件夹内，不单独移动</p>
                  )}
                  {batch.reasons?.has(node.id) && (
                    <p className="mt-1 select-text text-xs text-destructive [overflow-wrap:anywhere]">
                      上次失败原因：<bdi>{batch.reasons.get(node.id)}</bdi>
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {removal && removal.affected.length > batchLimit && (
            <p className="text-xs text-muted-foreground">
              共影响 {removal.affected.length} 项，清单仅列出直接选择的{" "}
              {batch.nodes.length} 项。
            </p>
          )}
          {batch.op === "move" && (
            <div className="grid min-w-0 gap-2">
              {renderMoveTarget(target, move, batch.nodes)}
              <p role="status" className="text-xs text-muted-foreground">
                {!movePlan ? "无法确认目录关系，请关闭后刷新目录。"
                  : !batchItems.length ? "无需移动，请选择其他目标文件夹。"
                  : "将移动 " + batchItems.length + " 项到目标目录末尾。"}
              </p>
            </div>
          )}
        </FormDialog>
      )}
    </section>
  )
}
