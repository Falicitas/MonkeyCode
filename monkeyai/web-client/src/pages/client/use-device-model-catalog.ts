import { useEffect, useState } from "react"
import type { DeviceChannel } from "@/lib/device-connection"
import type { ChatModel } from "@/lib/device-models"

const cached = new WeakMap<DeviceChannel, { models?: ChatModel[]; pending?: Promise<ChatModel[]> }>()

function load(channel: DeviceChannel) {
  const entry = cached.get(channel) ?? {}
  cached.set(channel, entry)
  if (entry.models) return Promise.resolve(entry.models)
  if (!entry.pending) {
    entry.pending = channel.models().then((models) => {
      entry.models = models
      entry.pending = undefined
      return models
    }, (error) => {
      entry.pending = undefined
      throw error
    })
  }
  return entry.pending
}

function invalidate(channel: DeviceChannel) {
  cached.delete(channel)
}

export function useDeviceModelCatalog(channel?: DeviceChannel) {
  const [attempt, retry] = useState(0)
  const [result, setResult] = useState<{
    channel: DeviceChannel
    attempt: number
    models: ChatModel[]
    error?: string
  }>()
  useEffect(() => {
    if (!channel) return
    let live = true
    load(channel).then(
      (models) => {
        if (live) setResult({ channel, attempt, models })
      },
      (error) => {
        if (live)
          setResult({
            channel,
            attempt,
            models: [],
            error:
              error instanceof Error ? error.message : "无法读取模型目录。",
          })
      }
    )
    return () => {
      live = false
    }
  }, [channel, attempt])
  const current =
    result?.channel === channel && result?.attempt === attempt
      ? result
      : undefined
  return {
    models: current?.models ?? [],
    error: current?.error,
    loading: !!channel && !current,
    reload: () => { invalidate(channel!); retry((n) => n + 1) },
  }
}
