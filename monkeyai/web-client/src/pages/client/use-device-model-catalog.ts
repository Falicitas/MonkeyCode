import { useEffect } from "react"
import type { DeviceChannel } from "@/lib/device-connection"
import { loadDeviceModels } from "@/lib/device-config-store"
import { useDeviceSelector } from "./device-skill-context"

export function useDeviceModelCatalog(channel?: DeviceChannel) {
  const current = useDeviceSelector(state => channel ? state.catalog : undefined)
  useEffect(() => {
    if (channel) void loadDeviceModels(channel)
  }, [channel])
  return {
    // models 也是发送路径的输入，绝不能用本地目录作兜底。
    models: current?.models ?? [],
    preview: current?.preview,
    error: current?.error,
    loading: current?.status === "idle" || current?.status === "loading",
    reload: () => { if (channel) void loadDeviceModels(channel, true) },
  }
}
