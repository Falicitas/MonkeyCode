import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react"
import { RefreshCw } from "lucide-react"
import { useTranslation } from "react-i18next"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  AlarmClockIcon,
  Alert02Icon,
  Archive02Icon,
  ArchiveRestoreIcon,
  Cancel01Icon,
  CheckmarkSquare02Icon,
  Delete02Icon,
  Edit02Icon,
  Folder01Icon,
  Folder02Icon,
  FolderOpenIcon,
  FolderAddIcon,
  MoreHorizontalIcon,
  MessageAdd02Icon,
  NoteEditIcon,
  PinIcon,
  PinOffIcon,
  SidebarLeftIcon,
} from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { WorkspaceSettings } from "./workspace-settings"
import { WorkspaceIdentity } from "./workspace-identity"
import { BrandLogo } from "@/components/brand-logo"
import { useBranding } from "@/hooks/use-branding"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { Project, Session } from "@/lib/device-workspace"
import type { ComposerConfig } from "@/lib/device-composer-options"
import { rollupStatuses, type SidebarStatus } from "@/lib/device-sidebar-status"
import { sidebarDeleteIssue, sidebarDeleteLimit, type SidebarAction, type SidebarActionResult } from "@/lib/device-sidebar-actions"
import {
  SidebarDialog,
  type SidebarPrompt,
  type ReadFolder,
} from "./device-sidebar-dialog"
import { SidebarSearch, type SearchScope } from "./device-sidebar-search"
import { ScheduleSidebarList } from "./schedule-sidebar-list"
import { DeviceSessionTitle } from "./device-session-title"
import { DeviceSessionAvatar } from "./device-session-avatar"
import {
  archiveTimeFormatter, inScheduleChat, sidebarGroups, sidebarOrder, sidebarReveal, sidebarShortcutBlocked,
  sidebarWindowThreshold, toggleSidebarRange,
} from "./device-sidebar-groups"
import "./device-sidebar-list.css"

type IconType = ComponentProps<typeof HugeiconsIcon>["icon"]
function SidebarReminder({ status, count = 1 }: { status: SidebarStatus; count?: number }) {
  const { t, i18n } = useTranslation("schedule", { keyPrefix: "sidebar" })
  const dot = status === "running" || status.startsWith("background")
  return <span className="dw-sidebar-status" data-status={status} data-dot={dot || undefined} aria-hidden="true">
    {dot ? <i /> : <><span className="truncate">{t(status)}</span>{count > 1 && <span>{count.toLocaleString(i18n.language)}</span>}</>}
  </span>
}
function Entry({
  icon,
  label,
  onClick,
  disabled,
  danger,
}: {
  icon: IconType
  label: string
  onClick: () => void
  disabled?: boolean
  danger?: boolean
}) {
  return (
    <DropdownMenuItem
      disabled={disabled}
      variant={danger ? "destructive" : "default"}
      onClick={onClick}
    >
      <HugeiconsIcon icon={icon} size={16} aria-hidden="true" />
      {label}
    </DropdownMenuItem>
  )
}

