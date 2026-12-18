const endpoint = "/api/v1/skills"
export const skillPageSize = 20
// OAuth 整页回跳后仍需同步刚生效的导入；只保存失效计数，不缓存技能或凭证。
const catalogRevisionKey = "monkeyai.web.skill-catalog-revision"
let catalogRevision = 0
try {
  const saved = Number(sessionStorage.getItem(catalogRevisionKey))
  if (Number.isSafeInteger(saved) && saved > 0) catalogRevision = saved
} catch { /* 禁用存储时仍支持当前页的导入通知。 */ }
const subscribers = new Set<() => void>()
export const getSkillCatalogRevision = () => catalogRevision
export function subscribeSkillCatalog(listener: () => void) {
  subscribers.add(listener)
  return () => { subscribers.delete(listener) }
}

export type SkillTag = { id: string; name: string }
type PersonalSkill = { id: string; name: string; description?: string; name_i18n?: Record<string,string>; description_i18n?: Record<string,string>; tags?: SkillTag[]; shared_groups?: { id: string; name: string }[]; review_status?: string | null; has_effective_content?: boolean }
export type SkillPage = { skills: PersonalSkill[]; total_count: number }

export class SkillAuthorizationError extends Error {}
export class SkillAccessDeniedError extends Error {}
export class SkillImportUnconfirmedError extends Error {
  constructor() { super("未收到明确的导入结果。请先核对「我的技能」，不要重复上传。") }
}

export function skillPackageIssue(file: Pick<File, "name" | "size">) {
  if (!file.name.toLowerCase().endsWith(".zip")) return "请选择 ZIP 技能包。"
  if (!file.size) return "技能包是空文件。"
  if (file.size > 500 * 1024 * 1024) return "技能包不能超过 500 MiB。"
  return ""
}

async function requestSkills(token: string, query: string, init: RequestInit) {
  const response = await fetch(endpoint + query, {
    ...init, headers: { ...init.headers, Authorization: "Bearer " + token },
    cache: "no-store", credentials: "omit", redirect: "error",
  })
  if (!response.ok) {
    if (response.status === 401) throw new SkillAuthorizationError("工作台授权已失效，请重新授权。")
    if (init.method === "DELETE" && (response.status === 412 || response.status === 428)) throw new Error("技能版本已变化，请重新打开详情核对后再删除。")
    if (init.method === "DELETE" && response.status >= 500) throw new Error("删除结果未确认，请刷新技能列表核对。")
    if (init.method === "PUT" && response.status >= 500) throw new Error("保存结果未确认，请重新打开详情核对。")
    if (response.status === 412 || response.status === 428) throw new Error("技能版本已变化，请复制未保存的内容，重新打开详情后再编辑。")
    if (init.method === "POST" && response.status >= 500) throw new SkillImportUnconfirmedError()
    const detail = await response.json().catch(() => null)
    const message = detail?.error?.message
    if (typeof message === "string" && message.trim()) throw new Error(message.slice(0, 300))
    if (response.status === 409) throw new Error("技能导入冲突，请刷新列表后核对。")
    if (response.status === 403) throw new SkillAccessDeniedError("当前账号无权执行此操作。")
    throw new Error("技能请求失败（HTTP " + response.status + "）。")
  }
  return response
}

export type SkillSource = "team" | "mine" | "shared"

export function localSkillRows(config: unknown): SkillPage["skills"] {
  const rows = (config as { resourceSkills?: unknown } | null)?.resourceSkills
  if (!Array.isArray(rows)) return []
  return [...new Map(rows.filter(s => s && typeof s.id === "string" && s.id.startsWith("skill/local/") && typeof s.name === "string").map(s => [s.id, { id: s.id as string, name: s.name as string, description: typeof s.description === "string" ? s.description : "" }])).values()]
}

export function defaultSkillIds(config: unknown): Set<string> {
  const enabled = (config as { resourcePreferences?: { enabled?: unknown } } | null)?.resourcePreferences?.enabled
  if (!enabled || typeof enabled !== "object" || Array.isArray(enabled)) throw new Error("未能读取设备的默认技能。")
  return new Set(Object.entries(enabled).filter(([id, value]) => value === true && (id.startsWith("skill/server/") || id.startsWith("skill/local/"))).map(([id]) => id.startsWith("skill/local/") ? id : id.slice("skill/server/".length)))
}

export const untaggedSkillFilter = "untagged"

export function failedSkillPackages(config: unknown): Set<string> {
  const view = config as { server?: { skills?: unknown }; skillPackages?: unknown } | null
  const result = new Set<string>()
  if (!Array.isArray(view?.server?.skills) || !Array.isArray(view?.skillPackages)) return result
  const versions = new Map(view.server.skills.filter(s => s && s.resourceId === "skill/server/" + s.id && typeof s.version === "string" && s.version).map(s => [s.resourceId, s.version]))
  for (const p of view.skillPackages) if (p?.status === "failed" && versions.has(p.resourceId) && versions.get(p.resourceId) === p.packageVersion) result.add(p.resourceId.slice("skill/server/".length))
  return result
}

