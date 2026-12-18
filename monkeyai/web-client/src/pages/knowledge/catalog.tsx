import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  GridViewIcon,
  LibraryIcon,
  Menu01Icon,
  PlusSignIcon,
  RefreshIcon,
  Search01Icon,
  Share08Icon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons"
import { useAuth } from "@/hooks/use-auth"
import { beginDeviceAuthorization } from "@/lib/workspace-oauth"
import { accountKnowledge, type AccountKnowledge } from "@/lib/knowledge-first-pages"
import {
  activeLearningJobs,
  bookSharingSummary,
  knowledgePageSize,
  type Book,
  type Owner,
} from "@/lib/knowledge"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { BookForm, CreationRequest, useBookWritePolicy } from "./book-form"
import { BookIcon, Feedback, RefreshFailure, SearchBox, date, scheduleLearningRefresh } from "./shared"
import { useKnowledgePage } from "./use-knowledge-page"
import { BookDetail } from "./detail"
import { Sharing } from "./sharing"
import "./knowledge.css"

const owners = { all: "全部", team: "团队", mine: "我的", shared: "共享给我" }

function SourceCount({ total, matches }: { total?: number; matches?: boolean }) {
  if (total === undefined) return null
  const label = (matches ? "匹配 " : "共 ") + total.toLocaleString("zh-CN") + " 个知识库"
  return <>
    <span aria-hidden="true" title={label}>{total > 999 ? "999+" : total}</span>
    <span className="sr-only">，{label}</span>
  </>
}

function CachedSourceCount({ scope, owner }: {
  scope: NonNullable<ReturnType<typeof useKnowledgePage>["scope"]>
  owner: Owner
}) {
  const read = () => scope.count(owner) ?? scope.settingsPreview(owner)?.total
  return <SourceCount total={useSyncExternalStore(scope.subscribeCounts, read, read)} />
}

const emptyCatalog = {
  all: {
    title: "暂无知识库",
    hint: "新建知识库后，可以导入文件或直接编写文档。",
  },
  team: {
    title: "暂无可访问的团队知识库",
    hint: "如果需要访问已有的团队知识库，请联系团队管理员。",
  },
  mine: {
    title: "你还没有创建知识库",
    hint: "点击「新建知识库」，从一份参考资料开始。",
  },
  shared: {
    title: "暂无共享给你的知识库",
    hint: "其他成员向你共享知识库后，你就能在这里找到它。",
  },
}

