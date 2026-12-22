import { createContext, useContext, useEffect, useSyncExternalStore } from "react"
import { useSelector } from "react-redux"
import type { DeviceConfigState } from "@/lib/device-config-store"
import type { DeviceChannel } from "@/lib/device-connection"
import { deviceSkillLibrary } from "@/lib/device-skill-library"
import type { ModelPreference } from "./model-preference"

export const DeviceSkillContext = createContext<DeviceChannel | undefined>(undefined)
export const ModelPreferenceContext = createContext<ModelPreference | undefined>(undefined)
export const useDeviceSelector = useSelector.withTypes<DeviceConfigState>()
// 空 session 同时用于新聊天与定时任务。菜单、凭证弹窗和读屏标签需明确本次选择的去向。
export const ScheduleComposerContext = createContext(false)
export function useResourceTarget() {
  return useContext(ScheduleComposerContext) ? "定时任务" : "本次对话"
}

const noUpdates = () => () => {}
const empty = () => undefined

export function useDeviceSettings(device?: DeviceChannel) {
  const library = device?.skillConfig && device.canWrite && !device.connectionSignal?.aborted
    ? deviceSkillLibrary(device) : undefined
  const settings = useSyncExternalStore(library?.subscribeSettings ?? noUpdates, library?.settingsSnapshot ?? empty)
  useEffect(() => {
    if (!library) return
    if (library.settingsSnapshot()?.failed) library.refreshSettings()
    return library.watch("")
  }, [library])
  return { library, settings }
}
