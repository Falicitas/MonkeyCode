import { localizedResource } from "../i18n/language.ts"

type Row = Record<string, unknown>
const row = (x: unknown): x is Row => !!x && typeof x === "object" && !Array.isArray(x)
const text = (x: unknown) => (typeof x === "string" ? x : "")
const localized = (v: unknown) => (row(v) ? Object.values(v).map(text) : [])
export const validRuleId = (id: string) => /^rule\/(?:server\/[\w-]+|local\/my-rules)$/.test(id)
export type RuleChoices = Record<string, boolean>
export function ruleChoices(value: unknown): RuleChoices {
  return row(value)
    ? Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, boolean] => validRuleId(entry[0]) && typeof entry[1] === "boolean"
        )
      )
    : {}
}
export function ruleRefs(expert: unknown) {
  return new Set(
    row(expert) && Array.isArray(expert.ruleIds)
      ? expert.ruleIds.filter((id): id is string => typeof id === "string")
      : []
  )
}
const normalize = (s: string) => s.normalize("NFKC").toLocaleLowerCase().trim()
export function ruleDirectory(config: Row) {
  const status = row(config.resourceSyncStatus) ? config.resourceSyncStatus.rules : undefined
  const prefs = row(config.resourcePreferences) ? config.resourcePreferences.enabled : undefined
  const enabled = ruleChoices(prefs)
  let error =
    !Array.isArray(config.resourceRules) || !row(prefs)
      ? "设备未返回规则目录或偏好"
      : row(status) && status.state === "error"
        ? "设备规则同步失败"
        : config.rulesReady === false || (row(status) && ["idle", "syncing"].includes(text(status.state)))
          ? "规则目录尚未就绪"
          : ""
  const items = []
  const ids = new Set<string>()
  for (const item of Array.isArray(config.resourceRules) ? config.resourceRules : []) {
    if (!row(item) || item.has_effective_content === false) continue
    const id = text(item.id),
      ref = text(item.referenceId)
    if (
      !validRuleId(id) ||
      ids.has(id) ||
      !text(item.name) ||
      !ref ||
      id !== (ref === "local/my-rules" ? "rule/" + ref : "rule/server/" + ref) ||
      typeof item.required !== "boolean" ||
      typeof item.content !== "string"
    ) {
      error = "设备规则目录不完整"
      continue
    }
    ids.add(id)
    const name = (row(item.name_i18n) && text(item.name_i18n["zh-CN"])) || text(item.name)
    const search = normalize(
      [
        item.name,
        item.description,
        item.content,
        ...localized(item.name_i18n),
        ...localized(item.description_i18n),
      ].join(" ")
    )
    const owner = item.scope === "shared" && row(item.user) ? text(item.user.name) : ""
    items.push({
      id,
      ref,
      name,
      translations: row(item.name_i18n) ? { names: item.name_i18n, original: text(item.name) } : undefined,
      content: item.content,
      required: item.required,
      local: item.origin === "local",
      owner,
      search,
    })
  }
  const experts = new Map<string, Set<string>>()
  for (const e of Array.isArray(config.expertSummaries) ? config.expertSummaries : [])
    if (row(e) && text(e.id)) experts.set(text(e.id), ruleRefs(e))
  return { items, enabled, experts, error }
}
export type RuleDirectory = ReturnType<typeof ruleDirectory>
export function ruleIssues(snapshot: unknown) {
  const issues = new Map<string, string>()
  if (row(snapshot) && Array.isArray(snapshot.items))
    for (const item of snapshot.items) {
      if (!row(item) || item.kind !== "rule" || typeof item.id !== "string" || issues.has(item.id)) continue
      const issue =
        item.reason === "session_policy" || item.reason === "filtered"
          ? "受会话策略限制"
          : item.status === "preparing" || item.status === "connecting"
            ? "准备中"
            : item.status === "draining"
              ? "正在结束"
              : item.enabled === true && item.available === false && item.reason !== "resource_disabled"
                ? "资源不可用"
                : ""
      if (issue) issues.set(item.id, issue)
    }
  return issues
}
export function projectRules(
  directory: RuleDirectory,
  expert: string,
  choices?: RuleChoices,
  session?: { ruleEnabled: RuleChoices; ruleRefs: Set<string>; ruleIssues: Map<string, string> },
  preview?: Set<string>
) {
  // 必选以外，显式关闭和未设置不同。旧会话不能套用新对话的偏好或今天的专家定义。
  const refs = session?.ruleRefs ?? preview ?? directory.experts.get(expert)
  const enabled = session?.ruleEnabled ?? { ...directory.enabled, ...choices }
  return directory.items.map((item) => ({
    ...item,
    selected: item.required || (enabled[item.id] ?? !!refs?.has(item.ref)),
    issue: session?.ruleIssues.get(item.id),
  }))
}
export type ComposerRule = ReturnType<typeof projectRules>[number]
const compare = new Intl.Collator("zh-CN-u-co-pinyin", { numeric: true, sensitivity: "base" }).compare
export function orderRules(items: ComposerRule[], query: string, initial: ReadonlyMap<string, boolean>, language?: string) {
  const words = normalize(query).split(/\s+/u)
  const rank = (item: ComposerRule) => (item.required ? 2 : Number(initial.get(item.id) ?? item.selected))
  return items
    .filter((item) => words.every((word) => item.search.includes(word)))
    .map(item => language && item.translations
      ? { ...item, name: localizedResource(item.translations.names, language, item.translations.original) } : item)
    .sort((a, b) => rank(b) - rank(a) || compare(a.name, b.name) || a.id.localeCompare(b.id))
}
export function draftRuleChanges(directory: RuleDirectory, choices: RuleChoices) {
  if (directory.error) throw new Error(directory.error + "，请在「＋ → 规则」中刷新。")
  const byId = new Map(directory.items.map((item) => [item.id, item]))
  return Object.entries(choices).flatMap(([id, enabled]) => {
    const item = byId.get(id)
    if (!item || typeof enabled !== "boolean" || (item.required && !enabled))
      throw new Error("规则已变更，请在「＋ → 规则」中核对草稿。")
    return item.required ? [] : [{ kind: "resource", id, enabled }]
  })
}
