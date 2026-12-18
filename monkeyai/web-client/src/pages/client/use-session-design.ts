import { useEffect, useMemo, useRef, useState } from "react"
import type { DeviceChannel } from "@/lib/device-connection"
import type { DesignPreferences, DesignResource, ResourceKind } from "@/lib/design-resources"
import { designState, preferenceTools, resolveDesignPreferences, sameDesignResource } from "@/lib/device-design-style"

type SessionDesign = {
  scope: object
  phase: "loading" | "ready" | "saving" | "check" | "unavailable"
  snapshot?: ReturnType<typeof designState>
  preferences?: DesignPreferences
}

export function useSessionDesign(channel: DeviceChannel | undefined, session: string, running: boolean) {
  const scope = useMemo(() => ({}), [channel, session])
  const [view, setView] = useState<SessionDesign>()
  const [revision, reload] = useState(0)
  const current = view?.scope === scope ? view : undefined
  const request = useRef<AbortController | null>(null)
  const read = channel?.readDesign, writer = channel?.styleWriter
  const enabled = !!(session && read && writer && channel?.design?.supports("design_state"))

  useEffect(() => {
    if (!enabled || !read || !writer) return
    const controller = new AbortController()
    request.current = controller
    const { signal } = controller
    const load = async () => {
      // 风格卡在当前轮直接唤醒工具，轮次结束后重新读取，不沿用运行前的偏好。
      const receipts = await Promise.all([writer.check(session), writer.check(session, "design-system")]).catch(() => ["pending"])
      signal.throwIfAborted()
      if (receipts.includes("pending")) {
        setView({ scope, phase: "check" })
        return
      }
      const snapshot = designState(await read("design_state", { sessionId: session }, signal), session)
      signal.throwIfAborted()
      setView({ scope, phase: "ready", snapshot, preferences: snapshot.preferences })
      const preferences = await resolveDesignPreferences(read, snapshot, signal)
      setView(prev => prev?.snapshot === snapshot && prev.phase === "ready" ? { ...prev, preferences } : prev)
    }
    setView(prev => prev?.scope === scope
      ? { ...prev, phase: prev.phase === "check" || prev.phase === "saving" ? "saving" : "loading" }
      : { scope, phase: "loading" })
    void load().catch(() => {
      if (!signal.aborted) setView({ scope, phase: "unavailable" })
    })
    return () => { controller.abort(); request.current = null }
  }, [enabled, read, writer, session, scope, running, revision])

  function refresh() { reload(n => n + 1) }
  async function select(kind: ResourceKind, item?: DesignResource) {
    const active = request.current
    if (!active || active.signal.aborted || !writer || running || current?.phase !== "ready" || !current.snapshot ||
      !channel?.design?.supports(preferenceTools[kind]) || sameDesignResource(current.snapshot.preferences[kind], item)) return
    // 先关掉本轮选择入口，再提交一次，迟到的目录结果不能回写。
    request.current = null
    setView({ ...current, phase: "saving" })
    try {
      const result = await writer.set(session, current.snapshot.revision, kind, item)
      if (active.signal.aborted) return
      if (result === "completed" || result === "pending") refresh()
      else setView({ scope, phase: "check" })
    } catch {
      if (!active.signal.aborted) setView({ scope, phase: "check" })
    }
  }
  return {
    enabled,
    phase: current?.phase ?? "loading",
    busy: current?.phase === "saving" || current?.phase === "check",
    type: current?.snapshot?.type,
    canvasId: current?.snapshot?.canvasId,
    preferences: current?.preferences,
    refresh,
    select,
  }
}
