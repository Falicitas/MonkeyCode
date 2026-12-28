package model

import (
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/netpolicy"

	"context"
	"errors"
	"log/slog"
	"net/url"
	"slices"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/google/uuid"
)

var (
	ErrNotFound     = errors.New("模型不存在")
	ErrUnauthorized = errors.New("无权使用该模型")
)

type Repository interface {
	List(context.Context, string) ([]Model, error)
	Page(context.Context, ListFilter) ([]Model, error)
	Get(context.Context, string) (Model, error)
	Create(context.Context, Model) (Model, error)
	Update(context.Context, Model) (Model, error)
	SetEnabled(context.Context, string, bool) (Model, error)
	Delete(context.Context, string) error
	UpdateUser(context.Context, Model) (Model, error)
	DeleteUser(context.Context, string, string) error
	ListAvailable(context.Context, string) ([]Model, error)
	ResolveCandidates(context.Context, string, modelReference) ([]Model, error)
	Subjects(context.Context) (Subjects, error)
}

type modelReference struct {
	raw string
	id  string
}

func parseModelReference(requested string) modelReference {
	ref := modelReference{raw: requested}
	if id, ok := canonicalUUID(requested); ok {
		ref.id = id
		return ref
	}
	if at := strings.LastIndexByte(requested, '@'); at >= 0 {
		if id, ok := canonicalUUID(requested[at+1:]); ok {
			ref.id = id
		}
	}
	return ref
}

func canonicalUUID(value string) (string, bool) {
	id, err := uuid.Parse(value)
	if err != nil || id.String() != value {
		return "", false
	}
	return value, true
}

func selectModelReference(candidates []Model, ref modelReference) (Model, bool) {
	var selected Model
	bestRank := 0
	for _, item := range candidates {
		rank := modelMatchRank(item, ref)
		if rank == 0 {
			continue
		}
		if bestRank == 0 || rank > bestRank || (rank == bestRank && modelBefore(item, selected)) {
			selected = item
			bestRank = rank
		}
	}
	return selected, bestRank > 0
}

func modelMatchRank(item Model, ref modelReference) int {
	switch {
	case item.ModelID+"@"+item.ID == ref.raw:
		return 4
	case item.ID == ref.raw:
		return 3
	case item.ModelID == ref.raw:
		return 2
	case ref.id != "" && item.ID == ref.id:
		return 1
	default:
		return 0
	}
}

func modelBefore(a, b Model) bool {
	if !a.CreatedAt.Equal(b.CreatedAt) {
		return a.CreatedAt.Before(b.CreatedAt)
	}
	return a.ID < b.ID
}

type KeyAuthenticator interface {
	Authenticate(context.Context, string, string) (string, error)
}

type ProxyResolver interface {
	ProxyURL(context.Context, string) (string, error)
}

type Service struct {
	asrStateDir             string
	network                 netpolicy.Reader
	proxies                 ProxyResolver
	repository              Repository
	keys                    KeyAuthenticator
	gatewayURL              string
	imageCapabilities       func(Provider, string) (ImageCapabilities, error)
	embeddingDimensionProbe func(context.Context, Model) (int, error)
	embeddingChangeHook     func(context.Context) error
}

func NewService(repository Repository) *Service {
	return &Service{repository: repository}
}

func (s *Service) WithNetworkSettings(read netpolicy.Reader) *Service { s.network = read; return s }

func (s *Service) WithProxyResolver(proxies ProxyResolver) *Service {
	s.proxies = proxies
	return s
}

func (s *Service) validateProxy(ctx context.Context, id string) error {
	if id == "" {
		return nil
	}
	if s.proxies == nil {
		return errors.New("系统代理不可用")
	}
	_, err := s.proxies.ProxyURL(ctx, id)
	return err
}

func (s *Service) WithKeyAuthenticator(keys KeyAuthenticator) *Service {
	s.keys = keys
	return s
}

func (s *Service) WithGatewayURL(url string) *Service {
	s.gatewayURL = strings.TrimRight(url, "/")
	return s
}

func (s *Service) WithImageCapabilities(describe func(Provider, string) (ImageCapabilities, error)) *Service {
	s.imageCapabilities = describe
	return s
}

