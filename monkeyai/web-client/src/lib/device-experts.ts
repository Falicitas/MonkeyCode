type Row = Record<string, unknown>
const row = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v)
const rows = (v: unknown) => (Array.isArray(v) ? v.filter(row) : [])
const text = (v: unknown) => (typeof v === "string" ? v : "")
export const designId = "monkeyai-design"
export type Role = {
  id: string
  name: string
  description: string
  image?: string
  missingKnowledge: boolean
  search: string
  skills: string[]
  issue?: string
  repair?: boolean
  version?: string
  inspect?: boolean
  model?: string
}
const general: Role = {
  id: "",
  name: "通用助理",
  description: "解答问题、撰写内容、分析资料和编写代码。",
  search: "通用助理 解答问题、撰写内容、分析资料和编写代码。",
  skills: [],
  missingKnowledge: false,
}
export function expertRole(item: unknown): Role | undefined {
  if (!row(item) || !text(item.id) || !text(item.name)) return
  const names = row(item.name_i18n) ? item.name_i18n : {},
    descriptions = row(item.description_i18n) ? item.description_i18n : {}
  const name = text(names["zh-CN"]) || text(item.name),
    description = text(descriptions["zh-CN"]) || text(item.description)
  return {
    id: text(item.id),
    name,
    description,
    image: text(item.avatar_path) || undefined,
    missingKnowledge: item.missingKnowledgeAccess === true,
    skills: rows(item.skills)
      .map((s) => text(s.title) || text(s.name))
      .filter(Boolean),
    search: [item.name, item.description, ...Object.values(names), ...Object.values(descriptions)]
      .map(text)
      .join(" "),
  }
}
export function expertDirectory(config: Row) {
  const server = row(config.server) ? config.server : {},
    status = row(config.resourceSyncStatus) ? config.resourceSyncStatus.experts : undefined
  const catalog = new Map(rows(server.experts).map((item) => [text(item.id), item]))
  const local = new Map(rows(config.experts).map((item) => [text(item.id), item]))
  const issues = row(config.expertIssues) ? config.expertIssues : {}
  const roles = new Map<string, Role>()
  const complete =
    row(status) &&
    status.state === "ok" &&
    Array.isArray(config.expertSummaries) &&
    Array.isArray(server.experts) &&
    Array.isArray(config.experts) &&
    row(config.expertIssues)
  for (const raw of rows(config.expertSummaries)) {
    const role = expertRole(raw)
    if (!role || roles.has(role.id)) continue
    const info = catalog.get(role.id)
    if (info?.has_effective_content === false || raw.available === false) continue
    const blocked = rows(info?.issues).filter((i) => i.blocking === true)
    role.version = text(info?.version) || undefined
    role.model = text(info?.default_model_id) || text(local.get(role.id)?.default_model) || undefined
    role.inspect = !!info && info.available === true && (info.prepared !== true || !!blocked.length)
    role.repair = blocked.some(
      (i) => i.code === "authorization_required" || i.code === "credential_selection_required"
    )
    if (role.id === designId) role.issue = "请在桌面客户端使用设计专家"
    else if (info?.available === false || issues[role.id])
      role.issue = role.repair ? "关联连接器需要授权" : "专家关联资源不可用"
    roles.set(role.id, role)
  }
  const present = new Set([...roles.keys(), ...catalog.keys(), ...local.keys(), ...Object.keys(issues)])
  const error = !Array.isArray(config.expertSummaries)
    ? "设备未返回专家目录"
    : row(status) && status.state === "error"
      ? "专家目录同步失败"
      : ""
  return { roles, present, complete, error }
}
export type ExpertDirectory = ReturnType<typeof expertDirectory>
export function expertView(
  directory: ExpertDirectory | undefined,
  id: string,
  sessionRole?: Role,
  missing = false
) {
  const listed = directory?.roles.get(id)
  const active = !id
    ? general
    : sessionRole?.id === id
      ? { ...listed, ...sessionRole, image: sessionRole.image ?? listed?.image }
      : listed
  const name = active?.name ?? (id === designId ? "设计专家" : id)
  return {
    roles: [...(directory?.roles.values() ?? [])],
    name,
    image: active?.image,
    missingKnowledge: !!(missing || listed?.missingKnowledge || active?.missingKnowledge),
    deleted: !!id && id !== designId && !!directory?.complete && !directory.present.has(id),
    listed,
    error: directory?.error,
  }
}
export type ExpertView = ReturnType<typeof expertView>
export function expertFailure(message: string) {
  const provider = /^required connector provider "([^"\r\n]+)" has no (connected instance|supplied server)$/.exec(
    message
  )
  if (provider?.[1] === "c7b5d0e2-4a1f-4f3e-9b2a-0d6e8c5f1a73")
    return { message: "专家关联的知识库暂不可用。", section: "experts" as const }
  if (provider || message === "authorization_required" || message === "credential_selection_required")
    return {
      message:
        provider?.[2] === "supplied server" ? "专家所需的连接器不可用。" : "请先为专家所需的连接器配置凭证。",
      section: "connectors" as const,
    }
  if (message === "expert_switch_unavailable") return { message: "当前设备不支持在会话中切换专家。" }
  if (message === "expert_switch_not_adopted" || message === "expert_switch_state_conflict")
    return { message: "未确认专家切换，请核对当前角色。" }
  if (["expert_unavailable", "expert_skill_unavailable", "expert_rule_unavailable"].includes(message))
    return { message: "专家或关联资源不可用，请核对专家设置。", section: "experts" as const }
}
export function orderedExperts(roles: Role[], selected: string, query: string) {
  const words = query.normalize("NFKC").trim().toLocaleLowerCase().split(/\s+/u)
  const matches = (role: Role) =>
    words.every((word) => role.search.normalize("NFKC").toLocaleLowerCase().includes(word))
  const pinned = [general, ...roles.filter((r) => r.id === designId)].filter(matches)
  const others = roles
    .filter((r) => r.id !== designId && matches(r))
    .sort((a, b) => Number(b.id === selected) - Number(a.id === selected))
  return { items: [...pinned, ...others], label: !!pinned.length && !!others.length }
}
