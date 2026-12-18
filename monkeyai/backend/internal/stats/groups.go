package stats

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberscope"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/stats/sqlc"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

func (s *Service) groupOptions(w http.ResponseWriter, r *http.Request, scope memberscope.Scope) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	rows, err := sqlc.New(s.pool).ListStatisticsGroups(ctx, sqlc.ListStatisticsGroupsParams{
		AllGroups: scope.IDs() == nil, Viewer: scope.Viewer(),
	})
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	items := make([]resource.Object, len(rows))
	for i, g := range rows {
		items[i] = resource.Object{"id": g.ID, "name": g.Name}
	}
	w.Header().Set("Cache-Control", "private, no-store")
	resource.JSON(ctx, w, 200, resource.Object{"items": items})
}

func (s *Service) GroupReads(get memberscope.Get) memberscope.Get {
	return func(path string, h memberscope.Handler) {
		get(path, func(w http.ResponseWriter, r *http.Request, scope memberscope.Scope) {
			q, parseErr := url.ParseQuery(r.URL.RawQuery)
			if parseErr != nil {
				resource.Fail(r.Context(), w, resource.Invalid("筛选参数无效").WithCause(parseErr))
				return
			}
			values, ok := q["scope_group_id"]
			if !ok {
				h(w, r, scope)
				return
			}
			w.Header().Set("Cache-Control", "private, no-store")
			if len(values) != 1 {
				resource.Fail(r.Context(), w, resource.Invalid("分组无效"))
				return
			}
			var id pgtype.UUID
			if err := id.Scan(values[0]); err != nil || !id.Valid {
				resource.Fail(r.Context(), w, resource.Invalid("分组无效").WithCause(err))
				return
			}
			ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
			defer cancel()
			ids, err := sqlc.New(s.pool).StatisticsGroupMembers(ctx, sqlc.StatisticsGroupMembersParams{
				VisibleUsers: scope.IDs(), Viewer: scope.Viewer(), RootID: id.String(),
			})
			if errors.Is(err, pgx.ErrNoRows) {
				err = resource.NotFound
			}
			if err != nil {
				resource.Fail(ctx, w, err)
				return
			}
			r = r.Clone(r.Context())
			q.Del("scope_group_id")
			r.URL.RawQuery = q.Encode()
			h(w, r, scope.ForGroup(id.String(), ids))
		})
	}
}