func (s *Service) WithEmbeddingDimensionProbe(probe func(context.Context, Model) (int, error)) *Service {
	s.embeddingDimensionProbe = probe
	return s
}

// WithEmbeddingChangeHook notifies the knowledge base index whenever embedding
// model availability or configuration changes. The hook runs after the model
// transaction commits; periodic reconciliation compensates for hook failures.
func (s *Service) WithEmbeddingChangeHook(hook func(context.Context) error) *Service {
	s.embeddingChangeHook = hook
	return s
}

func (s *Service) notifyEmbeddingChange(ctx context.Context) {
	if s.embeddingChangeHook == nil {
		return
	}
	if err := s.embeddingChangeHook(ctx); err != nil {
		slog.With("error", err, "module", "model").ErrorContext(ctx, "同步知识库向量模型失败")
	}
}

func (s *Service) DescribeImage(provider Provider, modelID string) (ImageCapabilities, error) {
	if s.imageCapabilities == nil {
		return ImageCapabilities{}, errors.New("生图模型能力不可用")
	}
	return s.imageCapabilities(provider, strings.TrimSpace(modelID))
}

func (s *Service) validateImageCapability(item Model) error {
	if item.Kind != KindImage || s.imageCapabilities == nil {
		return nil
	}
	cap, err := s.imageCapabilities(item.Provider, item.ModelID)
	if err != nil {
		return err
	}
	return validateImageCapabilities(item, cap)
}

func validateImageCapabilities(item Model, cap ImageCapabilities) error {
	for _, quality := range item.ImageConfig.Qualities {
		if !slices.Contains(cap.Qualities, quality) {
			return errors.New("画质档位不被上游模型支持")
		}
		for _, ratio := range item.ImageConfig.AspectRatios {
			if !slices.Contains(cap.AspectRatios, ratio) || (cap.AllowedAspectRatios != nil && !slices.Contains(cap.AllowedAspectRatios[quality], ratio)) {
				return errors.New("画质与比例组合不被上游模型支持")
			}
		}
	}
	return nil
}

func (s *Service) List(ctx context.Context, ownership string) ([]Model, error) {
	if ownership != "" && ownership != "system" && ownership != "user" {
		return nil, errors.New("ownership_type 无效")
	}
	return s.repository.List(ctx, ownership)
}

func (s *Service) Create(ctx context.Context, ownerUserID string, input SaveInput) (Model, error) {
	if input.Kind == KindASR {
		if err := s.prepareASR(&input, Model{}); err != nil {
			return Model{}, err
		}
	}
	item, err := systemModelFromInput(input)
	if err != nil {
		return Model{}, err
	}
	if item.APIKey == "" {
		return Model{}, errors.New("api_key 不能为空")
	}
	if err := s.validateProxy(ctx, item.ProxyID); err != nil {
		return Model{}, err
	}
	item.OwnershipType = "system"
	if err := s.applyEmbeddingDimension(ctx, &item); err != nil {
		return Model{}, err
	}
	if err := s.validateImageCapability(item); err != nil {
		return Model{}, err
	}
	if err := s.validateVideoCapability(item); err != nil {
		return Model{}, err
	}
	item.OwnerUserID = ownerUserID
	item.GrantorUserID = ownerUserID
	item.Enabled = true
	created, err := s.repository.Create(ctx, item)
	if err != nil {
		return Model{}, err
	}
	if created.Kind == KindEmbedding {
		s.notifyEmbeddingChange(ctx)
	}
	return created, nil
}

