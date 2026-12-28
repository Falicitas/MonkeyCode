package model

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/rootgroup"
)

func TestNormalizeAuthorizationRoot(t *testing.T) {
	got := normalizeAuthorization(Authorization{GroupIDs: []string{rootgroup.ID, "child"}, UserIDs: []string{"user"}})
	if !got.AllUsers || len(got.GroupIDs) != 0 || len(got.UserIDs) != 0 {
		t.Fatalf("根分组应转换为全员授权: %+v", got)
	}
	presented := presentModel(Model{Authorization: got}).Authorization
	if presented.AllUsers || len(presented.GroupIDs) != 1 || presented.GroupIDs[0] != rootgroup.ID {
		t.Fatalf("全员授权回包应返回根分组: %+v", presented)
	}
}

type repositoryStub struct {
	models []Model
}

func (r *repositoryStub) List(context.Context, string) ([]Model, error)     { return r.models, nil }
func (r *repositoryStub) Page(context.Context, ListFilter) ([]Model, error) { return r.models, nil }
func (r *repositoryStub) Get(_ context.Context, id string) (Model, error) {
	for _, item := range r.models {
		if item.ID == id {
			return item, nil
		}
	}
	return Model{}, ErrNotFound
}
func (r *repositoryStub) Create(_ context.Context, item Model) (Model, error) {
	item.ID = "model-1"
	r.models = append(r.models, item)
	return item, nil
}
func (r *repositoryStub) Update(_ context.Context, item Model) (Model, error) {
	return item, nil
}
func (r *repositoryStub) SetEnabled(_ context.Context, id string, enabled bool) (Model, error) {
	item, err := r.Get(context.Background(), id)
	item.Enabled = enabled
	return item, err
}
func (r *repositoryStub) Delete(context.Context, string) error { return nil }
func (r *repositoryStub) ListAvailable(context.Context, string) ([]Model, error) {
	return r.models, nil
}
func (r *repositoryStub) ResolveCandidates(context.Context, string, modelReference) ([]Model, error) {
	return r.models, nil
}
func (r *repositoryStub) Subjects(context.Context) (Subjects, error) { return Subjects{}, nil }

func validInput() SaveInput {
	return SaveInput{
		ModelID:     "gpt-5",
		DisplayName: "GPT-5",
		Protocol:    ProtocolOpenAIResponses,
		BaseURL:     "https://api.openai.com/v1/",
		APIKey:      "secret",
		AdvancedConfig: AdvancedConfig{
			ContextWindowTokens: 400000,
			MaxOutputTokens:     128000,
			SupportsVision:      true,
		},
		CreditMultiplier: 1,
		Authorization:    Authorization{UserIDs: []string{"user-1"}},
	}
}

func TestCreateModel(t *testing.T) {
	repository := &repositoryStub{}
	service := NewService(repository)
	item, err := service.Create(t.Context(), "admin-1", validInput())
	if err != nil {
		t.Fatal(err)
	}
	if item.ID != "model-1" || item.OwnershipType != "system" || item.OwnerUserID != "admin-1" || !item.Enabled {
		t.Fatalf("model = %#v", item)
	}
	if item.BaseURL != "https://api.openai.com/v1" {
		t.Fatalf("base_url = %q", item.BaseURL)
	}
}

func TestReasoningCapability(t *testing.T) {
	repository := &repositoryStub{}
	service := NewService(repository)
	input := validInput()
	input.AdvancedConfig.SupportsReasoning = true
	saved, err := service.Create(t.Context(), "admin-1", input)
	if err != nil || !saved.AdvancedConfig.SupportsReasoning {
		t.Fatalf("创建模型未保存推理能力: %+v, %v", saved.AdvancedConfig, err)
	}
	models, err := service.AgentModels(t.Context(), "user-1")
	if err != nil || len(models) != 1 || !models[0].SupportsReasoning {
		t.Fatalf("模型目录未返回推理能力: %+v, %v", models, err)
	}
	encoded, err := json.Marshal(saved.AdvancedConfig)
	if err != nil {
		t.Fatal(err)
	}
	var restored AdvancedConfig
	if err := json.Unmarshal(encoded, &restored); err != nil || !restored.SupportsReasoning {
		t.Fatalf("模型配置未保留推理能力: %+v, %v", restored, err)
	}
	restored = AdvancedConfig{}
	if err := json.Unmarshal([]byte(`{"context_window_tokens":400000,"max_output_tokens":128000,"supports_vision":true}`), &restored); err != nil || restored.SupportsReasoning {
		t.Fatalf("旧模型未按默认关闭处理: %+v, %v", restored, err)
	}
}