const normalizeSkillText = (s: string) => s.normalize("NFKC").trim().toLowerCase()
const variants = (v: unknown): string[] => v && typeof v === "object" ? Object.values(v).filter((s): s is string => typeof s === "string") : []
export function skillDisplayText(skill: PersonalSkill) {
  const localized = (v: PersonalSkill["name_i18n"]) => typeof v?.["zh-CN"] === "string" ? v["zh-CN"].trim() : ""
  return { title: localized(skill.name_i18n) || skill.name, description: localized(skill.description_i18n) || skill.description || "" }
}

export function skillPageReader(token: string, owner: SkillSource, signal: AbortSignal, firstPage?: () => Promise<SkillPage>) {
  const pages = new Map<string, Promise<SkillPage>>()
  return (page: number, tags: readonly string[]) => {
    signal.throwIfAborted()
    const key = JSON.stringify([page, [...tags].sort()])
    let result = pages.get(key)
    if (!result) {
      const load = page === 1 && !tags.length && firstPage ? firstPage() : listWorkspaceSkills(token, page, signal, owner, "", tags)
      result = load.catch(error => { pages.delete(key); throw error })
      pages.set(key, result)
    }
    return result
  }
}

export async function listFilteredSkills(token: string, page: number, signal: AbortSignal, owner: SkillSource, search: string, tags: string[], enabled?: Set<string>, read = skillPageReader(token, owner, signal), local: SkillPage["skills"] = [], initialDefaults?: ReadonlySet<string>): Promise<SkillPage> {
  const includeUntagged = owner === "team" && tags.includes(untaggedSkillFilter)
  const words = normalizeSkillText(search).split(/\s+/u).filter(Boolean)
  const includeLocal = owner === "mine" && local.length > 0
  if (!words.length && !enabled && !includeUntagged && !includeLocal && !initialDefaults?.size) return read(page, tags)
  const matches = new Map<string, SkillPage["skills"][number]>()
  for (let n = 1; !enabled || enabled.size > matches.size; n++) {
    signal.throwIfAborted()
    const batch = await read(n, includeUntagged ? [] : tags)
    for (const skill of includeLocal && n === 1 ? [...local, ...batch.skills] : batch.skills) {
      if (enabled && (!enabled.has(skill.id) || skill.has_effective_content === false)) continue
      if (includeUntagged && skill.tags?.length && !skill.tags.some(tag => tags.includes(tag.id))) continue
      if (words.length) {
        const fields = [skill.name, "/" + skill.name, skill.description || "", ...variants(skill.name_i18n), ...variants(skill.description_i18n), ...(owner === "team" ? skill.tags?.map(t => t.name) ?? [] : [])].map(normalizeSkillText)
        if (!words.every(word => fields.some(value => value.includes(word)))) continue
      }
      matches.set(skill.id, skill)
    }
    if (!batch.skills.length || n * skillPageSize >= batch.total_count) break
  }
  const ordered = [...matches.values()]
  if (words.length || ordered.some(skill => initialDefaults?.has(skill.id))) {
    const query = words.join(" ")
    const rank = (skill: PersonalSkill) => {
      const title = normalizeSkillText(skillDisplayText(skill).title)
      if (!query || title === query || normalizeSkillText("/" + skill.name) === query) return 0
      if (title.startsWith(query)) return 1
      if ([skill.name, ...variants(skill.name_i18n)].some(value => normalizeSkillText(value).includes(query))) return 2
      return owner === "team" && skill.tags?.some(tag => normalizeSkillText(tag.name).includes(query)) ? 3 : 4
    }
    const order = new Intl.Collator("zh-CN-u-co-pinyin", { numeric: true, sensitivity: "base" })
    const ranks = new Map(ordered.map(skill => [skill.id, rank(skill)]))
    ordered.sort((a, b) => ranks.get(a.id)! - ranks.get(b.id)! || Number(initialDefaults?.has(b.id) ?? false) - Number(initialDefaults?.has(a.id) ?? false) || order.compare(skillDisplayText(a).title, skillDisplayText(b).title) || a.id.localeCompare(b.id))
  }
  return { total_count: ordered.length, skills: ordered.slice((page - 1) * skillPageSize, page * skillPageSize) }
}