export function DeviceNavigation({
  remoteConnection,
  searchScope,
  deleteReady,
  runSession,
  schedulesOpen,
  hasScheduleHistory,
  onSchedules,
  onNewSession,
  onCreateProject,
  layout,
  listVisible,
  onToggle,
  projects,
  sessions,
  currentConfig,
  marks,
  session,
  project,
  loaded,
  connected,
  writable,
  canBrowseFolders,
  menuBusy,
  onAction,
  onReadFolder,
  onMenuError,
  busy,
  error,
  notice,
  onSelect,
  forkMenu,
  onRefresh,
}: {
  remoteConnection: ReactNode
  searchScope?: SearchScope
  deleteReady: boolean
  runSession?: string
  schedulesOpen: boolean
  hasScheduleHistory: boolean
  onSchedules?: () => void
  onNewSession: (project?: string) => void
  onCreateProject: () => void
  layout: "expanded" | "compact" | "drawer"
  listVisible: boolean
  onToggle: () => void
  projects: Project[]
  sessions: Session[]
  currentConfig?: ComposerConfig
  marks: ReadonlyMap<string, SidebarStatus>
  session: string
  project: string
  loaded: boolean
  connected: boolean
  writable: boolean
  canBrowseFolders: boolean
  menuBusy: boolean
  onAction: (op: SidebarAction) => Promise<SidebarActionResult>
  onReadFolder: ReadFolder
  onMenuError: (message: string) => void
  busy: boolean
  error: string
  notice: string
  onSelect: (id: string, project?: string) => void
  forkMenu?: (row: Session, disabled: boolean) => ReactNode
  onRefresh: () => void
}) {
  const { branding, workspaceLabel } = useBranding()
  const { t: scheduleText } = useTranslation("schedule")
  const { t: sidebarText, i18n } = useTranslation("schedule", { keyPrefix: "sidebar" })
  const menuSide = i18n.dir() === "rtl" ? "left" : "right"
  const archiveTime = useMemo(() => archiveTimeFormatter(i18n.language, sidebarText("justNow")), [i18n.language, sidebarText])
  const compact = layout === "compact"
  const drawer = layout === "drawer"
  const toggleLabel = scheduleText(compact ? "expandSidebar" : "collapseSidebar")
  const logo = <BrandLogo alt="" draggable={false} className="dw-header-logo" />
  const brand = (
    <span className="dw-header-brand">
      <strong title={branding.product_name}>{branding.product_name}</strong>
      {workspaceLabel && <small title={workspaceLabel}>{workspaceLabel}</small>}
    </span>
  )
  const foldButton = (
    <Button
      variant="ghost"
      size="icon-sm"
      className={drawer ? undefined : "dw-brand-toggle active:!translate-y-0"}
      type="button"
      aria-label={toggleLabel}
      aria-expanded={!compact}
      title={toggleLabel}
      onClick={onToggle}
    >
      {!drawer && <span className="dw-brand-mark">{logo}</span>}
      {!drawer && !compact && brand}
      {!compact && (
        <HugeiconsIcon
          icon={SidebarLeftIcon}
          size={16}
          strokeWidth={2}
          aria-hidden="true"
        />
      )}
    </Button>
  )
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  const [projectMenu, setProjectMenu] = useState<{ id: string; point?: DOMRect } | null>(null)
  const [sessionMenu, setSessionMenu] = useState<{ id: string; point?: DOMRect } | null>(null)
  const menuRow = useRef<HTMLDivElement>(null)
  const touchMenu = useRef(false)
  const scroll = useRef<HTMLDivElement>(null)
  const currentRow = useRef<HTMLButtonElement>(null)
  const [reveal] = useState(sidebarReveal)
  const opener = useRef<HTMLElement | null>(null)
  const [dialog, setDialog] = useState<{
    target: SidebarPrompt
    returnTo: HTMLElement | null
    scope?: SearchScope
  } | null>(null)
  // 搜索与删除共用当前连接、当前路由的目录作用域。重连不能沿用旧确认。
  const staleDelete = dialog?.target.kind === "delete" && (!writable || !searchScope || dialog.scope !== searchScope)
  useLayoutEffect(() => { if (staleDelete) setDialog(null) }, [staleDelete])
  const deleteIssue = dialog?.target.kind === "delete"
    ? sidebarDeleteIssue(dialog.target.ids, deleteReady ? sessions : undefined) : undefined
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  const lastPick = useRef("")
  const groups = useMemo(
    () => sidebarGroups(sessions, projects, hasScheduleHistory),
    [sessions, projects, hasScheduleHistory]
  )
  const { sorted, pinned, scheduled, archived } = groups
  const current = sorted.find((s) => s.id === session)
  const context = projects.find(
    (p) => p.id === (session ? current?.projectId : project)
  )
  const scheduleChat = inScheduleChat(current, runSession)
  // 搜索可直达已归档的来源聊天，即使目录没有定时标记，也不能替用户展开归档树。
  const archiveOpen = !!opened.archive
  const folderOpen = (id: string, archive: boolean) => opened[(archive ? "a:" : "p:") + id] ??
    (!archive && context?.id === id && !current?.archivedAt)
  const { visible, selectable } = sidebarOrder(groups, folderOpen, archiveOpen)
  const selected = selectable.filter(s => picked.has(s.id))
  const overDeleteLimit = selected.length > sidebarDeleteLimit
  const selectionCount = useRef<HTMLSpanElement>(null)
  const clearSelection = useCallback(() => {
    lastPick.current = ""
    setPicked(new Set())
  }, [])
  useEffect(() => {
    if (selected.length !== picked.size) setPicked(new Set(selected.map(s => s.id)))
    if (lastPick.current && !visible.some(s => s.id === lastPick.current)) lastPick.current = ""
  }, [selected, picked, visible])
  useEffect(() => {
    if (drawer || dialog || !selected.length) return
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.repeat || sidebarShortcutBlocked(event)) return
      event.preventDefault()
      clearSelection()
    }
    window.addEventListener("keydown", escape)
    return () => window.removeEventListener("keydown", escape)
  }, [drawer, dialog, selected.length, clearSelection])
  const blocked = !writable || menuBusy || busy
  const prompt = (target: SidebarPrompt) =>
    setDialog({ target, returnTo: opener.current, scope: searchScope })
  const confirmDelete = (items: Session[]) => {
    if (blocked || !deleteReady) return
    const ids = items.map(s => s.id)
    const issue = sidebarDeleteIssue(ids, sessions)
    if (issue) return onMenuError(scheduleText(issue))
    prompt({ kind: "delete", ids, name: items[0].title, operationId: crypto.randomUUID() })
  }
  function pick(s: Session, range = false) {
    if (s.status === "running") return
    const anchor = range ? lastPick.current : undefined
    lastPick.current = s.id
    setPicked(prev => toggleSidebarRange(visible, prev, s.id, anchor))
  }
  async function flag(
    items: Session[],
    field: "pinned" | "archived",
    value: boolean,
    clear = false
  ) {
    try {
      const result = await onAction({
        kind: "flag",
        ids: items.map((s) => s.id),
        field,
        value,
      })
      if (clear) {
        if (result.succeeded.includes(lastPick.current)) lastPick.current = ""
        setPicked((prev) => {
          const next = new Set(prev)
          for (const id of result.succeeded) next.delete(id)
          return next
        })
      }
    } catch (e) {
      onMenuError(e instanceof Error ? e.message : "设备操作失败。")
    }
  }
  function note() {
    return (
      !canBrowseFolders && (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          {sidebarText(!connected ? "disconnected" : !writable ? "readOnly" : "noFolders")}
        </p>
      )
    )
  }
  const groupMark = (items: Session[]) => rollupStatuses(items.map(s => marks.get(s.id)),
    (status, count) => sidebarText(status) + " · " + count.toLocaleString(i18n.language), " · ")
  const archiveMark = !archiveOpen ? groupMark(archived) : undefined
  function toggle(key: string, value: boolean) {
    setOpened((prev) => ({ ...prev, [key]: !value }))
  }
  function select(id: string, p?: string) {
    const target = sorted.find((s) => s.id === id)
    if (target || p)
      setOpened((prev) => ({
        ...prev,
        ...(target?.archivedAt ? { archive: true } : {}),
        [(target?.archivedAt ? "a:" : "p:") + (target?.projectId || p || "")]:
          true,
      }))
    if (!id && p) onNewSession(p)
    else onSelect(id, p)
  }
  useLayoutEffect(() => {
    if (sessionMenu && (!listVisible || !menuRow.current)) setSessionMenu(null)
    const group = current?.archivedAt ? groups.archiveFolders.get(current.projectId)?.items ?? groups.archiveLoose
      : current?.pinned ? pinned : scheduled
    return reveal(session, listVisible ? scroll.current : null, currentRow.current,
      !hasScheduleHistory || !inScheduleChat(current) || group.length > sidebarWindowThreshold)
  })
  function row(s: Session) {
    const identity = s.id === session && currentConfig && (currentConfig.revision ?? 0) >= (s.revision ?? 0) ? currentConfig : s
    const running = s.status === "running", mark = marks.get(s.id)
    const description = mark && sidebarText(mark === "success" && s.processesRunning ? "completedWithCommands" : mark)
    const archivedTime = !mark && s.archivedAt ? archiveTime(s.archivedAt) : undefined
    const menu = sessionMenu?.id === s.id ? sessionMenu : null
    const target = {
      id: s.id,
      name: s.title,
      cwd: s.cwd,
      userTitle: s.userTitle,
    }
    return (
      <div
        className="dw-project-row dw-session-row"
        key={s.id}
        ref={menu ? menuRow : undefined}
        data-picked={(picked.has(s.id) && !running) || undefined}
        onContextMenu={event => {
          if (!event.currentTarget.contains(event.target as Node)) return
          event.preventDefault()
          opener.current = event.currentTarget.querySelector(".dw-item-action")
          touchMenu.current = (event.nativeEvent as PointerEvent).pointerType === "touch"
          const point = event.clientX || event.clientY ? new DOMRect(event.clientX, event.clientY, 0, 0) : undefined
          setSessionMenu({ id: s.id, point })
        }}
        onKeyDown={event => {
          if (event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return
          if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return
          event.preventDefault()
          opener.current = event.target as HTMLElement
          setSessionMenu({ id: s.id })
        }}
      >
        <button
          type="button"
          className="dw-row"
          ref={s.id === session ? currentRow : undefined}
          aria-current={s.id === session ? "page" : undefined}
          aria-label={[s.title, description ?? archivedTime].filter(Boolean).join(" · ")}
          title={description}
          aria-pressed={selected.length && !running ? picked.has(s.id) : undefined}
          disabled={busy}
          onMouseDown={e => { if (e.shiftKey) e.preventDefault() }}
          onClick={(e) => {
            if (e.defaultPrevented || e.button !== 0 || e.altKey) return
            if (e.ctrlKey || e.metaKey || e.shiftKey || (selected.length && !running))
              pick(s, e.shiftKey)
            else select(s.id)
          }}
        >
          <DeviceSessionAvatar session={s.id} expertId={identity.expertId} revision={identity.revision} />
          <DeviceSessionTitle title={s.title} description={description} />
          {mark ? <SidebarReminder status={mark} /> : archivedTime && (
            <time className="dw-archive-time" dateTime={s.archivedAt}>{archivedTime}</time>
          )}
        </button>
        <DropdownMenu open={!!menu} onOpenChange={open => setSessionMenu(previous =>
          open ? { id: s.id } : previous?.id === s.id ? null : previous
        )}>
          <DropdownMenuTrigger
            aria-label={s.title + " · " + sidebarText("actions")}
            onFocus={(e) => {
              opener.current = e.currentTarget
            }}
            className="dw-item-action"
          >
            <HugeiconsIcon
              icon={MoreHorizontalIcon}
              size={16}
              aria-hidden="true"
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            fadeOnly
            className="dw-sidebar-popup"
            side={menu?.point ? "bottom" : menuSide}
            anchor={menu?.point ? { getBoundingClientRect: () => menu.point! } : undefined}
            align="start"
          >
            {note()}
            <Entry
              icon={Edit02Icon}
              label={sidebarText("rename")}
              disabled={blocked}
              onClick={() => prompt({ ...target, kind: "renameSession" })}
            />
            <Entry
              icon={FolderOpenIcon}
              label={sidebarText("revealWorkspace")}
              disabled={blocked || !canBrowseFolders || !s.cwd}
              onClick={() => prompt({ ...target, kind: "browse" })}
            />
            <DropdownMenuSeparator />
            {menu && forkMenu?.(s, blocked)}
            {!s.archivedAt && (
              <Entry
                icon={s.pinned ? PinOffIcon : PinIcon}
                label={sidebarText(s.pinned ? "unpin" : "pin")}
                disabled={blocked}
                onClick={() => void flag([s], "pinned", !s.pinned)}
              />
            )}
            <Entry
              icon={s.archivedAt ? ArchiveRestoreIcon : Archive02Icon}
              label={sidebarText(s.archivedAt ? "unarchive" : "archive")}
              disabled={blocked}
              onClick={() => void flag([s], "archived", !s.archivedAt)}
            />
            <Entry
              icon={CheckmarkSquare02Icon}
              label={sidebarText(picked.has(s.id) ? "deselect" : "selectMore")}
              disabled={busy || menuBusy || running}
              onClick={() => pick(s)}
            />
            <DropdownMenuSeparator />
            <Entry
              icon={Delete02Icon}
              label={sidebarText("delete")}
              danger
              disabled={blocked || !deleteReady || running}
              onClick={() => confirmDelete([s])}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    )
  }
  function sessionList(items: Session[]) {
    return <ScheduleSidebarList sessions={items} current={session} menu={sessionMenu?.id} row={row} />
  }
  function folder(p: Project, items: Session[], archive = false) {
    const target = { id: p.id, name: p.name, cwd: p.cwd }
    const key = (archive ? "a:" : "p:") + p.id
    const expanded = folderOpen(p.id, archive)
    const missing = !archive && p.missing
    const mark = expanded ? undefined : groupMark(items)
    const folderHint = p.missing ? "项目目录不可用：" + p.cwd : p.cwd
    return (
      <div key={key} className="dw-sidebar-folder">
        <div className="dw-project-row">
          <button
            type="button"
            className="dw-row"
            aria-expanded={expanded}
            aria-label={mark ? p.name + " · " + mark.summary : p.name}
            title={mark ? folderHint + " · " + mark.summary : folderHint}
            onContextMenu={archive ? undefined : (event) => {
              event.preventDefault()
              opener.current = event.currentTarget
              setProjectMenu({ id: p.id, point: new DOMRect(event.clientX, event.clientY, 0, 0) })
            }}
            onClick={() => toggle(key, expanded)}
          >
            <HugeiconsIcon
              icon={
                missing ? Alert02Icon : expanded ? Folder02Icon : Folder01Icon
              }
              size={15}
              strokeWidth={1.5}
              aria-hidden="true"
              className={missing ? "dw-missing-folder" : undefined}
            />
            <span>{p.name}</span>
            {mark && <SidebarReminder status={mark.status} count={mark.count} />}
          </button>
          {!archive && (
            <DropdownMenu
              open={projectMenu?.id === p.id}
              onOpenChange={(open) => setProjectMenu((previous) =>
                open ? { id: p.id } : previous?.id === p.id ? null : previous
              )}
            >
              <DropdownMenuTrigger
                aria-label={p.name + "的项目操作"}
                onFocus={(e) => {
                  opener.current = e.currentTarget
                }}
                className="dw-item-action"
              >
                <HugeiconsIcon
                  icon={MoreHorizontalIcon}
                  size={16}
                  aria-hidden="true"
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                fadeOnly
                className="dw-sidebar-popup"
                side="right"
                align="start"
                anchor={projectMenu?.id === p.id && projectMenu.point
                  ? { getBoundingClientRect: () => projectMenu.point! }
                  : undefined}
              >
                {note()}
                <Entry
                  icon={NoteEditIcon}
                  label="新建任务"
                  disabled={busy}
                  onClick={() => select("", p.id)}
                />
                <Entry
                  icon={FolderOpenIcon}
                  label="打开工作区目录"
                  disabled={blocked || !canBrowseFolders || p.missing}
                  onClick={() => prompt({ ...target, kind: "browse" })}
                />
                <DropdownMenuSeparator />
                <Entry
                  icon={Edit02Icon}
                  label="重命名"
                  disabled={blocked}
                  onClick={() => prompt({ ...target, kind: "renameProject" })}
                />
                <Entry
                  icon={Folder01Icon}
                  label="重新指定文件夹…"
                  disabled={blocked}
                  onClick={() => prompt({ ...target, kind: "relocate" })}
                />
                <Entry
                  icon={Delete02Icon}
                  label="移除项目"
                  danger
                  disabled={blocked}
                  onClick={() => prompt({ ...target, kind: "removeProject" })}
                />
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {expanded && items.length > 0 && (
          <div className="dw-project-children">{archive ? sessionList(items) : items.map(row)}</div>
        )}
      </div>
    )
  }
  const search = <SidebarSearch shortcut={!drawer} scope={searchScope} projects={projects} sessions={sorted} busy={busy || menuBusy}
    onSelect={(id, p) => id ? onSelect(id) : onNewSession(p)} />
  return (
    <nav
      aria-label={scheduleText("projectsAndChats")}
      className="dw-navigation"
      data-compact={compact || undefined}
      onKeyDown={(e) => {
        // 抽屉本身就是弹层。仅处理自身按键，不吞掉菜单、搜索或审批的 Escape。
        if (!drawer || !selected.length || dialog || e.key !== "Escape" || e.defaultPrevented || e.repeat ||
            e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || !e.currentTarget.contains(e.target as Node) ||
            (e.target as HTMLElement).closest('[role="menu"]')) return
        e.preventDefault()
        e.stopPropagation()
        clearSelection()
      }}
    >
      <header className="dw-nav-header">
        {drawer && <>{logo}{brand}{search}</>}
        {foldButton}
      </header>
      <div className="dw-nav-actions">
        {!drawer && search}
        <button
          type="button"
          className="dw-shortcut"
          aria-label={sidebarText("newSession")}
          title={sidebarText("newSession")}
          aria-current={compact && !session && !schedulesOpen ? "page" : undefined}
          disabled={busy}
          onClick={() => onNewSession(scheduleChat ? undefined : context?.id)}
        >
          <HugeiconsIcon
            icon={MessageAdd02Icon}
            size={16}
            strokeWidth={1.6}
            aria-hidden="true"
          />
          {!compact && <span className="truncate">{sidebarText("newSession")}</span>}
        </button>
        {remoteConnection}
        {onSchedules && (
          <button
            type="button"
            className="dw-shortcut w-full"
            aria-label={scheduleText("title")}
            title={scheduleText("title")}
            aria-current={schedulesOpen ? "page" : undefined}
            disabled={busy}
            onClick={onSchedules}
          >
            <HugeiconsIcon icon={AlarmClockIcon} size={compact ? 17 : 16} strokeWidth={1.6} aria-hidden="true" />
            {!compact && <span className="truncate">{scheduleText("title")}</span>}
          </button>
        )}
      </div>
      <div ref={scroll} className="dw-nav-scroll dw-sidebar-list"
        onPointerDownCapture={() => { touchMenu.current = false }}
        onKeyDownCapture={() => { touchMenu.current = false }}
        onClickCapture={event => {
          // 长按菜单后浏览器可能补发一次点击，不能顺势打开会话或执行菜单项。
          if (!touchMenu.current) return
          touchMenu.current = false
          event.preventDefault()
          event.stopPropagation()
        }}>
        {error && (
          <p role="alert" className="dw-nav-error">
            {error}
            <Button size="icon-sm" variant="ghost" aria-label="刷新项目和会话" disabled={!connected} onClick={onRefresh}>
              <RefreshCw />
            </Button>
          </p>
        )}
        {!error && notice && (
          <p role="status" className="dw-empty">
            {notice}
          </p>
        )}
        {!loaded && !error && (
          <p className="dw-empty">
            {connected ? "正在读取项目和会话…" : "连接后显示项目和会话"}
          </p>
        )}
        {loaded && (
          <>
            {!!pinned.length && (
              <section>
                <h3>{sidebarText("pinned")}</h3>
                {pinned.map(row)}
              </section>
            )}
            {hasScheduleHistory && (
              <section aria-label={scheduleText("title")}>
                <h3>{scheduleText("title")}</h3>
                {scheduled.length ? sessionList(scheduled) : (
                  <p className="px-2 py-1 text-xs text-muted-foreground">{scheduleText("noChatsYet")}</p>
                )}
              </section>
            )}
            <section aria-label={sidebarText("projects")}>
              <h3 className="relative">{sidebarText("projects")}
                <DropdownMenu>
                  <DropdownMenuTrigger className="dw-item-action" aria-label="项目选项" title="项目选项">
                    <HugeiconsIcon icon={MoreHorizontalIcon} size={16} aria-hidden="true" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent className="dw-sidebar-popup" side="right" align="start">
                    <Entry icon={FolderAddIcon} label="创建项目" disabled={blocked} onClick={onCreateProject} />
                  </DropdownMenuContent>
                </DropdownMenu>
              </h3>
              {projects.map((p) => folder(p, groups.folders.get(p.id)!))}
              {!projects.length && <button type="button" className="dw-row" disabled={blocked} onClick={onCreateProject}>创建第一个项目</button>}
            </section>
            {Array.from(groups.time, ([group, rows]) => (
              <section key={group}>
                <h3>{sidebarText(group)}</h3>
                {rows.map(row)}
              </section>
            ))}
            {!!archived.length && (
              <section>
                <button
                  type="button"
                  className="dw-row dw-archive-toggle"
                  aria-expanded={archiveOpen}
                  aria-label={archiveMark ? sidebarText("archived") + " · " + archiveMark.summary : undefined}
                  title={archiveMark?.summary}
                  onClick={() => toggle("archive", archiveOpen)}
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect
                      className="dw-archive-lid"
                      x="3"
                      y="3"
                      width="18"
                      height="5"
                      rx="1.5"
                    />
                    <path d="M4.5 8L5.7 18.8C5.84 20.05 6.89 21 8.15 21H15.85C17.11 21 18.16 20.05 18.3 18.8L19.5 8M10 12h4" />
                  </svg>
                  <span>{sidebarText("archived")}</span>
                  {archiveMark && <SidebarReminder status={archiveMark.status} count={archiveMark.count} />}
                </button>
                {archiveOpen && (
                  <>
                    {Array.from(groups.archiveFolders.values(), ({ project, items }) => folder(project, items, true))}
                    {!!groups.archiveLoose.length && sessionList(groups.archiveLoose)}
                  </>
                )}
              </section>
            )}
            {!sessions.length && !hasScheduleHistory && <p className="dw-empty">暂无会话</p>}
          </>
        )}
      </div>
      {!!selected.length && (
        <div
          role="toolbar"
          aria-label={sidebarText("selection")}
          className="dw-selection-tools"
        >
          <span ref={selectionCount} tabIndex={-1} aria-live="polite">{sidebarText("selectedCount", { count: selected.length })}</span>
          {(
            [
              [
                sidebarText(selected.length === selectable.length ? "selectNone" : "selectAll"),
                CheckmarkSquare02Icon,
                () => {
                  if (selected.length === selectable.length) clearSelection()
                  else setPicked(new Set(selectable.map(s => s.id)))
                },
                menuBusy,
              ],
              [
                selected.every((s) => s.pinned && !s.archivedAt)
                  ? sidebarText("unpin")
                  : sidebarText("pin"),
                selected.every((s) => s.pinned && !s.archivedAt)
                  ? PinOffIcon
                  : PinIcon,
                () =>
                  void flag(
                    selected,
                    "pinned",
                    !selected.every((s) => s.pinned && !s.archivedAt),
                    true
                  ),
                blocked,
              ],
              [
                sidebarText(selected.every((s) => s.archivedAt) ? "unarchive" : "archive"),
                selected.every((s) => s.archivedAt)
                  ? ArchiveRestoreIcon
                  : Archive02Icon,
                () =>
                  void flag(
                    selected,
                    "archived",
                    !selected.every((s) => s.archivedAt),
                    true
                  ),
                blocked,
              ],
              [sidebarText("delete"), Delete02Icon, () => confirmDelete(selected), blocked || !deleteReady || overDeleteLimit],
              [scheduleText("cancel"), Cancel01Icon, clearSelection, menuBusy],
            ] as const
          ).map(([label, icon, run, disabled]) => (
            <Button
              key={label}
              size="icon-xs"
              variant="ghost"
              type="button"
              aria-label={label}
              title={label}
              disabled={disabled}
              onClick={(e) => {
                opener.current = e.currentTarget
                run()
              }}
            >
              <HugeiconsIcon icon={icon} size={15} />
            </Button>
          ))}
          {overDeleteLimit && <Button type="button" variant="outline" size="xs" disabled={blocked || !deleteReady}
            className="mt-1 h-auto min-h-8 w-full whitespace-normal py-1 [overflow-wrap:anywhere]"
            onClick={() => {
              lastPick.current = ""
              setPicked(new Set(selected.slice(0, sidebarDeleteLimit).map(s => s.id)))
              selectionCount.current?.focus({ preventScroll: true })
            }}>{sidebarText("selectFirst", { limit: sidebarDeleteLimit.toLocaleString(i18n.language) })}</Button>}
        </div>
      )}
      {dialog && writable && !staleDelete && (
        <SidebarDialog
          target={dialog.target}
          deleteIssue={deleteIssue && scheduleText(deleteIssue)}
          returnTo={dialog.returnTo}
          read={onReadFolder}
          canBrowseFolders={canBrowseFolders}
          act={onAction}
          close={() => setDialog(null)}
        />
      )}
      <div className="dw-nav-footer">
        <WorkspaceIdentity sidebar />
        <WorkspaceSettings iconOnly />
      </div>
    </nav>
  )
}
