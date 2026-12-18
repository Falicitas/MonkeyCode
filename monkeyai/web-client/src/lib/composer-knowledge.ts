import type { DeviceChannel } from "./device-connection"
import { deviceSkillLibrary } from "./device-skill-library.ts"
import { knowledgeIds, knowledgeSelectionLimit, sameKnowledge, type KnowledgeChange, type KnowledgeEdit, type KnowledgeScope } from "./device-knowledge.ts"
import { accountKnowledge, knowledgeBookSummary, knowledgeFirstPages, knowledgeRevision } from "./knowledge-first-pages.ts"
import { knowledgePageSize, KnowledgeAuthorizationError, type Book } from "./knowledge.ts"

export type ComposerKnowledge = {
  user: string
  choices?: string[]
  sendIssue: string
  onChange: (scope: KnowledgeScope, next: KnowledgeEdit) => Promise<void>
}

// 只拦截本次连接中尚未确认的选库修改；普通对话不以目录或技能加载成功为前提。
export function knowledgeSendIssue(library: ReturnType<typeof deviceSkillLibrary> | undefined, session: string, interrupted: ReadonlySet<string>) {
  if (!session) return ""
  if (interrupted.has(session)) return "选库结果未确认。恢复设备连接和授权后，请在「＋ → 知识库」核对。"
  const state = library?.knowledge(session, "")
  if (state?.saving) return "正在保存知识库选择，请稍后发送。"
  return state?.review ? "选库修改未获确认，请在「＋ → 知识库」刷新核对后再发送。" : ""
}

export function availableBook(book?: Book) {
  return book?.enabled === true && book.has_effective_content !== false && book.permissions?.can_read === true
}

export function knowledgeLimitIssue(scope: KnowledgeScope, inherited: boolean, books?: ReadonlyMap<string, Book>) {
  if (scope.ids.length <= knowledgeSelectionLimit) return ""
  // 设备会过滤失效的默认项。专家代为授权的库可能不在账号目录里，只按能确认的下限拦截。
  const count = inherited ? scope.ids.filter(id => availableBook(books?.get(id))).length : scope.ids.length
  if (count <= knowledgeSelectionLimit) return ""
  return "含专家必选项最多可选 " + knowledgeSelectionLimit + " 个知识库，请至少移除 " + (count - knowledgeSelectionLimit) + " 个非必选项。"
}

export function unavailablePersonalBindings(scope?: KnowledgeScope, books?: ReadonlyMap<string, Book>) {
  if (!scope || scope.session || !books) return []
  return scope.independent.filter(id => scope.required.includes(id) && !availableBook(books.get(id)))
}

// 设备逐项校验完整替换后的范围。只按已核实的全部选择移除失效项，不能按当前搜索页或专家库的账号可见性删减。
export function knowledgeAfterCleanup(scope?: KnowledgeScope, books?: ReadonlyMap<string, Book>) {
  if (!scope || !books) return
  const kept = scope.ids.filter(id => scope.required.includes(id) || availableBook(books.get(id)))
  return kept.length === scope.ids.length ? undefined : kept
}

// 草稿只核实当前账号可用的库，不能把专家代为授权的库判为失效。已有会话的选中数由设备确认。
export function knowledgeSelectionSummary(scope?: KnowledgeScope, books?: ReadonlyMap<string, Book>) {
  const total = scope?.ids.length ?? 0
  const unavailable = total - (knowledgeAfterCleanup(scope, books)?.length ?? total)
  let hiddenRequired = 0, disabledRequired = 0
  if (books && scope) for (const id of scope.required) {
    const book = books.get(id)
    if (!book) hiddenRequired++
    else if (!availableBook(book)) disabledRequired++
  }
  const available = total - unavailable - hiddenRequired - disabledRequired
  const show = total > 0 && (!!scope?.session || !!books)
  const partial = !scope?.session && available < total
  const badge = !show ? "" : partial ? available + "/" + total : String(total)
  const label = !show ? "" : "已选 " + total + " 个" + (partial ? " · 账号可用 " + available + " 个" : "")
  return { badge, label, unavailable, hiddenRequired, disabledRequired }
}

// 仅在同一次菜单里复用刚勾选的行和上次核实的选项。首页换版或授权变化后不能继续用。
export function pickerBookHints(user: string) {
  const account = knowledgeFirstPages(user), revision = knowledgeRevision()
  let first = account?.peek("all")
  let selected = new Map<string, Book>()
  let added: Book | undefined
  function clear() {
    selected = new Map()
    added = undefined
  }
  return {
    clear,
    // “只看已选”取消一项时，其余行还在本次核对范围内。只供显示，不替代重新核对。
    preview(ids: string[]) {
      const page = account?.preview("all")
      if (!page?.ready || page.page !== first || revision !== knowledgeRevision()) return
      const remaining = new Map<string, Book>()
      for (const id of ids) {
        const book = selected.get(id)
        if (!book || !availableBook(book)) return
        remaining.set(id, book)
      }
      return remaining
    },
    forList() {
      const page = account?.peek("all")
      return (book: Book) => {
        if (!page || page !== account?.peek("all") || !availableBook(book)) return
        if (page !== first) { first = page; clear() }
        added = knowledgeBookSummary(book, user)
      }
    },
    take(page: object) {
      const books = selected
      if (added) books.set(added.id.toLowerCase(), added)
      clear()
      if (page === first && revision === knowledgeRevision()) return books
    },
    keep(page: object, books: ReadonlyMap<string, Book>) {
      const current = account?.peek("all")
      if (page !== current || revision !== knowledgeRevision()) return
      first = current
      selected = new Map([...books].filter(([, book]) => availableBook(book)))
    },
  }
}

