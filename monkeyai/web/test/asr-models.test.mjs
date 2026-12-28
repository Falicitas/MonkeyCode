import assert from "node:assert/strict"
import test from "node:test"
import { asrConnection, asrModels, asrPayload } from "../src/lib/asr-models.ts"

function form(modelId) {
  const data = new FormData()
  for (const [key, value] of Object.entries({
    modelId,
    seconds: "60",
    perMinute: "0.123456",
    language: "auto",
    timeout: "60",
  }))
    data.set(key, value)
  return data
}

test("四个上游使用固定协议，编辑不回填密钥", () => {
  assert.deepEqual(asrModels.map((model) => model.id), [
    "speech-to-text", "paraformer-realtime-v2", "bigmodel", "deepseek-asr",
  ])
  for (const m of asrModels) {
    const data = form("  ")
    data.set("baseUrl", m.batch ? "https://example.test/asr" : "wss://example.test/live")
    assert.throws(() => asrConnection(m.provider, data), /模型名称/)
    data.set("modelId", "  custom-asr  ")
    const probe = asrConnection(m.provider, data)
    const input = asrPayload(m.provider, data)
    assert.equal(input.model_id, "custom-asr")
    assert.equal(probe.model_id, input.model_id)
    assert.equal(input.provider, m.provider)
    assert.equal(probe.protocol, input.protocol)
    assert.equal(input.protocol, m.batch ? "asr_batch_http" : "asr_realtime_ws")
    assert.equal(input.api_key, undefined)
    assert.equal(input.asr_pricing.audio_credits_per_minute, "0.123456")
    assert.equal(input.asr_config.max_duration_seconds, 60)
    assert.equal("storage_profile_id" in input.provider_options, false)
  }
})

test("百炼两种实时模型共用连接，测试和保存使用编辑后的名称", () => {
  const provider = "aliyun_dashscope"
  const data = form("paraformer-realtime-v2")
  assert.throws(() => asrConnection(provider, data), /Base URL/)
  data.set("baseUrl", "wss://example.test/live")
  data.set("apiKey", "fixture")
  const original = { asr_config: { itn_enabled: true, punctuation_enabled: false } }
  for (const id of ["paraformer-realtime-v2", "fun-asr-realtime-2026-02-28"]) {
    data.set("modelId", " " + id + " ")
    for (const input of [asrConnection(provider, data, original), asrPayload(provider, data, original)]) {
      assert.equal(input.model_id, id)
      assert.equal(input.provider, provider)
      assert.equal(input.protocol, "asr_realtime_ws")
      assert.equal(input.base_url, data.get("baseUrl"))
      assert.equal(input.api_key, "fixture")
      assert.deepEqual(input.provider_options, {})
      assert.equal(input.asr_config.itn_enabled, id === "paraformer-realtime-v2" ? true : undefined)
      assert.equal(input.asr_config.punctuation_enabled, id === "paraformer-realtime-v2" ? false : undefined)
    }
  }
})

test("测试使用与保存相同的连接配置，不需要单价或授权", () => {
  const data = form("deepseek-asr")
  data.delete("perMinute")
  data.set("baseUrl", "https://example.test/v1/tools/asr")
  data.set("proxyId", "test-proxy")
  const probe = asrConnection("deepseek", data)
  const saved = asrPayload("deepseek", data)
  assert.equal(probe.model_id, "deepseek-asr")
  assert.equal(probe.base_url, data.get("baseUrl"))
  assert.equal(probe.proxy_id, "test-proxy")
  assert.equal("asr_pricing" in probe, false)
  assert.equal("authorization" in probe, false)
  for (const [key, value] of Object.entries(probe)) assert.deepEqual(value, saved[key])
})

test("火山旧版两段凭据不可缺失或与新版混用", () => {
  const data = form("bigmodel")
  data.set("appKey", "fixture")
  assert.throws(() => asrPayload("volcengine", data))
  data.set("accessKey", "fixture")
  assert.equal(asrPayload("volcengine", data).provider_options.app_key, "fixture")
  data.set("apiKey", "fixture")
  assert.throws(() => asrPayload("volcengine", data))
})
