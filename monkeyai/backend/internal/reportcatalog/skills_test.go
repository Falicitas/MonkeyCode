package reportcatalog

import (
	"testing"

	"github.com/google/uuid"
)

func TestBuiltinKeys(t *testing.T) {
	seen := make(map[string]bool)
	check := func(kind, id, key string) {
		t.Helper()
		if seen[id] || uuid.Validate(id) != nil || builtins[kind][key].ID != id || builtins[kind][id].ID != id {
			t.Fatalf("内置资源映射无效或重复：%s %s", key, id)
		}
		seen[id] = true
		if BuiltinName(kind, key) == "" || BuiltinName(kind, key) != BuiltinName(kind, id) {
			t.Fatalf("内置资源未正确归属：%s", key)
		}
	}
	for _, expert := range builtinExperts {
		check("expert", expert.ID, expert.Key)
	}
	for _, skill := range builtinSkills {
		check("skill", skill.ID, skill.Key)
	}
}
