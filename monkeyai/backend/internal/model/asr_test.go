package model

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/billing"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"strings"
	"testing"
)

type asrRepo struct {
	*repositoryStub
	defaultID string
}

func (r asrRepo) DefaultASR(context.Context) (string, error) { return r.defaultID, nil }

func asrInput() SaveInput {
	return SaveInput{Kind: KindASR, ModelID: "speech-to-text", Provider: ProviderBaizhiyun, Protocol: ProtocolRealtime, DisplayName: "实时语音", APIKey: "fixture-key", Authorization: Authorization{AllUsers: true}, ASRConfig: &ASRConfig{MaxSeconds: 60}, ASRPricing: &ASRPricing{PerMinute: new(billing.Amount)}}
}
func TestASRModel(t *testing.T) {
	for _, tc := range []struct {
		provider Provider
		id       string
		protocol Protocol
		options  string
	}{
		{ProviderBaizhiyun, "speech-to-text", ProtocolRealtime, "{}"},
		{ProviderDashScope, "paraformer-realtime-v2", ProtocolRealtime, `{"workspace_id":"test","region":"cn-beijing"}`},
		{ProviderVolcengine, "bigmodel", ProtocolRealtime, `{"resource_id":"volc.seedasr.sauc.duration"}`},
		{ProviderDeepSeek, "deepseek-asr", ProtocolBatch, "{}"},
	} {
		in := asrInput()
		in.ModelID, in.Provider, in.Protocol, in.ProviderOptions = tc.id, tc.provider, tc.protocol, json.RawMessage(tc.options)
		svc := NewService(&repositoryStub{}).WithASR(t.TempDir())
		m, err := svc.Create(t.Context(), "admin", in)
		if err != nil || m.BaseURL == "" || m.ASRConfig.Language != "auto" || m.ASRConfig.Timeout == 0 {
			t.Fatal(tc.id, err)
		}
	}
	for _, change := range []func(*SaveInput){
		func(i *SaveInput) { i.OwnershipType = "user" },
		func(i *SaveInput) { i.ASRConfig.MaxSeconds = 121 },
		func(i *SaveInput) { i.ASRPricing = nil },
		func(i *SaveInput) { *i.ASRPricing.PerMinute = -1 },
		func(i *SaveInput) { i.AdvancedConfig = validInput().AdvancedConfig },
		func(i *SaveInput) { i.ImageConfig = &ImageConfig{} },
		func(i *SaveInput) { i.Protocol = ProtocolBatch },
		func(i *SaveInput) { i.BaseURL = "https://invalid.example" },
		func(i *SaveInput) { i.ProviderOptions = json.RawMessage(`{"secret":true}`) },
	} {
		in := asrInput()
		change(&in)
		if _, err := systemModelFromInput(in); err == nil {
			t.Fatal("非法配置通过校验")
		}
	}
	if _, err := userModelFromInput(UserInput{Kind: KindASR}); err == nil {
		t.Fatal("不能自建语音模型")
	}
	text := validInput()
	text.ASRConfig = asrInput().ASRConfig
	if _, err := systemModelFromInput(text); err == nil {
		t.Fatal("文本模型不能配置语音参数")
	}
}

