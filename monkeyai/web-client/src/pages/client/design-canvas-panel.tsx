import { lazy, Suspense, useEffect, useMemo, useRef, useState, type PointerEvent } from "react"
import DOMPurify from "dompurify"
import { Marked } from "marked"
import { HugeiconsIcon } from "@hugeicons/react"
import { BubbleChatIcon, Cancel01Icon, RefreshIcon } from "@hugeicons/core-free-icons"
import { ArrowLeft, AudioLines, Clapperboard, Copy, Ellipsis, FileImage, Film, FolderInput, FolderOpen, FolderOutput, FolderPlus, Globe, LayoutGrid, Maximize, Pencil, Plus, Redo2, Trash2, Type, Undo2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Spinner } from "@/components/ui/spinner"
import { canvasSnapshot, deleteCanvasItems, duplicateCanvasItems, editCanvasText, fitCanvas, moveCanvasItems, renameCanvasItem, resizeCanvasItem, zoomCanvas, type CanvasDuplicate, type CanvasEdit, type CanvasItem, type CanvasView } from "@/lib/device-canvas"
import { canvasPick, toggleCanvasPick, type CanvasPick } from "@/lib/canvas-selection"
import { blankContainer, containers, type CanvasCreation, type ContainerKind } from "@/lib/canvas-create"
import { canvasHistoryShortcut, type HistoryDirection } from "@/lib/canvas-history"
import type { DeviceChannel } from "@/lib/device-connection"
import type { ChatFileActions } from "./device-chat-files"
import { CanvasMediaPreview } from "./canvas-media-preview"
import { CanvasNavigation } from "./canvas-navigation"
import { CanvasRecentResults } from "./canvas-recent-results"
import { manuscriptAction, type ManuscriptRequest } from "@/lib/canvas-manuscript"
import type { LaunchInput } from "@/lib/canvas-manuscript-flow"
import { CanvasGroupActions, GroupMoveDialog, type GroupMove } from "./canvas-group-actions"
import { arrangeGroup, canGroup, changesMembership, createGroup, groupDrop, membershipSelection, transferMembers } from "@/lib/canvas-groups"
import { canAddMembers, canvasScope, resultView } from "@/lib/canvas-results"
import { centerView, overview } from "@/lib/canvas-navigation"
import { CanvasPagePreview } from "./canvas-page-preview"
import { isCanvasPage, orderedPages, reopenPage } from "@/lib/canvas-pages"
import { CanvasImageComposer } from "./canvas-image-composer"
import { CanvasImageContent, CanvasImageTools } from "./canvas-image-tools"
import { CanvasCropEditor } from "./canvas-crop-editor"
import { canCrop, type CropEdit, type CutoutMode } from "@/lib/canvas-crop"
import { canTransform, normalizedAngle, rotationAt, transformImage } from "@/lib/canvas-transform"
import { CanvasVideoComposer } from "./canvas-video-composer"
import { CanvasPptxExport } from "./canvas-pptx-export"
import { useCanvasGeneration } from "./use-canvas-generation"
import type { CanvasActivity } from "@/lib/canvas-activity"

type Snapshot = ReturnType<typeof canvasSnapshot>
type Thumbnail = ChatFileActions["thumbnail"]
type SelectionProps = { picks: CanvasPick[]; disabled: boolean; onSelect?: (next: CanvasPick[]) => void }
const containerIcons = { image: FileImage, video: Film, "media-project": Clapperboard, text: Type, html: Globe }
const CanvasTextEditor = lazy(() => import("./canvas-text-editor"))
const markdown = new Marked({ renderer: {
  html: ({ text }) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
  image: ({ text }) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
} })

function TextCard({ item }: { item: CanvasItem }) {
  const html = useMemo(() => {
    if (item.contentFormat !== "markdown" || !item.content) return
    return DOMPurify.sanitize(markdown.parse(item.content, { async: false }), {
      ALLOWED_TAGS: ["p", "strong", "em", "del", "br", "ul", "ol", "li", "h1", "h2", "h3", "pre", "code", "blockquote", "table", "thead", "tbody", "tr", "th", "td"],
      ALLOWED_ATTR: [], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
    })
  }, [item.content, item.contentFormat])
  return <div className="dc-board-body pointer-events-none size-full overflow-hidden break-words p-[1em] text-left"
    style={{ fontSize: item.fontSize, color: item.color === "#111111" ? "var(--foreground)" : item.color, backgroundColor: item.backgroundColor }}>
    {html ? <div dangerouslySetInnerHTML={{ __html: html }} /> : <div className="whitespace-pre-wrap">{item.content}</div>}
  </div>
}

function Artwork({ item, thumbnail }: { item: CanvasItem; thumbnail: Thumbnail }) {
  const root = useRef<HTMLDivElement>(null)
  const [image, setImage] = useState<string>()
  const { id, title, preview, empty } = item
  useEffect(() => {
    if (!root.current || !preview || empty) return
    setImage(undefined)
    let active = true, url = ""
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting || !active) return
      observer.disconnect()
      void thumbnail({ id, title, target: preview }).then(blob => {
        if (!active || !blob) return
        url = URL.createObjectURL(blob)
        setImage(url)
      }).catch(() => {})
    })
    observer.observe(root.current)
    return () => {
      active = false
      observer.disconnect()
      if (url) URL.revokeObjectURL(url)
    }
  }, [id, title, preview, empty, thumbnail])
  const Icon = item.type === "html" ? Globe : item.type === "audio" ? AudioLines : item.type === "image" ? FileImage : Film
  return <div ref={root} className="flex size-full items-center justify-center overflow-hidden"
    style={item.type === "image" && image ? undefined : { opacity: item.opacity, background: "var(--background)" }}>
    {image && item.type === "image" ? <CanvasImageContent item={item} url={image} onError={() => setImage(undefined)} />
      : image ? <img src={image} alt="" draggable={false} onError={() => setImage(undefined)} className="size-full object-contain" />
      : item.type === "text" ? <TextCard item={item} />
      : <Icon className="size-1/4 text-muted-foreground" aria-hidden="true" />}
  </div>
}

