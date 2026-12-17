import { useCallback, useEffect, useId, useState, type ReactNode } from "react"
import { ChevronRight, Folder } from "lucide-react"
import {
  everyone,
  expandsGrant,
  grantKey as key,
  grantName as name,
  groupTree,
  inheritedGrantLookup,
  type GroupBranch,
  type KnowledgeClient,
  type Grant,
  type Access,
} from "@/lib/knowledge"
import type { Recipient } from "@/lib/workspace-skill-sharing"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { date, Feedback, FormDialog, SearchBox, useRead } from "./shared"
const levels = { read_only: "只读", read_write: "可编辑" }
const queryLimit = 200
const isSubgroup = (r: Recipient) => r.type === "group" && r.id !== everyone
const publicWrite = (g: Grant) =>
  g.type === "group" && g.id === everyone && g.level === "read_write"

function ShareHistory({ client, kb }: { client: KnowledgeClient; kb: string }) {
  const load = useCallback((signal: AbortSignal) => client.shareHistory(kb, signal), [client, kb])
  const { value, error, needsAuth, refresh } = useRead(load)
  if (error) return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
      {needsAuth ? error : "暂时无法读取审批记录。"}
      <Button type="button" size="sm" variant="outline" onClick={refresh}>重试读取记录</Button>
    </div>
  )
  if (!value?.length) return (
    <p role="status" className="text-sm text-muted-foreground">{value ? "暂无共享审批记录" : "正在读取审批记录…"}</p>
  )
  return (
    <>
      <p className="text-xs text-muted-foreground">直接授权以查询时为准，不含继承权限和未保存的修改。</p>
      <ul aria-label="共享审批记录" tabIndex={0}
        className="max-h-64 divide-y overflow-y-auto overscroll-contain rounded-lg border px-3 text-sm [overflow-wrap:anywhere] focus-visible:outline-ring">
        {value.map(record => {
          const withdrawn = record.status === "pending" && record.targets.every(target => target.withdrawn)
          return (
            <li key={record.id} className="space-y-2 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={record.status === "rejected" ? "destructive" : "secondary"}>
                  {withdrawn ? "已撤回" : { pending: "待审批", approved: "已通过", rejected: "未通过" }[record.status]}
                </Badge>
                {record.action === "permissions" ? "权限变更" : "共享申请"}
                <span className="ms-auto text-xs text-muted-foreground">{date(record.created)}</span>
              </div>
              {record.targets.map(target => (
                <div key={target.key} className="select-text">
                  <bdi>{target.name}</bdi>
                  {target.withdrawn && !withdrawn ? " · 已撤回" : target.waiting ? " · 待内容发布" : null}
                  <p className="text-xs text-muted-foreground">
                    申请：{levels[target.requested]} · 当前直接授权：{target.direct ? levels[target.direct] : "无"}
                  </p>
                </div>
              ))}
              {(record.reason || record.status === "rejected") && (
                <p className="whitespace-pre-wrap select-text">
                  {record.status === "rejected" ? "未通过原因：" : "审批意见："}<bdi>{record.reason || "未提供原因"}</bdi>
                </p>
              )}
              <p className="select-text text-xs text-muted-foreground">申请单号：<bdi>{record.id}</bdi></p>
            </li>
          )
        })}
      </ul>
    </>
  )
}

