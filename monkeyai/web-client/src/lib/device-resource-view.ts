import type { DeviceChannel } from "./device-connection"
import { expertRole } from "./device-experts.ts"
import { isRecord } from "./device-models.ts"

const version = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0

// 仅投影展示字段。complete=false 时 items 为空不等于没有选择，不能据此构造任何写入。
export function resourceSummary(value: unknown, session: string) {
  if (!isRecord(value) || value.sessionId !== session || !session || !version(value.instance) ||
    !version(value.configurationRevision) || !version(value.summarySeq) ||
    (value.status !== "ready" && value.status !== "pending" && value.status !== "blocked") ||
    ["preferences", "resourcePreferences", "snapshot", "connectors", "resourceIds"].some(k => k in value)) return
  const expert = value.expert
  const role = isRecord(expert) ? expertRole({ id: expert.id, name: expert.name }) : undefined
  if (expert != null && !role) return
  const selection = value.selection
  const count = (kind: string) => {
    const group = isRecord(selection) && selection[kind]
    if (isRecord(group) && version(group.count) && typeof group.complete === "boolean" && Array.isArray(group.items) &&
      group.items.length === (group.complete ? group.count : 0)) return group.count
  }
  // 设备总数包含专家固定技能，菜单只统计用户可选项。摘要被截断时不能猜测锁定数量。
  const skills = count("skill")
  const group = isRecord(selection) && selection.skill
  let selectableSkills: number | undefined
  if (skills !== undefined && isRecord(group)) {
    if (group.complete && Array.isArray(group.items) && group.items.every(item =>
      isRecord(item) && (item.locked === undefined || typeof item.locked === "boolean"))) {
      selectableSkills = group.items.filter(item => !item.locked).length
    } else if (!group.complete && !role) selectableSkills = skills
  }
  return { instance: value.instance, revision: value.configurationRevision, seq: value.summarySeq, role,
    counts: { skills, selectableSkills, rules: count("rule"), connectors: count("connector") } }
}
export type ResourceSummary = NonNullable<ReturnType<typeof resourceSummary>>

// 同一会话的订阅与释放必须串行，否则快速切回时，旧 release 可能撤销新观察。
export function resourceObserver(ch: DeviceChannel, accept: (session: string, value: unknown) => void) {
  const operations = new Map<string, Promise<void>>()
  const observing = new Set<string>()
  const subscribed = new Set<string>()
  return (session: string, active: boolean) => {
    if (!ch.resourceViews || !session || ch.connectionSignal?.aborted) return
    if (active) observing.add(session)
    else observing.delete(session)
    const next = (operations.get(session) ?? Promise.resolve()).then(async () => {
      if (ch.connectionSignal?.aborted || observing.has(session) !== active || subscribed.has(session) === active) return
      if (!active) subscribed.delete(session)
      const value = await ch.request("_monkeyai/session/subscribe", {
        sessionId: session, mode: "resourceView", ...(!active && { release: true }),
      })
      if (active && !ch.connectionSignal?.aborted) {
        subscribed.add(session)
        if (observing.has(session)) accept(session, value)
      }
    }).catch(() => {
      // 摘要失败不在聊天流降级请求全集，实际编辑仍需独立核对。
      if (!ch.connectionSignal?.aborted) console.warn("[ACP] 会话资源摘要订阅失败", { active })
    }).finally(() => {
      if (operations.get(session) === next) operations.delete(session)
    })
    operations.set(session, next)
  }
}
