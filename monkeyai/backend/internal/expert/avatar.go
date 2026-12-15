package expert

import (
	"io"
	"log/slog"
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/expert/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
	"github.com/go-chi/chi/v5"
)

func (s *Service) serveAvatar(w http.ResponseWriter, req *http.Request, admin bool) {
	ctx := req.Context()
	id := chi.URLParam(req, "id")
	expert, err := resource.DecodeObject(sqlc.New(s.Store.Pool).GetResource(ctx, id))
	if err != nil {
		resource.Fail(req.Context(), w, err)
		return
	}
	if !admin {
		user, ok := identity.UserFromContext(ctx)
		if !ok {
			resource.Fail(req.Context(), w, resource.NotFound)
			return
		}
		allowed, err := resource.Accessible(ctx, s.Store.Pool, "expert", expert, user.ID)
		if err != nil {
			resource.Fail(req.Context(), w, err)
			return
		}
		if !allowed {
			resource.Fail(req.Context(), w, resource.NotFound)
			return
		}
	}
	key := expert.String("avatar_s3_key")
	if key == "" {
		resource.Fail(req.Context(), w, resource.NotFound)
		return
	}
	body, err := s.storage.Get(ctx, key)
	if err != nil {
		resource.Fail(req.Context(), w, err)
		return
	}
	defer func() {
		if err := body.Close(); err != nil {
			slog.With("error", err, "module", "expert").ErrorContext(req.Context(), "关闭资源失败")
		}
	}()
	data, err := io.ReadAll(io.LimitReader(body, 2<<20))
	if err != nil || len(data) >= 2<<20 {
		if err != nil {
			slog.With("error", err, "module", "expert").WarnContext(req.Context(), "读取专家头像失败")
		}
		resource.Fail(req.Context(), w, web.Reject(502, "storage_corrupted", "专家头像读取失败").WithCause(err))
		return
	}
	w.Header().Set("Content-Type", http.DetectContentType(data))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=3600")
	if _, err := w.Write(data); err != nil {
		slog.With("error", err, "module", "expert").ErrorContext(req.Context(), "写入输出失败")
	}
}
