export type Recipient = { id: string; name: string; type: "user" | "group"; email?: string; parentId?: string }
export type SkillShare = Recipient & { state: "effective" | "pending" | "waiting_for_content" }
const endpoint = "/api/v1/resources/shares"
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
async function request(path: string, token: string, init: RequestInit) {
  const r = await fetch(path, { ...init, credentials: "omit", cache: "no-store", redirect: "error", headers: { ...init.headers, Authorization: "Bearer " + token } })
  if (!r.ok) throw new Error(r.status === 403 ? "当前账号无权执行此操作。" : r.status === 401 ? "工作台授权已失效。" : "请求未完成，请刷新核对。")
  return r
}
export async function searchRecipients(token: string, type: Recipient["type"], q: string, signal: AbortSignal): Promise<Recipient[]> {
  if (type === "user" && !q.trim()) return []
  const key = type === "user" ? "users" : "groups"
  const r = await request("/api/v1/" + key + "?" + new URLSearchParams({ q: q.trim(), limit: "50" }), token, { signal })
  const rows = (await r.json())[key]
  if (!Array.isArray(rows) || rows.some(v => !v || !uuid.test(v.id) || typeof v.name !== "string")) throw new Error("接收对象目录格式无效。")
  return rows.map(v => ({ type, id: v.id, name: v.name, email: typeof v.email === "string" ? v.email : undefined, parentId: type === "group" && uuid.test(v.parent_id) ? v.parent_id : undefined }))
}

export function recipientRows(items: Recipient[], shares: readonly SkillShare[]) {
  const direct = new Set(shares.filter(s => s.type === "group" && s.state === "effective").map(s => s.id))
  const children = new Map<string, Recipient[]>(), seen = new Set<string>()
  const ordered: { recipient: Recipient; depth: number; inherited: boolean }[] = []
  const ids = new Set(items.map(r => r.id))
  for (const r of items) if (r.parentId) {
    const siblings = children.get(r.parentId) ?? []; siblings.push(r); children.set(r.parentId, siblings)
  }
  function visit(r: Recipient, depth: number, inherited: boolean) {
    if (seen.has(r.id)) return
    seen.add(r.id); ordered.push({ recipient: r, depth, inherited })
    for (const child of children.get(r.id) ?? []) visit(child, depth + 1, inherited || direct.has(r.id))
  }
  for (const r of items) if (!r.parentId || !ids.has(r.parentId)) visit(r, 0, !!r.parentId && direct.has(r.parentId))
  for (const r of items) if (!seen.has(r.id)) visit(r, 0, false)
  return ordered
}
export type ShareReview = { id: string; status: "pending" | "approved" | "rejected"; reason: string; targets: { id: string; type: Recipient["type"]; withdrawn: boolean }[] }
export async function readSkillShares(token: string, id: string, signal: AbortSignal) {
  const r = await request(endpoint + "?" + new URLSearchParams({ resource_type: "skill", resource_id: id }), token, { signal })
  const v = await r.json()
  if (!Array.isArray(v.grants) || !Array.isArray(v.pending_shares)) throw new Error("无法核对当前分享。")
  const result: SkillShare[] = []
  for (const g of v.grants) {
    const type = g?.user_id ? "user" : "group", target = g?.user_id || g?.group_id
    if (!uuid.test(target)) throw new Error("无法识别分享对象。")
    result.push({ type, id: target, name: typeof g.user?.name === "string" ? g.user.name : target, state: "effective" })
  }
  for (const p of v.pending_shares) {
    if (!p || !uuid.test(p.subject_id) || !["group", "user"].includes(p.subject_type) || !["pending", "waiting_for_content"].includes(p.status) || typeof p.name !== "string") throw new Error("无法识别待生效的分享。")
    result.push({ type: p.subject_type, id: p.subject_id, name: p.name, state: p.status })
  }
  const history: ShareReview[] = []
  for (const review of Array.isArray(v.requests) ? v.requests : []) {
    if (!review || review.action !== "share" || !uuid.test(review.id) || !["pending", "approved", "rejected"].includes(review.status)) continue
    const targets: ShareReview["targets"] = []
    for (const t of Array.isArray(review.summary?.items) ? review.summary.items : []) {
      if (t?.type === "skill" && t.id === id && uuid.test(t.subject_id) && ["group", "user"].includes(t.subject_type)) targets.push({ id: t.subject_id, type: t.subject_type, withdrawn: t.withdrawn === true })
    }
    if (targets.length || (review.resource_type === "skill" && review.resource_id === id)) history.push({ id: review.id, status: review.status, reason: typeof review.reason === "string" ? review.reason : "", targets })
  }
  return { shares: result, history }
}
export async function changeSkillShare(token: string, id: string, selection: Recipient | Recipient[], revoke: boolean) {
  const targets = Array.isArray(selection) ? selection : [selection]
  if (!uuid.test(id) || !targets.length || targets.length > 100 || targets.some(t => !uuid.test(t.id)) || new Set(targets.map(t => t.type + t.id)).size !== targets.length) throw new Error("分享对象无效。")
  const users = targets.filter(t => t.type === "user").map(t => t.id), groups = targets.filter(t => t.type === "group").map(t => t.id)
  const r = await request(endpoint, token, { method: revoke ? "DELETE" : "POST", headers: { "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify({ resources: [{ type: "skill", id }], ...(users.length && { user_ids: users }), ...(groups.length && { group_ids: groups }) }) })
  if (r.status === 204) return revoke ? "已撤销分享。" : "分享已生效。"
  const data = await r.json().catch(() => null)
  if (revoke || ![200, 202].includes(r.status)) throw new Error("未确认分享结果，请刷新核对。")
  const outcomes = targets.map(target => {
    const rows = Array.isArray(data?.results) ? data.results.filter((v: Record<string, unknown>) => v?.resource_type === "skill" && v.resource_id === id && v.subject_type === target.type && v.subject_id === target.id) : []
    const row = rows.length === 1 ? rows[0] : undefined
    if (row?.status === "effective") return "分享已生效。"
    if (row?.status === "denied") return "策略不允许向此对象分享。"
    if (row?.status === "waiting_for_content") return "分享已通过，等待技能正式发布。"
    if (row?.status === "pending" || (targets.length === 1 && !data?.results && r.status === 202 && data?.approval_id)) return "分享已提交审核，尚未生效。"
    if (targets.length === 1) throw new Error("未确认分享结果，请刷新核对。")
    return "结果未确认，请刷新核对。"
  })
  return outcomes.length === 1 ? outcomes[0] : outcomes.map((outcome, i) => targets[i].name + "：" + outcome).join("\n")
}