export async function readPersonalSkillContent(token: string, id: string, signal: AbortSignal) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error("技能标识无效。")
  const response = await requestSkills(token, "/" + id + "/manifest", { signal })
  const data = await response.json()
  const draft = typeof data?.draft?.content === "string"
  const content = draft ? data.draft.content : data?.content
  if (typeof content !== "string") throw new Error("未能读取技能正文。")
  const etag = response.headers.get("ETag")
  const name = data.draft?.name ?? data.name, description = data.draft?.description ?? data.description
  return { content: content as string, draft, ...(typeof name === "string" ? { name } : {}), ...(typeof description === "string" ? { description } : {}), ...(etag && /^"[1-9][0-9]*"$/.test(etag) ? { etag } : {}), ...(data.has_effective_content === false && draft && data.id === id ? { unpublished: true } : {}) }
}

export async function saveSkillContent(token: string, id: string, before: Awaited<ReturnType<typeof readPersonalSkillContent>>, content: string, metadata?: { name: string; description: string }) {
  if (!/^[a-f0-9-]{36}$/i.test(id) || (!before.etag && !before.unpublished)) throw new Error("无法确认技能版本，请刷新后再编辑。")
  const response = await requestSkills(token, "/" + id, {
    method: "PUT", headers: { "Content-Type": "application/json", ...(before.etag ? { "If-Match": before.etag } : {}) }, body: JSON.stringify({ content, ...metadata }),
  })
  const data = await response.json().catch(() => null)
  if (response.status === 202 && data?.approval_id) return "修改已提交审核，尚未生效。"
  if (response.status !== 200 || data?.id !== id) throw new Error("保存结果未确认，请重新打开详情核对。")
  invalidateSkillCatalog()
  return "技能已更新。"
}

export function invalidateSkillCatalog() {
  catalogRevision++
  try { sessionStorage.setItem(catalogRevisionKey, String(catalogRevision)) } catch { /* 仅使用内存。 */ }
  for (const notify of subscribers) notify()
}

export async function deletePersonalSkill(token: string, id: string, etag: string) {
  if (!/^[a-f0-9-]{36}$/i.test(id) || !/^"[1-9][0-9]*"$/.test(etag)) throw new Error("无法确认技能版本。")
  const response = await requestSkills(token, "/" + id, { method: "DELETE", headers: { "If-Match": etag } })
  if (response.status !== 204) throw new Error("删除结果未确认，请刷新技能列表核对。")
  invalidateSkillCatalog()
}

function validTags(value: unknown): value is SkillTag[] {
  return Array.isArray(value) && value.every(tag => tag && typeof tag.id === "string" && typeof tag.name === "string")
}

export async function listSkillTags(token: string, signal: AbortSignal): Promise<SkillTag[]> {
  const response = await requestSkills(token, "/tags", { signal })
  const data = await response.json()
  if (!validTags(data?.tags)) throw new Error("标签目录格式无效。")
  return data.tags
}

export async function listWorkspaceSkills(token: string, page: number, signal: AbortSignal, owner: SkillSource, search: string, tags: readonly string[] = []): Promise<SkillPage> {
  const params = new URLSearchParams({ owner, page: String(page), page_size: String(skillPageSize) })
  if (search.trim()) params.set("q", search.trim())
  if (owner === "team") for (const id of tags) params.append("tag_ids", id)
  const response = await requestSkills(token, "?" + params, { signal })
  const data = await response.json()
  if (!isSkillPage(data)) throw new Error("技能列表格式无效，请刷新后重试。")
  return data
}

export function isSkillPage(data: Partial<SkillPage> | null | undefined): data is SkillPage {
  return Array.isArray(data?.skills) && Number.isSafeInteger(data.total_count) && data.total_count! >= 0 &&
    data.skills.every(s => s && typeof s.id === "string" && typeof s.name === "string" && (s.description == null || typeof s.description === "string") && (s.tags == null || validTags(s.tags)))
}

export async function importPersonalSkill(token: string, file: File, replace?: { id: string; etag: string }) {
  const issue = skillPackageIssue(file)
  if (issue) throw new Error(issue)
  if (replace && (!/^[a-f0-9-]{36}$/i.test(replace.id) || !/^"[1-9][0-9]*"$/.test(replace.etag))) throw new Error("无法确认技能版本。")
  const body = new FormData()
  body.set("package", file)
  let response: Response
  try { response = replace ? await requestSkills(token, "/" + replace.id + "/package", { method: "PUT", headers: { "If-Match": replace.etag }, body }) : await requestSkills(token, "", { method: "POST", body }) }
  catch (reason) {
    if (reason instanceof TypeError) throw new SkillImportUnconfirmedError()
    throw reason
  }
  const data = await response.json().catch(() => null)
  if (response.status === 202 && typeof data?.approval_id === "string") {
    return "已提交审核，尚未生效。审核单号：" + data.approval_id
  }
  if ((replace ? response.status === 200 && data?.id === replace.id : response.status === 201) && typeof data?.id === "string" && data.id && typeof data?.name === "string" && data.name.trim()) {
    invalidateSkillCatalog()
    return (replace ? "已替换技能包：“" : "已导入技能“") + data.name + "”。"
  }
  throw new SkillImportUnconfirmedError()
}