function CanvasStage({ snapshot, confirmed, thumbnail, picks: allPicks, disabled, onSelect, channel, session, onEdit, onCreate, onEditText, onRename, onDuplicate, onCrop, deck, prototype, agentRunning, groupId, onGroup, interacting, workflow }: {
  snapshot: Snapshot; thumbnail: Thumbnail; channel: DeviceChannel; session: string
  confirmed: Snapshot; groupId?: string; onGroup: (id?: string) => void; interacting: boolean
  workflow?: { disabled: boolean; launch: (request: ManuscriptRequest) => void }
  prototype: boolean; agentRunning: boolean
  onEdit?: (edit: CanvasEdit) => void
  deck: boolean
  onCreate?: (create: CanvasCreation) => void
  onEditText: (item: CanvasItem) => void
  onCrop?: (item: CanvasItem, mode: CutoutMode) => void
  onRename: (item: CanvasItem) => void
  onDuplicate?: (edit: CanvasDuplicate) => void
} & SelectionProps) {
  const stage = useRef<HTMLDivElement>(null)
  const parentView = useRef<CanvasView | undefined>(undefined)
  const group = groupId ? snapshot.items.find(n => n.id === groupId && n.type === "group") : undefined
  const scope = useMemo(() => canvasScope(snapshot.items, groupId), [snapshot.items, groupId])
  const picks = allPicks.filter(pick => pick.groupId === groupId && scope.some(item => item.id === pick.id))
  const sourceId = picks.length === 1 && picks[0].nodeType === "text" ? picks[0].id : undefined
  const manuscript = useMemo(() => sourceId && workflow ? manuscriptAction(confirmed, sourceId) : undefined,
    [confirmed, sourceId, !!workflow])
  const plans = useMemo(() => {
    const result = new Map<string, ReturnType<typeof manuscriptAction>>()
    if (workflow && !groupId) for (const item of confirmed.items) {
      if (item.type === "group") result.set(item.id, manuscriptAction(confirmed, item.id))
    }
    return result
  }, [confirmed, groupId, !!workflow])
  const pages = useMemo(() => orderedPages(snapshot.items, deck), [snapshot.items, deck])
  const [browsing, setBrowsing] = useState(false)
  const [chosen, setChosen] = useState<string>()
  const focused = picks.length === 1 ? pages.find(page => page.id === picks[0].id)?.id : undefined
  const lastFocus = useRef<string | undefined>(undefined)
  function openPreview(id?: string) {
    setChosen(id ?? reopenPage(pages, chosen, lastFocus.current, focused))
    lastFocus.current = focused
    setBrowsing(true)
  }
  useEffect(() => {
    if (!pages.length) { setBrowsing(false); setChosen(undefined) }
  }, [pages.length])
  const [multi, setMulti] = useState(false)
  const moved = useRef(false)
  const [size, setSize] = useState({ width: 1, height: 1 })
  const [custom, setCustom] = useState<CanvasView | { center: { x: number; y: number }; scale: number }>()
  const [preferred, setPreferred] = useState(picks.at(-1)?.id)
  const fit = useMemo(() => overview(scope, size, prototype, preferred), [scope, size, prototype, preferred])
  const view = custom && "center" in custom ? centerView(custom.center, size, custom.scale) : custom ?? fit
  const fitView = () => { setPreferred(picks.at(-1)?.id); setCustom(undefined) }
  const [menu, setMenu] = useState<{ point?: DOMRect; origin?: { x: number; y: number } }>()
  const [itemMenu, setItemMenu] = useState<{ id: string; point?: DOMRect }>()
  const [deleteGroup, setDeleteGroup] = useState<{ id: string; revision: number }>()
  const [move, setMove] = useState<GroupMove>()
  const [drop, setDrop] = useState<string>()
  const breadcrumb = useRef<HTMLElement>(null)
  const hasDestination = snapshot.items.some(n => n.type === "group" && n.id !== groupId)
  const arrange = useMemo(() => groupId ? arrangeGroup(snapshot, groupId) : undefined, [snapshot, groupId])
  const groupEdit = deleteGroup && deleteGroup.revision === snapshot.revision ? deleteCanvasItems(snapshot, [deleteGroup.id]) : undefined
  function openItemMenu(item: CanvasItem, point?: DOMRect) {
    if (disabled || (!onEdit && !onDuplicate)) return
    const pick = canvasPick(item)
    if (pick && !picks.some(node => node.id === item.id)) onSelect?.([pick])
    setMenu(undefined)
    setItemMenu({ id: item.id, point })
  }
  const available = (Object.keys(containers) as ContainerKind[]).filter(kind =>
    (channel.design?.mode() !== "images" || kind === "image") && channel.design?.supports(containers[kind].tool))
  const canCreate = !!onCreate && !disabled && available.length > 0 && size.width > 1 && size.height > 1 &&
    (!groupId || canAddMembers(snapshot, groupId))
  function create(kind: ContainerKind) {
    if (!canCreate || !available.includes(kind)) return
    const request = blankContainer(kind, snapshot, view, size, menu?.origin, deck, groupId)
    setCustom(view)
    setMenu(undefined)
    onCreate?.(request)
  }
  const center = { x: size.width / 2, y: size.height / 2 }
  const drag = useRef<{ id: number; x: number; y: number; start: CanvasView; ids?: string[]; scope?: string; resize: boolean;
    rotate?: { x: number; y: number }; revision: number } | null>(null)
  const [preview, setPreview] = useState<CanvasEdit>()
  const [adjustment, setAdjustment] = useState<CanvasEdit>()
  const image = picks.length === 1 && picks[0].nodeType === "image" ? scope.find(n => n.id === picks[0].id && n.type === "image") : undefined
  const adjusted = image && adjustment?.revision === snapshot.revision && adjustment.operation.operations.some(op =>
    op.type === "node.update" && op.nodeId === image.id) ? adjustment : undefined
  const displayed = preview?.revision === snapshot.revision ? canvasScope(preview.items, groupId)
    : adjusted ? canvasScope(adjusted.items, groupId) : scope
  const shown = image && displayed.find(n => n.id === image.id)
  useEffect(() => { setAdjustment(undefined) }, [image?.id, snapshot.revision])
  const canEdit = !!onEdit && !disabled
  const targets = (id: string) => picks.some(node => node.id === id) ? picks.map(node => node.id) : [id]
  function groupItems(ids: string[]) {
    if (!canEdit || groupId) return
    const edit = createGroup(snapshot, ids, view.scale, crypto.randomUUID())
    if (edit) { setItemMenu(undefined); setMulti(false); onEdit(edit) }
  }
  function cancelDrag() {
    drag.current = null
    setPreview(undefined)
    setDrop(undefined)
  }
  function changeGroup(next?: string, focus = true) {
    if (groupId === next) return
    if (!groupId && next) parentView.current = view
    setCustom(next ? undefined : parentView.current)
    setPreferred(undefined)
    setMulti(false)
    setMenu(undefined)
    setItemMenu(undefined)
    cancelDrag()
    onGroup(next)
    if (focus) stage.current?.focus({ preventScroll: true })
  }
  function browseGroup(next?: string) {
    if (disabled || interacting) return
    changeGroup(next)
    if (allPicks.length) onSelect?.([])
  }
  function locateResult(node: CanvasItem, select: boolean) {
    if (drag.current || interacting || browsing || menu || itemMenu || deleteGroup || move || disabled ||
      !snapshot.items.some(item => item.id === node.id && item.groupId === node.groupId)) return false
    if (select) {
      changeGroup(node.groupId)
      setMulti(false)
      const pick = canvasPick(node)
      onSelect?.(pick ? [pick] : [])
    }
    setCustom(resultView(node, size))
    return true
  }
  useEffect(() => {
    // 分组被其它窗口移除时退出层级，不对旧成员发出任何编辑。
    if (groupId && !group && !interacting) changeGroup(undefined, false)
  }, [groupId, group, interacting])
  useEffect(() => {
    const gesture = drag.current
    if (!gesture?.ids) return
    if (!canEdit || gesture.scope !== groupId || gesture.revision !== snapshot.revision || (gesture.rotate && (!image || !canTransform(image))) || ((gesture.resize || gesture.rotate) &&
      (picks.length !== 1 || picks[0].id !== gesture.ids[0])) || !moveCanvasItems(snapshot, gesture.ids, 1, 0, groupId)) cancelDrag()
  }, [canEdit, snapshot, picks, groupId, image])
  useEffect(() => {
    const el = stage.current!
    const observer = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const el = stage.current!
    const wheel = (event: WheelEvent) => {
      if (drag.current || event.ctrlKey || event.metaKey || !event.deltaY) return
      event.preventDefault()
      const rect = el.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      const anchor = { x: (event.clientX - rect.left) * el.clientWidth / rect.width, y: (event.clientY - rect.top) * el.clientHeight / rect.height }
      const factor = Math.exp(-Math.sign(event.deltaY) * Math.min(0.24, Math.abs(event.deltaY) * 0.003))
      setCustom(prev => zoomCanvas(prev && "center" in prev ? centerView(prev.center, size, prev.scale) : prev ?? fit, factor, anchor))
    }
    el.addEventListener("wheel", wheel, { passive: false })
    return () => el.removeEventListener("wheel", wheel)
  }, [fit, size])
  function pointerMove(event: PointerEvent<HTMLDivElement>, finish = false) {
    const prior = drag.current
    if (!prior || prior.id !== event.pointerId) return
    const dx = event.clientX - prior.x, dy = event.clientY - prior.y
    if (!moved.current) {
      if (finish || Math.hypot(dx, dy) < 4) return
      moved.current = true
      event.currentTarget.setPointerCapture(event.pointerId)
      // 退出自动适应，避免移动唯一节点时视口跟随节点重新居中。
      setCustom(prior.start)
    }
    const bounds = event.currentTarget.getBoundingClientRect()
    if (!bounds.width || !bounds.height) return cancelDrag()
    const sx = event.currentTarget.clientWidth / bounds.width, sy = event.currentTarget.clientHeight / bounds.height
    if (prior.ids) {
      if (!canEdit || prior.scope !== groupId || prior.revision !== snapshot.revision) return cancelDrag()
      const worldX = dx * sx / prior.start.scale, worldY = dy * sy / prior.start.scale
      if (prior.rotate) {
        if (!image || image.id !== prior.ids[0] || !canTransform(image)) return cancelDrag()
        const rotation = rotationAt(image, prior.rotate, { x: prior.rotate.x + worldX, y: prior.rotate.y + worldY })
        const edit = rotation === undefined ? undefined : transformImage(snapshot, image, { rotation })
        if (finish && edit) onEdit(edit)
        else setPreview(edit)
        return
      }
      if (!prior.resize) {
        const zone = breadcrumb.current?.getBoundingClientRect()
        const leave = !!zone && event.clientX >= zone.left && event.clientX <= zone.right &&
          event.clientY >= zone.top && event.clientY <= zone.bottom
        const transfer = groupDrop(snapshot, { revision: prior.revision, ids: prior.ids, scope: prior.scope }, groupId, {
          x: ((event.clientX - bounds.left) * sx - prior.start.x) / prior.start.scale,
          y: ((event.clientY - bounds.top) * sy - prior.start.y) / prior.start.scale,
        }, leave)
        setDrop(transfer?.id)
        if (finish && transfer !== undefined) {
          if (transfer) onEdit(transfer.edit)
          return
        }
      }
      const edit = prior.resize ? resizeCanvasItem(snapshot, prior.ids[0], worldX, worldY)
        : moveCanvasItems(snapshot, prior.ids, worldX, worldY, groupId)
      if (finish && edit) onEdit?.(edit)
      else setPreview(edit)
    } else setCustom({ ...prior.start, x: prior.start.x + dx * sx, y: prior.start.y + dy * sy })
  }
  function zoom(factor: number) { setCustom(zoomCanvas(view, factor, center)) }
  return <><div className="relative min-h-0 flex-1" onKeyDown={event => {
    if (groupId && event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing &&
      event.currentTarget.contains(event.target as Node) && !menu && !itemMenu && !browsing) {
      event.preventDefault()
      if (picks.length && !disabled) onSelect?.([])
      else browseGroup()
    }
  }}>
    <div ref={stage} className="dc-canvas-stage" role="region" aria-label="画布视口" tabIndex={0}
      onDoubleClick={event => {
        if (!canCreate || moved.current || event.target !== event.currentTarget) return
        const bounds = event.currentTarget.getBoundingClientRect()
        setMenu({ point: new DOMRect(event.clientX, event.clientY, 0, 0), origin: {
          x: (event.clientX - bounds.left) * size.width / bounds.width,
          y: (event.clientY - bounds.top) * size.height / bounds.height,
        } })
      }}
      onPointerDown={event => {
        if (!event.currentTarget.contains(event.target as Node) || !event.isPrimary || (event.button !== 0 && event.button !== 1)) return
        moved.current = false
        const target = event.button === 0 && event.target instanceof Element ? event.target.closest<HTMLElement>("[data-canvas-id]") : null
        const id = target?.dataset.canvasId
        const resize = !!target?.hasAttribute("data-resize")
        const rotating = !!target?.hasAttribute("data-rotate")
        const ids = id && onEdit ? (resize || rotating ? [id] : targets(id)) : undefined
        let rotate: { x: number; y: number } | undefined
        if (resize || rotating) {
          if (!canEdit || !ids || picks.length !== 1 || picks[0].id !== id) return
          if (rotating) {
            if (!image || !canTransform(image)) return
            const el = event.currentTarget, bounds = el.getBoundingClientRect()
            if (!bounds.width || !bounds.height) return
            rotate = { x: ((event.clientX - bounds.left) * el.clientWidth / bounds.width - view.x) / view.scale,
              y: ((event.clientY - bounds.top) * el.clientHeight / bounds.height - view.y) / view.scale }
          }
          target?.focus({ preventScroll: true })
        } else if (ids && (disabled || event.ctrlKey || event.shiftKey || event.metaKey || !moveCanvasItems(snapshot, ids, 1, 0, groupId))) return
        if (event.button === 1) event.preventDefault()
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, start: view, ids, scope: groupId, resize, rotate, revision: snapshot.revision }
      }}
      onClick={event => {
        if (event.target === event.currentTarget && !moved.current && !disabled && picks.length) onSelect?.([])
      }}
      onPointerMove={event => pointerMove(event)}
      onPointerUp={event => { if (drag.current?.id === event.pointerId) { pointerMove(event, true); cancelDrag() } }}
      onPointerCancel={event => { if (drag.current?.id === event.pointerId) cancelDrag() }}
      onLostPointerCapture={event => { if (event.target === event.currentTarget && drag.current?.id === event.pointerId) cancelDrag() }}
      onPointerLeave={event => { if (event.isPrimary && !event.currentTarget.hasPointerCapture(event.pointerId)) cancelDrag() }}
      onKeyDown={event => {
        if (drag.current && canvasHistoryShortcut(event)) { event.preventDefault(); return }
        if (!event.currentTarget.contains(event.target as Node) || event.ctrlKey || event.metaKey || event.altKey) return
        if (drag.current) {
          if (event.key === "Escape") { event.preventDefault(); cancelDrag() }
          return
        }
        if ((event.key === "Delete" || event.key === "Backspace") && !event.nativeEvent.isComposing &&
          !event.defaultPrevented && !itemMenu && !menu && !deleteGroup && picks.length && canEdit &&
          !(event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable=true],[role=slider]'))) {
          event.preventDefault()
          if (event.repeat) return
          const edit = deleteCanvasItems(snapshot, picks.map(pick => pick.id))
          if (edit) onEdit(edit)
          return
        }
        const id = event.target instanceof HTMLElement ? event.target.dataset.canvasId : undefined
        if (id && canEdit && event.key.startsWith("Arrow")) {
          event.preventDefault()
          if (event.repeat) return
          const step = event.shiftKey ? 10 : 1
          const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0
          const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0
          const edit = event.target instanceof HTMLElement && event.target.hasAttribute("data-rotate")
            ? image && image.id === id && transformImage(snapshot, image, { rotation: image.rotation + dx - dy })
            : event.target instanceof HTMLElement && event.target.hasAttribute("data-resize")
              ? resizeCanvasItem(snapshot, id, dx, dy) : moveCanvasItems(snapshot, targets(id), dx, dy, groupId)
          if (edit) { setCustom(view); onEdit(edit) }
          return
        }
        if (event.key === "+" || event.key === "=") zoom(1.25)
        else if (event.key === "-") zoom(0.8)
        else if (event.key === "0") fitView()
        else return
        event.preventDefault()
      }}>
      <div className={"absolute left-0 top-0 origin-top-left" + (custom && "center" in custom ? " motion-safe:transition-transform motion-safe:duration-200" : "")}
        style={{ transform: "translate(" + view.x + "px," + view.y + "px) scale(" + view.scale + ")" }}>
        {displayed.map(item => {
          const style = { left: item.x, top: item.y, width: item.width, height: item.height, transform: "rotate(" + item.rotation + "deg)",
            zIndex: preview && drag.current?.ids?.includes(item.id) ? 1 : undefined }
          if (item.type === "group") {
            const members = canvasScope(snapshot.items, item.id)
            const shots = members.length > 0 && members.every(member => member.storyboard)
            const plan = plans.get(item.id)
            return <div key={item.id} className="absolute rounded-xl data-[drop]:ring-2 data-[drop]:ring-primary" data-drop={drop === item.id || undefined} style={style}>
            <button type="button" aria-label={"进入分组：" + item.title} data-canvas-id={item.id}
              onContextMenu={event => {
                if (!canEdit) return
                event.preventDefault()
                setItemMenu({ id: item.id, point: new DOMRect(event.clientX, event.clientY, 0, 0) })
              }}
              disabled={disabled || interacting} className="flex size-full flex-col items-start justify-between overflow-hidden rounded-[1em] border bg-card p-[1.3em] text-left text-card-foreground shadow-sm hover:border-primary focus-visible:ring-2 focus-visible:ring-ring"
              style={{ fontSize: item.width / 300 * 14 }}
              onKeyDown={e => { if (e.key === "Delete" || e.key === "Backspace") e.stopPropagation() }}
              onClick={e => { if (!e.detail || !moved.current) browseGroup(item.id) }}>
              <span className="flex w-full items-center gap-[0.5em] text-muted-foreground"><FolderOpen size="1.25em" />
                {shots ? "分镜组" : "分组"} · {members.length}{shots ? " 镜" : " 项"}
              </span>
              <strong dir="auto" className="line-clamp-2 w-full break-words text-[1.3em] font-medium">{item.title}</strong>
              <span className="flex items-center gap-[0.5em] rounded-[0.6em] bg-muted px-[0.8em] py-[0.5em]"><FolderOpen size="1.25em" />{drop === item.id ? "松手加入分组" : "进入分组"}</span>
            </button>
            {plan && workflow && !drop && <Button type="button" size="sm" variant="secondary"
              className="absolute bottom-[8%] right-[6%] h-auto max-w-[48%] whitespace-normal rounded-[0.6em] px-[0.6em] py-[0.5em]"
              style={{ fontSize: item.width / 300 * 13 }} disabled={workflow.disabled || !plan.request}
              onPointerDown={event => event.stopPropagation()}
              onClick={() => { if (plan.request) workflow.launch(plan.request) }}>{plan.label}</Button>}
            <div className="absolute bottom-full left-0 flex origin-bottom-left items-center gap-1 text-xs" style={{ transform: "scale(" + 1 / view.scale + ")" }}>
              <span className="max-w-40 truncate">{item.title}</span>
              {!disabled && !interacting && <CanvasGroupActions item={item} snapshot={snapshot} menu={itemMenu} setMenu={setItemMenu}
                onEnter={() => browseGroup(item.id)} onEdit={onEdit} onDuplicate={onDuplicate} onRename={() => onRename(item)}
                onDelete={() => setDeleteGroup({ id: item.id, revision: snapshot.revision })} />}
            </div>
          </div>
          }
          const selected = picks.some(pick => pick.id === item.id)
          const single = !selected || picks.length === 1
          const menuAvailable = !disabled && (!!onDuplicate || !!onEdit)
          const menuOpen = itemMenu?.id === item.id
          const duplicate = menuOpen && onDuplicate ? duplicateCanvasItems(snapshot, targets(item.id), groupId) : undefined
          const deletion = menuOpen && onEdit ? deleteCanvasItems(snapshot, targets(item.id)) : undefined
          const ids = menuOpen ? targets(item.id) : []
          const leave = menuOpen && groupId && onEdit && transferMembers(snapshot, ids, groupId)
          return <div className="dc-artwork" key={item.id} style={style} data-selected={selected || undefined}
            data-compact={Math.min(item.width, item.height) * view.scale < 72 || undefined}>
          <button type="button" data-canvas-id={item.id} data-movable={canEdit && !item.locked || undefined}
            aria-label={(onSelect ? "选择：" : "定位：") + item.title}
            aria-pressed={onSelect ? selected : undefined} className="dc-canvas-item" style={{
              outlineWidth: selected ? 2 / view.scale : undefined,
            }} disabled={!!onSelect && (disabled || (multi && picks.length >= 32 && !selected))}
            onContextMenu={menuAvailable ? event => {
              event.preventDefault()
              event.stopPropagation()
              openItemMenu(item, new DOMRect(event.clientX, event.clientY, 0, 0))
            } : undefined}
            onClick={event => {
              if (event.detail && moved.current) return
              if (event.detail === 2 && item.type === "text" && canEdit && !item.locked) {
                onEditText(item)
                return
              }
              if (!onSelect || event.detail === 2) { setCustom(fitCanvas([item], size)); return }
              onSelect(toggleCanvasPick(picks, item, multi || event.shiftKey || event.metaKey || event.ctrlKey))
            }}>
            <Artwork key={item.preview + ":" + item.empty + ":" + (item.type === "html" ? snapshot.revision : "")} item={item} thumbnail={thumbnail} />
            <span className="absolute bottom-full left-0 flex origin-bottom-left items-center gap-1 pb-1 text-xs text-muted-foreground"
              style={{ transform: "scale(" + 1 / view.scale + ")", maxWidth: item.width * view.scale }}>
              {item.busy && <Spinner small />}<span className="truncate">{item.title}</span>
            </span>
          </button>
          {channel.download && isCanvasPage(item) ? <Button type="button" variant="ghost" size="icon-sm" className="dc-artwork-preview"
            aria-label={"预览：" + item.title} onPointerDown={event => event.stopPropagation()}
            style={{ transform: "scale(" + 1 / view.scale + ") translate(-6px, 6px)" }}
            onClick={() => openPreview(item.id)}><Maximize /></Button>
            : <CanvasMediaPreview channel={channel} session={session} item={item} scale={view.scale} />}
          {menuAvailable && <DropdownMenu modal={false} open={menuOpen} onOpenChange={open => {
            if (open) openItemMenu(item)
            else setItemMenu(prev => prev?.id === item.id ? undefined : prev)
          }}>
            <DropdownMenuTrigger aria-label={"作品操作：" + item.title} onPointerDown={event => event.stopPropagation()}
              style={{ transform: "scale(" + 1 / view.scale + ") translate(6px, 6px)" }}
              render={<Button type="button" variant="ghost" size="icon-sm" className="dc-artwork-preview dc-artwork-menu" />}>
              <Ellipsis aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-40" aria-label="作品操作" align="start" finalFocus={false}
              anchor={menuOpen && itemMenu.point ? { getBoundingClientRect: () => itemMenu.point! } : undefined}>
              {onEdit && !groupId && ids.length > 1 && <DropdownMenuItem disabled={!canGroup(snapshot, ids)} onClick={() => groupItems(ids)}>
                <FolderPlus />创建分组
              </DropdownMenuItem>}
              {onEdit && hasDestination && <DropdownMenuItem disabled={!ids.length || ids.some(id => {
                const node = scope.find(n => n.id === id)
                return !node || node.locked || node.busy
              })} onClick={() => {
                setItemMenu(undefined)
                setMove({ ids, from: groupId, revision: snapshot.revision })
              }}><FolderInput />移入分组…</DropdownMenuItem>}
              {onEdit && groupId && <DropdownMenuItem disabled={!leave} onClick={() => {
                if (leave) { setItemMenu(undefined); onEdit(leave) }
              }}><FolderOutput />移出分组</DropdownMenuItem>}
              {onDuplicate && <DropdownMenuItem disabled={!duplicate} onClick={() => {
                if (!duplicate) return
                setItemMenu(undefined)
                onDuplicate(duplicate)
              }}><Copy aria-hidden="true" />创建副本</DropdownMenuItem>}
              {single && onEdit && <DropdownMenuItem disabled={item.locked || item.busy} onClick={() => { setItemMenu(undefined); onRename(item) }}>
                <Pencil aria-hidden="true" />重命名
              </DropdownMenuItem>}
              {onEdit && <>
                {(onDuplicate || single) && <DropdownMenuSeparator />}
                <DropdownMenuItem variant="destructive" disabled={!deletion} onClick={() => {
                  if (!deletion) return
                  setItemMenu(undefined)
                  onEdit(deletion)
                }}><Trash2 aria-hidden="true" />{single ? "删除" : "删除所选（" + picks.length + "）"}</DropdownMenuItem>
              </>}
            </DropdownMenuContent>
          </DropdownMenu>}
          {item.type === "text" && canEdit && !item.locked && item.content !== undefined && (
            <Button type="button" variant="ghost" size="icon-sm" className="dc-artwork-preview"
              aria-label={"编辑白板：" + item.title} style={{ transform: "scale(" + 1 / view.scale + ") translate(-6px, 6px)" }}
              onPointerDown={event => event.stopPropagation()} onClick={() => onEditText(item)}><Pencil /></Button>
          )}
          {selected && picks.length === 1 && !item.locked && !item.busy && channel.design?.supports("canvas_apply") && (
            <button type="button" className="dc-canvas-resize" data-canvas-id={item.id} data-resize=""
              aria-label={"调整尺寸：" + item.title + "，" + Math.round(item.width) + " × " + Math.round(item.height)}
              aria-disabled={!canEdit} style={{ transform: "translate(50%, 50%) scale(" + 1 / view.scale + ")" }} />
          )}
          {selected && picks.length === 1 && canTransform(item) && channel.design?.supports("canvas_apply") && (
            <button type="button" role="slider" data-rotate="" data-canvas-id={item.id} className="dc-canvas-rotate"
              aria-label={"旋转图片：" + item.title} aria-valuemin={0} aria-valuemax={360}
              aria-valuenow={normalizedAngle(item.rotation)} aria-valuetext={Math.round(normalizedAngle(item.rotation) * 10) / 10 + "°"}
              aria-disabled={!canEdit} style={{ transform: "translate(100%, -50%) scale(" + 1 / view.scale + ")" }} />
          )}
          </div>
        })}
      </div>
    </div>
    {move && <GroupMoveDialog snapshot={snapshot} move={move} onClose={() => setMove(undefined)} onEdit={canEdit ? onEdit : undefined} />}
    {group && <nav ref={breadcrumb} aria-label="分组导航" data-drop={drop === group.id || undefined}
      className="absolute left-[96px] right-[96px] top-3 flex h-8 items-center gap-1 overflow-hidden rounded-lg bg-background/90 px-1 text-xs shadow-sm data-[drop]:ring-2 data-[drop]:ring-primary">
      <Button type="button" size="icon-xs" variant="ghost" disabled={disabled || interacting} aria-label="返回主画布" onClick={() => browseGroup()}><ArrowLeft /></Button>
      <span className="flex-1 truncate" dir="auto">{drop === group.id ? "移出分组" : group.title}</span>
      {onEdit && <Button type="button" size="icon-xs" variant="ghost" aria-label="分组排布" disabled={!arrange || !canEdit}
        onClick={() => { if (arrange) onEdit(arrange) }}><LayoutGrid /></Button>}
    </nav>}
    <CanvasRecentResults confirmed={confirmed} groupId={groupId} size={size} view={view} disabled={disabled || interacting}
      follow={agentRunning && !multi} onReveal={item => locateResult(item, false)} onLocate={item => locateResult(item, true)} />
    {manuscript && workflow && <Button type="button" size="sm" className="absolute bottom-14 right-3 shadow-sm"
      disabled={workflow.disabled || !manuscript.request} onClick={() => { if (manuscript.request) workflow.launch(manuscript.request) }}>
      {manuscript.label}
    </Button>}
    {channel.download && pages.length > 0 && <CanvasPagePreview channel={channel} session={session} pages={pages} revision={snapshot.revision}
      deck={deck} open={browsing} chosen={chosen} onChoose={setChosen} onOpenChange={open => open ? openPreview() : setBrowsing(false)}
      thumbnail={item => <Artwork key={item.id + ":" + snapshot.revision} item={item} thumbnail={thumbnail} />} />}
    {deleteGroup && <Dialog open onOpenChange={open => { if (!open) setDeleteGroup(undefined) }}>
      <DialogContent showCloseButton={false}>
        <DialogTitle>{groupEdit ? "删除分组及其内容？" : "分组已变化"}</DialogTitle>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setDeleteGroup(undefined)}>取消</Button>
          {groupEdit && <Button type="button" variant="destructive" disabled={!canEdit} onClick={() => {
            setDeleteGroup(undefined)
            onEdit?.(groupEdit)
          }}>删除分组及 {groupEdit.operation.operations.length - 1} 个作品</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>}
    {available.length > 0 && <DropdownMenu modal={false} open={!!menu && canCreate} onOpenChange={open => setMenu(open ? {} : undefined)}>
      <DropdownMenuTrigger disabled={!canCreate} aria-label="新建容器" render={
        <Button type="button" size="sm" variant="outline" className="absolute left-3 top-3 rounded-xl shadow-sm" />
      }><Plus />新建</DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="start" className="w-44" aria-label="选择容器类型"
        anchor={menu?.point ? { getBoundingClientRect: () => menu.point! } : undefined}>
        {available.map(kind => {
          const Icon = containerIcons[kind]
          return <DropdownMenuItem key={kind} onClick={() => create(kind)}>
            <Icon aria-hidden="true" />{deck && kind === "html" ? "幻灯片容器" : containers[kind].title}
          </DropdownMenuItem>
        })}
      </DropdownMenuContent>
    </DropdownMenu>}
    <CanvasNavigation view={view} size={size} focused={picks.at(-1)?.id} running={agentRunning} items={displayed}
      onView={next => { if (!drag.current) setCustom(next) }} onZoom={zoom} onFit={fitView}
      onShowAll={() => setCustom(fitCanvas(scope, size))}
      onLocate={item => {
        if (drag.current) return
        setCustom({ center: { x: item.x + item.width / 2, y: item.y + item.height / 2 }, scale: view.scale })
        const pick = canvasPick(item)
        if (!disabled && pick && onSelect) { setMulti(false); onSelect([pick]) }
      }}>
      {canEdit && !groupId && picks.length >= 2 && <Button type="button" size="sm" variant="ghost"
        disabled={!canGroup(snapshot, targets(picks[0].id))} onClick={() => groupItems(targets(picks[0].id))}><FolderPlus />分组</Button>}
      {onSelect && <Button variant="ghost" size="sm" aria-pressed={multi} disabled={disabled}
        className="aria-pressed:bg-muted" onClick={() => setMulti(value => !value)}>多选{picks.length ? " · " + picks.length : ""}</Button>}
    </CanvasNavigation>
  </div>
  {image && shown && !image.empty && channel.design?.supports("canvas_apply") && <CanvasImageTools
    key={JSON.stringify([image.id, snapshot.revision])} item={image} shown={shown} snapshot={snapshot}
    onCrop={onCrop && canCrop(snapshot, image) ? mode => onCrop(image, mode) : undefined}
    disabled={!canEdit || interacting || !!preview} preview={setAdjustment}
    commit={edit => { if (!drag.current && canEdit) onEdit(edit) }} />}
  </>
}

