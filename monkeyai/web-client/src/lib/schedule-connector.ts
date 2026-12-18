import { isRecord } from "./device-models.ts"

export const scheduleService = "desktop_schedules"
type Choice = { name: string; selected: boolean; locked: boolean; issue: string }
export type ScheduleConnector = Choice & { revision: number; tools: Choice[] }
export type ScheduleConnectorTarget = { sessionId: string; instance: number; revision: number }
export type ReadScheduleConnector = (target: ScheduleConnectorTarget, signal: AbortSignal) => Promise<ScheduleConnector | null>

const size = 50
const groups = new Set(["engine", "browser", "canvas", "media", "skills", "schedules"])
const issues = new Set(["restricted", "connecting", "finishing", "notDiscovered", "unavailable"])
const integer = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0
function invalid(): never { throw new Error("未能确认当前会话的定时工具。") }

function choice(value: unknown): Choice {
  if (!isRecord(value) || value.origin !== "builtin" || typeof value.name !== "string" ||
      value.name !== value.id || !value.name.trim() || value.name.length > 256 || /[\x00-\x1f\x7f]/.test(value.name) ||
      typeof value.selected !== "boolean" || (value.locked !== undefined && typeof value.locked !== "boolean") ||
      (value.issue !== undefined && (typeof value.issue !== "string" || !issues.has(value.issue)))) invalid()
  return { name: value.name, selected: value.selected, locked: value.locked === true || value.issue === "restricted",
    issue: typeof value.issue === "string" ? value.issue : "" }
}

// 大目录的旧式会话回执会整批省略 MCP 工具。只读通道按请求指定视图，不改变控制通道的资源格式。
export function scheduleConnectorReader(
  read: (params: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>
): ReadScheduleConnector {
  return async ({ sessionId, instance, revision }, signal) => {
    if (!sessionId || !integer(instance) || !instance || !integer(revision)) invalid()
    let builtinRevision = 0
    async function page(current: number, tools: boolean, cursor?: string) {
      signal.throwIfAborted()
      const result = await read({ sessionId, _meta: { resourceViews: 1 }, list: {
        kind: "connector", scope: tools ? "builtinTools" : "builtinServers", q: "", format: 1, page: current, size,
        ...(tools && { connectorId: scheduleService }), ...(cursor && { revision: builtinRevision, cursor }),
      } }, signal)
      signal.throwIfAborted()
      if (!isRecord(result) || result.sessionId !== sessionId || result.instance !== instance ||
          result.configurationRevision !== revision || result.status !== "ready" || !integer(result.builtinRevision) ||
          !result.builtinRevision || (builtinRevision && result.builtinRevision !== builtinRevision) ||
          "preferences" in result || "snapshot" in result || "connectors" in result) invalid()
      builtinRevision = result.builtinRevision
      const p = result.page
      if (!isRecord(p) || p.page !== current || p.revision !== builtinRevision || !integer(p.total) ||
          !Array.isArray(p.items) || p.items.length !== Math.min(size, p.total - (current - 1) * size) ||
          "authorization" in p || "needsCredential" in p || "discoveryPending" in p) invalid()
      const next = p.nextCursor
      if (current * size < p.total
        ? typeof next !== "string" || !/^[a-f0-9]{64}$/.test(next) || next === cursor
        : next !== undefined) invalid()
      return { total: p.total, items: p.items as unknown[], next: typeof next === "string" ? next : undefined }
    }

    const servers = await page(1, false)
    if (servers.total > size) invalid()
    const ids = new Set<string>(), kinds = new Set<string>()
    let server: Choice | undefined, count = 0
    for (const raw of servers.items) {
      const row = choice(raw)
      if (!isRecord(raw) || typeof raw.builtin !== "string" || !groups.has(raw.builtin) ||
          ids.has(row.name) || kinds.has(raw.builtin) || row.name.startsWith("server/") ||
          (raw.builtin === "schedules") !== (row.name === scheduleService) ||
          (raw.builtin === "engine") !== (row.name === "engine") ||
          (raw.toolCount !== undefined && !integer(raw.toolCount))) invalid()
      ids.add(row.name)
      kinds.add(raw.builtin)
      if (raw.builtin === "schedules") {
        server = row
        count = typeof raw.toolCount === "number" ? raw.toolCount : 0
      }
    }
    if (!server) return null
    // 只补这一个服务。正常目录仅几项，限制异常目录的请求数，不把截断结果当成完整清单。
    if (count > 256) invalid()
    const tools: Choice[] = [], names = new Set<string>()
    let cursor: string | undefined
    for (let n = 1; tools.length < count; n++) {
      const result = await page(n, true, cursor)
      if (result.total !== count) invalid()
      for (const raw of result.items) {
        const tool = choice(raw)
        if (!isRecord(raw) || "builtin" in raw || "toolCount" in raw || names.has(tool.name)) invalid()
        names.add(tool.name)
        tools.push(tool)
      }
      cursor = result.next
    }
    return { ...server, revision: builtinRevision, tools }
  }
}