func (s *Service) Update(ctx context.Context, id, actorUserID string, input SaveInput) (Model, error) {
	existing, err := s.repository.Get(ctx, id)
	if err != nil {
		return Model{}, err
	}
	if existing.OwnershipType != "system" {
		return Model{}, errors.New("个人模型不能由管理员修改")
	}
	if existing.Kind == KindASR || input.Kind == KindASR {
		if existing.Kind != input.Kind {
			return Model{}, errors.New("语音模型不能变更资源类型")
		}
		if err := s.prepareASR(&input, existing); err != nil {
			return Model{}, err
		}
	}
	input.AdvancedConfig.preserveReasoning(existing.AdvancedConfig)
	item, err := systemModelFromInput(input)
	if err != nil {
		return Model{}, err
	}
	if err := s.validateImageCapability(item); err != nil {
		return Model{}, err
	}
	if err := s.validateVideoCapability(item); err != nil {
		return Model{}, err
	}
	if err := s.validateProxy(ctx, item.ProxyID); err != nil {
		return Model{}, err
	}
	item.ID = id
	item.OwnershipType = existing.OwnershipType
	item.OwnerUserID = existing.OwnerUserID
	item.GrantorUserID = actorUserID
	item.Enabled = existing.Enabled
	if input.TagIDs == nil {
		item.TagIDs = tagIDs(existing.Tags)
	}
	if item.APIKey == "" {
		item.APIKey = existing.APIKey
	}
	if err := s.prepareEmbeddingUpdate(existing, &item); err != nil {
		return Model{}, err
	}
	if item.Kind != KindASR && len(input.ProviderOptions) == 0 {
		item.ProviderOptions = existing.ProviderOptions
	}
	updated, err := s.repository.Update(ctx, item)
	if err != nil {
		return Model{}, err
	}
	if existing.Kind == KindEmbedding || updated.Kind == KindEmbedding {
		s.notifyEmbeddingChange(ctx)
	}
	return updated, nil
}

func (s *Service) SetEnabled(ctx context.Context, id string, enabled bool) (Model, error) {
	if enabled {
		m, err := s.repository.Get(ctx, id)
		if err != nil {
			return Model{}, err
		}
		if m.Kind == KindASR && !m.supportsASR() {
			return Model{}, errors.New("语音供应商、模型、协议和参数不匹配")
		}
	}
	item, err := s.repository.SetEnabled(ctx, id, enabled)
	if err == nil && item.Kind == KindEmbedding {
		s.notifyEmbeddingChange(ctx)
	}
	return item, err
}

func (s *Service) Delete(ctx context.Context, id string) error {
	existing, err := s.repository.Get(ctx, id)
	if err != nil {
		return err
	}
	if err := s.repository.Delete(ctx, id); err != nil {
		return err
	}
	if existing.Kind == KindEmbedding {
		s.notifyEmbeddingChange(ctx)
	}
	return nil
}

func (s *Service) Subjects(ctx context.Context) (Subjects, error) {
	return s.repository.Subjects(ctx)
}

