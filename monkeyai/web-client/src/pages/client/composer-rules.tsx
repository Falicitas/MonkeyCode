import { useEffect, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { RefreshIcon, Settings02Icon } from "@hugeicons/core-free-icons"
import { DropdownMenuCheckboxItem, DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import type { deviceSkillLibrary } from "@/lib/device-skill-library"
import { orderRules, type ComposerRule } from "@/lib/device-rules"
import { maskName, useIdentityPreference } from "./identity-preference"

type View = ReturnType<ReturnType<typeof deviceSkillLibrary>["rules"]>
export function ComposerRules({
  view,
  library,
  session,
  hint,
  onManage,
  onRefresh,
  onAuthorize,
  onChange,
  onClear,
}: {
  view?: View
  library?: ReturnType<typeof deviceSkillLibrary>
  session: string
  hint?: string
  onManage: () => void
  onRefresh: () => void
  onAuthorize: () => void
  onChange: (id: string, enabled: boolean) => void
  onClear?: () => void
}) {
  const [query, setQuery] = useState("")
  useEffect(() => library?.openRules(session), [library, session])
  const [hidden] = useIdentityPreference()
  const list = useRef<HTMLDivElement>(null)
  const footer = useRef<HTMLDivElement>(null)
  // 面板打开时固定排序，不冻结开关。异步到达的目录也只记录一次初始位置。
  const items = view?.items ?? []
  const [initial, remember] = useState(() => new Map(items.map((item) => [item.id, item.selected])))
  const added = items.filter((item) => !initial.has(item.id))
  if (added.length) remember(new Map([...initial, ...added.map((item) => [item.id, item.selected] as const)]))
  const rows = orderRules(items, query, initial)
  const blocked = !!hint || !!view?.error || !!view?.loading || !!view?.writing
  function content(item: ComposerRule) {
    return (
      <>
        <span className="dc-expert-icon bg-muted text-xs text-muted-foreground" aria-hidden="true">
          {view?.writing === item.id ? <Spinner /> : Array.from(item.name)[0]?.toLocaleUpperCase()}
        </span>
        <span className="dc-expert-copy">
          <span>{item.name}</span>
          <small>{item.content}</small>
          {!item.required && (item.local || item.owner) && (
            <small>{item.local ? "设备本地" : "来自 " + (hidden ? maskName(item.owner) : item.owner)}</small>
          )}
          {item.issue && <small>{item.issue}</small>}
        </span>
      </>
    )
  }
  return (
    <>
      <Input
        type="search"
        className="dc-expert-search"
        placeholder="搜索规则名称或内容"
        aria-label="搜索规则名称或内容"
        value={query}
        onChange={(e) => {
          setQuery(e.currentTarget.value)
          if (list.current) list.current.scrollTop = 0
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) {
            e.stopPropagation()
            return
          }
          if (e.key === "ArrowDown") {
            e.preventDefault()
            ;(
              list.current?.querySelector<HTMLElement>('[role="menuitemcheckbox"]:not([aria-disabled="true"])') ??
              footer.current?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')
            )?.focus()
          }
          if (e.key !== "Escape" && e.key !== "Tab") e.stopPropagation()
        }}
      />
      <div className="dc-expert-list" ref={list}>
        {view?.error ? (
          <p className="dc-expert-label" role="alert">
            {view.error}
          </p>
        ) : view?.loading ? (
          <p className="dc-expert-label" role="status">
            正在读取规则…
          </p>
        ) : (
          hint && (
            <p className="dc-expert-label" role="status">
              {hint}
            </p>
          )
        )}
        {rows.map((item) =>
          item.required ? (
            <div key={item.id} className="flex items-start gap-2 px-2 py-2 text-sm" title={item.content}>
              {content(item)}
              <span className="shrink-0 text-xs text-muted-foreground">必选</span>
            </div>
          ) : (
            <DropdownMenuCheckboxItem
              key={item.id}
              className="cursor-pointer items-start py-2"
              label={item.name}
              title={item.content}
              checked={item.selected}
              disabled={blocked}
              aria-busy={view?.writing === item.id}
              closeOnClick={false}
              onCheckedChange={(enabled) => {
                if (!blocked) onChange(item.id, enabled)
              }}
            >
              {content(item)}
            </DropdownMenuCheckboxItem>
          )
        )}
        {view && !view.loading && !view.error && !rows.length && (
          <p role="status" className="dc-expert-empty">
            {query ? "没有匹配的规则" : "暂无规则，可前往规则库添加。"}
          </p>
        )}
      </div>
      <div className="dc-expert-footer" ref={footer}>
        {!view && <DropdownMenuItem onClick={onAuthorize}>授权读取设备资源</DropdownMenuItem>}
        {onClear && (
          <DropdownMenuItem disabled={!!hint} closeOnClick={false} onClick={onClear}>
            清除草稿规则选择
          </DropdownMenuItem>
        )}
        <div className="flex items-center gap-1">
          <DropdownMenuItem className="flex-1" onClick={onManage}>
            <HugeiconsIcon icon={Settings02Icon} size={15} />
            管理规则
          </DropdownMenuItem>
          {view && (
            <DropdownMenuItem
              title="刷新规则"
              aria-label="刷新规则"
              closeOnClick={false}
              disabled={view.loading || !!view.writing}
              onClick={onRefresh}
            >
              <HugeiconsIcon icon={RefreshIcon} size={15} />
              {view.error && "重试"}
            </DropdownMenuItem>
          )}
        </div>
      </div>
    </>
  )
}
