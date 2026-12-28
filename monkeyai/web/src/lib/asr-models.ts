export const asrModels = [
  {
    id: "speech-to-text",
    provider: "baizhiyun",
    label: "百智云智能语音",
    baseUrl: "wss://asrmodel.app.baizhi.cloud/openapi/v1/realtime",
    guide: "https://asrmodel.app.baizhi.cloud/developer-access",
    batch: false,
  },
  {
    id: "paraformer-realtime-v2",
    provider: "aliyun_dashscope",
    label: "百炼实时语音",
    baseUrl:
      "wss://{workspace_id}.{region}.maas.aliyuncs.com/api-ws/v1/inference",
    guide: "https://help.aliyun.com/zh/model-studio/paraformer-client-events",
    batch: false,
  },
  {
    id: "bigmodel",
    provider: "volcengine",
    label: "火山豆包",
    baseUrl: "wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async",
    guide: "https://www.volcengine.com/docs/6561/1354869",
    batch: false,
  },
  {
    id: "deepseek-asr",
    provider: "deepseek",
    label: "DeepSeek ASR",
    baseUrl: "https://api.deepseek.com/v1/tools/asr",
    guide: "https://api-docs.deepseek.com/zh-cn/guides/asr/",
    batch: true,
  },
] as const

export type ASRFields = {
  asr_config?: {
    language: string
    max_duration_seconds: number
    timeout_seconds: number
    itn_enabled?: boolean
    punctuation_enabled?: boolean
  }
  asr_pricing?: { audio_credits_per_minute: string }
  provider_options?: {
    resource_id?: string
  }
  app_key_configured?: boolean
}

export function asrConnection(provider: string, form: FormData, original?: ASRFields) {
  const entry = asrModels.find((item) => item.provider === provider)
  if (!entry) throw new Error("请选择语音服务")
  const value = (name: string) => String(form.get(name) ?? "").trim()
  const id = value("modelId")
  if (!id) throw new Error("请填写模型名称")
  if (entry.provider === "aliyun_dashscope" && !value("baseUrl"))
    throw new Error("请填写完整的百炼语音识别 Base URL")
  const legacy = value("appKey") || value("accessKey")
  if (legacy && (!value("appKey") || !value("accessKey") || value("apiKey")))
    throw new Error("请填写完整的一套火山凭据")
  const provider_options =
    entry.provider === "volcengine"
      ? {
          resource_id: value("resource"),
          app_key: value("appKey") || undefined,
          access_key: value("accessKey") || undefined,
        }
      : {}
  const config = { ...original?.asr_config }
  if (entry.provider === "aliyun_dashscope" && id !== "paraformer-realtime-v2") {
    delete config.itn_enabled
    delete config.punctuation_enabled
  }
  return {
    model_id: id,
    base_url: value("baseUrl"),
    proxy_id: value("proxyId").replace(/^__direct__$/, ""),
    provider: entry.provider,
    protocol: entry.batch ? "asr_batch_http" : "asr_realtime_ws",
    provider_options,
    api_key: value("apiKey") || undefined,
    asr_config: {
      ...config,
      language: value("language"),
      max_duration_seconds: Number(value("seconds")),
      timeout_seconds: Number(value("timeout")),
    },
  }
}

export function asrPayload(provider: string, form: FormData, original?: ASRFields) {
  return {
    ...asrConnection(provider, form, original),
    kind: "asr",
    asr_pricing: {
      audio_credits_per_minute: String(form.get("perMinute") ?? "").trim(),
    },
    credit_multiplier: Number(form.get("multiplier")) || 1,
  }
}
