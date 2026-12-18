import { availableBook } from "./composer-knowledge.ts"
import { knowledgeSelectionLimit, selectKnowledge, type KnowledgeChange, type KnowledgeEdit, type KnowledgeScope } from "./device-knowledge.ts"
import type { Book } from "./knowledge.ts"

export type ScheduleKnowledge = {
  user: string
  choices?: string[]
  canRestore: boolean
  onPlanChange: (scope: KnowledgeScope, next: KnowledgeChange | "inherit" | "restore") => void
}

// 设备跳过失效的默认库，却严格校验任务显式选库。首次自选时只固定已核实的默认项，
// 不把专家代授权变成个人授权；已保存的个人选择则由用户决定是否清理。
export function scheduleKnowledgeOptions(scope: KnowledgeScope, inherited: boolean, books?: ReadonlyMap<string, Book>) {
  const skip = (id: string) => inherited && !!books && !availableBook(books.get(id))
  const independent = scope.independent.filter(id => !skip(id))
  const ids = scope.ids.filter(id => scope.required.includes(id) || !skip(id))
  const mode = inherited ? "inherit" : independent.length ? "custom" : "empty"
  const canPin = inherited && !!books && independent.length > 0 && ids.length <= knowledgeSelectionLimit
  const overlap = independent.filter(id => scope.required.includes(id))
  const canClearOptional = (!inherited || !!books) && overlap.length > 0 && overlap.length < independent.length
  function change(edit: KnowledgeEdit | "empty" | "clearOptional"): KnowledgeChange | "inherit" {
    if (scope.session || scope.revision !== undefined) throw new Error("不能修改会话选库")
    if (edit === "inherit") return edit
    if (edit === "empty") return { kind: "knowledge_selection", ids: [] }
    // 清除非必选项只缩小已保存的个人范围。未核实的设备默认项不能借此变成个人选择。
    if (edit === "clearOptional") {
      if (!canClearOptional) throw new Error("选库范围已变化")
      return { kind: "knowledge_selection", ids: overlap }
    }
    if (!books && scope.ids.length) throw new Error("选库范围未核实")
    if (!Array.isArray(edit)) return selectKnowledge(scope, edit)
    const kept = edit.filter(id => !scope.ids.includes(id) || ids.includes(id))
    return selectKnowledge({ ...scope, independent }, kept)
  }
  return { mode, independent, ids, canPin, canClearOptional, change }
}
