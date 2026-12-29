import { useCallback, useEffect, useId, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Cancel01Icon,
  CancelCircleIcon,
  Clock01Icon,
  Copy01Icon,
  InformationCircleIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons"
import { useAppToast } from "@/components/animated-toast-provider"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { writeClipboard } from "@/lib/clipboard"
import { recipientRows, type Recipient } from "@/lib/workspace-skill-sharing"
import {
  ConnectorRefreshRequired,
  WorkspaceAuthError,
  mergeShareOutcomes,
  recipientKey,
  rootGroupId,
  shareLimit,
  unlistedShareOutcomes,
  type Connector,
  type ConnectorClient,
  type ConnectorPolicies,
  type ConnectorSharing,
  type ConnectorShare,
  type ConnectorShareOutcome,
} from "@/lib/workspace-connectors"
import { maskEmail, maskName } from "./identity-preference"

type Props = {
  service: Pick<Connector, "id" | "ownership_type" | "user">
  kind?: "connector" | "expert" | "rule"
  title: string
  user: string
  hidden: boolean
  client: Pick<ConnectorClient, "shares" | "changeShares" | "recipients">
  policy?: ConnectorPolicies["share"]
  checkingPolicy: boolean
  reloadRules: () => void
  onWorkspaceAuthError: (reason: WorkspaceAuthError) => void
  onClose: (changed: boolean) => void
}

type Search = { key: string; rows?: Recipient[]; error?: string }
const isRoot = (r: Recipient) => r.type === "group" && r.id === rootGroupId
const statusText = {
  effective: "已共享",
  pending: "已提交审核",
  waiting_for_content: "等待资源首次发布",
  denied: "已禁止",
  unconfirmed: "尚未确认生效",
}

export function ReviewTicket({ id }: { id: string }) {
  const [feedback, setFeedback] = useState("")
  useEffect(() => {
    if (!feedback) return
    const timer = window.setTimeout(() => setFeedback(""), 2000)
    return () => window.clearTimeout(timer)
  }, [feedback])
  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-[7px] gap-y-1 text-[11px] leading-4 text-muted-foreground">
      审核单号
      <span className="inline-flex min-w-0 max-w-full items-center gap-1">
        <bdi dir="ltr" className="min-w-0 select-all font-mono [overflow-wrap:anywhere]">
          {id}
        </bdi>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="size-[26px] p-1 [@media(pointer:coarse)]:size-11"
          title={feedback || "复制审核单号"}
          aria-label={feedback || "复制审核单号"}
          onClick={async () => {
            try {
              await writeClipboard(id)
              setFeedback("已复制")
            } catch {
              setFeedback("复制失败")
            }
          }}
        >
          <HugeiconsIcon
            icon={feedback === "已复制" ? Tick02Icon : Copy01Icon}
            className="size-3"
            aria-hidden="true"
          />
          <span role="status" className="sr-only">
            {feedback}
          </span>
        </Button>
      </span>
    </div>
  )
}