func (s *Service) AgentModels(ctx context.Context, userID string) ([]AgentModel, error) {
	models, err := s.repository.ListAvailable(ctx, userID)
	if err != nil {
		return nil, err
	}
	result := make([]AgentModel, 0, len(models))
	for _, item := range models {
		if item.Kind == KindASR && (item.OwnershipType != "system" || !item.Enabled || item.ASRConfig == nil || !item.supportsASR()) {
			continue
		}
		var imageConfig *AgentImageConfig
		if item.Kind == KindImage && item.ImageConfig != nil {
			cap := ImageCapabilities{}
			if s.imageCapabilities != nil {
				cap, err = s.imageCapabilities(item.Provider, item.ModelID)
				if err != nil {
					slog.With("error", err, "module", "model", "model_id", item.ID).ErrorContext(ctx, "读取模型生图能力失败")
					continue
				}
				if validateImageCapabilities(item, cap) != nil {
					continue
				}
			}
			imageConfig = &AgentImageConfig{ImageConfig: *item.ImageConfig, ImageCapabilities: cap}
		}
		var videoConfig *AgentVideoConfig
		if item.Kind == KindVideo && item.VideoConfig != nil {
			cap, err := VideoCapabilitiesFor(item.Provider, item.ModelID)
			if err != nil || ValidateVideoCapabilities(item, cap) != nil {
				if err != nil {
					slog.With("error", err, "module", "model").WarnContext(ctx, "读取可用模型失败")
				}
				continue
			}
			videoConfig = &AgentVideoConfig{VideoConfig: *item.VideoConfig,
				Params: cap.Params, ParamRules: cap.ParamRules, References: cap.References,
				ReferenceModes: cap.ReferenceModes, PromptMaxCharacters: cap.PromptMaxCharacters,
				PromptRequiredWhen: cap.PromptRequiredWhen}
		}
		entry := AgentModel{
			OwnershipType:       item.OwnershipType,
			User:                item.User,
			ID:                  item.ID,
			Model:               item.ModelID + "@" + item.ID,
			DisplayName:         item.DisplayName,
			Protocol:            item.Protocol,
			Kind:                item.Kind,
			ImageConfig:         imageConfig,
			ImagePricing:        presentImagePricing(item.ImageConfig, item.ImagePricing),
			VideoConfig:         videoConfig,
			VideoPricing:        item.VideoPricing,
			EmbeddingConfig:     item.EmbeddingConfig,
			ContextWindowTokens: item.AdvancedConfig.ContextWindowTokens,
			MaxOutputTokens:     item.AdvancedConfig.MaxOutputTokens,
			SupportsVision:      item.AdvancedConfig.SupportsVision,
			SupportsReasoning:   item.AdvancedConfig.SupportsReasoning,
			Reasoning:           item.AdvancedConfig.Reasoning,
			CreditMultiplier:    item.CreditMultiplier,
			Tags:                item.Tags,
			UpdatedAt:           item.UpdatedAt,
		}
		if item.OwnershipType == "user" {
			if item.OwnerUserID == userID {
				users := item.SharedUsers
				if users == nil {
					users = []Subject{}
				}
				entry.SharedUsers = &users
				entry.SharedGroups = item.SharedGroups
			} else {
				entry.Creator = item.Creator
			}
		}
		if item.Kind == KindASR {
			entry.Provider = item.Provider
			entry.Default = new(bool)
			entry.ASRConfig = &AgentASRConfig{Language: item.ASRConfig.Language, MaxSeconds: item.ASRConfig.MaxSeconds, Stream: item.Protocol == ProtocolRealtime && !strings.HasSuffix(item.BaseURL, "/bigmodel_nostream")}
		}
		result = append(result, entry)
	}
	return result, nil
}

func (s *Service) Resolve(ctx context.Context, credential, requestedModel string) (Target, error) {
	if s.keys == nil {
		return Target{}, errors.New("模型解析器未配置")
	}
	userID, err := s.keys.Authenticate(ctx, credential, "model:invoke")
	if err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return Target{}, err
		}
		slog.With("error", err, "module", "model").WarnContext(ctx, "解析模型失败")
		return Target{}, ErrUnauthorized
	}
	ref := parseModelReference(requestedModel)
	candidates, err := s.repository.ResolveCandidates(ctx, userID, ref)
	if err != nil {
		return Target{}, err
	}
	item, ok := selectModelReference(candidates, ref)
	if !ok || item.Kind == KindASR {
		return Target{}, ErrUnauthorized
	}
	proxyURL := ""
	if item.ProxyID != "" {
		if s.proxies == nil {
			return Target{}, errors.New("系统代理不可用")
		}
		proxyURL, err = s.proxies.ProxyURL(ctx, item.ProxyID)
		if err != nil {
			return Target{}, err
		}
	}
	return Target{
		ProxyURL:        proxyURL,
		ID:              item.ID,
		UserID:          userID,
		OwnershipType:   item.OwnershipType,
		UpstreamModelID: item.ModelID,
		Protocol:        item.Protocol,
		Kind:            item.Kind,
		Provider:        item.Provider,
		ProviderOptions: item.ProviderOptions,
		EmbeddingConfig: item.EmbeddingConfig,
		BaseURL:         item.BaseURL,
		APIKey:          item.APIKey,
	}, nil
}

