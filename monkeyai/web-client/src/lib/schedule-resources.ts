import { cleanConnectorChanges, connectorKey, type Connection, type ConnectorChange } from "./device-connectors.ts"
import { knowledgeIds, type KnowledgeChange } from "./device-knowledge.ts"
import { isRecord } from "./device-models.ts"
import { validRuleId, type ComposerRule, type RuleChoices } from "./device-rules.ts"
import type { SkillChoices } from "./device-skills.ts"

type Row = Record<string, unknown>

function resourceRows(raw?: string): Row[] | undefined {
  if (!raw) return []
  try {
    const rows: unknown = JSON.parse(raw)
    if (Array.isArray(rows) && rows.every(isRecord)) return rows
  } catch { return }
}

function ruleRow(row: Row): row is Row & { id: string; enabled: boolean } {
  return row.kind === "resource" && typeof row.id === "string" && validRuleId(row.id) && typeof row.enabled === "boolean"
}

function encode(rows: Row[]) {
  return rows.length ? JSON.stringify(rows) : ""
}

// 默认和空选可直接切回。原来有个人选择时，清空或清理后可单独撤销，不覆盖其余资源的修改。
export function restoreScheduleKnowledge(raw?: string, saved?: string) {
  const current = resourceRows(raw), original = resourceRows(saved)
  if (!current || !original || !saved) return
  const isBook = (row: Row) => row.kind === "knowledge_selection"
  const books = original.filter(isBook)
  if (!knowledgeIds(books.at(-1)?.ids)?.length || encode(books) === encode(current.filter(isBook))) return
  const rest = current.filter(row => !isBook(row))
  return encode(rest) === encode(original.filter(row => !isBook(row))) ? saved : encode([...rest, ...books])
}

// 运行时逐行校验，即使后面的开关覆盖了早期值，失效的旧行也可能阻止执行。
// 冻结任务保留后来变成必选的规则和已关闭的下架规则，不把它们当成需清理的错误。
export function scheduleRuleActions(raw: string | undefined, saved: string | undefined,
  view: { items: Pick<ComposerRule, "id" | "required">[]; loading: boolean; error: string }, frozen: boolean) {
  const current = resourceRows(raw), original = resourceRows(saved)
  if (view.loading || view.error || !current || !original) return
  const directory = new Map(view.items.map(item => [item.id, item]))
  const editable = (row: Row) => ruleRow(row) && directory.get(row.id)?.required === false
  const invalid = (row: Row) => {
    if (!ruleRow(row)) return false
    const item = directory.get(row.id)
    return item ? item.required && !frozen : row.enabled || !frozen
  }
  const rules = current.filter(ruleRow)
  const unavailable = [...new Set(rules.filter(invalid).map(row => row.id))]
  const other = current.filter(row => !ruleRow(row))
  const originalRules = original.filter(ruleRow)
  const sameOther = encode(other) === encode(original.filter(row => !ruleRow(row)))
  // 由原聊天切换到新聊天时设备按资源原串判定是否继承，撤销到原值不能重排或改写空数组。
  const restored = sameOther ? saved ?? "" : encode([...other, ...originalRules])
  const cleared = encode(current.filter(row => !editable(row)))
  const reset = !rules.some(editable) ? undefined : cleared === encode(original) ? saved ?? "" : cleared
  const changed = encode(rules) !== encode(originalRules) ||
    (sameOther && originalRules.length > 0 && (raw ?? "") !== (saved ?? ""))
  return {
    reset, undo: changed && restored !== reset ? restored : undefined,
    unavailable,
    remove: (id: string) => unavailable.includes(id) ? encode(current.filter(row => row.id !== id || !invalid(row))) : undefined,
  }
}

function connectorRow(row: Row) {
  const [change] = cleanConnectorChanges([row])
  return change?.kind === "builtin_tool" ? undefined : change
}