export function ConnectorSharingDialog({
  service,
  kind = "connector",
  title,
  user,
  hidden,
  client,
  policy,
  checkingPolicy,
  reloadRules,
  onWorkspaceAuthError,
  onClose,
}: Props) {
  const [snapshot, setSnapshot] = useState<ConnectorSharing>()
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [actionError, setActionError] = useState("")
  const { showToast } = useAppToast()
  const [outcomes, setOutcomes] = useState<ConnectorShareOutcome[]>([])
  const [mutation, setMutation] = useState("")
  const [type, setType] = useState<Recipient["type"]>("user")
  const [query, setQuery] = useState("")
  const [matches, setMatches] = useState<Search>()
  const [groups, setGroups] = useState<Recipient[]>()
  const [retry, setRetry] = useState(0)
  const [selected, setSelected] = useState<Recipient[]>([])
  const [historyOpen, setHistoryOpen] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const inputId = useId()
  const resultArea = useRef<HTMLElement>(null)
  const revealResult = useRef(false)
  const inFlight = useRef<AbortController | null>(null)
  const changed = useRef(false)
  const busy = !!mutation
  const ready = !!snapshot && !loading && !checkingPolicy && !error && !busy
  const canExpand = policy === "allow" || policy === "approval"
  const shares = snapshot?.shares ?? []
  const byKey = new Map(shares.map((item) => [recipientKey(item), item]))
  const awaiting = new Map(
    outcomes.filter((item) => item.state !== "denied").map((item) => [recipientKey(item), item])
  )
  const effective = shares.filter((item) => item.state === "effective")
  const pending = shares.filter((item) => item.state !== "effective")
  const q = query.trim()
  const listing = type === "group" && !q
  const key = type + "/" + q
  const tooLong = new TextEncoder().encode(q).length > 200
  const searching = canExpand && (listing || !!q) && !tooLong
  const results = listing && groups ? groups : matches?.key === key ? matches.rows : undefined
  const searchError = matches?.key === key ? matches.error : undefined
  const rows =
    !searching || !results
      ? []
      : listing
        ? recipientRows(results, shares)
        : results.map((recipient) => ({ recipient, depth: 0, inherited: false }))
  const reload = useCallback(() => {
    setLoading(true)
    setRevision((v) => v + 1)
  }, [])

  useEffect(() => {
    // 只在本次提交有需要核对的结果时定位，后台刷新不打断选择。
    if (busy || loading || !revealResult.current) return
    revealResult.current = false
    resultArea.current?.scrollIntoView({ block: "nearest" })
  }, [busy, loading])

  useEffect(() => {
    function focus() {
      if (inFlight.current) return
      reload()
      reloadRules()
    }
    window.addEventListener("focus", focus)
    return () => window.removeEventListener("focus", focus)
  }, [reload, reloadRules])

  // 设备刷新或策略回调变化不能取消已提交的共享操作。只在弹窗卸载时释放请求。
  useEffect(() => {
    return () => {
      inFlight.current?.abort()
      inFlight.current = null
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    const timeout = window.setTimeout(() => controller.abort(), 15000)
    setError("")
    setLoading(true)
    void client
      .shares(service, user, controller.signal)
      .then((next) => {
        if (!active) return
        controller.signal.throwIfAborted()
        setSnapshot(next)
        setOutcomes((previous) => unlistedShareOutcomes(previous, next))
        const listed = new Set(next.shares.map(recipientKey))
        setSelected((previous) => previous.filter((item) => !listed.has(recipientKey(item))))
      })
      .catch((reason) => {
        if (!active) return
        if (reason instanceof WorkspaceAuthError) return onWorkspaceAuthError(reason)
        setError(
          controller.signal.aborted
            ? "读取共享名单超时。"
            : reason instanceof Error
              ? reason.message
              : "无法加载共享状态。"
        )
      })
      .finally(() => {
        window.clearTimeout(timeout)
        if (active) setLoading(false)
      })
    return () => {
      active = false
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [service, user, client, revision, onWorkspaceAuthError])

  useEffect(() => {
    if (!searching || (listing && groups)) {
      setMatches(undefined)
      return
    }
    const controller = new AbortController()
    let active = true
    setMatches({ key })
    const delay = window.setTimeout(
      () => {
        void client
          .recipients(type, q, user, controller.signal)
          .then((items) => {
            if (!active) return
            controller.signal.throwIfAborted()
            if (listing) setGroups(items)
            else setMatches({ key, rows: items })
          })
          .catch((reason) => {
            if (!active) return
            if (reason instanceof WorkspaceAuthError) return onWorkspaceAuthError(reason)
            setMatches({
              key,
              error: controller.signal.aborted
                ? "搜索超时。"
                : reason instanceof Error
                  ? reason.message
                  : "搜索失败。",
            })
          })
          .finally(() => window.clearTimeout(timeout))
      },
      listing ? 0 : 250
    )
    const timeout = window.setTimeout(() => controller.abort(), 15000)
    return () => {
      active = false
      window.clearTimeout(delay)
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [client, user, type, q, key, searching, listing, groups, retry, onWorkspaceAuthError])

  async function change(revoke?: ConnectorShare) {
    if (!ready || !snapshot || inFlight.current || (!revoke && (!canExpand || !selected.length))) return
    const controller = new AbortController()
    inFlight.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 45000)
    setMutation(revoke ? recipientKey(revoke) : "share")
    setActionError("")
    try {
      const result = await client.changeShares(
        snapshot,
        user,
        revoke ? [revoke] : selected,
        !!revoke,
        policy,
        controller.signal
      )
      if (inFlight.current !== controller) return
      changed.current = true
      if (revoke) {
        setOutcomes((previous) => previous.filter((item) => recipientKey(item) !== recipientKey(revoke)))
        showToast({ status: "success", title: revoke.state === "effective" ? "已取消共享" : "已撤回申请" })
      } else {
        revealResult.current = result.some((item) => item.state !== "effective")
        setOutcomes((previous) => mergeShareOutcomes(previous, result))
        setSelected([])
        setQuery("")
        const count = result.filter((item) => item.state === "effective").length
        if (count) showToast({ status: "success", title: "已共享给 " + count + " 个对象" })
        if (result.some((item) => item.state === "denied")) reloadRules()
      }
      reload()
    } catch (reason) {
      if (inFlight.current !== controller) return
      if (reason instanceof WorkspaceAuthError) return onWorkspaceAuthError(reason)
      if (controller.signal.aborted || reason instanceof ConnectorRefreshRequired) {
        // 结果未知时只允许重读，绝不沿用上一次选择重发写操作。
        changed.current = true
        if (!revoke) setSelected([])
        setError(reason instanceof ConnectorRefreshRequired ? reason.message : "共享结果未确认，请刷新名单核对。")
        reloadRules()
      } else {
        revealResult.current = true
        setActionError(reason instanceof Error ? reason.message : "无法更新共享权限。")
      }
    } finally {
      window.clearTimeout(timeout)
      if (inFlight.current === controller) {
        inFlight.current = null
        setMutation("")
      }
    }
  }

  function identity(r: Recipient) {
    if (isRoot(r)) return { name: r.name === r.id ? "根分组" : r.name, detail: "全部成员" }
    const name = hidden && r.type === "user" ? maskName(r.name) : r.name
    const email = r.email && (hidden ? maskEmail(r.email) : r.email)
    const detail =
      hidden && r.type === "user"
        ? [email, r.id.slice(-6)].filter(Boolean).join(" · ")
        : email || (r.name !== r.id ? r.id : "")
    return { name, detail }
  }
  function label(r: Recipient) {
    const { name, detail } = identity(r)
    return (r.type === "group" ? "分组：" : "") + name + (detail ? "（" + detail + "）" : "")
  }
  function select(item: Recipient, checked: boolean) {
    if (!ready || !canExpand) return
    const id = recipientKey(item)
    setSelected((prev) => {
      if (!checked) return prev.filter((r) => recipientKey(r) !== id)
      if (
        byKey.has(id) ||
        awaiting.has(id) ||
        prev.length >= shareLimit ||
        prev.some((r) => recipientKey(r) === id)
      )
        return prev
      return [...prev, item]
    })
  }
  function recipientList(items: ConnectorShare[], heading: string) {
    return (
      <section className="space-y-3">
        <h3 className="text-sm font-medium">
          {heading}
          {snapshot && <span className="ms-2 text-muted-foreground">{items.length}</span>}
        </h3>
        {items.length ? (
          <ul aria-label={heading} className="max-h-52 divide-y overflow-y-auto rounded-md border">
            {items.map((item) => {
              const id = recipientKey(item)
              const { name, detail } = identity(item)
              const granted = item.state === "effective"
              return (
                <li key={id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
                  <div className="min-w-0 flex-[1_1_5rem]" title={label(item)}>
                    <span className="block truncate text-sm">{name}</span>
                    {detail && <span className="block truncate text-xs text-muted-foreground">{detail}</span>}
                  </div>
                  <Badge variant="outline">
                    {granted
                      ? item.type === "user"
                        ? "用户"
                        : isRoot(item)
                          ? "根分组"
                          : "分组"
                      : statusText[item.state]}
                  </Badge>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={!ready}
                    aria-label={
                      granted ? "取消与 " + label(item) + " 的共享" : "撤回对 " + label(item) + " 的共享申请"
                    }
                    onClick={() => void change(item)}
                  >
                    {mutation === id ? "正在取消…" : granted ? "取消共享" : "撤回"}
                  </Button>
                  {item.approvalId && (
                    <div className="w-full min-w-0">
                      <ReviewTicket key={item.approvalId} id={item.approvalId} />
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        ) : (
          snapshot && <p className="text-sm text-muted-foreground">尚未共享给用户或分组</p>
        )}
      </section>
    )
  }
  const history = snapshot?.history ?? []
  const names = new Map(
    [...(groups ?? []), ...(results ?? []), ...outcomes, ...shares].map((item) => [recipientKey(item), label(item)])
  )
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return
        if (inFlight.current) details.cancel()
        else onClose(changed.current)
      }}
    >
      <DialogContent
        data-workspace-settings=""
        initialFocus={canExpand ? input : undefined}
        showCloseButton={false}
        className="flex min-w-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-xl"
      >
        <DialogHeader className="shrink-0 px-6 pb-4 pe-12 pt-6">
          <DialogTitle className="line-clamp-2 [overflow-wrap:anywhere]" title={title}>
            共享“<bdi>{title}</bdi>”
          </DialogTitle>
          <DialogDescription>
            {kind === "rule" ? (
              <>
                接收者可以使用这条规则，不能编辑或转共享。
                <span className="mt-2 block">
                  共享不会自动启用规则。接收者可在规则设置或单个对话中启用。是否必选由管理员决定，不能在共享时设置。
                </span>
              </>
            ) : kind === "expert" ? (
              "接收者可以使用专家，不能编辑或转共享。需要认证的连接器仍须自行授权。"
            ) : (
              "接收者只能使用，不能编辑或转共享。需要认证时，接收者使用自己的凭证。"
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogClose
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              className="absolute end-4 top-4"
              disabled={busy}
              aria-label="关闭共享"
            />
          }
        >
          <HugeiconsIcon icon={Cancel01Icon} size={16} aria-hidden="true" />
        </DialogClose>
        <div className="min-h-0 min-w-0 space-y-5 overflow-y-auto overscroll-contain px-6 pb-5 pt-1 [overflow-wrap:anywhere]">
          {policy === "deny" && (
            <p className="text-sm text-muted-foreground">团队已禁止新增共享，仍可取消已有共享。</p>
          )}
          {policy === "unknown" && (
            <div role="alert">
              无法读取共享权限。
              <Button variant="link" size="sm" onClick={reloadRules} disabled={busy} loading={checkingPolicy}>
                重试
              </Button>
            </div>
          )}
          {policy === "approval" && <p className="text-sm text-muted-foreground">新增共享需要管理员审核。</p>}
          {canExpand && (
            <section className="space-y-3">
              <Tabs
                value={type}
                onValueChange={(value) => {
                  if (value === "group" || value === "user") {
                    setType(value)
                    setQuery("")
                  }
                }}
              >
                <TabsList aria-label="共享对象类型">
                  <TabsTrigger value="user" disabled={busy}>
                    用户
                  </TabsTrigger>
                  <TabsTrigger value="group" disabled={busy}>
                    分组
                  </TabsTrigger>
                </TabsList>
              </Tabs>
              {type === "group" && (
                <p className="text-xs text-muted-foreground">包含下级分组，权限随成员变动更新。</p>
              )}
              <Label htmlFor={inputId}>{type === "user" ? "添加用户" : "添加分组"}</Label>
              <Input
                ref={input}
                id={inputId}
                type="search"
                autoComplete="off"
                value={query}
                disabled={busy}
                maxLength={200}
                aria-invalid={tooLong || undefined}
                placeholder={type === "user" ? "搜索用户名或邮箱" : "搜索分组名称"}
                onChange={(e) => setQuery(e.target.value)}
              />
              {!!selected.length && (
                <div className="flex flex-wrap gap-1.5" aria-label="已选对象">
                  {kind === "rule" && (
                    <p role="status" className="w-full text-xs text-muted-foreground">
                      已选择 {selected.length} 个对象
                    </p>
                  )}
                  {selected.map((item) => (
                    <Badge
                      key={recipientKey(item)}
                      variant="secondary"
                      className="h-auto max-w-full gap-1 py-1 pr-1"
                    >
                      <span className="min-w-0 max-w-64 truncate" title={label(item)}>
                        {isRoot(item) ? "全体成员" : label(item)}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        disabled={!ready}
                        aria-label={"取消选择 " + label(item)}
                        onClick={() => select(item, false)}
                      >
                        <HugeiconsIcon icon={Cancel01Icon} size={12} aria-hidden="true" />
                      </Button>
                    </Badge>
                  ))}
                </div>
              )}
              {tooLong && (
                <p role="alert" className="text-xs text-destructive">
                  请缩短搜索关键词。
                </p>
              )}
              {searching &&
                (searchError ? (
                  <div role="alert" className="text-destructive">
                    {searchError}
                    <Button variant="link" size="sm" disabled={busy} onClick={() => setRetry((v) => v + 1)}>
                      重试
                    </Button>
                  </div>
                ) : !results ? (
                  <p role="status" className="flex items-center gap-2 text-muted-foreground">
                    <Spinner />
                    {listing ? "正在加载分组…" : "搜索中…"}
                  </p>
                ) : !rows.length ? (
                  <p role="status" className="text-sm text-muted-foreground">
                    {listing ? "暂无可共享的分组" : type === "user" ? "未找到匹配用户" : "未找到匹配分组"}
                  </p>
                ) : (
                  <ul
                    aria-label={listing ? "分组" : "搜索结果"}
                    className={
                      listing
                        ? "max-h-64 overflow-y-auto rounded-md border p-1"
                        : "max-h-52 divide-y overflow-y-auto rounded-md border"
                    }
                  >
                    {rows.map(({ recipient: item, depth, inherited }) => {
                      const id = recipientKey(item)
                      const direct = byKey.get(id) ?? awaiting.get(id)
                      const checked = selected.some((r) => recipientKey(r) === id)
                      const { name, detail } = identity(item)
                      return (
                        <li
                          key={id}
                          style={depth ? { marginInlineStart: Math.min(depth, 6) * 20 } : undefined}
                          className={depth ? "border-s ps-1" : undefined}
                        >
                          <Label className="flex cursor-pointer items-center gap-3 px-3 py-2 font-normal">
                            <Checkbox
                              checked={checked || direct?.state === "effective"}
                              disabled={!ready || !!direct || (!checked && selected.length >= shareLimit)}
                              aria-label={label(item)}
                              onCheckedChange={(value) => select(item, value)}
                            />
                            <span className="min-w-0 flex-1" title={label(item)}>
                              <span className="block truncate text-sm">{name}</span>
                              {isRoot(item) ? (
                                <span className="block text-xs text-muted-foreground">
                                  共享后所有成员都可使用。
                                </span>
                              ) : (
                                !listing &&
                                detail && (
                                  <span className="block truncate text-xs text-muted-foreground">{detail}</span>
                                )
                              )}
                            </span>
                            {isRoot(item) && <Badge variant="outline">根分组</Badge>}
                            {direct ? (
                              <Badge variant="outline">{statusText[direct.state]}</Badge>
                            ) : (
                              inherited && <Badge variant="secondary">已随上级共享</Badge>
                            )}
                          </Label>
                        </li>
                      )
                    })}
                  </ul>
                ))}
              {selected.length >= shareLimit && (
                <p className="text-xs text-muted-foreground">每次最多选择 100 个对象。</p>
              )}
              {!listing && results?.length === 20 && (
                <p className="text-xs text-muted-foreground">仅显示前 20 个结果，可补充关键词缩小范围。</p>
              )}
            </section>
          )}
          {loading && (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner />
              正在加载共享状态…
            </p>
          )}
          {error && (
            <div role="alert" className="text-destructive">
              {error}
              <Button size="sm" variant="link" onClick={reload}>
                刷新名单
              </Button>
            </div>
          )}
          {recipientList(effective, "已共享的对象")}
          {effective.some((item) => item.type === "group") && (
            <p className="text-xs text-muted-foreground">取消一条共享后，接收者仍可能通过其他授权访问。</p>
          )}
          {!!pending.length && recipientList(pending, "待生效的共享")}
          {(actionError || !!outcomes.length) && (
            <section aria-label="共享结果" ref={resultArea}>
              {actionError && (
                <p role="alert" className="text-sm text-destructive">
                  {actionError}
                </p>
              )}
              {!!outcomes.length && (
                <ul role="status" className="max-h-[19rem] divide-y overflow-y-auto">
                  {outcomes.map((item) => {
                    const denied = item.state === "denied"
                    const unknown = item.state === "unconfirmed"
                    return (
                      <li
                        key={recipientKey(item)}
                        className="grid min-w-0 grid-cols-1 justify-items-start gap-2 py-2.5"
                      >
                        <div className="flex w-full min-w-0 flex-wrap items-center gap-x-[9px] gap-y-1">
                          <bdi className="min-w-0 text-[13px] font-medium">{label(item)}</bdi>
                          <Badge
                            variant={denied ? "destructive" : unknown ? "secondary" : "amber"}
                            className="h-6 gap-[5px] font-semibold [&>svg]:!size-3.5"
                          >
                            <HugeiconsIcon
                              icon={denied ? CancelCircleIcon : unknown ? InformationCircleIcon : Clock01Icon}
                              aria-hidden="true"
                            />
                            {statusText[item.state]}
                          </Badge>
                        </div>
                        {item.approvalId && <ReviewTicket key={item.approvalId} id={item.approvalId} />}
                      </li>
                    )
                  })}
                </ul>
              )}
              {!error && awaiting.size > 0 && (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="px-0"
                  disabled={loading || busy}
                  onClick={reload}
                >
                  刷新名单
                </Button>
              )}
            </section>
          )}
          {!!history.length && (
            <section className="space-y-2">
              <Button
                type="button"
                variant="link"
                size="sm"
                className="px-0"
                aria-expanded={historyOpen}
                onClick={() => setHistoryOpen((v) => !v)}
              >
                分享审核记录（{history.length}）
              </Button>
              {historyOpen && (
                <ul className="divide-y rounded-md border text-sm">
                  {history.map((review) => (
                    <li key={review.id} className="space-y-1 px-3 py-2">
                      <Badge variant="outline">
                        {{ pending: "待审核", approved: "审核通过", rejected: "已驳回" }[review.status]}
                      </Badge>
                      {review.targets.map((item) => (
                        <p key={recipientKey(item)}>
                          {names.get(recipientKey(item)) ?? (item.type === "group" ? "分组 " : "用户 ") + item.id}
                          {item.withdrawn ? " · 已撤回" : ""}
                        </p>
                      ))}
                      {review.reason && <p>{review.reason}</p>}
                      <ReviewTicket id={review.id} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>
        <DialogFooter className="shrink-0 border-t px-6 py-4">
          <DialogClose render={<Button variant="outline" disabled={busy} />}>关闭</DialogClose>
          <Button
            type="button"
            disabled={!canExpand || !ready || !selected.length}
            loading={mutation === "share"}
            onClick={() => void change()}
          >
            {mutation === "share"
              ? "正在共享…"
              : !canExpand || !selected.length
                ? "共享"
                : selected.some(isRoot)
                  ? "共享给全体成员"
                  : "共享给 " + selected.length + " 个对象"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
