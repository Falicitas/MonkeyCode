import { knowledgePageSize, type Book, type Owner } from "./knowledge.ts"

export const knowledgeOwners = ["all", "team", "mine", "shared"] as const
const prefix = "monkeyai.web.knowledge-preview.v1."

// 只用于设置重新打开时的占位，不能作为选库、详情或权限判断的输入。
type Preview = { total: number; names: (string | null)[] }

export function clearKnowledgePreviews(owner?: Owner) {
  try {
    for (const source of owner ? [owner] : knowledgeOwners) sessionStorage.removeItem(prefix + source)
  } catch { /* 存储不可用时仍可使用内存首页。 */ }
}

export function saveKnowledgePreview(
  user: string, expiresAt: number, owner: Owner, time: number,
  page: { total_count: number; knowledge_bases: Book[] },
) {
  const names = page.knowledge_bases.map(book =>
    book.permissions?.can_read === true && book.has_effective_content !== false ? book.name : null
  )
  try {
    sessionStorage.setItem(prefix + owner, JSON.stringify({ user, expiresAt, time, total: page.total_count, names }))
  } catch { clearKnowledgePreviews(owner) }
}

export function readKnowledgePreview(user: string, expiresAt: number, owner: Owner): Preview | undefined {
  try {
    const item = JSON.parse(sessionStorage.getItem(prefix + owner) ?? "null")
    const now = Date.now()
    if (item?.user !== user || item.expiresAt !== expiresAt || expiresAt <= now ||
      !Number.isFinite(item.time) || item.time > now || now - item.time >= 300_000 ||
      !Number.isSafeInteger(item.total) || item.total < 0 || !Array.isArray(item.names) ||
      item.names.length !== Math.min(knowledgePageSize, item.total) ||
      item.names.some((name: unknown) => name !== null && typeof name !== "string")) return
    return { total: item.total, names: item.names }
  } catch { /* 损坏的摘要按首次访问处理。 */ }
}
