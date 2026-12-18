package reportcatalog

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/reportcatalog/sqlc"
	"github.com/jackc/pgx/v5"
)

var uuidPattern = regexp.MustCompile("(?i)^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$")
var sha256Pattern = regexp.MustCompile("^[0-9a-f]{64}$")

// Resource 保留上报的原始标识，不同类型的相同 UUID 必须分别验证。
type Resource struct {
	Kind    string `json:"kind"`
	Key     string `json:"raw_key"`
	Version string `json:"version,omitempty"`
	Digest  string `json:"digest,omitempty"`
}

// 专家和技能名组成的键可能在改绑后复用；内置别名由固定映射维护。
func NamedSkill(key string) bool {
	return strings.HasPrefix(key, "skill:expert:") && BuiltinName("skill", key) == ""
}

type candidate struct {
	Resource
	ID     string `json:"id,omitempty"`
	Expert string `json:"expert,omitempty"`
	Name   string `json:"name,omitempty"`
}

func lookup(r Resource) (candidate, bool) {
	c := candidate{Resource: r}
	if uuidPattern.MatchString(r.Key) {
		c.ID = r.Key
		return c, true
	}
	if r.Kind == "skill" && sha256Pattern.MatchString(r.Digest) {
		if rest, ok := strings.CutPrefix(r.Key, "skill:expert:"); ok {
			expert, name, found := strings.Cut(rest, ":")
			if found && uuidPattern.MatchString(expert) {
				c.Expert, c.Name = expert, name
				return c, true
			}
		}
	}
	return c, false
}

type Catalog map[Resource]string

func (c Catalog) ID(r Resource) *string {
	id := c[r]
	if id == "" {
		return nil
	}
	return &id
}

// Resolve 只批量查询非内置资源。后台专家下有重名技能时保留原始标识。
func Resolve(ctx context.Context, tx pgx.Tx, resources []Resource) (Catalog, error) {
	ids := make(Catalog)
	var keys []candidate
	for _, r := range resources {
		if _, seen := ids[r]; seen {
			continue
		}
		ids[r] = builtins[r.Kind][r.Key].ID
		if ids[r] != "" {
			continue
		}
		if c, ok := lookup(r); ok {
			keys = append(keys, c)
		}
	}
	if len(keys) == 0 {
		return ids, nil
	}
	data, err := json.Marshal(keys)
	if err != nil {
		return nil, err
	}
	matches, err := sqlc.New(tx).CatalogMatches(ctx, data)
	if err != nil {
		return nil, err
	}
	for _, m := range matches {
		key := Resource{Kind: m.Kind, Key: m.RawKey, Version: m.Version, Digest: m.Digest}
		if id, ok := ids[key]; ok && id == "" {
			ids[key] = m.ID
		} else {
			// 删除后，后续同名结果也不能重新命中。
			delete(ids, key)
		}
	}
	return ids, nil
}
