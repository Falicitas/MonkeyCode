import { configureStore, createSlice, type PayloadAction } from "@reduxjs/toolkit"
import type { DeviceChannel } from "./device-connection"
import type { DeviceConfigPreview, ModelSummary } from "./device-config-cache"
import type { ChatModel } from "./device-models"
import type { ModelEntry } from "./schedule-model-settings"

type ModelCatalog = {
  status: "idle" | "loading" | "ready" | "error"
  preview?: ModelSummary[]
  models?: ChatModel[]
  directory?: ModelEntry[]
  error?: string
}
// 仅设置页读取尚未确认的开关。账号绑定、路径和设备版本不随展示缓存恢复。
export type DefaultEdit = { resource: string; enabled: boolean; status: "saving" | "unknown" | "failed" }
export type DeviceConfigState = {
  source: "empty" | "cache" | "device" | "denied"
  config?: DeviceConfigPreview
  catalog: ModelCatalog
  edits: DefaultEdit[]
}
const initialState: DeviceConfigState = { source: "empty", catalog: { status: "idle" }, edits: [] }

// 只恢复展示字段。授权、版本校验、账号绑定和会话命令仍由当前连接处理。
const deviceConfig = createSlice({
  name: "deviceConfig",
  initialState,
  reducers: {
    hydrated(state, { payload }: PayloadAction<DeviceConfigPreview>) {
      if (state.source !== "empty") return
      state.config = payload
      state.source = "cache"
    },
    received(state, { payload }: PayloadAction<DeviceConfigPreview>) {
      state.config = payload
      state.source = "device"
    },
    editing(state, { payload }: PayloadAction<DefaultEdit>) {
      const index = state.edits.findIndex(item => item.resource === payload.resource)
      if (index === -1) state.edits.push(payload)
      else state.edits[index] = payload
    },
    settled(state, { payload }: PayloadAction<string>) {
      state.edits = state.edits.filter(item => item.resource !== payload)
    },
    refreshed(state) {
      state.edits = state.edits.filter(item => item.status === "saving")
    },
    denied(state) {
      state.source = "denied"
      state.edits = []
      delete state.config
      state.catalog = { ...state.catalog, preview: undefined }
    },
    modelsRequested(state) {
      state.catalog = { status: "loading", preview: state.catalog.preview }
    },
    modelsHydrated(state, { payload }: PayloadAction<ModelSummary[]>) {
      if (state.source !== "denied" && state.catalog.status !== "ready") state.catalog.preview = payload
    },
    modelsReceived(state, { payload }: PayloadAction<{ models: ChatModel[]; directory?: ModelEntry[] }>) {
      state.catalog = { status: "ready", ...payload }
    },
    modelsFailed(state, { payload }: PayloadAction<{ error: string; denied: boolean }>) {
      state.catalog = { status: "error", error: payload.error, preview: payload.denied ? undefined : state.catalog.preview }
    },
    disconnected: () => initialState,
  },
})

export const configActions = deviceConfig.actions
const createStore = () => configureStore({
  reducer: deviceConfig.reducer,
  // 在线模型可能带有分享者信息，不把 action 和状态历史发给浏览器扩展。
  devTools: false,
})
const stores = new WeakMap<DeviceChannel, ReturnType<typeof createStore>>()
const disconnected = createStore()

// Store 跟随授权连接而非页面组件；切设备时无需等 effect 清空上个账号的状态。
export function deviceConfigStore(channel?: DeviceChannel) {
  if (!channel || channel.connectionSignal?.aborted) return disconnected
  const existing = stores.get(channel)
  if (existing) return existing
  const store = createStore()
  stores.set(channel, store)
  channel.connectionSignal?.addEventListener("abort", () => store.dispatch(configActions.disconnected()), { once: true })
  return store
}

export async function loadDeviceModels(channel: DeviceChannel, retry = false) {
  if (channel.connectionSignal?.aborted) return
  const { getState, dispatch } = deviceConfigStore(channel)
  const { status } = getState().catalog
  if (status === "loading" || (status !== "idle" && !retry)) return
  dispatch(configActions.modelsRequested())
  const cache = channel.configCache
  // 网络可能比 IndexedDB 更早失败。仅同一次加载的临时错误允许迟到的缓存补齐展示。
  let request = getState().catalog
  if (cache && status === "idle") {
    void cache.readModels().then(rows => {
      if (rows && getState().catalog === request && !channel.connectionSignal?.aborted) dispatch(configActions.modelsHydrated(rows))
    }).catch(() => { /* 持久化不可用时仍从接口加载。 */ })
  }
  try {
    let directory: ModelEntry[] | undefined
    const models = await channel.models(undefined, rows => { directory = rows })
    if (channel.connectionSignal?.aborted) return
    dispatch(configActions.modelsReceived({ models, ...(directory && { directory }) }))
    if (getState().source !== "denied") cache?.saveModels(models)
  } catch (error) {
    if (channel.connectionSignal?.aborted) return
    const denied = error instanceof Error && "modelsAccessDenied" in error && error.modelsAccessDenied === true
    if (denied) cache?.removeModels()
    dispatch(configActions.modelsFailed({ error: error instanceof Error ? error.message : "无法读取模型目录。", denied }))
    if (!denied) request = getState().catalog
  }
}

// 设置页和输入框共用账号目录；取消页面读取不应中断其他消费者的请求。
export async function accountModelDirectory(channel: DeviceChannel, refresh: boolean, signal: AbortSignal) {
  const store = deviceConfigStore(channel)
  signal.throwIfAborted()
  void loadDeviceModels(channel, refresh || store.getState().catalog.status === "error")
  if (store.getState().catalog.status === "loading") {
    await new Promise<void>(resolve => {
      const done = () => {
        off()
        signal.removeEventListener("abort", done)
        resolve()
      }
      const off = store.subscribe(() => { if (store.getState().catalog.status !== "loading") done() })
      signal.addEventListener("abort", done, { once: true })
    })
  }
  signal.throwIfAborted()
  channel.connectionSignal?.throwIfAborted()
  const { catalog, source } = store.getState()
  if (source === "denied" || !catalog.directory) throw new Error("model_directory_unavailable")
  return catalog.directory
}