func TestModelValidation(t *testing.T) {
	service := NewService(&repositoryStub{})
	tests := []func(*SaveInput){
		func(input *SaveInput) { input.APIKey = "" },
		func(input *SaveInput) { input.Kind = "unknown" },
		func(input *SaveInput) { input.Protocol = "unknown" },
		func(input *SaveInput) { input.BaseURL = "file:///tmp/model" },
		func(input *SaveInput) { input.AdvancedConfig.MaxOutputTokens = 0 },
		func(input *SaveInput) { input.CreditMultiplier = 0 },
		func(input *SaveInput) { input.Authorization = Authorization{} },
	}
	for _, change := range tests {
		input := validInput()
		change(&input)
		if _, err := service.Create(t.Context(), "admin-1", input); err == nil {
			t.Fatalf("input %#v should fail", input)
		}
	}
}

func TestCreateModelAllUsers(t *testing.T) {
	input := validInput()
	input.Authorization = Authorization{AllUsers: true}
	item, err := NewService(&repositoryStub{}).Create(t.Context(), "admin-1", input)
	if err != nil || !item.Authorization.AllUsers {
		t.Fatalf("全员授权未保留: %+v, %v", item.Authorization, err)
	}
}

type keyAuthenticatorStub struct {
	userID string
	err    error
}

func (s keyAuthenticatorStub) Authenticate(context.Context, string, string) (string, error) {
	return s.userID, s.err
}

func TestResolveUsesAPIKeyIdentity(t *testing.T) {
	repository := &repositoryStub{models: []Model{{ID: "model-1", ModelID: "gpt-5", Protocol: ProtocolOpenAIResponses, APIKey: "upstream"}}}
	service := NewService(repository).WithKeyAuthenticator(keyAuthenticatorStub{userID: "user-1"})
	target, err := service.Resolve(t.Context(), "mk_key", "model-1")
	if err != nil {
		t.Fatal(err)
	}
	if target.UserID != "user-1" || target.UpstreamModelID != "gpt-5" || target.APIKey != "upstream" {
		t.Fatalf("target = %#v", target)
	}
	service.WithKeyAuthenticator(keyAuthenticatorStub{err: errors.New("invalid")})
	if _, err := service.Resolve(t.Context(), "bad", "model-1"); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("error = %v", err)
	}
}

func TestParseModelReference(t *testing.T) {
	const id = "11111111-1111-4111-8111-111111111111"
	cases := []struct {
		name, requested, wantID string
	}{
		{name: "主键", requested: id, wantID: id},
		{name: "下发标识", requested: "model-name@" + id, wantID: id},
		{name: "旧模型名标识", requested: "old-name@" + id, wantID: id},
		{name: "含分隔符模型名", requested: "provider/model@version", wantID: ""},
		{name: "非标准 UUID", requested: "model-name@11111111-1111-4111-8111-11111111111Z", wantID: ""},
		{name: "空标识", requested: "", wantID: ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ref := parseModelReference(tc.requested)
			if ref.raw != tc.requested || ref.id != tc.wantID {
				t.Fatalf("引用解析错误: %+v", ref)
			}
		})
	}
}

func TestSelectModelReference(t *testing.T) {
	const id = "11111111-1111-4111-8111-111111111111"
	const otherID = "22222222-2222-4222-8222-222222222222"
	earlier := time.Unix(100, 0)
	later := time.Unix(200, 0)
	created := Model{ID: id, ModelID: "current-model", CreatedAt: earlier}
	collision := Model{ID: otherID, ModelID: "current-model@" + id, CreatedAt: earlier}
	duplicate := Model{ID: otherID, ModelID: "current-model", CreatedAt: later}
	tests := []struct {
		name       string
		requested  string
		candidates []Model
		wantID     string
		wantOK     bool
	}{
		{name: "精确下发标识优先于同名冲突", requested: "current-model@" + id, candidates: []Model{collision, created}, wantID: id, wantOK: true},
		{name: "旧名称按内部主键解析", requested: "old-model@" + id, candidates: []Model{collision, created}, wantID: id, wantOK: true},
		{name: "字面模型名优先于旧名称兜底", requested: "old-model@" + id, candidates: []Model{created, {ID: otherID, ModelID: "old-model@" + id, CreatedAt: earlier}}, wantID: otherID, wantOK: true},
		{name: "重复模型名选择最早创建", requested: "current-model", candidates: []Model{duplicate, created}, wantID: id, wantOK: true},
		{name: "未知标识拒绝", requested: "missing", candidates: []Model{created}, wantOK: false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			item, ok := selectModelReference(tc.candidates, parseModelReference(tc.requested))
			if ok != tc.wantOK || (ok && item.ID != tc.wantID) {
				t.Fatalf("模型选择错误: %+v, %v", item, ok)
			}
		})
	}
}

func (r *repositoryStub) UpdateUser(_ context.Context, item Model) (Model, error) { return item, nil }
func (r *repositoryStub) DeleteUser(context.Context, string, string) error        { return nil }

func TestResolvePreservesCancellation(t *testing.T) {
	for _, cause := range []error{context.Canceled, context.DeadlineExceeded} {
		service := NewService(&repositoryStub{}).WithKeyAuthenticator(keyAuthenticatorStub{err: cause})
		_, err := service.Resolve(t.Context(), "mk_test", "model-1")
		if !errors.Is(err, cause) {
			t.Fatalf("取消被转换为模型无权限: %v", err)
		}
	}
}
