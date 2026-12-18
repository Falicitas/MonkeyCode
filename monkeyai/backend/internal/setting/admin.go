package setting

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/emaildomain"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberpolicy"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"github.com/go-chi/chi/v5"
)

func (s *Service) RegisterAdmin(router chi.Router) {
	router.Get("/settings", func(w http.ResponseWriter, r *http.Request) {
		records, err := s.AdminList(r.Context())
		if err != nil {
			slog.With("error", err, "module", "setting").ErrorContext(r.Context(), "读取设置列表失败")
			settingError(r.Context(), w, http.StatusInternalServerError, "读取设置失败")
			return
		}
		settingJSON(r.Context(), w, http.StatusOK, map[string]any{"settings": records})
	})
	router.Get("/settings/{key}", func(w http.ResponseWriter, r *http.Request) {
		record, err := s.AdminGet(r.Context(), chi.URLParam(r, "key"))
		if err != nil {
			status := http.StatusInternalServerError
			if errors.Is(err, ErrUnknownKey) || errors.Is(err, ErrNotFound) {
				status = http.StatusNotFound
			} else {
				slog.With("error", err, "module", "setting", "key", chi.URLParam(r, "key")).ErrorContext(r.Context(), "读取设置失败")
			}
			settingError(r.Context(), w, status, "设置不存在")
			return
		}
		settingJSON(r.Context(), w, http.StatusOK, record)
	})
	router.Put("/settings/{key}", s.putSetting)
	router.Patch("/settings/"+memberpolicy.Key, s.patchMemberPolicy)
	router.Patch("/settings/authentication", s.patchRegistrationDomains)
	router.Get("/settings/"+clientAccessKey, s.clientAccessPolicy)
	router.Patch("/settings/"+clientAccessKey, s.clientAccessPolicy)
	router.Delete("/settings/email", s.deleteEmail)
	router.Post("/settings/email/test", s.testEmail)
}

func (s *Service) deleteEmail(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	fail := func(message string, cause error) {
		logging.ResponseDetail(ctx, message, cause)
		if err := web.InternalResponse(ctx, w); err != nil && ctx.Err() == nil {
			slog.With("error", err, "event", "http.response.failed").WarnContext(ctx, "写入 HTTP 响应失败")
		}
	}
	writer, ok := s.store.(interface {
		DeleteEmail(context.Context, string) error
	})
	if !ok {
		fail("当前存储不支持移除发信配置", nil)
		return
	}
	user, _ := identity.UserFromContext(ctx)
	if err := writer.DeleteEmail(ctx, user.ID); err != nil {
		if errors.Is(err, errLastAdminLogin) {
			web.JSON(ctx, w, http.StatusConflict, map[string]any{"error": web.Body(ctx, "last_admin_login", "")})
			return
		}
		fail("移除发信配置失败", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) patchRegistrationDomains(w http.ResponseWriter, r *http.Request) {
	var patch struct {
		Domains []string `json:"email_code_auto_registration_domains"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&patch); err != nil || dec.Decode(new(any)) != io.EOF || patch.Domains == nil {
		web.JSON(r.Context(), w, 400, map[string]any{"error": web.Body(r.Context(), "invalid_request", "")})
		return
	}
	domains, err := emaildomain.Normalize(patch.Domains)
	if err != nil {
		body := web.Body(r.Context(), "invalid_registration_domain", "")
		var invalid emaildomain.InvalidDomain
		if errors.As(err, &invalid) {
			body["references"] = map[string]int{"line": invalid.Line}
		}
		web.JSON(r.Context(), w, 400, map[string]any{"error": body})
		return
	}
	writer, ok := s.store.(interface {
		PatchRegistrationDomains(context.Context, []string, string) error
	})
	if !ok {
		_ = web.InternalResponse(r.Context(), w)
		return
	}
	u, _ := identity.UserFromContext(r.Context())
	err = writer.PatchRegistrationDomains(r.Context(), domains, u.ID)
	if errors.Is(err, errRegistrationDisabled) {
		web.JSON(r.Context(), w, 409, map[string]any{"error": web.Body(r.Context(), "email_registration_disabled", "")})
		return
	}
	if err != nil {
		slog.With("error", err).ErrorContext(r.Context(), "更新注册域名失败")
		_ = web.InternalResponse(r.Context(), w)
		return
	}
	settingJSON(r.Context(), w, 200, map[string]any{emaildomain.Key: domains})
}

func (s *Service) patchMemberPolicy(w http.ResponseWriter, r *http.Request) {
	var patch struct {
		Kind      string `json:"resource_type"`
		Operation string `json:"operation"`
		Mode      string `json:"mode"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&patch); err != nil || !memberpolicy.ValidChange(patch.Kind, patch.Operation, patch.Mode) {
		settingError(r.Context(), w, 400, "资源策略项无效")
		return
	}
	user, _ := identity.UserFromContext(r.Context())
	writer, ok := s.store.(interface {
		PatchMemberPolicy(context.Context, string, string, string, string) (Record, error)
	})
	if !ok {
		settingError(r.Context(), w, 500, "无法保存成员策略")
		return
	}
	saved, err := writer.PatchMemberPolicy(r.Context(), patch.Kind, patch.Operation, patch.Mode, user.ID)
	if err != nil {
		settingError(r.Context(), w, 500, "保存成员策略失败")
		return
	}
	settingJSON(r.Context(), w, 200, saved)
}

func (s *Service) putSetting(w http.ResponseWriter, r *http.Request) {
	if chi.URLParam(r, "key") == memberpolicy.Key {
		w.Header().Set("Allow", "GET, PATCH")
		settingError(r.Context(), w, 405, "请逐项修改成员策略")
		return
	}
	if chi.URLParam(r, "key") == "branding" {
		web.NotFound(w, r)
		return
	}
	var input struct {
		Value         json.RawMessage `json:"value"`
		SchemaVersion int             `json:"schema_version"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&input); err != nil {
		slog.With("error", err, "module", "setting").WarnContext(r.Context(), "写入系统设置失败")
		settingError(r.Context(), w, http.StatusBadRequest, "请求格式无效")
		return
	}
	user, _ := identity.UserFromContext(r.Context())
	record, err := s.Put(r.Context(), chi.URLParam(r, "key"), input.Value, input.SchemaVersion, user.ID)
	if errors.Is(err, errLastAdminLogin) || errors.Is(err, errEmailRequired) {
		settingError(r.Context(), w, http.StatusConflict, err.Error())
		return
	}
	if err != nil {
		settingError(r.Context(), w, http.StatusBadRequest, err.Error())
		return
	}
	record, err = s.adminRecord(r.Context(), record)
	if err != nil {
		slog.With("error", err, "module", "setting", "key", record.Key).ErrorContext(r.Context(), "设置响应脱敏失败")
		settingError(r.Context(), w, http.StatusInternalServerError, "设置已保存，但响应脱敏失败")
		return
	}
	settingJSON(r.Context(), w, http.StatusOK, record)
}

func settingJSON(ctx context.Context, w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		slog.With("error", err, "module", "setting").WarnContext(ctx, "写入设置响应失败")
	}
}

func settingError(ctx context.Context, w http.ResponseWriter, status int, message string) {
	settingJSON(ctx, w, status, map[string]any{"error": web.Body(ctx, "setting_error", message)})
}
