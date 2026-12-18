import type { DeviceSchedules, SchedulePlan, ScheduleTiming } from "./device-schedules.ts"
import { knownNextRun, scheduleTiming } from "./schedule-draft.ts"

type Preview = {
  timing: { source?: DeviceSchedules; params: ScheduleTiming; key: string }
  next?: number | "error" | "noFuture"
}

// 只按连接与排期隔离。改名、正文、资源等不触发预览，也不会清除设备对这份排期的拒绝。
export function schedulePreview(source: DeviceSchedules | undefined, draft: SchedulePlan, previous?: Preview): Preview {
  const params = scheduleTiming(draft)
  const key = JSON.stringify([params, draft.at, draft.expiresAt, draft.enabled])
  if (previous && previous.timing.source === source && previous.timing.key === key) return previous
  return { timing: { source, params, key } }
}

export function updatePreview(current: Preview, request: Preview, value: NonNullable<Preview["next"]> | "retry"): Preview {
  // 到点刷新和保存可能交错。明确的写入拒绝覆盖同一排期的所有预览，包括在途重查。
  if (current.timing !== request.timing || current.next === "noFuture") return current
  if (value !== "noFuture" && current !== request) return current
  return { timing: current.timing, next: value === "retry" ? undefined : value }
}

export function previewTime(initial: SchedulePlan, draft: SchedulePlan, preview: Preview, now = Date.now()) {
  if (!draft.enabled) return
  if (preview.next === "noFuture") return 0
  const next = knownNextRun(initial, draft, now) ?? preview.next
  return typeof next === "number" && draft.expiresAt && next > draft.expiresAt ? 0 : next
}

export function watchPreviewTime(next: number, refresh: () => void) {
  let refreshed = false, timer: ReturnType<typeof setTimeout>
  function check() {
    clearTimeout(timer)
    if (refreshed) return
    const delay = next - Date.now()
    if (delay > 0) timer = setTimeout(check, Math.min(delay, 2_147_483_647))
    else { refreshed = true; refresh() }
  }
  check()
  window.addEventListener("focus", check)
  document.addEventListener("visibilitychange", check)
  return () => {
    clearTimeout(timer)
    window.removeEventListener("focus", check)
    document.removeEventListener("visibilitychange", check)
  }
}
