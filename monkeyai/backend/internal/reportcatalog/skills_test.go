package reportcatalog

import "testing"

func TestBuiltinKeys(t *testing.T) {
	seen := make(map[string]bool)
	var keys []Resource
	check := func(kind, id, key string) {
		t.Helper()
		if seen[id] || !uuidPattern.MatchString(id) || builtins[kind][key].ID != id || builtins[kind][id].ID != id {
			t.Fatalf("内置资源映射无效或重复：%s %s", key, id)
		}
		seen[id] = true
		keys = append(keys, Resource{Kind: kind, Key: key}, Resource{Kind: kind, Key: id})
	}
	for _, expert := range builtinExperts {
		check("expert", expert.ID, expert.Key)
	}
	for _, skill := range builtinSkills {
		check("skill", skill.ID, skill.Key)
	}
	ids, err := Resolve(t.Context(), nil, keys)
	if err != nil {
		t.Fatal(err)
	}
	for _, k := range keys {
		if ids[k] == "" || BuiltinName(k.Kind, k.Key) == "" || BuiltinName(k.Kind, k.Key) != BuiltinName(k.Kind, ids[k]) {
			t.Fatalf("内置资源未正确归属：%v", k)
		}
	}
}

func TestSkillTotals(t *testing.T) {
	ids := Catalog{{Kind: "skill", Key: "alias"}: "id", {Kind: "skill", Key: "id"}: "id"}
	events := make(SkillEvents)
	for _, key := range []string{"alias", "id", " unknown "} {
		events.Add(ids, nil, 1, &key, key == "id")
	}
	events.Add(ids, nil, 1, nil, false)
	events.Add(ids, nil, 2, nil, false)
	got := events[skillKey{Turn: 1, ID: "id"}]
	if len(events) != 4 || got == nil || got.Uses != 2 || got.Failures != 1 ||
		events[skillKey{Turn: 1}].Failures != 1 || events[skillKey{Turn: 1, Reported: "unknown"}].Uses != 1 {
		t.Fatal(events)
	}
}