export function DesignCanvasPanel({ channel, session, canvas, thumbnail, onClose, deck, prototype, onSnapshot, imageModelId, videoModelId, agentRunning, automatic, activity, onLaunch, productionReady, ...selection }: {
  channel: DeviceChannel; session: string; canvas: string; thumbnail: Thumbnail; onClose: () => void
  prototype: boolean
  deck: boolean
  onSnapshot: (items: CanvasItem[]) => void
  imageModelId?: string
  videoModelId?: string
  agentRunning: boolean
  automatic: boolean
  onLaunch?: (start?: LaunchInput) => Promise<void>
  productionReady: boolean
  activity?: CanvasActivity
} & SelectionProps) {
  const pane = useRef<HTMLElement>(null)
  const [loaded, setLoaded] = useState<{ channel: DeviceChannel; snapshot: Snapshot }>()
  const loadedSnapshot = loaded?.channel === channel ? loaded.snapshot : undefined
  const [groupId, setGroupId] = useState<string>()
  const [retry, refresh] = useState(0)
  const scheduleRead = useRef<(() => void) | null>(null)
  const generation = useCanvasGeneration(channel, session, canvas, loadedSnapshot, selection.picks, selection.onSelect, () => refresh(n => n + 1))
  const snapshot = useMemo(() => {
    if (!loadedSnapshot) return
    const protectedIds = new Set<string>()
    for (const node of loadedSnapshot.items) {
      if (agentRunning && node.type === "html" && activity?.editing.includes(node.id)) {
        protectedIds.add(node.id)
        if (node.groupId) protectedIds.add(node.groupId)
      }
      const job = generation.jobs[node.id]
      if (!job || job.phase === "failed" || (job.phase === "complete" && !job.output)) continue
      protectedIds.add(node.id)
      if (node.groupId) protectedIds.add(node.groupId)
    }
    if (!protectedIds.size) return loadedSnapshot
    return { ...loadedSnapshot, items: loadedSnapshot.items.map(item => protectedIds.has(item.id) || (item.groupId && protectedIds.has(item.groupId))
      ? { ...item, locked: true, busy: item.busy || !!generation.jobs[item.id] || !!activity?.editing.includes(item.id) } : item) }
  }, [loadedSnapshot, generation.jobs, agentRunning, activity])
  const selectedImage = selection.picks.length === 1 && selection.picks[0].nodeType === "image"
    ? snapshot?.items.find(node => node.id === selection.picks[0].id && node.type === "image" && node.groupId === groupId) : undefined
  const selectedVideo = selection.picks.length === 1 && selection.picks[0].nodeType === "video"
    ? snapshot?.items.find(node => node.id === selection.picks[0].id && node.type === "video" && node.groupId === groupId) : undefined
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<CanvasEdit>()
  const [creating, setCreating] = useState(false)
  const [editingText, setEditingText] = useState<CanvasItem>()
  const [cropping, setCropping] = useState<{ node: CanvasItem; revision: number; channel: DeviceChannel; mode: CutoutMode }>()
  const [renaming, setRenaming] = useState<{ item: CanvasItem; value: string; error?: boolean }>()
  const created = useRef<{ ids: string[]; copy: boolean; revision: number; channel: DeviceChannel; cropSource?: string } | undefined>(undefined)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const deleting = useRef<{ ids: Set<string>; revision: number; channel: DeviceChannel } | undefined>(undefined)
  const regrouping = useRef<{ revision: number; channel: DeviceChannel; operation: CanvasEdit["operation"]; picks: CanvasPick[] } | undefined>(undefined)
  const saving = useRef(false)
  const writer = channel.styleWriter
  const editable = !!writer && !creating && !pending && !failed && !unconfirmed
  const [launching, setLaunching] = useState(false)
  const [launchError, setLaunchError] = useState("")
  const productionLock = useRef(false)
  let recovery: "record" | "message" | "unavailable" | undefined
  try { recovery = onLaunch && writer?.manuscript.pending(session, canvas) } catch { recovery = "unavailable" }
  const blocked = !editable || selection.disabled || busy || launching || agentRunning || !productionReady || !!editingText || !!renaming
  async function launch(request?: ManuscriptRequest) {
    if (!snapshot || !onLaunch || productionLock.current || (request && (blocked || recovery)) || (!request && !recovery)) return
    productionLock.current = true
    setLaunching(true)
    setLaunchError("")
    try { await onLaunch(request ? { snapshot, request } : undefined) }
    catch (error) { setLaunchError(error instanceof Error ? error.message : "制作请求未确认") }
    finally { productionLock.current = false; setLaunching(false); refresh(n => n + 1) }
  }
  const canApply = channel.design?.supports("canvas_apply")
  const deckMode = deck || !!snapshot?.items.some(node => node.slideIndex !== undefined)
  const historyReady = writer && snapshot && canApply && editable && !selection.disabled
  const rename = renaming && snapshot && renameCanvasItem(snapshot, renaming.item, renaming.value)
  const renameTarget = renaming && snapshot?.items.find(item => item.id === renaming.item.id)
  const renameConflict = renaming && (!renameTarget || renameTarget.rawTitle !== renaming.item.rawTitle)
  useEffect(() => {
    if (renaming?.error && editable && renameTarget?.title === renaming.value.trim()) setRenaming(undefined)
  }, [renaming, renameTarget, editable])
  const undo = historyReady ? writer.replay(session, canvas, snapshot, "undo") : undefined
  const redo = historyReady ? writer.replay(session, canvas, snapshot, "redo") : undefined
  async function commit(edit: CanvasEdit | CanvasDuplicate | CropEdit | { revision: number; create: CanvasCreation }, direction?: HistoryDirection) {
    if (!writer || saving.current || edit.revision !== snapshot?.revision || selection.disabled || unconfirmed || failed) return false
    saving.current = true
    if ("create" in edit || "duplicate" in edit || "nodeId" in edit) setCreating(true)
    else {
      setPending(edit)
      if (changesMembership(edit.operation)) regrouping.current = { revision: edit.revision, channel, operation: edit.operation, picks: selection.picks }
      const ids = edit.operation.operations.flatMap(op => op.type === "node.delete" ? [op.nodeId] : [])
      if (ids.length) deleting.current = { ids: new Set(ids), revision: edit.revision, channel }
    }
    try {
      const result = await writer.canvasEdit(session, canvas, edit, snapshot, direction)
      if (result.status === "failed") { deleting.current = undefined; regrouping.current = undefined }
      if (result.status === "completed" && result.revision !== undefined && "copiedIds" in result && result.copiedIds) {
        created.current = { ids: result.copiedIds, copy: true, revision: result.revision, channel }
      } else if (result.status === "completed" && result.revision !== undefined && "createdId" in result && result.createdId) {
        created.current = { ids: [result.createdId], copy: false, revision: result.revision, channel, cropSource: result.cropSource }
      } else if (result.status === "completed" && result.revision !== undefined && "items" in edit) {
        // 原始节点只能用于同版撤销；设备补读完成前不能拿旧内容构造新的删除操作。
        const committed = { ...snapshot, revision: result.revision, items: edit.items, rawNodes: undefined }
        setLoaded(prev => prev?.channel === channel && prev.snapshot.revision === edit.revision
          ? { channel, snapshot: committed } : prev)
      }
      setUnconfirmed(result.status === "pending")
      return result.status === "completed"
    } catch { setUnconfirmed(true); return false }
    finally {
      saving.current = false
      setPending(undefined)
      setCreating(false)
      refresh(n => n + 1)
    }
  }
  useEffect(() => { if (!automatic) pane.current?.focus({ preventScroll: true }) }, [automatic])
  useEffect(() => {
    if (activity && (activity.direct || activity.targets.length || activity.html.length)) scheduleRead.current?.()
  }, [activity?.signature])
  useEffect(() => { if (snapshot) onSnapshot(snapshot.items) }, [snapshot, onSnapshot])
  useEffect(() => {
    const change = regrouping.current
    if (!change || change.channel !== channel || !snapshot?.rawNodes || snapshot.revision <= change.revision || unconfirmed || pending || selection.disabled) return
    regrouping.current = undefined
    if (change.picks.length !== selection.picks.length || change.picks.some((pick, i) => selection.picks[i].id !== pick.id)) return
    const ids = membershipSelection(snapshot, change.operation, selection.picks.map(p => p.id), groupId)
    if (!ids) return
    const next = ids.flatMap(id => {
      const item = snapshot.items.find(node => node.id === id)
      return item ? canvasPick(item) ?? [] : []
    })
    if (next.length === ids.length) selection.onSelect?.(next)
  }, [channel, snapshot, groupId, selection.picks, selection.onSelect, selection.disabled, unconfirmed, pending])
  useEffect(() => {
    const deletion = deleting.current
    if (!deletion || !snapshot || deletion.channel !== channel || snapshot.revision <= deletion.revision ||
      unconfirmed || pending || selection.disabled) return
    deleting.current = undefined
    const remaining = selection.picks.filter(pick => !deletion.ids.has(pick.id) || snapshot.items.some(item => item.id === pick.id))
    if (remaining.length !== selection.picks.length) selection.onSelect?.(remaining)
  }, [channel, snapshot, selection.picks, selection.onSelect, selection.disabled, unconfirmed, pending])
  useEffect(() => {
    const target = created.current
    if (!target || !snapshot || target.channel !== channel || snapshot.revision < target.revision) return
    created.current = undefined
    if (target.cropSource && (selection.picks.length !== 1 || selection.picks[0].id !== target.cropSource)) return
    if (target.cropSource) setCropping(current => current?.node.id === target.cropSource ? undefined : current)
    const nodes = target.ids.flatMap(id => snapshot.items.find(node => node.id === id) ?? [])
    const picks = nodes.flatMap(node => node.groupId === groupId ? canvasPick(node) ?? [] : [])
    if (picks.length && picks.length <= 32 && !selection.disabled) selection.onSelect?.(picks)
    const item = nodes[0]
    if (!target.copy && item?.type === "text" && canApply && !item.locked && !selection.disabled) setEditingText(item)
  }, [channel, snapshot, selection.picks, selection.disabled, selection.onSelect, canApply, groupId])
  useEffect(() => {
    const read = channel.readDesign
    if (!read) return
    const controller = new AbortController()
    let loading = false, dirty = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      if (loading) { dirty = true; return }
      timer ??= setTimeout(load, 400)
    }
    async function load() {
      timer = undefined
      loading = true
      setBusy(true)
      try {
        if (writer && !saving.current) {
          // 重开面板也只追查已有编号，绝不重放创建和编辑。
          const receipt = await writer.canvasEdit(session, canvas).catch(() => ({ status: "pending" }))
          if (controller.signal.aborted) return
          if (receipt.status === "failed") { deleting.current = undefined; regrouping.current = undefined }
          if ("createdId" in receipt && receipt.createdId && receipt.revision !== undefined)
            created.current = { ids: [receipt.createdId], copy: false, revision: receipt.revision, channel, cropSource: receipt.cropSource }
          if ("copiedIds" in receipt && receipt.copiedIds && receipt.revision !== undefined)
            created.current = { ids: receipt.copiedIds, copy: true, revision: receipt.revision, channel }
          setUnconfirmed(receipt.status === "pending")
        }
        const next = canvasSnapshot(await read!("canvas_get", { sessionId: session }, controller.signal), canvas)
        if (controller.signal.aborted) return
        writer?.syncAdditions(session, canvas, next)
        setLoaded(prev => prev?.channel === channel && prev.snapshot.revision > next.revision ? prev : { channel, snapshot: next })
        setFailed(false)
      } catch { if (!controller.signal.aborted) setFailed(true) }
      finally {
        loading = false
        if (!controller.signal.aborted) {
          setBusy(false)
          if (dirty) { dirty = false; schedule() }
        }
      }
    }
    const off = channel.listen((method, id, params) => {
      if (id !== session) return
      if (method === "_monkeyai/session/history_changed" || (method === "_monkeyai/session/state" && params.finish === true)) schedule()
      if (method === "session/update" && params.update && typeof params.update === "object" && "sessionUpdate" in params.update &&
        params.update.sessionUpdate === "tool_call_update") schedule()
    })
    scheduleRead.current = schedule
    void load()
    return () => { scheduleRead.current = null; controller.abort(); clearTimeout(timer); off() }
  }, [channel, session, canvas, retry, writer])
  return <aside className="df-panel" ref={pane} tabIndex={-1} aria-label="设计画布" onKeyDown={e => {
    if (e.defaultPrevented || !e.currentTarget.contains(e.target as Node) || e.nativeEvent.isComposing) return
    if (e.key === "Escape") { e.stopPropagation(); onClose(); return }
    if (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable=true],[role=slider]')) return
    const direction = canvasHistoryShortcut(e)
    if (!direction) return
    e.preventDefault()
    const edit = direction === "undo" ? undo : redo
    if (edit && !e.repeat) void commit(edit, direction)
  }}>
    <header className="df-title">
      <button type="button" className="df-chat-restore" onClick={onClose}><HugeiconsIcon icon={BubbleChatIcon} size={14} />对话</button>
      <strong className="text-sm font-medium">画布</strong>
      {canApply && <div className="flex items-center" role="group" aria-label="画布历史">
        <Button type="button" variant="ghost" size="icon-sm" aria-label="撤销" aria-keyshortcuts="Control+Z Meta+Z"
          disabled={!undo} onClick={() => undo && void commit(undo, "undo")}><Undo2 /></Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="重做" aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y"
          disabled={!redo} onClick={() => redo && void commit(redo, "redo")}><Redo2 /></Button>
      </div>}
      <div className="ml-auto flex items-center">
        {deckMode && snapshot && <CanvasPptxExport channel={channel} session={session} canvas={canvas} snapshot={snapshot}
          disabled={agentRunning || !editable || selection.disabled || busy} />}
        <Button type="button" variant="ghost" size="icon-sm" aria-label={pending || creating ? "正在保存画布" : "刷新画布"} loading={busy || !!pending || creating} onClick={() => refresh(n => n + 1)}><HugeiconsIcon icon={RefreshIcon} /></Button>
      </div>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="关闭画布" onClick={onClose}><HugeiconsIcon icon={Cancel01Icon} /></Button>
    </header>
    {onLaunch && (launching || recovery || launchError) && <div className="flex flex-wrap items-center justify-end gap-2 px-3 py-1.5 text-xs" role="status">
      {launching ? <><Spinner small />正在核对制作请求</> : <>
        {launchError && <span className="min-w-0 break-words text-destructive">{launchError}</span>}
        {recovery === "unavailable" ? <span>制作记录不可用</span> : recovery ? <Button type="button" variant="outline" size="sm"
          disabled={!snapshot || recovery === "record" && blocked} onClick={() => void launch()}>
          {recovery === "message" ? "核对消息结果" : "核对原制作请求并继续"}
        </Button> : <Button type="button" variant="ghost" size="xs" onClick={() => setLaunchError("")}>关闭</Button>}
      </>}
    </div>}
    {(failed || unconfirmed) && <Button variant="outline" size="sm" className="mx-auto my-3" disabled={busy || !!pending} onClick={() => refresh(n => n + 1)}>
      {unconfirmed ? "核对画布更改" : "重新读取画布"}
    </Button>}
    {snapshot && <CanvasStage snapshot={pending?.revision === snapshot.revision ? pending : snapshot} confirmed={snapshot}
      workflow={onLaunch && writer ? { disabled: blocked || !!recovery, launch: request => void launch(request) } : undefined}
      groupId={groupId} onGroup={setGroupId} interacting={!!(editingText || cropping || renaming || pending || creating || unconfirmed)}
      onCrop={channel.download && channel.design?.supports("canvas_media") ? (node, mode) => {
        if (!editable || !canCrop(snapshot, node)) return
        setCropping({ node, channel, mode, revision: snapshot.revision })
      } : undefined}
      deck={deckMode} prototype={prototype} agentRunning={agentRunning}
      onRename={item => setRenaming({ item, value: item.title })}
      onDuplicate={editable && channel.design?.supports("canvas_duplicate") ? edit => void commit(edit) : undefined}
      onEditText={item => {
        const pick = canvasPick(item)
        if (pick) selection.onSelect?.([pick])
        setEditingText(item)
      }}
      onCreate={editable ? create => void commit({ create, revision: snapshot.revision }) : undefined}
      onEdit={editable && canApply ? commit : undefined}
      thumbnail={thumbnail} channel={channel} session={session} {...selection} />}
    {snapshot && writer && channel.design?.supports("canvas_generate_media") && <CanvasImageComposer
      channel={channel} snapshot={snapshot} node={selectedImage} modelId={imageModelId} generation={generation}
      disabled={!editable || selection.disabled} onEdit={editable && canApply ? commit : undefined} />}
    {snapshot && writer && channel.design?.supports("canvas_generate_media") && <CanvasVideoComposer
      channel={channel} snapshot={snapshot} node={selectedVideo} modelId={videoModelId} generation={generation} thumbnail={thumbnail}
      disabled={!editable || selection.disabled} onEdit={editable && canApply ? commit : undefined} />}
    {renaming && <Dialog open onOpenChange={open => { if (!open && !pending) setRenaming(undefined) }}>
      <DialogContent showCloseButton={false}>
        <DialogTitle>重命名容器</DialogTitle>
        <form className="grid gap-4" onSubmit={async event => {
          event.preventDefault()
          if (!rename || !historyReady) return
          if (await commit(rename)) setRenaming(undefined)
          else setRenaming(prev => prev && { ...prev, error: true })
        }}>
          <Input aria-label="容器名称" dir="auto" maxLength={80} autoFocus onFocus={event => event.target.select()}
            value={renaming.value} disabled={!!pending}
            onChange={event => setRenaming({ item: renaming.item, value: event.target.value })} />
          {(renameConflict || renaming.error) && <div role="alert" className="flex items-center gap-2 text-sm">
            {renameConflict ? "容器名称已变化" : "保存未确认"}
            <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => refresh(n => n + 1)}>核对版本</Button>
          </div>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={!!pending} onClick={() => setRenaming(undefined)}>取消</Button>
            <Button type="submit" loading={!!pending} disabled={!rename || !historyReady}>保存</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>}
    {cropping?.channel === channel && <CanvasCropEditor channel={channel} session={session} item={cropping.node} mode={cropping.mode}
      canFit={count => !!snapshot && !!selectedImage && canCrop(snapshot, selectedImage, count)}
      checking={!busy && (unconfirmed || failed)} onCheck={() => refresh(n => n + 1)}
      available={!!(editable && !selection.disabled && channel.design?.supports("canvas_media") && snapshot?.revision === cropping.revision &&
        selectedImage?.id === cropping.node.id && selectedImage.source === cropping.node.source && canCrop(snapshot, selectedImage))}
      onClose={() => setCropping(undefined)} onSave={selection => commit({ revision: cropping.revision, nodeId: cropping.node.id, ...selection })} />}
    {editingText && <Suspense fallback={<Spinner />}>
      <CanvasTextEditor key={editingText.id} original={editingText} current={snapshot?.items.find(item => item.id === editingText.id)}
        disabled={!canApply || !editable || selection.disabled} onClose={() => setEditingText(undefined)} onRefresh={() => refresh(n => n + 1)}
        onSave={async draft => {
          const edit = snapshot && editCanvasText(snapshot, editingText, draft)
          return edit ? commit(edit) : false
        }} />
    </Suspense>}
  </aside>
}
