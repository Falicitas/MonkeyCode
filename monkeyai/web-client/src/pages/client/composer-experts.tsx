import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { useAuth } from "@/hooks/use-auth"
import { restoreDeviceGrant } from "@/lib/workspace-oauth"
import type { deviceSkillLibrary } from "@/lib/device-skill-library"
import { HugeiconsIcon } from "@hugeicons/react"
import { GraduationCapIcon, RefreshIcon, Settings02Icon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import assistant from "@/assets/composer-assistant.png"
import design from "@/assets/sidebar-design-expert.png"
import { designId, orderedExperts, expertView, type ExpertView } from "@/lib/device-experts"
import { expertAvatarColors } from "@/lib/device-expert-color"
import { ExpertAvatar } from "./expert-preview"
import { expertClient, type ExpertClient } from "@/lib/workspace-experts"

type Library = ReturnType<typeof deviceSkillLibrary>
export function useComposerExperts(
  library: Library | undefined,
  session: string,
  id: string,
  revision?: number,
  connectors?: ReturnType<Library["connectors"]>
) {
  const { user } = useAuth()
  const account = user?.id
  const client = useMemo(
    () => (account ? expertClient(() => restoreDeviceGrant(account)?.token, account) : undefined),
    [account]
  )
  const view = library?.experts(session, id, revision) ?? { ...expertView(undefined, id), loading: false }
  const role = view.listed
  const [attempt, retry] = useState(0)
  const [sync, setSync] = useState<{ library: Library; busy: boolean; error?: string }>()
  const [check, setCheck] = useState<{ key: string; error?: string; repair?: boolean; missing?: string[] }>()
  const key = JSON.stringify([account, id, role?.version, attempt])
  const inspect = !session && !!client && role?.inspect && !role.issue
  useEffect(() => {
    setCheck(undefined)
    if (!inspect || !client) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      controller.abort()
      setCheck({ key, error: "专家资源核对超时" })
    }, 20000)
    void client
      .manifest(id, controller.signal)
      .then(
        (data) => {
          if (controller.signal.aborted) return
          if (role?.version && role.version !== data.version) setCheck({ key, error: "专家已更新，请刷新设备目录" })
          else {
            const missing =
              data.blockers.length &&
              data.blockers.every((i) => i.code === "credential_selection_required" && i.connectorId)
                ? data.blockers.map((i) => i.connectorId)
                : undefined
            if ((!data.blocked || missing) && role?.version)
              library?.previewExpert(id, role.version, data.skills, data.rules, data.connectors, data.kb)
            setCheck({
              key,
              missing,
              error: data.blocked ? data.issues.join("，") || "专家关联资源不可用" : undefined,
              repair: data.repair,
            })
          }
        },
        () => {
          if (!controller.signal.aborted) setCheck({ key, error: "未能核对专家资源" })
        }
      )
      .finally(() => window.clearTimeout(timer))
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [key, inspect, client, id, role?.version, library])
  const current = sync?.library === library ? sync : undefined
  async function refresh() {
    if (!library || current?.busy) return
    setSync({ library, busy: true })
    try {
      await library.refreshExperts()
      setSync({ library, busy: false })
      retry((n) => n + 1)
    } catch {
      setSync({ library, busy: false, error: "设备专家目录刷新失败" })
    }
  }
  const loading = view.loading || !!current?.busy
  const error = current?.error || view.error
  const pending = inspect && check?.key !== key
  const problem = view.deleted
    ? "当前选择的专家已被删除"
    : !session && id
      ? role?.issue ||
        error ||
        (!role && !loading ? "当前设备无法使用这位专家" : undefined) ||
        (inspect &&
        check?.key === key &&
        !(
          check.missing &&
          !connectors?.error &&
          check.missing.every((id) =>
            connectors?.connections.some(
              (c) => c.server === id && c.required && c.selected && !!c.bound && c.account?.id === c.bound
            )
          )
        )
          ? check.error
          : undefined)
      : undefined
  return {
    client,
    view: { ...view, error },
    refresh,
    loading,
    problem,
    checking: !!pending,
    repair: role?.repair || (inspect && check?.key === key && check?.repair),
    blocked: !session && !!id && (!!problem || !role || pending || !!current?.busy),
  }
}

