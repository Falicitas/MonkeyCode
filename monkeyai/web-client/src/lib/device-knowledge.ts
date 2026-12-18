export const knowledgeSelectionLimit = 50
export type KnowledgeChange = { kind: "knowledge_selection"; ids: string[] }
export type KnowledgeEdit = string[] | { releasePersonal: string[] } | "inherit"
export type KnowledgeScope = {
  ids: string[]
  required: string[]
  missing: boolean
  independent: string[]
  session?: string
  revision?: number
  instance?: number
}

type Row = Record<string, unknown>
const row = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value)
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
export function knowledgeIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > knowledgeSelectionLimit ||
    !value.every(id => typeof id === "string" && uuid.test(id))) return
  return [...new Set(value.map(id => id.toLowerCase()))]
}

// 省略才代表继承；损坏的本地选择不能意外恢复成设备的默认范围。
export function restoreDraftKnowledge(value: unknown) {
  return value === undefined ? undefined : knowledgeIds(value) ?? []
}

export function knowledgeDirectory(config: Row) {
  const defaults = row(config.resourcePreferences) ? knowledgeIds(config.resourcePreferences.knowledge_base_ids ?? []) : undefined
  const experts = new Map<string, { required?: string[]; missing: boolean }>()
  if (Array.isArray(config.expertSummaries)) for (const expert of config.expertSummaries) {
    if (row(expert) && typeof expert.id === "string" && expert.id) experts.set(expert.id, {
      required: knowledgeIds(expert.knowledgeBaseIds ?? []), missing: expert.missingKnowledgeAccess === true,
    })
  }
  return { defaults, experts, viewRevision: typeof config.viewRevision === "number" ? config.viewRevision : 0 }
}

export function draftKnowledge(directory: ReturnType<typeof knowledgeDirectory>, expertId: string, choices?: string[], preview?: string[]): KnowledgeScope | undefined {
  const expert = expertId ? directory.experts.get(expertId) : undefined
  // 未准备的专家可能只有摘要。同版本清单只补齐空摘要，不覆盖设备已确认的必选项。
  const required = !expertId ? [] : expert?.required?.length === 0 && preview?.length ? knowledgeIds(preview) : expert?.required
  const independent = choices === undefined ? directory.defaults : knowledgeIds(choices)
  if (!required || !independent) return
  // 切换专家可能使并集暂时超过上限；保留原选择，允许用户自己移除，不能截断。
  return { ids: [...new Set([...independent, ...required])], independent, required, missing: !!expert?.missing }
}

// 已有会话只认设备返回的快照。不能把今天的默认偏好或专家目录套在旧会话上。
export function sessionKnowledge(prefs: Row, session: string, revision: number, instance: number): KnowledgeScope | undefined {
  const ids = knowledgeIds(prefs.knowledge_base_ids ?? [])
  const required = knowledgeIds(prefs.required_knowledge_base_ids ?? [])
  if (!ids || !required || !required.every(id => ids.includes(id))) return
  const independent = required.length ? knowledgeIds(prefs.user_knowledge_base_ids ?? ids.filter(id => !required.includes(id))) : ids
  if (!independent || independent.some(id => !ids.includes(id)) ||
    ids.some(id => !required.includes(id) && !independent.includes(id))) return
  return { ids, required, independent, missing: prefs.missing_expert_knowledge === true, session, revision, instance }
}

export function sameKnowledgeIds(a: string[], b: string[]) {
  return a.length === b.length && a.every(id => b.includes(id))
}

// 完整选库不会改变必选库原有的个人归属；换专家时只有个人选择会留下。
function independentAfterSelection(base: KnowledgeScope, ids: string[]) {
  return ids.filter(id => !base.required.includes(id) || base.independent.includes(id))
}

export function confirmsKnowledge(scope: KnowledgeScope | undefined, base: KnowledgeScope, ids: string[]) {
  return !!scope && scope.session === base.session && scope.instance === base.instance &&
    scope.revision !== undefined && base.revision !== undefined && scope.revision > base.revision &&
    sameKnowledgeIds(scope.ids, ids) && sameKnowledgeIds(scope.required, base.required) &&
    sameKnowledgeIds(scope.independent, independentAfterSelection(base, ids))
}

export function sameKnowledge(a: KnowledgeScope | undefined, b: KnowledgeScope) {
  return !!a && a.session === b.session && a.revision === b.revision && a.instance === b.instance && a.missing === b.missing &&
    sameKnowledgeIds(a.ids, b.ids) && sameKnowledgeIds(a.required, b.required) && sameKnowledgeIds(a.independent, b.independent)
}

export function selectKnowledge(scope: KnowledgeScope, next: Exclude<KnowledgeEdit, "inherit">): KnowledgeChange {
  if (!Array.isArray(next)) {
    // 仅解除草稿中的双重归属；必选库继续由专家绑定，不能作为已有会话变更发送。
    const remove = next.releasePersonal
    if (scope.revision !== undefined || !remove.length || !remove.every(id => scope.independent.includes(id) && scope.required.includes(id)))
      throw new Error("知识库或专家已变化，请刷新后核对。")
    return { kind: "knowledge_selection", ids: scope.independent.filter(id => !remove.includes(id)) }
  }
  const reducing = scope.revision === undefined && scope.ids.length > knowledgeSelectionLimit && next.length < scope.ids.length &&
    next.every(id => scope.ids.includes(id))
  const ids = reducing ? [...new Set(next)] : knowledgeIds(next)
  if (!ids) throw new Error("知识库选择无效，最多可选 50 个。")
  if (!scope.required.every(id => ids.includes(id))) throw new Error("不能取消专家必选的知识库。")
  // 新对话只持久化独立选择，交集保留原归属。既有会话的完整替换则必须包含必选项。
  return { kind: "knowledge_selection", ids: scope.revision === undefined ? independentAfterSelection(scope, ids) : ids }
}
