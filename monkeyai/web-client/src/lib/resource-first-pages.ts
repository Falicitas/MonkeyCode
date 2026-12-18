import type { Connector } from "./workspace-connectors"
import type { CatalogItem } from "./workspace-experts"
import type { Rule } from "./workspace-rules"
import { resourceImages } from "./resource-images.ts"

type Data = { connector: Connector; expert: CatalogItem; rule: Rule }
export type ResourceKind = keyof Data
export type FirstPage<T> = { firstOnly?: boolean; total?: number; seed?: T[] }
type Load<T> = (signal: AbortSignal, options: FirstPage<T>) => Promise<T[]>
type Grant = { token: string; expiresAt: number }
const storageKey = "monkeyai.web.resource-first-pages.v1"
const kinds: ResourceKind[] = ["connector", "expert", "rule"]
const fresh = 15000,
  maxAge = 300000
let current: ReturnType<typeof create> | undefined

function temporaryImage(blob: Blob, caller: AbortSignal) {
  caller.throwIfAborted()
  const url = URL.createObjectURL(blob)
  caller.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true })
  return { blob, url, discard: () => {} }
}

export async function resourceImage(
  getToken: () => string | undefined,
  kind: ResourceKind,
  id: string,
  version: string | undefined,
  caller: AbortSignal,
  load: (signal: AbortSignal) => Promise<Blob>
) {
  caller.throwIfAborted()
  const token = getToken()
  const scope = token && current?.owns(token) ? current : undefined
  if (!scope || !version) return temporaryImage(await load(caller), caller)
  if (!scope.valid()) throw new Error("工作台授权已变化。")
  const { src: url, blob, discard } = await scope.images.read(kind + ":" + id, version, load, caller)
  caller.throwIfAborted()
  if (!scope.valid() || getToken() !== token) throw new Error("工作台授权已变化。")
  return { blob, url, discard }
}

