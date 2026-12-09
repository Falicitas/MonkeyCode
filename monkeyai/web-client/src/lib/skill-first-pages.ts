import { getSkillCatalogRevision, isSkillPage, listWorkspaceSkills, SkillAccessDeniedError, SkillAuthorizationError, type SkillPage, type SkillSource } from "./workspace-skills.ts"

type Grant = { token: string; expiresAt: number }
const sources = ["team", "mine", "shared"] as const
const storageKey = "monkeyai.web.skill-first-pages.v1"
let current: ReturnType<typeof createCache> | undefined

function createCache(user: string, grant: Grant) {
  const revision = getSkillCatalogRevision()
  const controller = new AbortController()
  type Entry = { time: number; page: SkillPage }
  const pages: Partial<Record<SkillSource, Entry>> = {}
  const pending = new Map<SkillSource, Promise<SkillPage>>()
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) || "null")
    if (saved?.user === user && saved.expiresAt === grant.expiresAt && saved.revision === revision) {
      for (const source of sources) {
        const entry = saved.pages?.[source]
        if (entry && Number.isFinite(entry.time) && isSkillPage(entry.page)) pages[source] = entry
      }
    }
  } catch { /* 浏览器未开放存储时仍使用内存缓存。 */ }
  function persist() {
    // 仅保存目录展示信息；不持久化凭据、技能正文、分享名单或设备偏好。
    try {
      const summaries = Object.fromEntries(Object.entries(pages).map(([source, { time, page }]) => [source, { time, page: {
        total_count: page.total_count, skills: page.skills.map(({ id, name, description, name_i18n, description_i18n, tags, review_status, has_effective_content }) => ({
          id, name, description, name_i18n, description_i18n, tags: tags?.map(({ id, name }) => ({ id, name })), review_status, has_effective_content,
        })),
      } }]))
      sessionStorage.setItem(storageKey, JSON.stringify({ user, expiresAt: grant.expiresAt, revision, pages: summaries }))
    } catch { /* 存储空间不足不影响浏览。 */ }
  }
  function peek(source: SkillSource) {
    const entry = pages[source]
    return entry && !controller.signal.aborted && grant.expiresAt > Date.now() && Date.now() - entry.time < 300_000 ? entry.page : null
  }
  function read(source: SkillSource, force = false) {
    const inflight = pending.get(source)
    if (inflight) return inflight
    const previous = peek(source)
    if (!force && previous && Date.now() - pages[source]!.time < 15_000) return Promise.resolve(previous)
    const load = listWorkspaceSkills(grant.token, 1, controller.signal, source, "").then(page => {
      controller.signal.throwIfAborted()
      pages[source] = { time: Date.now(), page }; persist(); return page
    }).catch(error => {
      if (!controller.signal.aborted && (error instanceof SkillAuthorizationError || error instanceof SkillAccessDeniedError)) { delete pages[source]; persist() }
      throw error
    }).finally(() => pending.delete(source))
    pending.set(source, load)
    return load
  }
  return { user, token: grant.token, expiresAt: grant.expiresAt, revision, controller, peek, read }
}

export function clearSkillFirstPages() {
  current?.controller.abort(); current = undefined
  try { sessionStorage.removeItem(storageKey) } catch { /* 存储不可用。 */ }
}

export function skillFirstPages(user: string, grant: Grant) {
  if (current && (current.user !== user || current.token !== grant.token || current.expiresAt !== grant.expiresAt || current.revision !== getSkillCatalogRevision())) clearSkillFirstPages()
  return current ??= createCache(user, grant)
}
