package audit

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/audit/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberscope"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Service struct {
	pool   *pgxpool.Pool
	logger *slog.Logger
}

func NewService(pool *pgxpool.Pool, logger *slog.Logger) *Service {
	return &Service{pool: pool, logger: logger}
}

type Actor struct{ ID, Name, Email, AdminTokenID string }

type Event struct {
	ActorID, Action, Category, TargetType, TargetID string
	Params                                          any
}

// Write 与业务使用同一事务；没有 HTTP 上下文时仍可记录独立业务事件。
func Write(ctx context.Context, db sqlc.DBTX, event Event) error {
	data, err := params(event.Params)
	if err != nil {
		return err
	}
	in := sqlc.CreateParams{
		ActorUserID: optional(event.ActorID), Action: event.Action, Category: event.Category,
		TargetType: optional(event.TargetType), TargetID: uuid(event.TargetID),
		RequestParams: data, Result: "success", OccurredAt: time.Now().UTC(),
	}
	state, _ := ctx.Value(requestKey{}).(*requestState)
	if state != nil && state.actor.ID == event.ActorID {
		in.ActorName, in.ActorEmail = state.actor.Name, optional(state.actor.Email)
		in.RequestID, in.SourceIp, in.UserAgent = optional(state.id), state.ip, optional(state.agent)
		in.OccurredAt = state.at
	}
	if in.ActorName == "" {
		actor, err := sqlc.New(db).Actor(ctx, event.ActorID)
		if err != nil {
			return err
		}
		in.ActorName, in.ActorEmail = actor.Name, optional(actor.Email)
	}
	return sqlc.New(db).Create(ctx, in)
}

func optional(value string) *string {
	if value == "" {
		return nil
	}
	return new(value)
}

func uuid(value string) *string {
	if value == "" {
		return nil
	}
	var id pgtype.UUID
	if err := id.Scan(value); err != nil || !id.Valid {
		if err != nil {
			slog.With("error", err, "module", "audit").Warn("解析审计标识失败")
		}
		return nil
	}
	return new(value)
}

func (s *Service) RegisterMemberReads(get memberscope.Get) {
	get("/audits", s.list)
}

func filters(r *http.Request) (sqlc.PageParams, int, error) {
	q := r.URL.Query()
	in := sqlc.PageParams{Category: q.Get("category"), Result: q.Get("result"), Actor: strings.TrimSpace(q.Get("actor")), Ip: strings.TrimSpace(q.Get("ip")), Params: strings.TrimSpace(q.Get("params"))}
	invalid := errors.New("审计筛选参数无效")
	if value := strings.TrimSpace(q.Get("actor_user_id")); value != "" {
		in.ActorUserID = uuid(value)
		if in.ActorUserID == nil {
			return in, 0, invalid
		}
	}
	if !slices.Contains([]string{"", "model", "identity", "security", "settings", "resource", "billing"}, in.Category) || !slices.Contains([]string{"", "success", "failed"}, in.Result) {
		return in, 0, invalid
	}
	for _, value := range []string{in.Actor, in.Ip, in.Params} {
		if len(value) > 512 || strings.ContainsRune(value, 0) {
			return in, 0, invalid
		}
	}
	page, size, err := web.TablePageParams(r)
	if err != nil {
		return in, 0, invalid
	}
	in.PageSize, in.PageOffset = int32(size), int32((page-1)*size)
	for key, target := range map[string]**time.Time{"since": &in.Since, "until": &in.Until} {
		if q.Has(key) {
			at, err := time.Parse(time.RFC3339, q.Get(key))
			if err != nil {
				slog.With("error", err, "module", "audit").WarnContext(r.Context(), "解析审计筛选条件失败")
				return in, 0, invalid
			}
			*target = &at
		}
	}
	if in.Since != nil && in.Until != nil && !in.Since.Before(*in.Until) {
		return in, 0, invalid
	}
	return in, page, nil
}

func (s *Service) list(w http.ResponseWriter, r *http.Request, scope memberscope.Scope) {
	w.Header().Set("Cache-Control", "private, no-store")
	in, page, err := filters(r)
	if err != nil {
		failure(r.Context(), w, 400, "invalid_request", err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	in.VisibleUsers = scope.IDs()
	data, err := sqlc.New(s.pool).Page(ctx, in)
	if err != nil {
		s.logger.With("error", err, "module", "audit").ErrorContext(r.Context(), "读取操作审计失败")
		failure(r.Context(), w, 500, "server_error", "读取操作审计失败")
		return
	}
	var out struct {
		Items    []map[string]any `json:"items"`
		Total    int64            `json:"total"`
		Page     int              `json:"page"`
		PageSize int32            `json:"page_size"`
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	if err = decoder.Decode(&out); err != nil {
		s.logger.With("error", err, "module", "audit").ErrorContext(r.Context(), "读取操作审计失败")
		failure(r.Context(), w, 500, "server_error", "读取操作审计失败")
		return
	}
	for _, item := range out.Items {
		item["request_params"] = sanitize(item["request_params"], 0)
	}
	out.Page, out.PageSize = page, in.PageSize
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if err := json.NewEncoder(w).Encode(out); err != nil {
		s.logger.With("error", err, "module", "audit").ErrorContext(r.Context(), "操作审计响应写入失败")
	}
}

func failure(ctx context.Context, w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(map[string]any{"error": web.Body(ctx, code, message)}); err != nil {
		slog.With("error", err, "module", "audit", "status", status, "code", code).ErrorContext(ctx, "操作审计错误响应写入失败")
	}
}