// 持久层只允许首屏展示摘要。即使浏览器存储被修改，也不恢复权限、正文、分享对象、凭证和 URL。
function summary(item: CatalogItem & Connector, user: string) {
  const name = item.name_i18n?.["zh-CN"] || item.name
  if (
    typeof name !== "string" ||
    !name ||
    typeof item.id !== "string" ||
    !item.id ||
    !["user", "system"].includes(item.ownership_type)
  )
    throw new Error("无效的目录摘要")
  return {
    id: item.id,
    name,
    ownership_type: item.ownership_type,
    ...(item.user?.id === user && { user: { id: user } }),
    ...(typeof item.has_effective_content === "boolean" && { has_effective_content: item.has_effective_content }),
    ...(typeof item.required === "boolean" && { required: item.required, content: "" }),
    ...(["none", "independent", "centralized"].includes(item.authorization_mode ?? "") && {
      authorization_mode: item.authorization_mode,
    }),
    ...(item.review_status === "pending" || item.review_status === "rejected"
      ? { review_status: item.review_status }
      : {}),
  }
}
// 仅在当前授权的短时内存窗口复用列表呈现所需的字段，剔除服务配置、原始网关、共享名单及详情。
function visible<T extends CatalogItem & Connector>(item: T, kind: ResourceKind): T {
  const {
    id,
    name,
    description,
    name_i18n,
    description_i18n,
    ownership_type,
    user,
    has_effective_content,
    review_status,
    reason,
    approval_id,
    avatar_path,
    icon_path,
    authorization_mode,
    authorization_status,
    authorization_method,
    connection_status,
    auth_header_name,
    required,
  } = item
  return {
    id,
    name,
    description,
    name_i18n,
    description_i18n,
    ownership_type,
    user: user && { id: user.id, name: user.name, email: user.email },
    has_effective_content,
    review_status,
    reason,
    approval_id,
    tags: item.tags?.map(({ id, name }) => ({ id, name })),
    sharedUserCount: item.shared_users?.length ?? item.sharedUserCount,
    sharedGroupCount: item.shared_groups?.length ?? item.sharedGroupCount,
    ...(kind === "expert" && {
      avatar_path,
      slug: item.slug,
      available: item.available,
      issues: item.issues?.map(({ code }) => ({ code })) ?? [],
    }),
    ...(kind === "rule" && { required, content: item.content }),
    ...(kind === "connector" && {
      icon_path,
      authorization_mode,
      authorization_method,
      authorization_status,
      connection_status,
      auth_header_name,
      credentials: item.credentials?.map(
        ({
          id,
          name,
          revision,
          authorization_status,
          connection_status,
          created_at,
          last_checked_at,
          header_names,
          mcp_gateway,
          gatewayAvailable,
        }) => ({
          id,
          name,
          revision,
          authorization_status,
          connection_status,
          created_at,
          last_checked_at,
          header_names,
          gatewayAvailable: !!mcp_gateway?.url || gatewayAvailable === true,
        })
      ),
    }),
  } as T
}
function create(user: string, grant: Grant) {
  const images = resourceImages()
  type Entry = { time: number; items: CatalogItem[] }
  const saved = new Map<ResourceKind, Entry>()
  const pages = new Map<ResourceKind, ReturnType<typeof directory>>()
  const identity = {}
  const valid = () => current?.identity === identity && grant.expiresAt > Date.now()
  try {
    const cache = JSON.parse(sessionStorage.getItem(storageKey) || "null")
    if (cache?.user === user && cache.expiresAt === grant.expiresAt)
      for (const kind of kinds) {
        const entry = cache.pages?.[kind]
        if (entry && Number.isFinite(entry.time) && Array.isArray(entry.items) && entry.items.length <= 100)
          saved.set(kind, { time: entry.time, items: entry.items.map((v: CatalogItem) => summary(v, user)) })
      }
  } catch {
    /* 存储不可用或损坏时仅使用内存。 */
  }
  function persist() {
    try {
      sessionStorage.setItem(
        storageKey,
        JSON.stringify({ user, expiresAt: grant.expiresAt, pages: Object.fromEntries(saved) })
      )
    } catch {
      /* 禁用存储时仍能正常查看。 */
    }
  }
  function directory<T extends CatalogItem>(kind: ResourceKind) {
    // 摘要不落盘图片路径；目录重新校验期间只展示本次授权已加载的图片。
    const versions = new Map<string, string>()
    let recent: { items: T[]; time: number; total: number; complete: boolean } | undefined
    let pending: Promise<T[]> | undefined,
      controller: AbortController | undefined,
      expiry: ReturnType<typeof setTimeout> | undefined
    function clear() {
      versions.clear()
      controller?.abort()
      controller = undefined
      pending = undefined
      recent = undefined
      clearTimeout(expiry)
      saved.delete(kind)
    }
    function peek() {
      if (!valid()) return
      const age = Date.now() - (recent?.time ?? 0)
      if (recent && age >= 0 && age < fresh) return recent.items
      const entry = saved.get(kind)
      if (!entry || Date.now() < entry.time || Date.now() - entry.time >= maxAge) return
      if (!versions.size) return entry.items as T[]
      return entry.items.map(item => {
        const version = versions.get(item.id)
        if (!version || !images.has(kind + ":" + item.id, version)) return item
        return { ...item, [kind === "expert" ? "avatar_path" : "icon_path"]: version }
      }) as T[]
    }
    function read(load: Load<T>, firstOnly = false): Promise<T[]> {
      if (!valid()) return Promise.reject(new Error("工作台授权已变化。"))
      if (pending) return firstOnly ? pending : pending.then(() => read(load))
      const age = Date.now() - (recent?.time ?? 0),
        prior = recent && age >= 0 && age < fresh ? recent : undefined
      if (prior && (firstOnly || prior.complete)) return Promise.resolve(prior.items)
      const options: FirstPage<T> = { firstOnly, seed: prior?.items, total: prior?.total }
      const job = new AbortController()
      controller = job
      const timeout = setTimeout(() => job.abort(), Math.min(grant.expiresAt - Date.now(), 40000))
      pending = load(job.signal, options)
        .then((rows) => {
          job.signal.throwIfAborted()
          if (!valid() || job !== controller) throw new Error("目录已失效。")
          const time = Date.now(),
            total = options.total ?? rows.length,
            items = rows.map((item) => visible(item, kind))
          recent = { items, time, total, complete: !firstOnly || total <= 100 }
          clearTimeout(expiry)
          expiry = setTimeout(
            () => {
              recent = undefined
            },
            Math.min(fresh, grant.expiresAt - time)
          )
          ;(expiry as unknown as { unref?: () => void }).unref?.()
          const first = items.slice(0, 100)
          versions.clear()
          for (const item of first) {
            const version = kind === "expert" ? item.avatar_path : (item as Connector).icon_path
            if (version) versions.set(item.id, version)
          }
          saved.set(kind, { time, items: first.map((v) => summary(v, user)) })
          persist()
          return items
        })
        .catch((error) => {
          if (job === controller) {
            recent = undefined
            saved.delete(kind)
            persist()
          }
          throw error
        })
        .finally(() => {
          clearTimeout(timeout)
          if (job === controller) {
            pending = undefined
            controller = undefined
          }
        })
      return pending
    }
    return { read, peek, clear }
  }
  return {
    identity,
    valid,
    images,
    matches: (u: string, g: Grant) => u === user && g.token === grant.token && g.expiresAt === grant.expiresAt,
    owns: (token: string) => token === grant.token,
    for<K extends ResourceKind>(kind: K) {
      let result = pages.get(kind)
      if (!result) {
        result = directory(kind)
        pages.set(kind, result)
      }
      return result as ReturnType<typeof directory<Data[K]>>
    },
    invalidate(kind?: ResourceKind) {
      if (!kind) images.clear()
      for (const key of kinds)
        if (!kind || key === kind) {
          pages.get(key)?.clear()
          saved.delete(key)
        }
      persist()
    },
  }
}
export function resourceFirstPages(user: string, grant: Grant) {
  if (current && !current.matches(user, grant)) clearResourceFirstPages()
  return (current ??= create(user, grant))
}
export function clearResourceFirstPages() {
  current?.invalidate()
  current = undefined
  try {
    sessionStorage.removeItem(storageKey)
  } catch {
    /* 无存储权限。 */
  }
}
export function invalidateResourcePages(token: string, kind?: ResourceKind) {
  if (current?.owns(token)) current.invalidate(kind)
}
export function invalidateResourceImage(token: string, kind: ResourceKind, id: string) {
  if (current?.owns(token)) current.images.invalidate(kind + ":" + id)
}
