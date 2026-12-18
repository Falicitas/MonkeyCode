import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react"
import { useTranslation } from "react-i18next"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  AiBeautifyIcon,
  Alert02Icon,
  BubbleChatIcon,
  Cancel01Icon,
  FolderOpenIcon,
  Search01Icon,
} from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import type { Project, Session } from "@/lib/device-workspace"

import { sidebarShortcutBlocked } from "./device-sidebar-groups"
import { searchCursor, searchRange, sidebarSearch, type SearchItem } from "./device-sidebar-search-model"
import "./device-sidebar-search.css"

function Highlight({ text, query }: { text: string; query: string }) {
  const range = searchRange(text, query)
  if (!range) return text
  const [start, end] = range
  return (
    <>
      {text.slice(0, start)}
      <mark>{text.slice(start, end)}</mark>
      {text.slice(end)}
    </>
  )
}

export type SearchScope = { current: (kind: SearchItem["kind"], id: string) => boolean }

export function SidebarSearch({
  shortcut,
  scope,
  projects,
  sessions,
  busy,
  onSelect,
}: {
  shortcut: boolean
  scope?: SearchScope
  projects: Project[]
  sessions: Session[]
  busy: boolean
  onSelect: (id: string, project?: string) => void
}) {
  const { t } = useTranslation("schedule", { keyPrefix: "sidebar.search" })
  const [opened, setOpened] = useState<SearchScope>()
  const open = !!opened && opened === scope
  const searchable = !!scope && !!(sessions.length || projects.length)
  const input = useRef<HTMLInputElement>(null)
  const afterClose = useRef<{ scope: SearchScope; item: SearchItem } | null>(null)
  function toggle(next: boolean) {
    if (next) afterClose.current = null
    setOpened(next ? scope : undefined)
  }
  useEffect(() => {
    if (opened && opened !== scope) setOpened(undefined)
    if (afterClose.current?.scope !== scope) afterClose.current = null
  }, [scope, opened])
  useEffect(() => {
    if (!searchable) return
    function key(e: KeyboardEvent) {
      if (open || e.altKey || e.shiftKey || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k" ||
          sidebarShortcutBlocked(e)) return
      e.preventDefault()
      toggle(true)
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [searchable, scope, open])
  function choose(item: SearchItem) {
    if (!open || !scope || busy || afterClose.current) return
    // 窄屏选中结果会关闭整个侧栏抽屉，等搜索弹窗淡出后再导航。
    afterClose.current = { scope, item }
    toggle(false)
  }
  // 清空最后一项后保留入口和空态，只让出全局快捷键。
  if (!scope) return null
  const title = t("title")
  const mac = /Mac|iPhone|iPad/.test(navigator.platform)
  return (
    <Dialog
      open={open}
      onOpenChange={toggle}
      onOpenChangeComplete={(next) => {
        if (!next) {
          const pending = afterClose.current
          afterClose.current = null
          if (!pending || pending.scope !== scope || busy) return
          const { kind, id } = pending.item
          if (!scope.current(kind, id)) return
          if (kind === "project") onSelect("", id)
          else onSelect(id)
        }
      }}
    >
      <DialogTrigger
        render={shortcut ? <button type="button" className="dw-shortcut" /> : <Button variant="ghost" size="icon-sm" />}
        aria-label={title}
        aria-keyshortcuts={mac ? "Meta+k" : "Control+k"}
        title={title + (mac ? " · ⌘K" : " · Ctrl+K")}
      >
        <HugeiconsIcon
          icon={Search01Icon}
          size={16}
          strokeWidth={1.65}
          aria-hidden="true"
        />
        {shortcut && <span className="truncate">{title}</span>}
      </DialogTrigger>
      <DialogContent
        initialFocus={input}
        showCloseButton={false}
        className="dw-search-panel"
        overlayClassName="bg-black/20"
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <SearchPanel input={input} sessions={sessions} projects={projects} busy={busy} choose={choose} />
      </DialogContent>
    </Dialog>
  )
}

// 弹窗卸载时一并丢弃关键词和选择；关闭时不随每次会话活动重算结果。
function SearchPanel({ input, sessions, projects, busy, choose }: {
  input: RefObject<HTMLInputElement | null>
  sessions: Session[]
  projects: Project[]
  busy: boolean
  choose: (item: SearchItem) => void
}) {
  const { t } = useTranslation("schedule", { keyPrefix: "sidebar" })
  const [query, setQuery] = useState("")
  const [key, setKey] = useState<string>()
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const optionId = (item: SearchItem) => id + "-" + encodeURIComponent(item.key)
  const { q, sections, selectable, more } = useMemo(
    () => sidebarSearch(sessions, projects, query), [sessions, projects, query]
  )
  const active = searchCursor(selectable, key)
  const position = active && selectable.indexOf(active)
  useEffect(() => {
    if (key && key !== active?.key) setKey(undefined)
  }, [key, active?.key])
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" })
  }, [position, active?.key, q])
  return (
    <>
      <div className="dw-search-field">
        <HugeiconsIcon icon={Search01Icon} size={17} aria-hidden="true" />
        <input
          ref={input}
          dir="auto"
          role="combobox"
          aria-autocomplete="list"
          aria-label={t("search.title")}
          aria-controls={id}
          aria-expanded
          aria-activedescendant={active && optionId(active)}
          placeholder={t("search.title")}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setKey(undefined)
          }}
          onKeyDown={(e) => {
            if (e.defaultPrevented || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)
              return
            if (e.key === "Enter" && active) {
              e.preventDefault()
              choose(active)
            } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault()
              setKey(searchCursor(selectable, key, e.key === "ArrowDown" ? 1 : -1)?.key)
            }
          }}
        />
        <DialogClose render={<Button variant="ghost" size="icon-sm" />} aria-label={t("search.close")}>
          <HugeiconsIcon icon={Cancel01Icon} size={16} aria-hidden="true" />
        </DialogClose>
      </div>
      <div className="dw-search-results" onMouseDown={(e) => e.preventDefault()}>
        <div ref={list} role="listbox" id={id} aria-label={t("search.title")}>
          {Array.from(sections, ([group, items]) => (
            <div key={group} role="group" aria-label={t(group)}>
              <p className="dw-search-heading" aria-hidden="true">{t(group)}</p>
              {items.map(o => (
                <button
                  key={o.key}
                  type="button"
                  role="option"
                  id={optionId(o)}
                  aria-selected={o === active}
                  disabled={busy}
                  tabIndex={-1}
                  title={o.path || o.title}
                  data-archived={o.archived || undefined}
                  className="dw-search-option"
                  onMouseMove={() => setKey(o.key)}
                  onClick={() => choose(o)}
                >
                  <HugeiconsIcon
                    icon={o.kind === "project" ? o.missing ? Alert02Icon : FolderOpenIcon : o.design ? AiBeautifyIcon : BubbleChatIcon}
                    size={15}
                    strokeWidth={1.6}
                    aria-hidden="true"
                  />
                  {o.missing && <span className="sr-only">{t("folderPicker.unavailable", { keyPrefix: "" })}</span>}
                  <span className="dw-search-title" dir="auto">
                    <Highlight text={o.title} query={q} />
                  </span>
                  {o.detail && (
                    <small dir={o.kind === "project" ? "ltr" : "auto"}>
                      <Highlight text={o.detail} query={q} />
                    </small>
                  )}
                  {o.archived && <span className="dw-search-tag">{t("archived")}</span>}
                </button>
              ))}
            </div>
          ))}
        </div>
        {!sections.size && (
          <p className="dw-search-empty" role="status">
            {t(q ? "search.noMatch" : "search.noRecent")}
          </p>
        )}
        {more > 0 && (
          <p className="dw-search-more" role="status">{t("search.more", { count: more })}</p>
        )}
      </div>
      <div className="dw-search-footer" aria-hidden="true">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd>{t("search.move")}
        </span>
        <span>
          <kbd>↵</kbd>{t("search.open")}
        </span>
        <span>
          <kbd>esc</kbd>{t("search.close")}
        </span>
      </div>
    </>
  )
}