func TestASRCustomModelID(t *testing.T) {
	for _, tc := range []struct {
		provider     Provider
		protocol     Protocol
		url, options string
	}{
		{ProviderBaizhiyun, ProtocolRealtime, "", "{}"},
		{ProviderDashScope, ProtocolRealtime, "wss://example.test/asr", "{}"},
		{ProviderVolcengine, ProtocolRealtime, "", `{"resource_id":"volc.seedasr.sauc.duration"}`},
		{ProviderDeepSeek, ProtocolBatch, "", "{}"},
	} {
		t.Run(string(tc.provider), func(t *testing.T) {
			in := asrInput()
			in.Provider, in.Protocol, in.ModelID = tc.provider, tc.protocol, " custom-asr "
			in.BaseURL, in.ProviderOptions = tc.url, json.RawMessage(tc.options)
			s := NewService(&repositoryStub{})
			m, err := s.Create(t.Context(), "admin", in)
			if err != nil || m.ModelID != "custom-asr" {
				t.Fatal("未保存自定义名称", err)
			}
			target, err := s.ResolveASR(t.Context(), "user", m.ModelID+"@"+m.ID)
			if err != nil || target.ModelID != m.ModelID || target.Provider != tc.provider || target.Protocol != tc.protocol {
				t.Fatal("自定义名称未按服务路由", err)
			}
			if target.SupportsASRLanguage("zh-CN") != (tc.provider == ProviderBaizhiyun || tc.provider == ProviderDashScope) {
				t.Fatal("自定义名称改变了服务的语言限制")
			}
			probe := ASRProbeInput{ModelResourceID: m.ID, ModelID: "renamed", Provider: tc.provider, Protocol: tc.protocol,
				BaseURL: m.BaseURL, ASRConfig: in.ASRConfig}
			target, err = s.ASRProbeTarget(t.Context(), probe)
			if err != nil || target.ModelID != probe.ModelID || target.APIKey != m.APIKey {
				t.Fatal("仅改名后无法测试原连接", err)
			}
			in.ModelID, in.APIKey, in.ProviderOptions = probe.ModelID, "", nil
			updated, err := s.Update(t.Context(), m.ID, "admin", in)
			if err != nil || updated.ModelID != probe.ModelID || updated.APIKey != m.APIKey || updated.BaseURL != m.BaseURL {
				t.Fatal("仅改名后无法保留原连接", err)
			}
			probe.ModelID = "   "
			if _, err := s.ASRProbeTarget(t.Context(), probe); err == nil {
				t.Fatal("空名称不得测试")
			}
		})
	}
}

func TestDashScopeASRBaseURL(t *testing.T) {
	s := NewService(&repositoryStub{})
	in := asrInput()
	in.Provider, in.ModelID = ProviderDashScope, "paraformer-realtime-v2"
	for _, endpoint := range []string{"", "https://custom.example.test/realtime", "wss://{workspace_id}.{region}.maas.aliyuncs.com/api-ws/v1/inference"} {
		in.BaseURL = endpoint
		if _, err := s.Create(t.Context(), "admin", in); err == nil {
			t.Fatalf("不应接受百炼地址 %q", endpoint)
		}
	}
	in.BaseURL = "wss://custom.example.test/realtime"
	m, err := s.Create(t.Context(), "admin", in)
	if err != nil || m.BaseURL != in.BaseURL || string(m.ProviderOptions) != "{}" {
		t.Fatal("无法直接使用百炼地址", err)
	}
	probe := ASRProbeInput{ModelResourceID: m.ID, Provider: in.Provider, ModelID: in.ModelID, Protocol: in.Protocol,
		BaseURL: in.BaseURL, ASRConfig: in.ASRConfig}
	target, err := s.ASRProbeTarget(t.Context(), probe)
	if err != nil || target.BaseURL != in.BaseURL || target.APIKey != in.APIKey {
		t.Fatal("测试应直接复用地址和原凭据", err)
	}
	in.APIKey = ""
	updated, err := s.Update(t.Context(), m.ID, "admin", in)
	if err != nil || updated.BaseURL != in.BaseURL || updated.APIKey != m.APIKey {
		t.Fatal("编辑时地址或已保存凭据丢失", err)
	}
}