func modelFromInput(input SaveInput) (Model, error) {
	kind := input.Kind
	if kind == "" {
		kind = KindText
	}
	provider := input.Provider
	if provider == "" && (kind == KindText || kind == KindEmbedding) {
		provider = ProviderPassthrough
	}
	item := Model{
		ASRConfig: input.ASRConfig, ASRPricing: input.ASRPricing,
		ModelID:          strings.TrimSpace(input.ModelID),
		DisplayName:      strings.TrimSpace(input.DisplayName),
		Protocol:         input.Protocol,
		Kind:             kind,
		Provider:         provider,
		ProviderOptions:  input.ProviderOptions,
		ImageConfig:      input.ImageConfig,
		ImagePricing:     input.ImagePricing,
		VideoConfig:      input.VideoConfig,
		VideoPricing:     input.VideoPricing,
		BaseURL:          strings.TrimRight(strings.TrimSpace(input.BaseURL), "/"),
		ProxyID:          input.ProxyID,
		APIKey:           strings.TrimSpace(input.APIKey),
		AdvancedConfig:   input.AdvancedConfig,
		CreditMultiplier: input.CreditMultiplier,
		Authorization:    normalizeAuthorization(input.Authorization),
		TagIDs:           input.TagIDs,
	}
	if kind == KindASR {
		if input.OwnershipType != "" && input.OwnershipType != "system" {
			return Model{}, errors.New("语音模型由管理员配置")
		}
		if err := validateASR(&item); err != nil {
			return Model{}, err
		}
	} else if input.ASRConfig != nil || input.ASRPricing != nil {
		return Model{}, errors.New("非语音模型不能配置语音参数")
	}
	if item.ModelID == "" || item.DisplayName == "" || item.BaseURL == "" {
		return Model{}, errors.New("model_id、display_name 和 base_url 不能为空")
	}
	if kind == KindText {
		if err := item.AdvancedConfig.normalizeReasoning(); err != nil {
			return Model{}, err
		}
		if !slices.Contains([]Protocol{ProtocolOpenAIChat, ProtocolOpenAIResponses, ProtocolAnthropic}, item.Protocol) || provider != ProviderPassthrough || item.ImageConfig != nil || item.ImagePricing != nil || item.VideoConfig != nil || item.VideoPricing != nil {
			return Model{}, errors.New("文本模型配置无效")
		}
	} else if kind == KindImage {
		if item.Protocol != ProtocolImage || item.VideoConfig != nil || item.VideoPricing != nil {
			return Model{}, errors.New("生图模型 protocol 或配置无效")
		}
		if err := validateImageModel(&item); err != nil {
			return Model{}, err
		}
	} else if kind == KindVideo {
		if err := validateVideoModel(&item); err != nil {
			return Model{}, err
		}
	} else if kind == KindEmbedding {
		if err := validateEmbeddingModel(&item); err != nil {
			return Model{}, err
		}
	} else if kind != KindASR {
		return Model{}, errors.New("kind 无效")
	}
	parsed, err := url.Parse(item.BaseURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https" && !(kind == KindASR && parsed.Scheme == "wss")) || parsed.Hostname() == "" || parsed.User != nil {
		if err != nil {
			slog.With("error", err, "module", "model").Warn("解析模型配置失败")
		}
		return Model{}, errors.New("base_url 必须是有效的 HTTP(S) 地址")
	}
	if kind == KindVideo && (parsed.RawQuery != "" || parsed.Fragment != "") {
		return Model{}, errors.New("视频模型 base_url 必须是无查询参数的 HTTP(S) 地址")
	}
	if kind == KindText && (item.AdvancedConfig.ContextWindowTokens <= 0 || item.AdvancedConfig.MaxOutputTokens <= 0) {
		return Model{}, errors.New("上下文和最大输出 Token 必须大于 0")
	}
	if (kind == KindImage || kind == KindVideo || kind == KindASR) && item.CreditMultiplier == 0 {
		item.CreditMultiplier = 1
	}
	if item.CreditMultiplier <= 0 {
		return Model{}, errors.New("credit_multiplier 必须大于 0")
	}
	return item, nil
}

func tagIDs(tags []resource.Object) []string {
	ids := make([]string, 0, len(tags))
	for _, tag := range tags {
		ids = append(ids, tag.String("id"))
	}
	return ids
}

func systemModelFromInput(input SaveInput) (Model, error) {
	item, err := modelFromInput(input)
	if err != nil {
		return Model{}, err
	}
	if !item.Authorization.AllUsers && len(item.Authorization.UserIDs)+len(item.Authorization.GroupIDs) == 0 {
		return Model{}, errors.New("至少需要一个资源访问授权")
	}
	return item, nil
}

func unique(values []string) []string {
	result := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value != "" && !slices.Contains(result, value) {
			result = append(result, value)
		}
	}
	slices.Sort(result)
	return result
}
