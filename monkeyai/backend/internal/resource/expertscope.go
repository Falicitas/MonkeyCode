package resource

import (
	"context"
	"errors"
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource/sqlc"
	"github.com/jackc/pgx/v5"
)

type expertScopeKey struct{}
type verifiedExpert struct{ expert, actor string }

func expertOwner(ctx context.Context, q Queryer, user, expert string) (string, error) {
	if !validUUID(expert) {
		return "", NotFound
	}
	item, err := DecodeObject(sqlc.New(q).ExpertScopeTarget(ctx, expert))
	if err != nil {
		return "", err
	}
	ok, err := Accessible(ctx, q, "expert", item, user)
	if err != nil {
		return "", err
	}
	if !ok {
		return "", NotFound
	}
	return item.String("owner_user_id"), nil
}

// expert_id 只标识专家入口；授权来自当前用户对该专家的访问权。
func ScopeRequest(r *http.Request, store *Store, user string) (*http.Request, error) {
	ids, scoped := r.URL.Query()["expert_id"]
	if !scoped {
		return r, nil
	}
	if len(ids) != 1 || !validUUID(ids[0]) {
		return nil, NotFound
	}
	expert := ids[0]
	if _, err := expertOwner(r.Context(), store.Pool, user, expert); err != nil {
		return nil, err
	}
	return r.WithContext(context.WithValue(r.Context(), expertScopeKey{}, verifiedExpert{expert, user})), nil
}

func ScopedExpert(ctx context.Context) string {
	s, _ := ctx.Value(expertScopeKey{}).(verifiedExpert)
	return s.expert
}

// 长耗时知识库检索在返回结果前也用当前授权，而非只相信入口快照。
func ScopedDependency(ctx context.Context, q Queryer, kind string, item Object) (bool, error) {
	s, ok := ctx.Value(expertScopeKey{}).(verifiedExpert)
	if !ok {
		return false, nil
	}
	owner, err := expertOwner(ctx, q, s.actor, s.expert)
	if errors.Is(err, NotFound) || errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return Accessible(ctx, q, kind, item, owner)
}