export function KnowledgeSettingsPanel() {
  const { user } = useAuth()
  const userId = user?.id
  const client = useMemo(() => userId ? accountKnowledge(userId) : undefined, [userId])
  return userId && client ? (
    <KnowledgeManager key={userId} client={client} userId={userId} />
  ) : (
    <p role="alert">请先登录，再使用知识库。</p>
  )
}
function Authorize({ userId }: { userId: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  return (
    <section className="space-y-4 text-sm">
      <h2 className="text-2xl font-semibold">知识库</h2>
      <p className="text-muted-foreground">
        查看和管理知识库需要工作台授权。授权后，请重新打开「设置 → 知识库」。
      </p>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <Button
        loading={busy}
        onClick={async () => {
          if (busy) return
          setBusy(true)
          try {
            window.location.assign(await beginDeviceAuthorization(userId))
          } catch {
            setError("无法发起工作台授权，请刷新后重试。")
            setBusy(false)
          }
        }}
      >
        授权工作台
      </Button>
    </section>
  )
}
function LearningSummary({ book }: { book: Book }) {
  const {
    document_count: total,
    learned_count: learned,
    index_job_summary: jobs,
  } = book
  const active = activeLearningJobs(book)
  const failed = jobs?.failed ?? 0
  return (
    <span className="kb-book-summary mt-auto grid w-full gap-1.5 text-xs text-muted-foreground tabular-nums">
      <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        {total > 0 ? (
          <span>
            {learned} / {total} 篇已学习
          </span>
        ) : !active && !failed ? (
          <span>暂无文档</span>
        ) : null}
        {active > 0 && (
          <span className="text-warning">{active} 个学习任务</span>
        )}
        {failed > 0 && (
          <span className="text-destructive">{failed} 篇需处理</span>
        )}
        {book.updated_at && (
          <span className="ms-auto">{date(book.updated_at)}</span>
        )}
      </span>
      {learned > 0 && learned < total && (
        <span
          aria-hidden="true"
          className="h-[3px] overflow-hidden rounded-full bg-muted"
        >
          <span
            className="block h-full rounded-full bg-success"
            style={{ width: (learned / total) * 100 + "%" }}
          />
        </span>
      )}
    </span>
  )
}

export function KnowledgeManager({
  client,
  userId,
}: {
  client: AccountKnowledge
  userId: string
}) {
  const [opened, open] = useState(""),
    [application, inspect] = useState(""),
    [creating, create] = useState(false),
    [sharing, setSharing] = useState<Book | null>(null),
    [notice, inform] = useState("")
  const [layout, setLayout] = useState<"cards" | "list">("cards")
  const policy = useBookWritePolicy(client)
  const [owner, filter] = useState<Owner>("all"),
    [search, type] = useState(""),
    [composing, setComposing] = useState(false),
    [query, find] = useState(""),
    [page, go] = useState(1)
  const term = search.trim()
  const searching = composing || term !== query
  function clearSearch() {
    setComposing(false)
    type("")
    find("")
    go(1)
  }
  useEffect(() => {
    if (composing || term === query) return
    const commit = () => {
      find(term)
      go(1)
    }
    if (!term) return commit()
    const timer = setTimeout(commit, 300)
    return () => clearTimeout(timer)
  }, [composing, term, query])
  // 输入期间切换来源只更新选项，等关键词提交后再请求，避免用上一个词读取新分类。
  const paused = Boolean(opened || application || creating || sharing || searching)
  const { scope, value, error, refresh, needsAuth, loading, readOnly } = useKnowledgePage(client, userId, owner, query, page, paused)
  const preview = !value && !paused && !query && page === 1 ? scope?.settingsPreview(owner) : undefined
  const stale = Boolean((value || preview) && error)
  useEffect(() => {
    if (paused || loading || error) return
    if (!value?.knowledge_bases.some((book) => activeLearningJobs(book) > 0)) return

    return scheduleLearningRefresh(refresh, 3000)
  }, [paused, loading, error, value, refresh])
  const catalog = useRef<HTMLElement>(null)
  const returnTo = useRef("")
  useLayoutEffect(() => {
    if (opened || !returnTo.current) return
    const card = notice
      ? null
      : catalog.current?.querySelector<HTMLButtonElement>(
          '[data-book-id="' + CSS.escape(returnTo.current) + '"]:enabled',
        )
    returnTo.current = ""
    const target = card ?? catalog.current?.querySelector("h2")
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: "nearest" })
  }, [opened, notice])
  const pages = Math.max(1, Math.ceil((value?.total_count ?? 0) / knowledgePageSize))
  useEffect(() => {
    if (value && page > pages) go(pages)
  }, [pages, page, value])
  if (opened)
    return (
      <BookDetail
        key={opened}
        id={opened}
        client={client}
        policy={policy}
        back={(note) => {
          returnTo.current = opened
          open("")
          inform(note ?? "")
        }}
      />
    )
  if (needsAuth && !creating && !application && !sharing)
    return <Authorize userId={userId} />
  const empty = query
    ? {
        title: "没有匹配的知识库",
        hint: owner === "all" ? "试试其他关键词，或清除搜索查看所有知识库。" : "可以保留关键词，切换到「全部」查找。",
      }
    : emptyCatalog[owner]
  return (
    <section ref={catalog} className="kb-panel grid gap-5 text-sm">
      <header className="flex flex-wrap items-center gap-2">
        <h2 tabIndex={-1} className="me-auto text-2xl font-semibold">
          知识库
        </h2>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="刷新知识库"
          title="刷新知识库"
          aria-busy={loading}
          disabled={loading || searching}
          onClick={() => {
            policy.refresh()
            refresh()
          }}
        >
          <HugeiconsIcon icon={RefreshIcon} size={16} aria-hidden="true" className={loading ? "motion-safe:animate-spin" : undefined} />
        </Button>
        <Button size="sm" disabled={!value || readOnly || !policy.canWrite} onClick={() => create(true)}>
          <HugeiconsIcon icon={PlusSignIcon} size={16} aria-hidden="true" />
          新建知识库
        </Button>
      </header>
      {policy.notice && <p role="status" className="text-muted-foreground">{policy.notice}</p>}
      <Tabs
        className="min-w-0 gap-5"
        data-kb-layout={layout}
        value={owner}
        onValueChange={(next) => {
          if (typeof next !== "string" || !Object.hasOwn(owners, next)) return
          filter(next as Owner)
          go(1)
        }}
      >
        <div className="kb-tools flex flex-wrap items-center gap-3">
          <TabsList
            aria-label="知识库来源"
            className="min-h-9 max-w-full group-data-horizontal/tabs:h-auto"
          >
            {(Object.keys(owners) as Owner[]).map((key) => (
              <TabsTrigger key={key} value={key} className="min-w-0 flex-auto gap-1 px-2.5">
                {owners[key]}
                <span className="w-[4ch] shrink-0 text-center text-xs tabular-nums text-muted-foreground">
                  {!searching && (key === owner
                    ? !error && <SourceCount total={value?.total_count ?? preview?.total} matches={!!query} />
                    : !query && scope && <CachedSourceCount scope={scope} owner={key} />)}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="kb-catalog-controls flex min-w-0 grow items-center gap-2">
            <SearchBox
              label="搜索名称或简介"
              value={search}
              change={type}
              onComposing={setComposing}
            />
            <div role="group" aria-label="知识库显示方式" className="flex gap-0.5">
              {(["list", "cards"] as const).map((view) => {
                const label = view === "list" ? "列表视图" : "卡片视图"
                return (
                  <Button
                    key={view}
                    type="button"
                    size="icon-sm"
                    variant={layout === view ? "secondary" : "ghost"}
                    aria-label={label}
                    title={label}
                    aria-pressed={layout === view}
                    onClick={() => setLayout(view)}
                  >
                    <HugeiconsIcon icon={view === "list" ? Menu01Icon : GridViewIcon} size={16} aria-hidden="true" />
                  </Button>
                )
              })}
            </div>
          </div>
        </div>
        <TabsContent
          key={owner}
          value={owner}
          className="grid min-w-0 grid-cols-1 gap-5 rounded-lg focus-visible:ring-2 focus-visible:ring-ring"
        >
          {notice && <p role="status" className="[overflow-wrap:anywhere]">{notice}</p>}
          {!searching && stale && <RefreshFailure loading={loading} retry={refresh} />}
          {searching || preview || (!value && !error) || (value && page > pages) ? (
            <div className="kb-books grid gap-3">
              {!stale && <span role="status" className={preview ? "col-span-full text-xs text-muted-foreground" : "sr-only"}>
                {preview ? "正在更新知识库列表…" : "正在加载知识库…"}
              </span>}
              {(preview?.names ?? Array<null>(4).fill(null)).map((name, index) => (
                <div
                  key={index}
                  aria-hidden={!name}
                  className="kb-book-frame min-w-0 rounded-xl border bg-card p-4"
                >
                  <div className={name || stale ? "kb-book-body grid gap-3" : "kb-book-body grid gap-3 motion-safe:animate-pulse"}>
                    <div className="flex items-center gap-3">
                      <div className="kb-book-icon grid size-10 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                        {name && <HugeiconsIcon icon={LibraryIcon} size={22} aria-hidden="true" />}
                      </div>
                      <div className="grid min-w-0 flex-1 gap-2">
                        {name ? <span className="truncate text-sm font-medium">{name}</span> : <div className="h-4 w-3/5 rounded bg-muted" />}
                        <div className="h-2.5 w-1/3 rounded bg-muted" />
                      </div>
                    </div>
                    <div className="my-1 h-3 w-5/6 rounded bg-muted" />
                    <div className="kb-book-summary flex h-4 items-center justify-between">
                      <div className="h-2.5 w-1/3 rounded bg-muted" />
                      <div className="h-2.5 w-1/4 rounded bg-muted" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : !value ? (
            <Feedback error={error} retry={refresh} />
          ) : !value.knowledge_bases.length ? (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-13 text-center">
              <span className="mb-1 grid size-15 place-items-center rounded-2xl bg-muted text-muted-foreground">
                <HugeiconsIcon icon={query ? Search01Icon : LibraryIcon} size={26} strokeWidth={1.5} aria-hidden="true" />
              </span>
              <div role="status" className="grid max-w-xs gap-2">
                <h3 className="text-sm font-medium">{empty.title}</h3>
                <p className="text-xs text-muted-foreground">
                  {!query && !policy.canWrite && (owner === "all" || owner === "mine")
                    ? "可以查看团队或他人共享给你的知识库。"
                    : empty.hint}
                </p>
              </div>
              {query && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    clearSearch()
                    catalog.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus()
                  }}
                >
                  清除搜索
                </Button>
              )}
            </div>
          ) : (
            <>
              <ul className="kb-books grid gap-3" aria-label="知识库列表">
                {value.knowledge_bases.map((book) => {
                  const kind =
                    book.ownership_type === "system"
                      ? "team"
                      : book.user?.id === userId
                        ? "mine"
                        : "shared"
                  const active =
                    book.has_effective_content !== false &&
                    book.permissions?.can_read
                  const shareable =
                    book.has_effective_content !== false &&
                    book.permissions?.can_manage_permissions === true
                  const sharedWith = bookSharingSummary(book, userId)
                  const request =
                    kind === "mine" &&
                    book.has_effective_content === false &&
                    (book.review_status === "pending" ||
                      book.review_status === "rejected")
                  return (
                    <li key={book.id} className="relative min-w-0">
                      <button
                        type="button"
                        data-book-id={book.id}
                        data-shareable={shareable || undefined}
                        disabled={readOnly || (!active && !request)}
                        onClick={() => (request ? inspect(book.id) : open(book.id))}
                        className="kb-book-frame kb-book-body group flex h-full w-full scroll-my-2 flex-col gap-3 rounded-xl border bg-card p-4 text-start text-card-foreground transition-colors enabled:hover:border-ring/60 enabled:hover:bg-muted/40 focus-visible:outline-ring"
                      >
                        <span className="flex w-full items-center gap-3">
                          <span
                            className={
                              "kb-book-icon grid size-10 shrink-0 place-items-center rounded-lg " +
                              {
                                team: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
                                mine: "bg-primary/10 text-primary",
                                shared:
                                  "bg-teal-500/10 text-teal-700 dark:text-teal-300",
                              }[kind]
                            }
                          >
                            <BookIcon client={client} book={book} size={22} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <strong
                              className="block truncate text-sm font-medium"
                              title={book.name}
                            >
                              {book.name}
                            </strong>
                            <span className="block truncate text-xs text-muted-foreground">
                              {kind === "shared" && book.user?.name
                                ? book.user.name + " 共享"
                                : owners[kind]}
                              {active &&
                                " · " +
                                  (book.permissions?.can_write_content
                                    ? "可编辑"
                                    : "只读")}
                            </span>
                          </span>
                          {!shareable && (active || request) && (
                            <HugeiconsIcon
                              icon={ArrowRight01Icon}
                              size={16}
                              aria-hidden="true"
                              className="shrink-0 text-muted-foreground group-hover:text-foreground rtl:rotate-180"
                            />
                          )}
                        </span>
                        <span className="flex w-full min-w-0 flex-col gap-1.5 text-muted-foreground empty:hidden">
                          {book.description?.trim() && (
                            <span className="kb-book-description line-clamp-2 text-xs [overflow-wrap:anywhere]">
                              {book.description}
                            </span>
                          )}
                          {!!book.tags?.length && (
                            <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
                              {book.tags.slice(0, 3).map((tag) => (
                                <Badge
                                  key={tag.id}
                                  variant="secondary"
                                  className="max-w-full rounded-full bg-muted font-normal text-muted-foreground"
                                >
                                  <span className="truncate" title={tag.name}>
                                    {tag.name}
                                  </span>
                                </Badge>
                              ))}
                              {book.tags.length > 3 && (
                                <span>
                                  <span aria-hidden="true">+{book.tags.length - 3}</span>
                                  <span className="sr-only">另有 {book.tags.length - 3} 个标签</span>
                                </span>
                              )}
                            </span>
                          )}
                          {sharedWith && (
                            <span className="flex items-center gap-1.5 text-xs tabular-nums">
                              <HugeiconsIcon icon={UserGroupIcon} size={14} aria-hidden="true" className="shrink-0" />
                              {sharedWith}
                            </span>
                          )}
                        </span>
                        {book.review_status && (
                          <span className="line-clamp-2 text-xs [overflow-wrap:anywhere]">
                            {book.has_effective_content ? "修改申请：" : ""}
                            {book.review_status === "pending"
                              ? "待审批"
                              : "未通过 " + (book.reason ?? "")}
                          </span>
                        )}
                        {request && (
                          <span className="mt-auto text-xs font-medium text-primary">
                            {book.review_status === "pending" || !policy.canWrite
                              ? "查看申请"
                              : "修改并重新提交"}
                          </span>
                        )}
                        {active && <LearningSummary book={book} />}
                      </button>
                      {shareable && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="kb-card-share absolute end-4 top-5 text-muted-foreground"
                          disabled={readOnly}
                          aria-haspopup="dialog"
                          aria-label={"管理「" + book.name + "」的共享权限"}
                          title="共享权限"
                          onClick={() => {
                            inform("")
                            setSharing(book)
                          }}
                        >
                          <HugeiconsIcon icon={Share08Icon} size={16} aria-hidden="true" />
                        </Button>
                      )}
                    </li>
                  )
                })}
              </ul>
              <footer className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="me-auto">共 {value.total_count} 个知识库</span>
                {pages > 1 && (
                  <>
                    <Button
                      size="icon-sm"
                      variant="outline"
                      aria-label="上一页"
                      disabled={page === 1}
                      onClick={() => go(page - 1)}
                    >
                      <HugeiconsIcon icon={ArrowLeft01Icon} size={16} aria-hidden="true" className="rtl:rotate-180" />
                    </Button>
                    {page} / {pages}
                    <Button
                      size="icon-sm"
                      variant="outline"
                      aria-label="下一页"
                      disabled={page >= pages}
                      onClick={() => go(page + 1)}
                    >
                      <HugeiconsIcon icon={ArrowRight01Icon} size={16} aria-hidden="true" className="rtl:rotate-180" />
                    </Button>
                  </>
                )}
              </footer>
            </>
          )}
        </TabsContent>
      </Tabs>
      {sharing && (
        <Sharing
          key={sharing.id}
          client={client}
          kb={sharing.id}
          bookName={sharing.name}
          owner={sharing.user?.id}
          close={() => setSharing(null)}
          done={(note) => {
            setSharing(null)
            inform("「" + sharing.name + "」" + note)
          }}
        />
      )}
      {application && (
        <CreationRequest
          id={application}
          client={client}
          policy={policy}
          close={() => inspect("")}
          done={(id) => {
            inspect("")
            if (id) open(id)
            else inform("新建申请已重新提交，审批通过后可添加资料。")
          }}
        />
      )}
      {creating && (
        <BookForm
          client={client}
          policy={policy}
          close={() => create(false)}
          done={(id) => {
            create(false)
            filter("mine")
            clearSearch()
            if (id) open(id)
            else inform("创建申请已提交，审批通过后可添加资料。")
          }}
        />
      )}
    </section>
  )
}
