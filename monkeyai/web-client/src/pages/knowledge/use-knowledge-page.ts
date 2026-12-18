import { useCallback, useMemo, useRef, useSyncExternalStore } from "react"
import type { Owner } from "@/lib/knowledge"
import { type accountKnowledge, knowledgeFirstPages, knowledgeRevision, subscribeKnowledge } from "@/lib/knowledge-first-pages"
import { useRead } from "./shared"

const noUpdates = () => () => {}

export function useKnowledgePage(client: ReturnType<typeof accountKnowledge>, user: string, owner: Owner, query: string, page: number, paused = false) {
  const reader = useMemo(() => Symbol(), [client, owner, query, page])
  const revision = useSyncExternalStore(subscribeKnowledge, () => knowledgeRevision(reader))
  const scope = knowledgeFirstPages(user)
  const first = page === 1 && !query ? scope : undefined
  const force = useRef(false)
  const load = useCallback((signal: AbortSignal) => {
    const reload = force.current
    force.current = false
    // 切换分区仅取消此处的订阅，不能中断另一入口正在复用的请求。
    return first ? first.read(owner, reload) : client.list(owner, query, page, signal, { reader, retry: reload })
  }, [first, scope, owner, client, query, page, reader, revision])
  const result = useRead(load, paused, { keepOnInterruption: true })
  const refresh = useCallback(() => { force.current = true; result.refresh() }, [result.refresh])
  // 详情或其他分类已核实新的学习统计时，当前页直接展示，不重新请求列表。
  const latest = () => result.value && (first?.currentPage(owner, result.value) ?? result.value)
  const value = useSyncExternalStore(first?.subscribeCounts ?? noUpdates, latest, latest)
  // 热首页和 read 返回的是同一份数据，不必等一次异步回调才允许操作。
  const preview = value === undefined ? first?.preview(owner) : undefined
  const ready = preview?.ready && !result.error
  return { ...result, scope, refresh, value: value ?? preview?.page, loading: result.loading && !ready,
    readOnly: (!!preview && !ready) || !!result.error }
}
