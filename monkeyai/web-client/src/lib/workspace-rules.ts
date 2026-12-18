import {
  workspaceResourceClient,
  ConnectorFieldError,
  ConnectorRefreshRequired as RefreshRequired,
} from "./workspace-connectors.ts"
import { category, resourceReader, title, type CatalogItem, type Source } from "./workspace-experts.ts"
import type { FirstPage } from "./resource-first-pages"

export type RuleForm = { name: string; content: string }
export const hasRuleContent = (value: string) => /[^\s\u0085]/u.test(value)
export type Rule = CatalogItem & { content: string; required: boolean }
const normalize = (s: string) => s.normalize("NFKC").trim().toLocaleLowerCase()
const compare = new Intl.Collator("zh-CN-u-co-pinyin", { numeric: true, sensitivity: "base" }).compare

export function groupRules(
  items: Rule[],
  user: string,
  query: string,
  hidden: boolean,
  onlyDefaults: boolean,
  defaults: ReadonlySet<string> | undefined,
  initial = defaults
) {
  const result: Record<Source, Rule[]> = { team: [], mine: [], shared: [] }
  const counts = { team: 0, mine: 0, shared: 0 }
  const needle = normalize(query),
    words = needle.split(/\s+/u)
  const rank = (item: Rule) => {
    const name = normalize(title(item))
    return !needle || name === needle ? 0 : name.startsWith(needle) ? 1 : name.includes(needle) ? 2 : 3
  }
  const preferred = (item: Rule) => Number(item.required || initial?.has(item.id))
  for (const item of items) {
    const key = category(item, user)
    if (!needle) counts[key]++
    if (onlyDefaults && !(item.required || defaults?.has(item.id))) continue
    if (needle) {
      const text = normalize(
        [
          item.name,
          item.description,
          item.content,
          ...Object.values(item.name_i18n ?? {}),
          ...Object.values(item.description_i18n ?? {}),
          hidden ? "" : item.user?.name,
        ].join(" ")
      )
      if (!words.every((word) => text.includes(word))) continue
      counts[key]++
    }
    result[key].push(item)
  }
  for (const bucket of Object.values(result))
    bucket.sort(
      (a, b) =>
        rank(a) - rank(b) || preferred(b) - preferred(a) || compare(title(a), title(b)) || a.id.localeCompare(b.id)
    )
  return { rows: result, counts }
}

export function ruleClient(getToken: () => string | undefined, owner: string) {
  const { request, sharing } = workspaceResourceClient(getToken, "rule")
  const reader = resourceReader(request, owner)
  async function catalog(signal: AbortSignal, options?: FirstPage<Rule>): Promise<Rule[]> {
    const items = await reader.catalog("rules", signal, false, true, options)
    return items.map((item) => {
      const draft = item.has_effective_content === false
      if (
        !item.name.trim() ||
        !["system", "user"].includes(item.ownership_type) ||
        (draft
          ? category(item, owner) !== "mine"
          : typeof item.content !== "string" || typeof item.required !== "boolean")
      )
        throw new Error("规则目录不完整，请刷新。")
      return { ...item, content: draft ? "" : item.content!, required: !draft && item.required === true }
    })
  }
  async function edit(id: string, signal: AbortSignal) {
    const { raw, data, draft, ...version } = await reader.owned("rules", id, signal)
    if (typeof raw.name !== "string" || typeof raw.content !== "string")
      throw new RefreshRequired("无法确认规则内容，请刷新目录。")
    return { ...version, form: { name: raw.name, content: raw.content } }
  }
  type Detail = Awaited<ReturnType<typeof edit>>
  async function check(before: Detail, signal: AbortSignal) {
    // 审核稿变更不一定改变正式版本，不能仅比较 ETag。
    if (
      !owner ||
      before.owner !== owner ||
      (!before.etag && !before.approval) ||
      JSON.stringify(await edit(before.id, signal)) !== JSON.stringify(before)
    )
      throw new RefreshRequired("规则已更新，请重新打开核对。")
  }
  async function save(form: RuleForm, signal: AbortSignal, before?: Detail) {
    const name = form.name.trim(),
      content = form.content
    if (!name || name.length > 200) throw new ConnectorFieldError("name", "请填写不超过 200 个字符的名称")
    if (!hasRuleContent(content)) throw new ConnectorFieldError("content", "请填写规则内容")
    if (!owner) throw new RefreshRequired("请重新确认当前账号。")
    if (before) await check(before, signal)
    const res = await request(
      before ? "/rules/" + before.id : "/rules",
      signal,
      before ? "PUT" : "POST",
      { name, content },
      before?.etag
    )
    const data = await res.json().catch(() => null)
    signal.throwIfAborted()
    const pending = res.status === 202
    const valid = pending
      ? data?.review_status === "pending" && typeof data.approval_id === "string" && !!data.approval_id
      : res.status === (before ? 200 : 201) &&
        data?.name === name &&
        data?.content === content &&
        !data.approval_id &&
        data.has_effective_content !== false
    if (
      !valid ||
      typeof data.id !== "string" ||
      !data.id ||
      (before && before.id !== data.id) ||
      (data.resource_id && data.resource_id !== data.id) ||
      (data.ownership_type && data.ownership_type !== "user") ||
      (data.user?.id && data.user.id !== owner)
    )
      throw new RefreshRequired("保存结果未确认，请先核对「我创建的」。")
    return { id: data.id as string, pending }
  }
  async function remove(before: Detail, signal: AbortSignal) {
    if (!before.etag || !before.publishedName?.trim()) throw new RefreshRequired("请核对要删除的已发布规则。")
    await check(before, signal)
    const res = await request("/rules/" + before.id, signal, "DELETE", undefined, before.etag)
    if (res.status !== 204) throw new RefreshRequired("删除结果未确认，请刷新目录核对。")
  }
  return { catalog, edit, save, remove, ...sharing }
}
export type RuleClient = ReturnType<typeof ruleClient>
export type RuleDetail = Awaited<ReturnType<RuleClient["edit"]>>