func TestDashScopeRealtimeModel(t *testing.T) {
	const id = "fun-asr-realtime-2026-02-28"
	s := NewService(&repositoryStub{})
	in := asrInput()
	in.Provider, in.ModelID, in.BaseURL = ProviderDashScope, "paraformer-realtime-v2", "wss://custom.example.test/realtime"
	stored, err := s.Create(t.Context(), "admin", in)
	if err != nil {
		t.Fatal(err)
	}
	in.ModelID, in.APIKey = id, ""
	in.ASRConfig = &ASRConfig{Language: "ja", MaxSeconds: 45}
	probe := ASRProbeInput{ModelResourceID: stored.ID, Provider: in.Provider, ModelID: id, Protocol: ProtocolRealtime,
		BaseURL: in.BaseURL, ASRConfig: in.ASRConfig}
	target, err := s.ASRProbeTarget(t.Context(), probe)
	if err != nil || target.ModelID != id || target.APIKey != stored.APIKey || target.BaseURL != stored.BaseURL {
		t.Fatal("同一百炼连接应能测试另一个实时模型", err)
	}
	probe.BaseURL = "wss://changed.example.test/realtime"
	if _, err := s.ASRProbeTarget(t.Context(), probe); err == nil {
		t.Fatal("更改模型名称不能绕过密钥复用的地址检查")
	}
	updated, err := s.Update(t.Context(), stored.ID, "admin", in)
	if err != nil || updated.ModelID != id || updated.APIKey != stored.APIKey || updated.BaseURL != stored.BaseURL {
		t.Fatal("更新百炼模型时没有保留连接配置", err)
	}
	s = NewService(&repositoryStub{models: []Model{updated}})
	target, err = s.ResolveASR(t.Context(), "user", id+"@"+stored.ID)
	if err != nil || target.ModelID != id || target.Protocol != ProtocolRealtime {
		t.Fatal("未解析到更新后的实时模型", err)
	}
	if _, err := s.ResolveASR(t.Context(), "user", stored.ModelID+"@"+stored.ID); !errors.Is(err, ErrUnauthorized) {
		t.Fatal("旧引用不能调用新模型", err)
	}
	for _, lang := range []string{"auto", "zh-CN", "en-US", "ja"} {
		if !updated.SupportsASRLanguage(lang) {
			t.Errorf("缺少语言 %s", lang)
		}
	}
	if updated.SupportsASRLanguage("yue") {
		t.Fatal("不能向该模型传入粤语提示")
	}
	in.ASRConfig.ITN = new(bool)
	if _, err := systemModelFromInput(in); err == nil {
		t.Fatal("不能向该模型传入 Paraformer 专用参数")
	}
}

func TestUnsupportedFunASR(t *testing.T) {
	for _, id := range []string{"fun-asr", "fun-asr-flash-2026-06-15"} {
		t.Run(id, func(t *testing.T) {
			in := asrInput()
			in.Provider, in.ModelID, in.Protocol = ProviderDashScope, id, ProtocolBatch
			if (&Model{Provider: in.Provider, ModelID: id, Protocol: ProtocolRealtime}).supportsASR() {
				t.Fatal("不能用实时协议启用已移除的模型")
			}
			in.BaseURL = "https://example.test/transcription"
			old := Model{ID: "old", Kind: KindASR, ModelID: in.ModelID, OwnershipType: "system", Enabled: true,
				Provider: in.Provider, Protocol: in.Protocol, ASRConfig: in.ASRConfig, ASRPricing: in.ASRPricing}
			s := NewService(&repositoryStub{models: []Model{old}})
			if _, err := s.Create(t.Context(), "admin", in); err == nil {
				t.Fatal("不能新建已移除的模型")
			}
			probe := ASRProbeInput{ModelID: id, Provider: in.Provider, Protocol: in.Protocol, BaseURL: in.BaseURL, APIKey: in.APIKey, ASRConfig: in.ASRConfig}
			if _, err := s.ASRProbeTarget(t.Context(), probe); err == nil {
				t.Fatal("不能测试已移除的模型")
			}
			if _, err := s.ResolveASR(t.Context(), "user", old.ModelID); !errors.Is(err, ErrUnauthorized) {
				t.Fatal("旧配置不应路由到其他模型", err)
			}
			if list, err := s.AgentModels(t.Context(), "user"); err != nil || len(list) != 0 {
				t.Fatal("旧配置不能出现在可用模型中", err)
			}
			if _, err := s.SetEnabled(t.Context(), old.ID, true); err == nil {
				t.Fatal("不应重新启用旧模型")
			}
		})
	}
}