export function Sharing({
  client,
  kb,
  bookName,
  owner,
  close,
  done,
}: {
  client: KnowledgeClient
  kb: string
  bookName: string
  owner?: string
  close: () => void
  done: (note: string) => void
}) {
  const load = useCallback(
    (signal: AbortSignal) => client.permissions(kb, signal),
    [client, kb],
  )
  const { value, error, refresh } = useRead(load)
  const policy = useRead(client.sharePolicy)
  const canExpand = !policy.loading && !policy.needsAuth && policy.value !== "deny"
  const policyNotice = policy.loading
    ? "正在读取团队共享策略…"
    : policy.needsAuth
      ? policy.error
      : policy.error
        ? "未能读取共享策略，提交时由服务端核对。"
        : policy.value === "deny"
          ? "团队不允许新增授权或提升权限。仍可降低权限、移除授权或撤回申请。"
          : policy.value === "approval"
            ? "新增授权或提升权限需审批。"
            : undefined
  const [edited, edit] = useState<Grant[] | null>(null),
    [kind, choose] = useState<Recipient["type"]>("user"),
    [text, type] = useState(""),
    [readyQuery, setReadyQuery] = useState<string | null>("")
  const searchErrorId = useId()
  const treeId = useId()
  const historyId = useId()
  const [showHistory, setShowHistory] = useState(false)
  const [collapsed, setCollapsed] = useState(() => new Set<string>())
  const query = text.trim()
  const listing = kind === "group" && !query
  const tooLong = new TextEncoder().encode(query).length > queryLimit
  const showCandidates = !tooLong && (kind === "group" || query !== "")
  const waiting = query !== readyQuery
  useEffect(() => {
    if (!showCandidates || !waiting) return
    const timer = setTimeout(() => setReadyQuery(query), 300)
    return () => clearTimeout(timer)
  }, [query, showCandidates, waiting])
  const loadGroups = useCallback(
    (signal: AbortSignal) => client.recipients("group", "", signal),
    [client],
  )
  const directory = useCallback(
    (signal: AbortSignal) => client.recipients(kind, query, signal),
    [client, kind, query],
  )
  // 被移除的分组仍会出现在确认页，继承链不能依赖用户是否打开过分组页。
  const needsGroups = kind === "group" || value?.grants.some(isSubgroup) || edited?.some(isSubgroup)
  const groups = useRead(loadGroups, !needsGroups)
  const matches = useRead(directory, listing || !showCandidates || waiting)
  const candidates = listing ? groups : matches
  const list = edited ?? value?.grants ?? []
  const saved = new Map(value?.grants.map((g) => [key(g), g]))
  const canChoose = (subject: Recipient, level: Access) => {
    const prior = saved.get(key(subject))
    if (prior?.deleted) return level === prior.level
    return canExpand || !expandsGrant(prior?.level, level)
  }
  const restricted = list.some((g) => !canChoose(g, g.level))
  const direct = new Map(list.map((g) => [key(g), g.level]))
  const inheritedGrant = inheritedGrantLookup(list, [
    ...(value?.grants ?? []),
    ...(matches.value ?? []),
    ...(groups.value ?? []),
  ])
  function inheritanceHint(subject: Recipient) {
    if (saved.get(key(subject))?.deleted) return undefined
    if (isSubgroup(subject) && !groups.value)
      return groups.error ? "暂时无法核对分组继承权限" : "正在核对分组继承权限…"
    const source = inheritedGrant(subject)
    if (source === null) return "分组层级不完整，无法核对继承权限"
    if (!source) return undefined
    const from = source.id === everyone ? "全体成员" : "「" + source.name + "」"
    return "继承自" + from + "：" + levels[source.level]
  }
  const [review, setReview] = useState(false)
  const [confirmed, confirm] = useState(false)
  const expandsToAll =
    list.some(publicWrite) && !value?.grants.some(publicWrite)
  const replacing = Boolean(value?.pending.length)
  const needsConfirmation = expandsToAll || replacing
  const included = (g: Grant) => direct.get(key(g)) === g.level
  const changes = [
    ...(value?.grants ?? []),
    ...list.filter((r) => !saved.has(key(r))),
  ].flatMap((g) => {
    const before = saved.get(key(g))?.level,
      after = direct.get(key(g))
    if (before === after) return []
    const hint = inheritanceHint(g)
    return [
      name(g) +
        "：" +
        (before ? levels[before] : "无直接授权") +
        " → " +
        (after ? levels[after] : "移除直接授权") +
        (hint ? "（" + hint + "）" : ""),
    ]
  })
  const changed = changes.length > 0
  const withdrawing = review && !changed && replacing
  function permissionRow(subject: Recipient, section: "directory" | "direct", disclosure?: ReactNode) {
    const id = key(subject)
    const label = name(subject)
    const group = subject.type === "group"
    const title = group && subject.id === everyone ? label : subject.name?.trim() || subject.id
    const subtitle = group ? (disclosure ? undefined : "分组") : subject.email
    const current = direct.get(id)
    const isOwner = subject.type === "user" && subject.id === owner
    const hint = isOwner ? undefined : inheritanceHint(subject)
    const hintId = hint ? treeId + "-" + section + "-" + id : undefined
    return (
      <div key={id} className="flex flex-wrap items-center gap-2">
        {disclosure ? (
          <>
            {disclosure}
            <Folder aria-hidden className="hidden size-4 shrink-0 text-muted-foreground sm:block" />
          </>
        ) : (
          <Avatar aria-hidden className={group ? "rounded-lg after:rounded-lg" : undefined}>
            <AvatarFallback className="rounded-[inherit] font-medium">
              {Array.from(title)[0]?.toLocaleUpperCase()}
            </AvatarFallback>
          </Avatar>
        )}
        <div className={disclosure ? "min-w-0 flex-1 basis-16" : "min-w-0 flex-1 basis-28"}>
          <bdi className="block text-sm font-medium sm:truncate" title={title}>{title}</bdi>
          {subtitle && (
            <bdi className="block select-text text-xs text-muted-foreground sm:truncate" title={subtitle}>
              {subtitle}
            </bdi>
          )}
          {hint && (
            <span id={hintId} className="block text-xs text-muted-foreground">
              {hint}
            </span>
          )}
        </div>
        {isOwner ? (
          <span className="shrink-0 text-muted-foreground">所有者</span>
        ) : (
          <Select<Access | "remove">
            value={current ?? null}
            disabled={!current && !canChoose(subject, "read_only")}
            onValueChange={(level) => {
              if (level === null || level === current) return
              if (level !== "remove" && !canChoose(subject, level)) return
              if (level === "remove") {
                edit(list.filter((g) => key(g) !== id))
              } else if (current) {
                edit(list.map((g) => key(g) === id ? { ...g, level } : g))
              } else {
                edit([...list, { ...subject, level }])
              }
            }}
          >
            <SelectTrigger
              size="sm"
              className="ms-auto w-28 shrink-0"
              aria-label={label + " 直接权限"}
              aria-describedby={hintId}
            >
              <SelectValue placeholder={hint ? "继承权限" : "设置权限"}>
                {current ? levels[current] : undefined}
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="end" alignItemWithTrigger={false}>
              <SelectItem value="read_only" disabled={!canChoose(subject, "read_only")}>
                {levels.read_only}
              </SelectItem>
              <SelectItem value="read_write" disabled={!canChoose(subject, "read_write")}>
                {levels.read_write}
              </SelectItem>
              {current && (
                <>
                  <SelectSeparator />
                  <SelectItem value="remove" className="text-destructive">
                    移除直接授权
                  </SelectItem>
                </>
              )}
            </SelectContent>
          </Select>
        )}
      </div>
    )
  }
  function groupRows(nodes: GroupBranch[], depth = 0): ReactNode {
    return nodes.map(({ group, children }) => {
      const expanded = !collapsed.has(group.id)
      const childId = treeId + "-" + group.id
      return (
        <li key={group.id}>
          {permissionRow(group, "directory", children.length ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-expanded={expanded}
              aria-controls={childId}
              aria-label={(expanded ? "折叠" : "展开") + name(group)}
              onClick={() => setCollapsed((previous) => {
                const next = new Set(previous)
                if (next.has(group.id)) next.delete(group.id)
                else next.add(group.id)
                return next
              })}
            >
              <ChevronRight aria-hidden className={expanded ? "rotate-90" : "rtl:rotate-180"} />
            </Button>
          ) : <span aria-hidden className="size-6 shrink-0" />)}
          {children.length > 0 && (
            <ul
              id={childId}
              hidden={!expanded}
              className={depth < 3
                ? "ms-1 mt-2 space-y-2 border-s ps-1 sm:ms-3 sm:ps-3"
                : "mt-2 space-y-2"}
            >
              {expanded && groupRows(children, depth + 1)}
            </ul>
          )}
        </li>
      )
    })
  }
  return (
    <FormDialog
      title={
        withdrawing
          ? "撤回「" + bookName + "」的全部未生效申请？"
          : (review ? "确认共享范围" : "共享权限") + " · " + bookName
      }
      description={
        withdrawing
          ? "仅撤回此知识库的未生效申请，当前直接授权保持不变。"
          : "继承提示按当前清单显示，多项授权取最高权限。可编辑成员可以添加、修改和删除文档。"
      }
      close={close}
      dirty={changed}
      disabled={
        (!changed && !withdrawing) ||
        !value ||
        restricted ||
        (review && needsConfirmation && !confirmed)
      }
      danger={withdrawing}
      label={withdrawing ? "确认撤回" : review ? "确认保存" : "核对变更"}
      submit={async () => {
        if (!value || restricted) return
        if (!review) {
          confirm(false)
          setReview(true)
          return
        }
        const result = await client.share(
          kb,
          value.revision,
          list,
          value.grants,
        )
        done(
          withdrawing ? "已撤回此知识库的未生效申请，直接授权未变。" : result,
        )
      }}
    >
      {value && policyNotice && !withdrawing && (
        <div role="status" className="text-sm text-muted-foreground">
          {policyNotice}
          {policy.error && (
            <Button type="button" size="xs" variant="ghost" onClick={policy.refresh}>
              重试读取策略
            </Button>
          )}
        </div>
      )}
      {value && needsGroups && groups.error && (review || !listing) && !withdrawing && (
        <div role="status" className="text-sm text-muted-foreground">
          暂时无法核对分组继承权限。
          <Button type="button" size="xs" variant="ghost" onClick={groups.refresh}>重试读取分组</Button>
        </div>
      )}
      {!value ? (
        <Feedback error={error} retry={refresh} />
      ) : review ? (
        <>
          {changed && (
            <ul className="space-y-2">
              {changes.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          )}
          {changed && <p>降低或撤销直接权限可立即生效。</p>}
          {replacing && (
            <div className="space-y-2 rounded-lg border p-3">
              <p className="font-medium">
                {withdrawing
                  ? "撤回后无法恢复原审批进度。"
                  : "保存会替换原有申请，不能保留原审批进度。"}
              </p>
              <ul className="space-y-1 text-sm">
                {value.pending.map((p) => (
                  <li key={p.approval + key(p)}>
                    {name(p)} · {levels[p.level]}：
                    {!withdrawing && included(p)
                      ? "按新清单重新提交"
                      : "撤回原申请"}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {expandsToAll && (
            <p role="alert" className="text-destructive">
              生效后，全体成员都可以添加、修改和删除此知识库中的文档。
            </p>
          )}
          {needsConfirmation && (
            <label className="flex items-start gap-3 py-1">
              <Checkbox
                className="mt-0.5"
                checked={confirmed}
                onCheckedChange={(v) => confirm(Boolean(v))}
              />
              <span>
                我确认
                {[
                  expandsToAll && "允许全体成员编辑",
                  replacing &&
                    (withdrawing ? "撤回全部未生效申请" : "替换原有申请"),
                ]
                  .filter(Boolean)
                  .join("并")}
              </span>
            </label>
          )}
          <Button
            type="button"
            variant="outline"
            onClick={() => setReview(false)}
          >
            返回修改
          </Button>
        </>
      ) : (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-2 [&>.kb-search]:basis-40">
            <SearchBox
              value={text}
              label={kind === "user" ? "搜索成员" : "搜索分组"}
              errorId={tooLong ? searchErrorId : undefined}
              change={(next) => {
                type(next)
                if (next.trim() !== query) setReadyQuery(null)
              }}
            />
            <Tabs
              value={kind}
              onValueChange={(next) => {
                if (next !== "user" && next !== "group") return
                choose(next)
                type("")
                setReadyQuery("")
              }}
            >
              <TabsList aria-label="共享对象类型">
                <TabsTrigger value="user">成员</TabsTrigger>
                <TabsTrigger value="group">分组</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
          {tooLong && (
            <p id={searchErrorId} role="alert" className="text-sm text-destructive">
              搜索词不能超过 {queryLimit} 字节，请缩短后再试。
            </p>
          )}
          {showCandidates && (
            <div
              role="group"
              aria-label={query ? "搜索结果" : "分组列表"}
              className={"space-y-2 overflow-auto rounded-lg border p-2 " +
                (listing ? "max-h-60" : "max-h-36")}
            >
              {candidates.error ? (
                <div role="alert">
                  {candidates.error}{" "}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={candidates.refresh}
                  >
                    重试搜索
                  </Button>
                </div>
              ) : waiting || !candidates.value ? (
                "搜索中…"
              ) : !candidates.value.length ? (
                "没有匹配对象"
              ) : listing ? (
                <ul className="space-y-2">{groupRows(groupTree(candidates.value))}</ul>
              ) : (
                candidates.value.map((r) => permissionRow(r, "directory"))
              )}
            </div>
          )}
          <div role="group" aria-label="直接授权" className="space-y-2">
            <h3>直接授权 · {list.length}</h3>
            {list.length === 0 && (
              <p className="text-muted-foreground">暂无直接授权</p>
            )}
            {list.map((g) => permissionRow(g, "direct"))}
          </div>
          {replacing && (
            <div className="space-y-2 border-t pt-3">
              <h3>未生效申请 · {value.pending.length}</h3>
              <p className="text-xs text-muted-foreground">
                保存会撤回旧申请。{canExpand && "如需继续申请，请加入本次清单重新提交。"}
              </p>
              {value.pending.map((p) => (
                <div
                  key={p.approval + key(p)}
                  className="flex flex-wrap items-center gap-2"
                >
                  <div className="min-w-0 flex-1 basis-32">
                    <p>{name(p)}</p>
                    <p className="text-xs text-muted-foreground">
                      申请{levels[p.level]} ·{" "}
                      {p.status === "pending" ? "待审批" : "待内容发布"}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={included(p) || !canChoose(p, p.level)}
                    onClick={() =>
                      edit([...list.filter((g) => key(g) !== key(p)), p])
                    }
                  >
                    {included(p) ? "已加入" : "加入清单"}
                  </Button>
                </div>
              ))}
              {!changed && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    confirm(false)
                    setReview(true)
                  }}
                >
                  撤回全部未生效申请
                </Button>
              )}
            </div>
          )}
          <div className="min-w-0 border-t pt-2">
            <Button type="button" size="sm" variant="ghost" className="-ms-2" aria-expanded={showHistory}
              aria-controls={historyId} onClick={() => setShowHistory(open => !open)}>
              <ChevronRight aria-hidden className={showHistory ? "rotate-90" : "rtl:rotate-180"} />
              共享审批记录
            </Button>
            <div id={historyId} hidden={!showHistory} className="mt-2 space-y-2">
              {showHistory && <ShareHistory client={client} kb={kb} />}
            </div>
          </div>
        </>
      )}
    </FormDialog>
  )
}
