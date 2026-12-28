package model

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/url"
	"regexp"
	"slices"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/billing"
)

const (
	KindASR           Kind     = "asr"
	ProtocolRealtime  Protocol = "asr_realtime_ws"
	ProtocolBatch     Protocol = "asr_batch_http"
	ProviderBaizhiyun Provider = "baizhiyun"
	ProviderDashScope Provider = "aliyun_dashscope"
	ProviderDeepSeek  Provider = "deepseek"
)

type ASRConfig struct {
	Language    string `json:"language"`
	MaxSeconds  int    `json:"max_duration_seconds"`
	Timeout     int    `json:"timeout_seconds,omitempty"`
	Speaker     bool   `json:"speaker_diarization"`
	Punctuation *bool  `json:"punctuation_enabled,omitempty"`
	ITN         *bool  `json:"itn_enabled,omitempty"`
}

type ASRPricing struct {
	PerMinute *billing.Amount `json:"audio_credits_per_minute"`
}

func (c *ASRConfig) UnmarshalJSON(b []byte) error {
	type fields ASRConfig
	if err := strictASR(b, (*fields)(c)); err != nil {
		return err
	}
	var supplied map[string]json.RawMessage
	if err := json.Unmarshal(b, &supplied); err != nil {
		return err
	}
	if supplied["timeout_seconds"] != nil && c.Timeout <= 0 {
		return errors.New("等待秒数应为 1–120")
	}
	return nil
}
func (p *ASRPricing) UnmarshalJSON(b []byte) error {
	type fields ASRPricing
	return strictASR(b, (*fields)(p))
}
func strictASR(b []byte, dst any) error {
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	return dec.Decode(dst)
}

type ASROptions struct {
	Workspace string `json:"workspace_id,omitempty"`
	Region    string `json:"region,omitempty"`
	Resource  string `json:"resource_id,omitempty"`
}
type AgentASRConfig struct {
	Language   string `json:"language"`
	MaxSeconds int    `json:"max_duration_seconds"`
	Speaker    bool   `json:"speaker_diarization"`
	Stream     bool   `json:"supports_stream"`
}

var workspaceID = regexp.MustCompile(`^[a-z0-9-]{1,63}$`)

func (m *Model) supportsASR() bool {
	if strings.TrimSpace(m.ModelID) == "" {
		return false
	}
	switch m.Provider {
	case ProviderBaizhiyun, ProviderVolcengine:
		return m.Protocol == ProtocolRealtime
	case ProviderDashScope:
		return m.Protocol == ProtocolRealtime && m.ModelID != "fun-asr" && !strings.HasPrefix(m.ModelID, "fun-asr-flash")
	case ProviderDeepSeek:
		return m.Protocol == ProtocolBatch
	}
	return false
}

func validateASR(m *Model) error {
	p := m.ASRPricing
	if p == nil || p.PerMinute == nil || *p.PerMinute < 0 {
		return errors.New("语音配置或每分钟积分无效，时长应为 1–120 秒")
	}
	if m.AdvancedConfig != (AdvancedConfig{}) || m.ImageConfig != nil || m.ImagePricing != nil ||
		m.VideoConfig != nil || m.VideoPricing != nil || m.EmbeddingConfig != nil {
		return errors.New("语音模型不可混用其他模型配置")
	}
	return validateASRConnection(m)
}

func validateASRConnection(m *Model) error {
	c := m.ASRConfig
	if c == nil || c.MaxSeconds < 1 || c.MaxSeconds > billing.MaxASRSeconds || c.Speaker || c.Timeout < 0 || c.Timeout > 120 {
		return errors.New("语音配置无效，时长应为 1–120 秒")
	}
	var opts ASROptions
	if len(m.ProviderOptions) > 0 && (strictASR(m.ProviderOptions, &opts) != nil || bytes.Equal(m.ProviderOptions, []byte("null"))) {
		return errors.New("语音模型供应商参数无效")
	}
	if !m.supportsASR() {
		return errors.New("语音供应商、模型、协议和参数不匹配")
	}
	var endpoint string
	switch m.Provider {
	case ProviderBaizhiyun:
		if opts == (ASROptions{}) {
			endpoint = "wss://asrmodel.app.baizhi.cloud/openapi/v1/realtime"
		}
	case ProviderDeepSeek:
		if opts == (ASROptions{}) {
			endpoint = "https://api.deepseek.com/v1/tools/asr"
		}
	case ProviderDashScope:
		if opts.Resource != "" {
			break
		}
		endpoint = m.BaseURL
		// 兼容旧版 Paraformer 表单，显式地址始终优先。
		if endpoint == "" && m.ModelID == "paraformer-realtime-v2" && workspaceID.MatchString(opts.Workspace) && (opts.Region == "cn-beijing" || opts.Region == "ap-southeast-1") {
			endpoint = "wss://" + opts.Workspace + "." + opts.Region + ".maas.aliyuncs.com/api-ws/v1/inference"
		}
		if endpoint == "" {
			return errors.New("请填写完整的百炼语音识别 Base URL")
		}
	case ProviderVolcengine:
		if opts == (ASROptions{Resource: opts.Resource}) && slices.Contains([]string{"volc.seedasr.sauc.duration", "volc.seedasr.sauc.concurrent"}, opts.Resource) {
			endpoint = "wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async"
		}
	}
	if endpoint == "" {
		return errors.New("语音供应商、模型、协议和参数不匹配")
	}
	if m.BaseURL == "" {
		m.BaseURL = endpoint
	}
	scheme := "wss"
	if m.Protocol == ProtocolBatch {
		scheme = "https"
	}
	u, err := url.Parse(m.BaseURL)
	if err != nil || u.Scheme != scheme || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || strings.ContainsAny(m.BaseURL, "#{}") {
		return errors.New("语音端点必须使用对应的 WSS 或 HTTPS 地址且不含凭据、查询或片段")
	}
	if c.Timeout == 0 {
		c.Timeout = 15
		if m.Protocol == ProtocolBatch {
			c.Timeout = 60
		}
	}
	if c.Language == "" {
		c.Language = "auto"
	}
	if !m.SupportsASRLanguage(c.Language) {
		return errors.New("语音模型不支持指定语言")
	}
	paraformer := m.Provider == ProviderDashScope && m.ModelID == "paraformer-realtime-v2"
	if (c.ITN != nil || c.Punctuation != nil) && m.Provider != ProviderVolcengine && !paraformer {
		return errors.New("当前语音模型不支持设置标点或逆文本规范化")
	}
	m.ASROptions = &opts
	m.ProviderOptions, err = json.Marshal(opts)
	return err
}

func (m *Model) SupportsASRLanguage(lang string) bool {
	if lang == "auto" {
		return true
	}
	if m.Provider == ProviderDeepSeek || (m.Provider == ProviderVolcengine && !strings.HasSuffix(m.BaseURL, "/bigmodel_nostream")) {
		return false
	}
	if slices.Contains([]string{"zh", "zh-CN", "en", "en-US"}, lang) {
		return true
	}
	if m.Provider != ProviderDashScope {
		return false
	}
	if m.ModelID == "fun-asr-realtime-2026-02-28" {
		return lang == "ja"
	}
	return slices.Contains([]string{"ja", "ko", "yue", "de", "fr", "ru"}, lang)
}