func TestASRCatalogAndResolve(t *testing.T) {
	repo := &asrRepo{repositoryStub: &repositoryStub{}, defaultID: "20222222-2222-4222-8222-222222222222"}
	s := NewService(repo)
	m, err := s.Create(t.Context(), "admin", asrInput())
	if err != nil {
		t.Fatal(err)
	}
	m.ID = repo.defaultID
	repo.models = append(repo.models, m, Model{Kind: KindText})
	data, err := s.asrCatalog(t.Context(), "u", resource.CatalogFilter{}, nil, 1, 1)
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ := json.Marshal(data)
	if data["total_count"] != 2 || !strings.Contains(string(encoded), "speech-to-text@"+m.ID) || strings.Contains(string(encoded), "fixture-key") {
		t.Fatal("默认项、分页或凭据过滤错误")
	}
	if _, err := s.ResolveASR(t.Context(), "u", m.ModelID); !errors.Is(err, ErrAmbiguousASR) {
		t.Fatal(err)
	}
	if _, err := s.ResolveASR(t.Context(), "u", "wrong@"+m.ID); !errors.Is(err, ErrUnauthorized) {
		t.Fatal(err)
	}
	if t1, err := s.ResolveASR(t.Context(), "u", m.ModelID+"@"+m.ID); err != nil || t1.ID != m.ID {
		t.Fatal(err)
	}
	repo.models[1].Enabled = false
	data, err = s.asrCatalog(t.Context(), "u", resource.CatalogFilter{}, nil, 1, 1)
	encoded, _ = json.Marshal(data)
	if err != nil || !strings.Contains(string(encoded), `"default_asr_model":null`) {
		t.Fatal("停用后仍暴露默认项")
	}
}
func TestASRProbeTarget(t *testing.T) {
	repo := &repositoryStub{}
	s := NewService(repo)
	stored, err := s.Create(t.Context(), "admin", asrInput())
	if err != nil {
		t.Fatal(err)
	}
	in := ASRProbeInput{ModelResourceID: stored.ID, ModelID: stored.ModelID, Provider: stored.Provider,
		Protocol: stored.Protocol, BaseURL: stored.BaseURL, ASRConfig: asrInput().ASRConfig}
	target, err := s.ASRProbeTarget(t.Context(), in)
	if err != nil || target.APIKey != stored.APIKey {
		t.Fatal("编辑时未复用已保存凭据", err)
	}
	in.BaseURL = "wss://changed.example.test/asr"
	if _, err = s.ASRProbeTarget(t.Context(), in); err == nil {
		t.Fatal("不能向新地址发送已保存凭据")
	}
	in.APIKey = "new-fixture"
	target, err = s.ASRProbeTarget(t.Context(), in)
	if err != nil || target.APIKey != in.APIKey || target.BaseURL != in.BaseURL || len(repo.models) != 1 || repo.models[0].APIKey != stored.APIKey {
		t.Fatal("测试应只使用草稿而不保存模型", err)
	}
}

func TestASRLegacyKey(t *testing.T) {
	s := NewService(&repositoryStub{}).WithASR(t.TempDir())
	in := asrInput()
	in.ModelID = "bigmodel"
	in.Provider = ProviderVolcengine
	in.APIKey = ""
	in.ProviderOptions = json.RawMessage(`{"resource_id":"volc.seedasr.sauc.duration","app_key":"app-fixture","access_key":"access-fixture"}`)
	m, err := s.Create(t.Context(), "admin", in)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(m.APIKey+string(m.ProviderOptions), "fixture") {
		t.Fatal("凭据未分离")
	}
	target, err := s.ResolveASR(t.Context(), "u", "bigmodel")
	if err != nil || target.AccessKey != "access-fixture" || target.AppKey != "app-fixture" {
		t.Fatal("旧版凭据无法读取", err)
	}
}
