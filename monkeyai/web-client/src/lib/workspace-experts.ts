import {
  publishedResourceETag,
  workspaceResourceClient,
  ConnectorRefreshRequired as RefreshRequired,
  WorkspaceAuthError,
  type Connector,
} from "./workspace-connectors.ts"
import { invalidateSkillCatalog } from "./workspace-skills.ts"
import type { Step } from "./expert-package.ts"
import type { FirstPage } from "./resource-first-pages"

export { RefreshRequired, WorkspaceAuthError }
export const groups = { team: "团队", mine: "我创建的", shared: "他人分享" }
export type Source = keyof typeof groups
export const resources = { skills: "技能", rules: "规则", connectors: "连接器", kb: "知识库" }
export type Kind = keyof typeof resources
export const knowledgeConnector = "c7b5d0e2-4a1f-4f3e-9b2a-0d6e8c5f1a73"
export type CatalogItem = Pick<
  Connector,
  | "id"
  | "name"
  | "description"
  | "ownership_type"
  | "name_i18n"
  | "description_i18n"
  | "user"
  | "has_effective_content"
  | "tags"
  | "review_status"
  | "reason"
  | "approval_id"
  | "shared_groups"
  | "shared_users"
  | "sharedUserCount"
  | "sharedGroupCount"
> & {
  avatar_path?: string
  available?: boolean
  issues?: { code: string }[]
  version?: string
  enabled?: boolean
  permissions?: { can_read?: boolean }
  content?: string
  required?: boolean
  package_sha256?: string
  slug?: string
  command_name?: string
}
export type Dependency = {
  connector_id: string
  required: boolean
  tool_allowlist: string[]
  tool_denylist: string[]
}
export type ExpertForm = {
  name: string
  description: string
  prompt: string
  skill_ids: string[]
  rule_ids: string[]
  knowledge_base_ids: string[]
  connectors: Dependency[]
  avatar?: string | null
}
export type ExpertEdit = {
  id: string
  owner: string
  etag?: string
  approval?: string
  publishedName?: string
  avatarPath?: string
  avatarDraft?: boolean
  form: ExpertForm
  review?: string
  reason?: string
}
export const emptyExpert = (): ExpertForm => ({
  name: "",
  description: "",
  prompt: "",
  skill_ids: [],
  rule_ids: [],
  knowledge_base_ids: [],
  connectors: [],
})
export function category(item: CatalogItem, user: string): Source {
  return item.ownership_type === "system"
    ? "team"
    : item.ownership_type === "user" && user && item.user?.id === user
      ? "mine"
      : "shared"
}
export const title = (item: CatalogItem) => item.name_i18n?.["zh-CN"]?.trim() || item.name
export const description = (item: CatalogItem) => item.description_i18n?.["zh-CN"]?.trim() || item.description || ""
const normalize = (s: string) => s.normalize("NFKC").toLocaleLowerCase().trim()
const compare = new Intl.Collator("zh-CN-u-co-pinyin", { numeric: true, sensitivity: "base" }).compare
export function matches(item: CatalogItem, query: string, hidden = false) {
  const fields = [
    item.name,
    item.description,
    item.slug,
    item.command_name,
    ...Object.values(item.name_i18n ?? {}),
    ...Object.values(item.description_i18n ?? {}),
    ...(item.ownership_type === "system" ? (item.tags?.map((t) => t.name) ?? []) : []),
    hidden ? "" : item.user?.name,
  ]
    .filter((x): x is string => typeof x === "string")
    .map(normalize)
  return normalize(query)
    .split(/\s+/u)
    .every((word) => fields.some((s) => s.includes(word)))
}
export function groupExperts(items: CatalogItem[], user: string, query: string, tags: string[], hidden: boolean) {
  const result: Record<Source, CatalogItem[]> = { team: [], mine: [], shared: [] }
  const needle = normalize(query)
  const score = (item: CatalogItem) => {
    const name = normalize(title(item))
    return name === needle ? 0 : name.startsWith(needle) ? 1 : name.includes(needle) ? 2 : 3
  }
  for (const item of items) {
    const key = category(item, user)
    if (!matches(item, needle, hidden)) continue
    if (
      key === "team" &&
      tags.length &&
      !(item.tags?.length ? item.tags.some((tag) => tags.includes(tag.id)) : tags.includes("untagged"))
    )
      continue
    result[key].push(item)
  }
  for (const bucket of Object.values(result))
    bucket.sort((a, b) => score(a) - score(b) || compare(title(a), title(b)) || compare(a.id, b.id))
  return result
}
export function issueText(code: string) {
  switch (code) {
    case "knowledge_access_missing":
      return "部分知识库无访问权限"
    case "skill_disabled":
      return "关联技能不可用"
    case "rule_missing":
      return "关联规则不可用"
    case "missing_connector":
      return "关联连接器不可用"
    case "authorization_required":
      return "关联连接器需要授权"
    case "credential_selection_required":
      return "请为关联连接器选择凭证"
    default:
      return "部分关联资源不可用"
  }
}
function object(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v)
}
function idOf(v: unknown): string {
  if (typeof v !== "string" || !/^[\w-]+$/.test(v)) throw new Error("资源标识无效，请刷新目录。")
  return v
}
function strings(v: unknown): string[] {
  if (v == null) return []
  if (!Array.isArray(v) || v.some((s) => typeof s !== "string")) throw new Error("资源关联信息不完整。")
  return v
}
function dependency(v: unknown): Dependency {
  if (!object(v) || (v.required != null && typeof v.required !== "boolean")) throw new Error("无法读取连接器限制。")
  return {
    connector_id: idOf(v.connector_id),
    required: v.required !== false,
    tool_allowlist: strings(v.tool_allowlist),
    tool_denylist: strings(v.tool_denylist),
  }
}
function checkedItem(v: unknown): CatalogItem {
  if (
    !object(v) ||
    typeof v.name !== "string" ||
    (v.description != null && typeof v.description !== "string") ||
    (v.tags != null &&
      (!Array.isArray(v.tags) || v.tags.some((t) => typeof t?.id !== "string" || typeof t.name !== "string")))
  )
    throw new Error("资源目录格式无效。")
  idOf(v.id)
  for (const i18n of [v.name_i18n, v.description_i18n])
    if (i18n != null && (!object(i18n) || Object.values(i18n).some((s) => typeof s !== "string")))
      throw new Error("资源名称格式无效。")
  if (v.issues != null && (!Array.isArray(v.issues) || v.issues.some((x) => typeof x?.code !== "string")))
    throw new Error("资源状态格式无效。")
  return v as CatalogItem
}
export function expertInput(draft: ExpertForm, original?: ExpertForm) {
  if (!draft.name.trim() || !draft.prompt.trim()) throw new Error("请填写专家名称和角色设定。")
  if (draft.knowledge_base_ids.length > 50) throw new Error("最多选择 50 个知识库。")
  const fields = {
    name: draft.name.trim(),
    description: draft.description,
    prompt: draft.prompt,
    skill_ids: draft.skill_ids,
    rule_ids: draft.rule_ids,
    knowledge_base_ids: draft.knowledge_base_ids,
    connectors: draft.connectors.map(dependency),
    avatar: draft.avatar,
  }
  for (const ids of [
    fields.skill_ids,
    fields.rule_ids,
    fields.knowledge_base_ids,
    fields.connectors.map((c) => c.connector_id),
  ]) {
    if (new Set(ids.map(idOf)).size !== ids.length) throw new Error("请移除重复的关联资源。")
  }
  return Object.fromEntries(
    Object.entries(fields).filter(
      ([key, value]) =>
        value !== undefined &&
        (!original || key === "name" || JSON.stringify(value) !== JSON.stringify(original[key as keyof ExpertForm]))
    )
  )
}
export function resourceReader(request: ReturnType<typeof workspaceResourceClient>["request"], owner: string) {
  async function read(path: string, signal: AbortSignal) {
    const res = await request(path, signal)
    const data: unknown = await res.json().catch(() => null)
    signal.throwIfAborted()
    if (!object(data)) throw new Error("未能读取资源，请重试。")
    return { data, etag: res.headers.get("ETag") ?? undefined }
  }
  async function catalog(
    kind: Kind | "experts",
    signal: AbortSignal,
    personal = false,
    includeDrafts = false,
    options?: FirstPage<CatalogItem>
  ) {
    const key = kind === "kb" ? "knowledge_bases" : kind
    const rows = new Map<string, CatalogItem>(options?.seed?.map((item) => [item.id, item]))
    for (let page = options?.seed ? 2 : 1; ; page++) {
      const { data } = await read(
        "/" + kind + "?page_size=100&page=" + page + (personal ? "&owner=mine" : ""),
        signal
      )
      const list = data[key],
        total = data.total_count
      if (!Array.isArray(list) || typeof total !== "number" || !Number.isSafeInteger(total) || total < 0)
        throw new Error("无法读取目录。")
      const before = rows.size
      for (const row of list) {
        const value = checkedItem(row)
        rows.set(value.id, value)
      }
      if (options) {
        if (options.total !== undefined && options.total !== total)
          throw new RefreshRequired("目录已变化，请刷新。")
        options.total = total
        if (options.firstOnly && page * 100 < total) {
          if (rows.size !== 100) throw new Error("目录未加载完整，请刷新后重试。")
          return [...rows.values()]
        }
      }
      if (page * 100 >= total) {
        if (rows.size !== total) throw new Error("目录已变化，请刷新后重试。")
        if (personal) return [...rows.values()].filter((item) => category(item, owner) === "mine")
        return [...rows.values()].filter(
          (item) =>
            includeDrafts ||
            kind === "experts" ||
            (item.has_effective_content !== false &&
              !(kind === "kb" && item.permissions?.can_read === false) &&
              item.enabled !== false &&
              !(kind === "connectors" && item.id === knowledgeConnector))
        )
      }
      if (rows.size === before) throw new Error("目录未加载完整，请刷新后重试。")
    }
  }
  async function owned(kind: "rules" | "experts", id: string, signal: AbortSignal) {
    const { data, etag: header } = await read("/" + kind + "/" + idOf(id), signal)
    const invalid = new RefreshRequired("无法确认资源的归属或版本，请刷新目录。")
    const unpublished = data.has_effective_content === false
    const draft = object(data.draft) ? data.draft : undefined
    const approval = typeof data.approval_id === "string" ? data.approval_id : undefined
    const review =
      data.review_status === "pending" || data.review_status === "rejected" ? data.review_status : undefined
    if (!owner || data.id !== id || data.ownership_type !== "user") throw invalid
    if ((!unpublished || data.user != null) && (!object(data.user) || data.user.id !== owner)) throw invalid
    const etag = publishedResourceETag(header, data.revision)
    if (unpublished ? !draft || header || data.revision != null : !etag) throw invalid
    if ((draft || review || approval) && !(draft && review && approval)) throw invalid
    return {
      id,
      owner,
      etag,
      approval,
      review,
      reason: typeof data.reason === "string" ? data.reason : undefined,
      publishedName: !unpublished && typeof data.name === "string" ? data.name : undefined,
      data,
      draft,
      raw: { ...data, ...draft },
    }
  }
  return { read, catalog, owned }
}
export function expertClient(getToken: () => string | undefined, owner: string) {
  const { request, sharing, image } = workspaceResourceClient(getToken, "expert")
  const { read, catalog, owned } = resourceReader(request, owner)
  async function edit(id: string, signal: AbortSignal): Promise<ExpertEdit> {
    const { data, draft, raw, ...version } = await owned("experts", id, signal)
    if (
      typeof raw.name !== "string" ||
      typeof raw.prompt !== "string" ||
      (raw.connectors != null && !Array.isArray(raw.connectors))
    )
      throw new RefreshRequired("专家详情不完整，请刷新目录。")
    return {
      ...version,
      avatarPath: typeof data.avatar_path === "string" ? data.avatar_path : undefined,
      avatarDraft: typeof draft?.avatar_configured === "boolean" ? draft.avatar_configured : undefined,
      form: {
        name: raw.name,
        description: typeof raw.description === "string" ? raw.description : "",
        prompt: raw.prompt,
        skill_ids: strings(raw.skill_ids),
        rule_ids: strings(raw.rule_ids),
        knowledge_base_ids: strings(raw.knowledge_base_ids),
        connectors: (raw.connectors ?? []).map(dependency),
      },
    }
  }
  async function save(form: ExpertForm, signal: AbortSignal, before?: ExpertEdit) {
    const body = expertInput(form, before?.form)
    if (before) {
      if (!owner || before.owner !== owner || (!before.etag && !before.approval))
        throw new RefreshRequired("请重新打开专家。")
      // 首版审核稿没有 ETag，发布后的新稿也可能沿用已发布版本。写入前重新核对。
      if (JSON.stringify(await edit(before.id, signal)) !== JSON.stringify(before))
        throw new RefreshRequired("专家已更新，请重新打开编辑。")
    }
    const res = await request(
      before ? "/experts/" + idOf(before.id) : "/experts",
      signal,
      before ? "PUT" : "POST",
      body,
      before?.etag
    )
    const data = await res.json().catch(() => null)
    signal.throwIfAborted()
    if (
      !data?.id ||
      typeof data.id !== "string" ||
      (before && data.id !== before.id) ||
      (data.ownership_type && data.ownership_type !== "user") ||
      (data.user?.id && data.user.id !== owner)
    )
      throw new RefreshRequired("保存结果未确认，请先核对「我创建的」。")
    return {
      id: data.id as string,
      pending: !!data.approval_id || data.review_status === "pending" || res.status === 202,
      approval: typeof data.approval_id === "string" ? data.approval_id : undefined,
    }
  }
  return {
    catalog,
    edit,
    save,
    ...sharing,
    async tags(signal: AbortSignal) {
      const { data } = await read("/experts/tags", signal)
      if (!Array.isArray(data.tags)) throw new Error("无法读取专家标签。")
      return data.tags.map(checkedItem).map(({ id, name }) => ({ id, name }))
    },
    async importPolicies(signal: AbortSignal) {
      const { data } = await read("/settings/member_resource_policy", signal)
      const value = object(data.value) ? data.value : {}
      function mode(kind: string) {
        const policy = value[kind]
        return object(policy) && typeof policy.write === "string" ? policy.write : "unknown"
      }
      return { expert: mode("expert"), rule: mode("rule"), skill: mode("skill") }
    },
    async createDependency(step: Step, signal: AbortSignal) {
      let body: FormData | { name: string; content: string }
      if (step.kind === "skill") {
        body = new FormData()
        body.set("package", step.file)
      } else body = { name: step.name, content: step.content }
      const res = await request(step.kind === "skill" ? "/skills" : "/rules", signal, "POST", body)
      const data = await res.json().catch(() => null)
      signal.throwIfAborted()
      if (step.kind === "skill") invalidateSkillCatalog()
      if (data?.approval_id && typeof data.approval_id === "string") return { approval: data.approval_id as string }
      if (
        res.status !== 201 ||
        !data?.id ||
        data.name !== step.name ||
        (data.user?.id && data.user.id !== owner) ||
        data.has_effective_content === false ||
        data.review_status === "pending"
      )
        throw new RefreshRequired("依赖创建结果未确认，请先核对个人目录。")
      return { id: idOf(data.id) }
    },
    async support(kind: "avatar" | "knowledge", signal: AbortSignal) {
      const { data } = await read("/experts/" + kind + "-support", signal)
      return data.version === 1 && data.available === true
    },
    async avatar(id: string, signal: AbortSignal, path: string) {
      return image(id, "/experts/" + idOf(id) + "/avatar", path, signal)
    },
    async manifest(id: string, signal: AbortSignal) {
      const { data } = await read("/experts/" + idOf(id) + "/manifest", signal)
      if (data.expert_id !== id || typeof data.prompt !== "string" || typeof data.name !== "string")
        throw new Error("无法确认专家详情。")
      const items = (v: unknown) => {
        if (!Array.isArray(v)) throw new Error("专家资源清单不完整。")
        return v.map(checkedItem)
      }
      if (data.issues != null && (!Array.isArray(data.issues) || data.issues.some((issue) => typeof issue?.code !== "string")))
        throw new Error("专家资源状态无效。")
      return {
        prompt: data.prompt,
        model: typeof data.default_model_id === "string" ? data.default_model_id : undefined,
        version: typeof data.version === "string" ? data.version : undefined,
        blocked: data.available !== true || (Array.isArray(data.issues) && data.issues.some((i) => i?.blocking)),
        blockers: Array.isArray(data.issues)
          ? data.issues
              .filter((i) => i?.blocking)
              .map((i) => ({
                code: String(i.code),
                connectorId: typeof i.connector_id === "string" ? i.connector_id : "",
              }))
          : [],
        repair:
          Array.isArray(data.issues) &&
          data.issues.some(
            (i) => i?.code === "authorization_required" || i?.code === "credential_selection_required"
          ),
        skills: items(data.skills),
        rules: items(data.rules),
        connectors: items(data.connectors).filter((c) => c.id !== knowledgeConnector),
        kb: strings(data.knowledge_base_ids),
        issues: Array.isArray(data.issues) ? [...new Set(data.issues.map((x) => issueText(x?.code)))] : [],
      }
    },
    async remove(before: ExpertEdit, signal: AbortSignal) {
      if (!owner || before.owner !== owner || !before.etag || !before.publishedName?.trim())
        throw new RefreshRequired("请核对要删除的专家。")
      const res = await request("/experts/" + idOf(before.id), signal, "DELETE", undefined, before.etag)
      if (res.status !== 204) throw new RefreshRequired("删除结果未确认，请刷新目录核对。")
    },
  }
}
export type ExpertClient = ReturnType<typeof expertClient>