// 凭据、服务开关和工具例外是一组。不能只删凭据，把其余工具开关转给另一个默认账号。
// 隐藏的本机能力不一定出现在目录中；目录外的账号服务只允许逐项明确移除。
export function scheduleConnectorActions(raw: string | undefined, saved: string | undefined,
  view: { connections: Pick<Connection, "key" | "restricted" | "required" | "personal" | "choices">[];
    catalogReady: boolean; loading: boolean; error: string; writing?: string }) {
  const current = resourceRows(raw), original = resourceRows(saved)
  if (!current || !original || !view.catalogReady || view.loading || view.error || view.writing) return
  const directory = new Map(view.connections.map(item => [item.key, item]))
  const keys = new Map<Row, string>()
  const missing = new Set<string>(), conflicts = new Set<string>()
  for (const rows of [current, original]) for (const row of rows) {
    const change = connectorRow(row)
    if (!change) continue
    const key = connectorKey(change), item = directory.get(key)
    if (item?.restricted) continue
    if (!item && !key.startsWith("server/")) continue
    keys.set(row, key)
    if (rows !== current) continue
    if (!item) {
      if (change.kind === "connector_credential" || (change.kind === "resource" && change.enabled)) missing.add(key)
      continue
    }
    // 运行时也会校验被后续选择覆盖的旧行，不能只看最终选中状态。
    if ((change.kind === "resource" && !change.enabled && item.required) ||
        (change.kind === "connector_credential" && (!item.personal || !item.choices.some(c => c.id === change.credentialId))))
      conflicts.add(key)
  }
  // 移除的服务不在菜单里，保留单独的撤销入口，不连带撤销其他连接器的修改。
  const removed = new Set<string>()
  const remaining = new Set(current.map(row => keys.get(row)))
  for (const row of original) {
    const key = keys.get(row)
    if (key && !directory.has(key) && !remaining.has(key)) removed.add(key)
  }
  const actions = (key?: string) => {
    if (key && !directory.has(key) && !missing.has(key) && !removed.has(key)) return
    const matches = (row: Row) => {
      const id = keys.get(row)
      return !!id && (key ? id === key : directory.has(id))
    }
    const currentRows = current.filter(matches), savedRows = original.filter(matches)
    const rest = current.filter(row => !matches(row))
    const sameRest = encode(rest) === encode(original.filter(row => !matches(row)))
    const reset = !currentRows.length ? undefined : sameRest && !savedRows.length ? saved ?? "" : encode(rest)
    const restored = sameRest ? saved ?? "" : encode([...rest, ...savedRows])
    return { reset, undo: restored !== reset && encode(currentRows) !== encode(savedRows) ? restored : undefined }
  }
  return { actions, conflicts, missing: [...missing], removed: [...removed] }
}

// 计划保存的是按顺序应用的变更，不是当前目录的所有选中项。只替换本次修改的键，
// 未识别的记录和旧版本的空选择原样保留，避免改一条规则时覆盖其它资源。
export function scheduleResources(raw?: string, capture = false) {
  const changes = resourceRows(raw)
  if (!changes) return
  const rules: RuleChoices = {}
  let skills: SkillChoices = {}
  let replaceSkills = false
  let knowledge: string[] | undefined
  for (const change of changes) {
    if (change.kind === "resource" && typeof change.id === "string" && typeof change.enabled === "boolean") {
      if (ruleRow(change)) rules[change.id] = change.enabled
      if (change.id.startsWith("skill/")) skills[change.id] = change.enabled
    } else if (change.kind === "skill_selection") {
      const ids = change.ids ?? []
      if (!Array.isArray(ids) || !ids.every(id => typeof id === "string" && id.startsWith("skill/"))) return
      replaceSkills = true
      skills = Object.fromEntries(ids.map(id => [id, true]))
    } else if (change.kind === "knowledge_selection") {
      knowledge = knowledgeIds(change.ids ?? [])
      if (!knowledge) return
    }
  }
  // 草稿没有会话的内置工具清单；不能把未展示的内置工具偏好当成可清除的连接器。
  const connectorRows = new Map<Row, string>()
  const originals = new Map<ConnectorChange, Row>()
  for (const row of changes) {
    const item = connectorRow(row)
    if (!item) continue
    connectorRows.set(row, connectorKey(item))
    originals.set(item, row)
  }
  const replace = (match: (row: Row) => boolean, next: Row[]) => {
    return encode([...changes.filter(row => !match(row)), ...next])
  }
  return {
    rules, skills, replaceSkills, knowledge, connectors: [...originals.keys()],
    toggle: (id: string, enabled: boolean) => {
      // 新捕获的技能组要直接移除取消项。仅在末尾追加关闭开关仍会校验旧技能，也无法减小快照。
      if (capture && replaceSkills && id.startsWith("skill/")) {
        const selected = { ...skills, [id]: enabled }
        const ids = Object.keys(selected).filter(key => selected[key])
        return replace(row => row.kind === "skill_selection" || (row.kind === "resource" && typeof row.id === "string" && row.id.startsWith("skill/")),
          [{ kind: "skill_selection", ids }])
      }
      return replace(row => row.kind === "resource" && row.id === id && (!validRuleId(id) || ruleRow(row)),
        [{ kind: "resource", id, enabled }])
    },
    setKnowledge: (next: KnowledgeChange | "inherit") => replace(row => row.kind === "knowledge_selection", next === "inherit" ? [] : [next]),
    setConnectors: (next: ConnectorChange[]) => {
      // replaceConnectorChange 保留未编辑行的引用。只重排受影响的组，才能在单项撤销后恢复原串。
      const retained = new Set(next), changed = new Set<string>()
      for (const item of originals.keys()) {
        if (!retained.has(item) && item.kind !== "builtin_tool") changed.add(connectorKey(item))
      }
      for (const item of next) {
        if (!originals.has(item) && item.kind !== "builtin_tool") changed.add(connectorKey(item))
      }
      if (!changed.size) return raw ?? ""
      return replace(row => changed.has(connectorRows.get(row) ?? ""), next
        .filter(item => item.kind !== "builtin_tool" && changed.has(connectorKey(item)))
        .map(item => originals.get(item) ?? item))
    },
  }
}
