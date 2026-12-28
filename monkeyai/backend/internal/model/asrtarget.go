package model

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/database"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/directory"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model/sqlc"
)

const legacyKeyPrefix = "asr:volc:v1:"

func (s *Service) WithASR(stateDir string) *Service {
	if stateDir != "" {
		s.asrStateDir = filepath.Join(stateDir, "asr")
	}
	return s
}

func (s *Service) prepareASR(in *SaveInput, old Model) error {
	same := old.Kind == KindASR && old.Provider == in.Provider && old.Protocol == in.Protocol
	if same && len(in.ProviderOptions) == 0 {
		in.ProviderOptions = old.ProviderOptions
	}
	in.APIKey = strings.TrimSpace(in.APIKey)
	if strings.HasPrefix(in.APIKey, legacyKeyPrefix) {
		return errors.New("语音模型凭据格式无效")
	}
	if in.Provider == ProviderVolcengine {
		var opts struct {
			Resource string  `json:"resource_id"`
			App      *string `json:"app_key"`
			Access   *string `json:"access_key"`
		}
		if strictASR(in.ProviderOptions, &opts) != nil {
			return errors.New("火山语音配置无效")
		}
		if opts.App != nil || opts.Access != nil {
			if in.APIKey != "" || opts.App == nil || opts.Access == nil || strings.TrimSpace(*opts.App) == "" || strings.TrimSpace(*opts.Access) == "" {
				return errors.New("火山新旧凭据互斥，旧凭据需同时填写两项")
			}
			raw, err := json.Marshal([2]string{*opts.App, *opts.Access})
			if err != nil {
				return err
			}
			sealed, err := directory.Seal(s.asrStateDir, string(raw))
			if err != nil {
				return err
			}
			in.APIKey = legacyKeyPrefix + base64.StdEncoding.EncodeToString(sealed)
		}
		raw, err := json.Marshal(ASROptions{Resource: opts.Resource})
		if err != nil {
			return err
		}
		in.ProviderOptions = raw
	}
	if in.APIKey == "" && !same {
		return errors.New("新建或更换供应商时需要提供语音模型凭据")
	}
	return nil
}
func (m *Model) markASRCredentials() {
	legacy := strings.HasPrefix(m.APIKey, legacyKeyPrefix)
	m.APIKeyConfigured = m.APIKey != "" && !legacy
	m.AppKeyConfigured = legacy
	m.AccessKeyConfigured = legacy
}

func marshalASR(m Model) ([]byte, []byte, error) {
	if m.Kind != KindASR {
		return nil, nil, nil
	}
	cfg, err := json.Marshal(m.ASRConfig)
	if err != nil {
		return nil, nil, err
	}
	price, err := json.Marshal(m.ASRPricing)
	return cfg, price, err
}

func (p *Postgres) DefaultASR(ctx context.Context) (string, error) {
	return sqlc.New(database.Reader(ctx, p.pool)).DefaultASR(ctx)
}

var ErrAmbiguousASR = errors.New("语音模型重名，请使用目录的完整标识")

type ASRTarget struct {
	Model
	ProxyURL          string `json:"-"`
	AppKey, AccessKey string `json:"-"`
}

// ResolveASR 使用握手已认证的用户，不能以裸名选择第一个同名收费资源。
func (s *Service) ResolveASR(ctx context.Context, userID, requested string) (ASRTarget, error) {
	if userID == "" || requested == "" {
		return ASRTarget{}, ErrUnauthorized
	}
	ref := parseModelReference(requested)
	items, err := s.repository.ResolveCandidates(ctx, userID, ref)
	if err != nil {
		return ASRTarget{}, err
	}
	var t ASRTarget
	for _, m := range items {
		if m.Kind != KindASR || !m.supportsASR() || !m.Enabled || m.OwnershipType != "system" || m.ASRConfig == nil || m.ASRPricing == nil || m.ASRPricing.PerMinute == nil || modelMatchRank(m, ref) < 2 {
			continue
		}
		if t.ID != "" {
			return ASRTarget{}, ErrAmbiguousASR
		}
		t.Model = m
	}
	if t.ID == "" {
		return ASRTarget{}, ErrUnauthorized
	}
	return s.asrTarget(ctx, t.Model)
}

type ASRProbeInput struct {
	ModelResourceID string          `json:"model_resource_id,omitempty"`
	ModelID         string          `json:"model_id"`
	Provider        Provider        `json:"provider"`
	Protocol        Protocol        `json:"protocol"`
	BaseURL         string          `json:"base_url"`
	ProxyID         string          `json:"proxy_id"`
	APIKey          string          `json:"api_key"`
	ProviderOptions json.RawMessage `json:"provider_options"`
	ASRConfig       *ASRConfig      `json:"asr_config"`
}

func (s *Service) ASRProbeTarget(ctx context.Context, in ASRProbeInput) (ASRTarget, error) {
	var old Model
	if in.ModelResourceID != "" && strings.TrimSpace(in.APIKey) == "" {
		stored, err := s.repository.Get(ctx, in.ModelResourceID)
		if err != nil || stored.Kind != KindASR || stored.OwnershipType != "system" {
			return ASRTarget{}, errors.New("无法读取系统语音模型的已保存凭据")
		}
		old = stored
	}
	input := SaveInput{ModelID: strings.TrimSpace(in.ModelID), Provider: in.Provider, Protocol: in.Protocol, ProviderOptions: in.ProviderOptions, APIKey: in.APIKey}
	if err := s.prepareASR(&input, old); err != nil {
		return ASRTarget{}, err
	}
	m := Model{Kind: KindASR, OwnershipType: "system", ModelID: input.ModelID, Provider: in.Provider,
		Protocol: in.Protocol, BaseURL: strings.TrimRight(strings.TrimSpace(in.BaseURL), "/"),
		ProxyID: in.ProxyID, ProviderOptions: input.ProviderOptions, ASRConfig: in.ASRConfig, APIKey: input.APIKey}
	if err := validateASRConnection(&m); err != nil {
		return ASRTarget{}, err
	}
	if m.APIKey == "" {
		// 不把已保存的密钥转发到草稿指定的其他地址或代理。
		if old.APIKey == "" || old.BaseURL != m.BaseURL || old.ProxyID != m.ProxyID {
			return ASRTarget{}, errors.New("更换语音服务、地址或代理后，请重新填写凭据再测试")
		}
		m.APIKey = old.APIKey
	}
	target, err := s.asrTarget(ctx, m)
	if err != nil {
		return ASRTarget{}, errors.New("无法读取语音模型凭据或网络代理，请检查配置")
	}
	return target, nil
}

func (s *Service) asrTarget(ctx context.Context, m Model) (ASRTarget, error) {
	t := ASRTarget{Model: m}
	var err error
	if t.ProxyID != "" {
		if s.proxies == nil {
			return ASRTarget{}, errors.New("系统代理不可用")
		}
		t.ProxyURL, err = s.proxies.ProxyURL(ctx, t.ProxyID)
		if err != nil {
			return ASRTarget{}, err
		}
	}
	if key, legacy := strings.CutPrefix(t.APIKey, legacyKeyPrefix); legacy {
		sealed, err := base64.StdEncoding.DecodeString(key)
		if err != nil {
			return ASRTarget{}, err
		}
		raw, err := directory.Open(s.asrStateDir, sealed)
		if err != nil {
			return ASRTarget{}, err
		}
		var pair [2]string
		if err = json.Unmarshal([]byte(raw), &pair); err != nil {
			return ASRTarget{}, err
		}
		t.AppKey, t.AccessKey, t.APIKey = pair[0], pair[1], ""
	}
	return t, nil
}