// 只解析当前范围的摘要；未发布、未授权项不暴露名称。停用项保留用于取消选择。
export async function selectedBooks(user: string, ids: string[], signal: AbortSignal, force = false, hints?: ReturnType<typeof pickerBookHints>) {
  const remaining = new Set(ids)
  const books = new Map<string, Book>()
  if (!remaining.size) return books
  const first = knowledgeFirstPages(user)
  if (!first) throw new KnowledgeAuthorizationError()
  const client = accountKnowledge(user)
  const seen = new Set<string>()
  let revision: number | undefined
  // 首页与设置共享。切换设备或关闭选择器时只停止本次等待，不中断其他入口。
  const load = async (page: number) => {
    signal.throwIfAborted()
    if (page > 1) return client.list("all", "", page, signal)
    let abort: () => void
    const stopped = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener("abort", abort, { once: true })
    })
    try { return await Promise.race([first.read("all", force), stopped]) }
    finally { signal.removeEventListener("abort", abort!) }
  }
  let total: number | undefined
  let firstPage: object | undefined
  for (let page = 1; remaining.size; page++) {
    const loaded = await load(page)
    signal.throwIfAborted()
    if (!first.active()) throw new KnowledgeAuthorizationError()
    // 首页刷新本身可能发现撤权并通知订阅者。以仍在缓存中的本次结果作为跨页核对起点。
    const result = page === 1 ? first.currentPage("all", loaded) : loaded
    if (!result || (page > 1 && (revision !== knowledgeRevision() || result.total_count !== total)))
      throw new Error("知识库目录已变化，请刷新后核对。")
    revision = knowledgeRevision()
    total = result.total_count
    for (const book of result.knowledge_bases) {
      const id = book.id.toLowerCase()
      // 目录重排时总数可能不变。任一库跨页重复，都可能挤掉尚未核对的选择。
      if (seen.has(id)) throw new Error("知识库目录已变化，请刷新后核对。")
      seen.add(id)
      if (remaining.delete(id) && book.permissions?.can_read === true && book.has_effective_content !== false)
        books.set(id, page === 1 ? book : knowledgeBookSummary(book, user))
    }
    if (page === 1) {
      firstPage = result
      const recent = hints?.take(result)
      if (!force && recent && total - knowledgePageSize >= remaining.size && [...remaining].every(id => recent.has(id))) {
        for (const id of remaining) books.set(id, recent.get(id)!)
        break
      }
    }
    if (page * knowledgePageSize >= total) break
  }
  if (firstPage) hints?.keep(firstPage, books)
  return books
}

// 未编辑时省略变更，由设备继承并核验默认范围。专家自动关联项也交由设备绑定，
// 其中可能包含仅通过专家授权、账号目录不可见的库，不能写成用户独立选择。
export async function bindDraftKnowledge(ch: DeviceChannel, user: string, expert: string, choices: string[] | undefined,
  current: () => boolean): Promise<KnowledgeChange | undefined> {
  let inherited: KnowledgeScope | undefined
  if (choices === undefined) {
    // 常规继承不增加请求。只有设备已报告默认与必选的并集超限，才额外核实可用数。
    if (!expert || !ch.canWrite || !ch.skillConfig) return
    const view = deviceSkillLibrary(ch).knowledge("", expert)
    if (view.loading || !view.scope || view.scope.ids.length <= knowledgeSelectionLimit) return
    inherited = view.scope
  }
  const ids = inherited?.ids ?? knowledgeIds(choices)
  if (!ids || !ch.canWrite || !ch.skillConfig) throw new Error("请先在「＋ → 知识库」中核对设备授权和选择。")
  const check = () => {
    if (!current() || ch.connectionSignal?.aborted || !ch.canWrite || !ch.skillConfig) throw new Error("草稿或设备连接已变化。")
  }
  check()
  if (ids.length) {
    const library = deviceSkillLibrary(ch)
    const before = inherited ?? (expert ? await library.draftKnowledgeForSend(expert, ids) : undefined)
    check()
    if (expert && !before) throw new Error("未能确认专家关联的知识库，请刷新后核对。")
    const limit = before && !inherited && knowledgeLimitIssue(before, false)
    if (limit) throw new Error(limit)
    const timeout = AbortSignal.timeout(15_000)
    const signal = ch.connectionSignal ? AbortSignal.any([ch.connectionSignal, timeout]) : timeout
    const books = await selectedBooks(user, ids, signal, true).catch(error => {
      if (timeout.aborted) throw new Error("核对知识库超时，请检查网络后重试。")
      check()
      throw error
    })
    check()
    if (before) {
      const latest = library.knowledge("", expert, choices)
      if (latest.loading || !sameKnowledge(latest.scope, before)) throw new Error("专家关联的知识库已变化，请核对后再发送。")
    }
    if (inherited) {
      const issue = knowledgeLimitIssue(inherited, true, books)
      if (issue) throw new Error(issue)
      return
    }
    if (unavailablePersonalBindings(before, books).length)
      throw new Error("部分专家必选库无法以个人身份使用，请在「＋ → 知识库」中选择「仅保留专家绑定」。")
    if (ids.some(id => !availableBook(books.get(id)))) throw new Error("有知识库已停用或无权访问，请在「＋ → 知识库」中移除。")
  }
  return { kind: "knowledge_selection", ids }
}
