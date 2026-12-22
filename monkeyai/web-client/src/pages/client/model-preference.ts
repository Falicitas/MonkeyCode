import {
  isRecord, newModelSelection, thinkingFromLevel, thinkingLevel,
  type ChatModel, type NewModelDraft, type Selection, type Thinking,
} from "../../lib/device-models.ts"
import type { ScheduleModelSettings } from "../../lib/schedule-model-settings.ts"

export function createModelPreference(user: string, machine: string) {
  const scope = JSON.stringify([user, machine])
  const key = "device:chat-preference:" + scope
  let issued = 0
  let saved = 0
  let fallback: NewModelDraft | undefined
  const listeners = new Set<() => void>()

  function read(): NewModelDraft {
    if (fallback !== undefined) return fallback
    try {
      const raw = localStorage.getItem(key)
      if (!raw) return { model: localStorage.getItem("device:last-chat-model:" + scope) ?? undefined }
      const data: unknown = JSON.parse(raw)
      if (!isRecord(data) || typeof data.model !== "string" || !isRecord(data.levels)) return {}
      const depths = Object.fromEntries(Object.entries(data.levels).flatMap(([id, level]) =>
        typeof level === "string" ? [[id, thinkingFromLevel(level)]] : []
      ))
      return { model: data.model, depths }
    } catch {
      return {}
    }
  }

  function select(model: string) {
    const order = ++issued
    return (thinking?: Thinking) => {
      if (order <= saved) return
      saved = order
      const depths = { ...read().depths, ...(thinking ? { [model]: thinking } : {}) }
      if (!thinking) delete depths[model]
      try {
        const levels = Object.fromEntries(Object.entries(depths).map(([id, value]) => [id, thinkingLevel(value)]))
        localStorage.setItem(key, JSON.stringify({ model, levels }))
        fallback = undefined
      } catch {
        fallback = { model, depths }
      }
      return true
    }
  }

  // 只在手动操作时预留顺序；已有会话等设备确认后再写偏好。
  function prepare(change: Selection, current: Selection | undefined, models: ChatModel[]) {
    const model = change.model || (change.thinking && current?.model)
    if (!model) return { change }
    const remember = select(model)
    if (change.model && !change.thinking) {
      const selected = newModelSelection(models, { ...read(), model })
      if (selected.model === model && selected.thinking) change = { ...change, thinking: selected.thinking }
    }
    return { change, remember }
  }

  function prepareDevice(model: string) {
    const remember = select(model)
    return (result: Awaited<ReturnType<ScheduleModelSettings["change"]>>) => {
      if (result.status !== "saved" || result.data?.current !== model) return
      const depth = result.data.rows.find(row => row.id === model)?.depth
      if (remember(depth && depth !== "default" ? thinkingFromLevel(depth) : undefined)) {
        for (const listener of listeners) listener()
      }
    }
  }

  function onDeviceChange(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  return { read, prepare, prepareDevice, onDeviceChange }
}

export type ModelPreference = ReturnType<typeof createModelPreference>
