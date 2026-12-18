import { sha256 } from "@noble/hashes/sha2.js"
import { bookAvatarVersion, bookSharingSummary, knowledgeClient, KnowledgeAuthorizationError, KnowledgeListAccessError, KnowledgeReadInterrupted, type Book, type KnowledgeClient, type Owner } from "./knowledge.ts"
import { restoreDeviceGrant, type DeviceGrant } from "./workspace-oauth.ts"
import { clearKnowledgePreviews, knowledgeOwners, readKnowledgePreview, saveKnowledgePreview } from "./knowledge-previews.ts"

type Page = Awaited<ReturnType<KnowledgeClient["list"]>>
type CachedPage = { time: number; page: Page; interrupted?: boolean; previousStats?: WeakSet<Page> }
type ListReader = { reader: symbol; retry: boolean }
let current: ReturnType<typeof createPages> | undefined
let revision = 0
let received: { reader: symbol; revision: number } | undefined
const listeners = new Set<() => void>()
export function subscribeKnowledge(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
// 发起搜索或翻页的入口已经拿到这一页，只有其他入口需要响应权限变化重读。
export const knowledgeRevision = (reader?: symbol) => received && reader === received.reader ? received.revision : revision
function notify(reader?: symbol) {
  received = reader && { reader, revision: knowledgeRevision(reader) }
  revision++
  for (const listener of listeners) listener()
}

function accountGrant(user: string) {
  // restoreDeviceGrant 在用户不匹配时会清除授权。不能让旧账号的异步回调清除新账号的授权。
  try {
    if (!user || JSON.parse(sessionStorage.getItem("monkeyai.web.device-grant") ?? "null")?.user !== user) return null
  } catch { return null }
  return restoreDeviceGrant(user)
}

function fingerprint(grant: DeviceGrant) {
  return sha256(new TextEncoder().encode(grant.token)).join(",")
}

// 白名单仅保留卡片和选择器需要的摘要。不缓存正文、审批草稿、共享名单或凭据。
export function knowledgeBookSummary(book: Book, user: string): Book {
  const { id, name, enabled, description, revision, ownership_type, document_count, learned_count,
    updated_at, review_status, has_effective_content, reason, permissions: p, index_job_summary: jobs } = book
  return { id, name, enabled, description, revision, ownership_type, document_count, learned_count,
    avatar_path: bookAvatarVersion(book),
    updated_at, review_status, has_effective_content, reason,
    sharingSummary: bookSharingSummary({ ...book, sharingSummary: undefined }, user),
    user: book.user && { id: book.user.id, name: book.user.name },
    permissions: p && { can_read: p.can_read, can_write_content: p.can_write_content, can_manage_permissions: p.can_manage_permissions,
      can_manage_knowledge_base: p.can_manage_knowledge_base, can_delete_knowledge_base: p.can_delete_knowledge_base },
    index_job_summary: jobs && { pending: jobs.pending, running: jobs.running, failed: jobs.failed },
    tags: book.tags?.map(({ id, name }) => ({ id, name })),
  }
}

function accessKey(book: Book) {
  // 搜索返回原始对象，首页只留摘要。字段顺序和额外字段不代表权限变化。
  const p = book.permissions
  return JSON.stringify([book.enabled === true, book.has_effective_content !== false, p?.can_read === true,
    p?.can_write_content === true, p?.can_manage_permissions === true, p?.can_manage_knowledge_base === true, p?.can_delete_knowledge_base === true])
}

function hasLearning(book: Book) {
  const jobs = book.index_job_summary
  return book.permissions?.can_read === true && book.has_effective_content !== false &&
    Number.isSafeInteger(book.revision) && book.revision > 0 && book.learned_count <= book.document_count &&
    !!jobs && [book.document_count, book.learned_count, jobs.pending, jobs.running, jobs.failed].every(n => Number.isSafeInteger(n) && n >= 0)
}

function createPages(user: string, identity: string, expiresAt: number) {
  const pages = new Map<Owner, CachedPage>()
  // 仅设置入口启用跨刷新预览。选库先读到的热首页也能复用，不重新计时或请求。
  let persistPreviews = false
  function preloadSettings() {
    if (!active() || authorizationRequired) return
    if (!persistPreviews) {
      persistPreviews = true
      for (const [owner, entry] of pages)
        if (fresh(entry)) saveKnowledgePreview(user, expiresAt, owner, entry.time, entry.page)
    }
    for (const owner of knowledgeOwners) void read(owner).catch(() => {})
  }
  function settingsPreview(owner: Owner) {
    if (!pages.has(owner) && !needsRefresh.has(owner) && !authorizationRequired && active())
      return readKnowledgePreview(user, expiresAt, owner)
  }
  // 更新展示统计不推进知识库版本，否则会触发搜索和聊天选库重读。
  const countListeners = new Set<() => void>()
  function subscribeCounts(listener: () => void) {
    countListeners.add(listener)
    return () => { countListeners.delete(listener) }
  }
  function notifyCounts() {
    for (const listener of countListeners) listener()
  }
  function count(owner: Owner) {
    return pages.get(owner)?.interrupted ? undefined : peek(owner)?.total_count
  }
  // 学习任务变化不一定使库升版。按请求发起顺序合并同版本的统计，不延长其他首页的有效期。
  const learningOrder = new WeakMap<Book, number>()
  let sequence = 0, clearedAt = 0
  function trackLearning(replacing?: Owner) {
    const order = ++sequence
    return (books: Book[]) => {
      if (order < clearedAt || !active()) return books
      const incoming = new Map(books.filter(hasLearning).map(book => [book.id, book]))
      if (!incoming.size) return books
      for (const book of incoming.values()) learningOrder.set(book, order)
      for (const { page } of pages.values()) for (const book of page.knowledge_bases) {
        const other = incoming.get(book.id)
        if (other && book.revision === other.revision && (learningOrder.get(book) ?? 0) > learningOrder.get(other)!)
          incoming.set(book.id, book)
      }
      function merge(book: Book) {
        const newer = incoming.get(book.id)
        if (!newer || newer === book || newer.revision !== book.revision || !hasLearning(book) || accessKey(newer) !== accessKey(book)) return book
        const { document_count, learned_count } = newer
        const { pending, running, failed } = newer.index_job_summary!
        const old = book.index_job_summary!
        const same = document_count === book.document_count && learned_count === book.learned_count &&
          pending === old.pending && running === old.running && failed === old.failed
        const next = same ? book : { ...book, document_count, learned_count, index_job_summary: { pending, running, failed } }
        learningOrder.set(next, learningOrder.get(newer)!)
        return next
      }
      let changed = false
      for (const [owner, entry] of pages) {
        if (owner === replacing) continue
        const rows = entry.page.knowledge_bases.map(merge)
        if (rows.every((book, i) => book === entry.page.knowledge_bases[i])) continue
        entry.previousStats ??= new WeakSet()
        entry.previousStats.add(entry.page)
        entry.page = { ...entry.page, knowledge_bases: rows }
        changed = true
      }
      if (changed && !replacing) notifyCounts()
      return books.map(merge)
    }
  }
  const icons = new Map<string, {
    version: string; time: number; request: Promise<Blob>; controller: AbortController; readers: number
    src?: string
  }>()
  const pending = new Map<Owner, { request: Promise<Page>; observed: Map<string, string | undefined> }>()
  const needsRefresh = new Map<Owner, "conflict" | 403 | 404 | Map<string, string>>()
  const conflict = () => new Error("知识库权限仍在变化，请刷新后核对。")
  const controllers = new Map<Owner, AbortController>()
  let authorizationRequired = false
  function signalFor(owner: Owner) {
    let controller = controllers.get(owner)
    if (!controller) {
      controller = new AbortController()
      controllers.set(owner, controller)
    }
    return controller.signal
  }
  function matches(grant: DeviceGrant | null) {
    return grant?.expiresAt === expiresAt && expiresAt > Date.now() && identity === fingerprint(grant)
  }
  function active() {
    if (current !== scope) return false
    if (matches(accountGrant(user))) return true
    current = undefined
    clear(new KnowledgeAuthorizationError())
    return false
  }
  function forgetIcon(id: string, reason?: Error) {
    const icon = icons.get(id)
    icon?.controller.abort(reason)
    if (icon?.src) URL.revokeObjectURL(icon.src)
    icons.delete(id)
  }
  function trimIcons() {
    for (const [key, item] of icons) {
      if (icons.size <= 32) break
      if (!item.readers) forgetIcon(key)
    }
  }
  function reconcileIcons(books: Book[]) {
    for (const book of books) {
      const icon = icons.get(book.id)
      if (icon && icon.version !== bookAvatarVersion(book)) forgetIcon(book.id)
    }
  }
  function clear(reason?: Error) {
    clearedAt = ++sequence
    clearKnowledgePreviews()
    const hadPages = pages.size > 0
    // 搜索和后续页不存入 pages。首次失权仍须撤下这些视图，重复的 401 不再触发重读。
    const lostAuthorization = reason instanceof KnowledgeAuthorizationError && !authorizationRequired
    if (lostAuthorization) authorizationRequired = true
    for (const controller of controllers.values()) controller.abort(reason)
    controllers.clear()
    for (const id of icons.keys()) forgetIcon(id, reason)
    pages.clear()
    pending.clear()
    needsRefresh.clear()
    // 授权轮换可能在渲染期间被发现，避免同步更新另一个视图。
    if (hadPages && countListeners.size) queueMicrotask(notifyCounts)
    return hadPages || lostAuthorization
  }
  function fresh(entry: CachedPage) {
    return !entry.interrupted && Date.now() - entry.time < 15_000
  }
  function preview(owner: Owner) {
    const entry = pages.get(owner)
    if (entry && Date.now() - entry.time < 300_000 && active())
      return { page: entry.page, ready: !pending.has(owner) && fresh(entry) }
  }
  function peek(owner: Owner) { return preview(owner)?.page }
  // 仅学习统计变动时仍是同一次目录读取。换页、撤权或重新读取首页后不能复用旧结果。
  function currentPage(owner: Owner, page: Page) {
    const latest = peek(owner)
    if (latest === page || pages.get(owner)?.previousStats?.has(page)) return latest
  }
  const client = knowledgeClient(() => accountGrant(user)?.token)
  // 菜单反复挂载时按版本复用图片地址，失效仍由目录换图、撤权和账号切换统一处理。
  async function bookIcon(id: string, version: string, caller: AbortSignal, menu = false) {
    caller.throwIfAborted()
    if (!active() || authorizationRequired) throw new KnowledgeAuthorizationError()
    let entry = icons.get(id)
    if (!entry || entry.version !== version || (!menu && Date.now() - entry.time >= 15_000)) {
      if (entry) forgetIcon(id)
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
      const request = client.avatar(id, signal).then(blob => {
        signal.throwIfAborted()
        return blob
      })
      entry = { version, time: Date.now(), controller, request, readers: 0 }
    }
    icons.delete(id)
    icons.set(id, entry)
    const icon = entry
    const discard = () => {
      if (icons.get(id) !== icon) return
      if (icon.src) URL.revokeObjectURL(icon.src)
      icons.delete(id)
    }
    const leave = () => {
      if (--icon.readers === 0) {
        discard()
        icon.controller.abort()
      }
    }
    icon.readers++
    // 菜单关闭不打断下载；已交给视图的共享 URL 在视图卸载前不能被容量淘汰。
    if (!menu) caller.addEventListener("abort", leave, { once: true })
    try {
      const blob = await icon.request
      icon.controller.signal.throwIfAborted()
      if (!active()) throw new KnowledgeAuthorizationError()
      if (!version.includes("?v=") || blob.size > 256 * 1024) discard()
      else if (menu && icons.get(id) === icon) icon.src ??= URL.createObjectURL(blob)
      caller.throwIfAborted()
      if (menu && icon.src) {
        icon.readers++
        caller.addEventListener("abort", () => {
          icon.readers--
          trimIcons()
        }, { once: true })
      }
      return { blob, discard, src: menu ? icon.src : undefined }
    } catch (error) {
      if (!caller.aborted || (menu && !icon.src)) {
        discard()
        if (error instanceof KnowledgeAuthorizationError && !icon.controller.signal.aborted && active() && clear(error)) notify()
      }
      throw error
    } finally {
      caller.removeEventListener("abort", leave)
      if (menu || !caller.aborted) icon.readers--
      trimIcons()
    }
  }
  function denied(owner: Owner, error: KnowledgeListAccessError) {
    // 同一分类的搜索、翻页和首页共用权限。先阻止旧请求回填，再通知订阅者，不能由通知重试。
    const prior = needsRefresh.get(owner)
    needsRefresh.set(owner, error.status)
    clearKnowledgePreviews()
    for (const id of icons.keys()) forgetIcon(id, error)
    pages.delete(owner)
    pending.delete(owner)
    controllers.get(owner)?.abort(error)
    controllers.delete(owner)
    notifyCounts()
    if (prior !== error.status) notify()
  }
  // 搜索或翻页只核对实际返回的库，不能用未命中推断撤权。只保留冲突 ID 和权限，不缓存搜索词或结果。
  function observeAccess(books: Book[]) {
    const access = new Map(books.map(book => [book.id.toLowerCase(), accessKey(book)]))
    for (const other of pending.values()) for (const [id, key] of access) other.observed.set(id, key)
    let changed = false
    for (const [owner, entry] of pages) {
      const expected = new Map<string, string>()
      for (const book of entry.page.knowledge_bases) {
        const id = book.id.toLowerCase(), next = access.get(id)
        if (next === undefined || next === accessKey(book)) continue
        expected.set(id, next)
        forgetIcon(book.id)
      }
      if (!expected.size) continue
      pages.delete(owner)
      needsRefresh.set(owner, expected)
      changed = true
    }
    if (changed) clearKnowledgePreviews()
    return changed
  }
  async function list(owner: Owner, q: string, page: number, caller: AbortSignal, source?: ListReader) {
    caller.throwIfAborted()
    if (!active() || (authorizationRequired && !source?.retry)) throw new KnowledgeAuthorizationError()
    const issue = needsRefresh.get(owner)
    if (!source?.retry && (issue === 403 || issue === 404)) throw new KnowledgeListAccessError(issue)
    const signal = AbortSignal.any([caller, signalFor(owner)])
    const learning = trackLearning()
    try {
      const result = await client.list(owner, q, page, signal)
      signal.throwIfAborted()
      if (!active()) throw new KnowledgeAuthorizationError()
      reconcileIcons(result.knowledge_bases)
      const recovered = authorizationRequired || ((issue === 403 || issue === 404) && needsRefresh.get(owner) === issue)
      authorizationRequired = false
      if (recovered) needsRefresh.delete(owner)
      const changed = observeAccess(result.knowledge_bases)
      result.knowledge_bases = learning(result.knowledge_bases)
      if (changed) notifyCounts()
      if (changed || recovered) notify(source?.reader)
      return result
    } catch (error) {
      signal.throwIfAborted()
      if (active()) {
        if (error instanceof KnowledgeListAccessError) denied(owner, error)
        else if (error instanceof KnowledgeAuthorizationError && clear(error)) notify()
      }
      throw error
    }
  }
  function read(owner: Owner, force = false) {
    if (!active()) return Promise.reject(new KnowledgeAuthorizationError())
    const running = pending.get(owner)
    if (running) return running.request
    // 失去授权时通知其他入口撤下摘要，但不能由通知自动重试同一授权。
    if (authorizationRequired && !force) return Promise.reject(new KnowledgeAuthorizationError())
    const issue = needsRefresh.get(owner)
    if (issue && !(issue instanceof Map) && !force) return Promise.reject(issue === "conflict" ? conflict() : new KnowledgeListAccessError(issue))
    const prior = pages.get(owner)
    if (prior && !force && fresh(prior)) return Promise.resolve(prior.page)
    const signal = signalFor(owner)
    const observed = new Map<string, string | undefined>()
    async function load() {
      for (let attempt = 0; attempt < 2; attempt++) {
        observed.clear()
        const learning = trackLearning(owner)
        const result = await client.list(owner, "", 1, signal)
        signal.throwIfAborted()
        if (!active()) throw new KnowledgeAuthorizationError()
        const page = { total_count: result.total_count, knowledge_bases: result.knowledge_bases.map(book => knowledgeBookSummary(book, user)) }
        // 其他分类在请求期间观察到不同权限或移除，不能直接发布迟到的摘要。只合并补读一次。
        if (page.knowledge_bases.some(book => observed.has(book.id.toLowerCase()) && observed.get(book.id.toLowerCase()) !== accessKey(book))) continue
        // 允许自动核实一次；若首页仍与刚发现的权限矛盾，等待用户主动刷新，避免选库反复触发读取。
        const expected = needsRefresh.get(owner)
        if (expected instanceof Map && (!force || expected !== issue) && page.knowledge_bases.some(book => {
          const key = expected.get(book.id.toLowerCase())
          return key !== undefined && key !== accessKey(book)
        })) {
          needsRefresh.set(owner, "conflict")
          throw conflict()
        }
        const access = new Map(page.knowledge_bases.map(book => [book.id, accessKey(book)]))
        const changed = new Set<string>()
        for (const [source, entry] of pages) for (const book of entry.page.knowledge_bases) {
          // 只有同一来源的前后两页可以比较移除；跨来源仅比较重叠记录的权限。
          if ((source === owner || access.has(book.id)) && access.get(book.id) !== accessKey(book)) changed.add(book.id)
        }
        // 没有本分类的旧版本可供比较，不能用相互矛盾的权限反复覆盖另一分类。
        const disputed = !pages.has(owner) && changed.size > 0
        if (disputed && !attempt) continue
        if (changed.size) clearKnowledgePreviews()
        for (const id of changed) forgetIcon(id)
        reconcileIcons(page.knowledge_bases)
        for (const [source, entry] of pages) {
          if (source === owner || !entry.page.knowledge_bases.some(book => changed.has(book.id))) continue
          pages.delete(source)
          if (disputed) needsRefresh.set(source, "conflict")
        }
        if (disputed) {
          needsRefresh.set(owner, "conflict")
          notify()
          throw conflict()
        }
        pending.delete(owner)
        for (const other of pending.values()) {
          for (const [id, key] of access) other.observed.set(id.toLowerCase(), key)
          for (const id of changed) if (!access.has(id)) other.observed.set(id.toLowerCase(), undefined)
        }
        const recovered = authorizationRequired || issue === 403 || issue === 404
        authorizationRequired = false
        needsRefresh.delete(owner)
        page.knowledge_bases = learning(page.knowledge_bases)
        const time = Date.now()
        pages.set(owner, { page, time })
        if (persistPreviews) saveKnowledgePreview(user, expiresAt, owner, time, page)
        if (changed.size || recovered) notify()
        return page
      }
      throw conflict()
    }
    const request = load().catch(error => {
      signal.throwIfAborted()
      if (error instanceof KnowledgeAuthorizationError) {
        if (clear(error)) notify()
      } else if (error instanceof KnowledgeReadInterrupted) {
        if (prior) prior.interrupted = true
      } else {
        clearKnowledgePreviews(owner)
        if (error instanceof KnowledgeListAccessError && (prior || issue)) denied(owner, error)
        else pages.delete(owner)
      }
      throw error
    }).finally(() => {
      if (pending.get(owner)?.request === request) pending.delete(owner)
      notifyCounts()
    })
    pending.set(owner, { request, observed })
    return request
  }
  const scope = { user, matches, active, peek, preview, settingsPreview, preloadSettings, currentPage, count, subscribeCounts, read, list, bookIcon, trackLearning, clear }
  return scope
}

export function knowledgeFirstPages(user: string, grant = accountGrant(user)) {
  // 凭据轮换即使过期时间相同也要隔离。指纹仅在当前页面内存中比较。
  if (user && !grant && current?.user !== user) return
  if (current && (current.user !== user || !current.matches(grant))) {
    current.clear(new KnowledgeAuthorizationError())
    current = undefined
  }
  if (!user || !grant?.token || grant.expiresAt <= Date.now()) return
  return current ??= createPages(user, fingerprint(grant), grant.expiresAt)
}

export function accountKnowledge(user: string) {
  const client = knowledgeClient(() => accountGrant(user)?.token, reason => {
    if (current?.user !== user) return
    const invalidated = current.clear(reason === "authorization" ? new KnowledgeAuthorizationError() : undefined)
    if (invalidated || reason === "change") notify()
  })
  return {
    ...client,
    async book(id: string, signal?: AbortSignal) {
      const learning = knowledgeFirstPages(user)?.trackLearning()
      const book = await client.book(id, signal)
      signal?.throwIfAborted()
      return learning ? learning([book])[0] : book
    },
    async bookIcon(id: string, version: string, signal: AbortSignal, menu = false) {
      const scope = knowledgeFirstPages(user)
      if (!scope) throw new KnowledgeAuthorizationError()
      return scope.bookIcon(id, version, signal, menu)
    },
    async list(owner: Owner, q: string, page: number, signal: AbortSignal, source?: ListReader) {
      const scope = knowledgeFirstPages(user)
      if (!scope) throw new KnowledgeAuthorizationError()
      return scope.list(owner, q, page, signal, source)
    },
  }
}

export type AccountKnowledge = ReturnType<typeof accountKnowledge>