export type PickerProps = {
  id?: string
  view: ExpertView
  client?: ExpertClient
  loading: boolean
  disabled: boolean
  onRefresh?: () => void
  onManage: () => void
  onSelect: (id: string) => void
  onAuthorize?: () => void
}
function Face({ id, image, client }: { id: string; image?: string; client?: ExpertClient }) {
  if (!id || id === designId)
    return <img src={id ? design : assistant} alt="" draggable={false} width={20} height={20} />
  if (image && client)
    return <ExpertAvatar className="size-full rounded-[4px]" id={id} path={image} client={client} />
  return (
    <span
      aria-hidden="true"
      style={expertAvatarColors(id) as CSSProperties}
      className="grid size-full place-items-center text-[var(--dw-avatar-light)] dark:text-[var(--dw-avatar-dark)]"
    >
      <HugeiconsIcon icon={GraduationCapIcon} size={17} strokeWidth={1.6} />
    </span>
  )
}
export function ComposerExpertPanel({
  view,
  id,
  disabled,
  loading,
  onSelect,
  onManage,
  onAuthorize,
  onRefresh,
  client,
  close,
}: PickerProps & { close: () => void }) {
  const [query, set] = useState(""),
    [height, freeze] = useState<number>()
  const list = useRef<HTMLDivElement>(null)
  const { items, label } = orderedExperts(view.roles, id ?? "", query)
  const failure = view.error
  return (
    <>
      <Input
        type="search"
        className="dc-expert-search"
        aria-label="搜索专家名称或擅长领域"
        placeholder="搜索专家名称或擅长领域"
        value={query}
        onChange={(e) => {
          if (!query) freeze(list.current?.scrollHeight)
          set(e.target.value)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) {
            e.stopPropagation()
            return
          }
          if (e.key === "ArrowDown") {
            e.preventDefault()
            list.current?.querySelector<HTMLElement>('[role="menuitemradio"]:not([aria-disabled="true"])')?.focus()
          }
          if (e.key !== "Escape" && e.key !== "Tab") e.stopPropagation()
        }}
      />
      <div className="dc-expert-list" ref={list} style={{ height: query ? height : undefined }}>
        {label && <p className="dc-expert-label">置顶</p>}
        <DropdownMenuRadioGroup
          value={id}
          aria-label="专家"
          onValueChange={(next) => {
            if (disabled || !items.some((r) => r.id === next && !r.issue)) return
            close()
            if (next !== id) onSelect(next)
          }}
        >
          {items.map((role) => (
            <DropdownMenuRadioItem
              key={role.id || "general"}
              label={role.name}
              value={role.id}
              closeOnClick={false}
              disabled={disabled || !!role.issue}
              title={role.issue || role.description}
            >
              <span className="dc-expert-icon">
                <Face client={client} image={role.image} id={role.id} />
              </span>
              <span className="dc-expert-copy">
                <span>{role.name}</span>
                {role.missingKnowledge && <small>部分知识库无访问权限</small>}
                <small>{role.issue || role.description}</small>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {loading ? (
          <p className="dc-expert-label" role="status">
            正在加载专家…
          </p>
        ) : failure ? (
          <p role="alert" className="dc-expert-label">
            {failure}
          </p>
        ) : (
          !items.length && (
            <p role="status" className="dc-expert-empty">
              没有匹配的专家
            </p>
          )
        )}
      </div>
      <div className="dc-expert-footer">
        {onAuthorize && (
          <DropdownMenuItem
            onClick={() => {
              close()
              onAuthorize()
            }}
          >
            授权读取设备资源
          </DropdownMenuItem>
        )}
        <div className="flex items-center gap-1">
          <DropdownMenuItem
            className="flex-1"
            onClick={() => {
              close()
              onManage()
            }}
          >
            <HugeiconsIcon icon={Settings02Icon} size={15} />
            管理专家
          </DropdownMenuItem>
          {onRefresh && (
            <DropdownMenuItem
              className="shrink-0"
              title="刷新专家"
              aria-label="刷新专家"
              closeOnClick={false}
              disabled={loading}
              onClick={onRefresh}
            >
              <HugeiconsIcon icon={RefreshIcon} size={15} />
              {failure && "重试"}
            </DropdownMenuItem>
          )}
        </div>
      </div>
    </>
  )
}
export function ExpertChip(props: PickerProps) {
  const { id, view, disabled, client } = props
  const [open, set] = useState(false)
  const label =
    "当前角色：" +
    (id === undefined ? "角色未确认" : view.name) +
    (view.missingKnowledge ? " · 部分知识库无访问权限" : "")
  const handoff = useRef(false)
  useEffect(() => {
    if (disabled) set(false)
  }, [disabled])
  return (
    <DropdownMenu
      modal={false}
      open={open}
      onOpenChange={(v) => {
        if (v) handoff.current = false
        set(v)
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              aria-label={label}
              disabled={disabled}
              render={<Button type="button" size="xs" variant="ghost" className="dc-chip dc-role" />}
            />
          }
        >
          <span className="dc-avatar">
            <Face id={id ?? ""} image={view.image} client={client} />
          </span>
          <span className="dc-role-name">
            {id === undefined ? "角色未确认" : view.name}
            {view.missingKnowledge ? " · 部分知识库无访问权限" : ""}
          </span>
        </TooltipTrigger>
        <TooltipContent align="start" side="top" sideOffset={8} className="max-w-72 break-words">
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        aria-label="切换专家"
        align="start"
        side="top"
        sideOffset={8}
        finalFocus={() => !handoff.current}
        className="dc-menu dc-expert-menu"
      >
        <ComposerExpertPanel
          {...props}
          onManage={() => {
            handoff.current = true
            props.onManage()
          }}
          close={() => set(false)}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
