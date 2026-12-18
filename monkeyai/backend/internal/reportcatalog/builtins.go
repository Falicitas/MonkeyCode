package reportcatalog

import (
	"encoding/json"
	"strings"
)

const (
	designExpertID    = "00000000-0000-8000-8000-000000000001"
	designSkillPrefix = "skill:expert:monkeyai-design:"
)

// 客户端内置专家使用包 ID 上报。固定 UUID 同时用于轮次归属和资源快照。
var builtinExperts = []struct {
	Key, ID, Name string
}{
	{"monkeyai-design", designExpertID, "设计专家"},
	{"monkeyai-office", "00000000-0000-8000-8000-000000000002", "办公专家"},
}

type builtinSkill struct {
	ID      string
	Key     string
	Current bool
}

type builtin struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

var builtins = builtinIndex()

func builtinIndex() map[string]map[string]builtin {
	experts, skills := make(map[string]builtin), make(map[string]builtin)
	for _, expert := range builtinExperts {
		item := builtin{expert.ID, expert.Name}
		experts[expert.Key], experts[expert.ID] = item, item
	}
	for _, skill := range builtinSkills {
		name := skill.Key[strings.LastIndexByte(skill.Key, ':')+1:]
		item := builtin{skill.ID, name}
		skills[skill.Key], skills[skill.ID] = item, item
		if skill.Current {
			skills["skill:expert:"+designExpertID+":"+name] = item
		}
	}
	return map[string]map[string]builtin{"expert": experts, "skill": skills}
}

func BuiltinName(kind, key string) string {
	return builtins[kind][key].Name
}

func IsBuiltinExpert(key string) bool {
	_, ok := builtins["expert"][key]
	return ok
}

func BuiltinsJSON(kind string) ([]byte, error) {
	if builtins[kind] == nil {
		return nil, nil
	}
	return json.Marshal(builtins[kind])
}

// ID 已写入历史统计，增删和调整顺序时必须保持稳定。历史技能不再绑定设计专家。
var builtinSkills = []builtinSkill{
	{"00000000-0000-8000-8001-000000000001", designSkillPrefix + "craft-color", true},
	{"00000000-0000-8000-8001-000000000002", designSkillPrefix + "craft-typography", true},
	{"00000000-0000-8000-8001-000000000003", designSkillPrefix + "craft-anti-ai-slop", true},
	{"00000000-0000-8000-8001-000000000004", designSkillPrefix + "craft-state-coverage", true},
	{"00000000-0000-8000-8001-000000000005", designSkillPrefix + "design-review", true},
	{"00000000-0000-8000-8001-000000000006", designSkillPrefix + "canvas-workflow", true},
	{"00000000-0000-8000-8001-000000000007", designSkillPrefix + "craft-accessibility-baseline", true},
	{"00000000-0000-8000-8001-000000000008", designSkillPrefix + "html-design", true},
	{"00000000-0000-8000-8001-000000000009", designSkillPrefix + "design-discovery", true},
	{"00000000-0000-8000-8001-000000000010", designSkillPrefix + "design-refine", true},
	{"00000000-0000-8000-8001-000000000011", designSkillPrefix + "poster-design", true},
	{"00000000-0000-8000-8001-000000000012", designSkillPrefix + "image-production", true},
	{"00000000-0000-8000-8001-000000000013", designSkillPrefix + "image-design", true},
	{"00000000-0000-8000-8001-000000000014", designSkillPrefix + "visual-direction", true},
	{"00000000-0000-8000-8001-000000000015", designSkillPrefix + "ppt-designer", true},
	{"00000000-0000-8000-8001-000000000016", designSkillPrefix + "logo-design", true},
	{"00000000-0000-8000-8001-000000000017", designSkillPrefix + "greeting-card-design", true},
	{"00000000-0000-8000-8001-000000000018", designSkillPrefix + "image-generation", true},
	{"00000000-0000-8000-8001-000000000019", designSkillPrefix + "reference-image-style", true},
	{"00000000-0000-8000-8001-000000000020", designSkillPrefix + "short-drama-production-protocol", true},
	{"00000000-0000-8000-8001-000000000021", designSkillPrefix + "short-drama-storyboard", true},
	{"00000000-0000-8000-8001-000000000022", designSkillPrefix + "creative-director", true},
	{"00000000-0000-8000-8001-000000000023", designSkillPrefix + "short-drama-storyboard-workflow", true},
	{"00000000-0000-8000-8001-000000000024", designSkillPrefix + "short-drama-write", true},
	{"00000000-0000-8000-8001-000000000025", designSkillPrefix + "short-drama-assets", true},
	{"00000000-0000-8000-8001-000000000026", designSkillPrefix + "impeccable-design-polish", true},
	{"00000000-0000-8000-8001-000000000027", designSkillPrefix + "design-taste-frontend", true},
	{"00000000-0000-8000-8001-000000000028", designSkillPrefix + "emilkowalski-motion", true},
	{"00000000-0000-8000-8001-000000000029", designSkillPrefix + "short-drama-produce", true},
	{"00000000-0000-8000-8001-000000000030", designSkillPrefix + "image-style-generation", true},
	{"00000000-0000-8000-8001-000000000031", designSkillPrefix + "frontend-design", true},
	{"00000000-0000-8000-8001-000000000032", designSkillPrefix + "short-drama-develop", true},
	{"00000000-0000-8000-8001-000000000033", designSkillPrefix + "short-drama-video-prompts", true},
	{"00000000-0000-8000-8001-000000000034", designSkillPrefix + "threejs", true},
	{"00000000-0000-8000-8002-000000000001", "skill:expert:monkeyai-design:short-drama-video-workflow", false},
	{"00000000-0000-8000-8002-000000000002", "skill:expert:monkeyai-design:d3-visualization", false},
	{"00000000-0000-8000-8002-000000000003", "skill:expert:monkeyai-design:gpt-taste", false},
	{"00000000-0000-8000-8002-000000000004", "skill:expert:monkeyai-design:gsap-core", false},
	{"00000000-0000-8000-8002-000000000005", "skill:expert:monkeyai-design:gsap-performance", false},
	{"00000000-0000-8000-8002-000000000006", "skill:expert:monkeyai-design:gsap-react", false},
	{"00000000-0000-8000-8002-000000000007", "skill:expert:monkeyai-design:gsap-scrolltrigger", false},
	{"00000000-0000-8000-8002-000000000008", "skill:expert:monkeyai-design:gsap-timeline", false},
	{"00000000-0000-8000-8002-000000000009", "skill:expert:monkeyai-design:imagegen-frontend-web", false},
	{"00000000-0000-8000-8002-000000000010", "skill:expert:monkeyai-design:short-drama", false},
	{"00000000-0000-8000-8002-000000000011", "skill:expert:monkeyai-design:short-drama-edit", false},
	{"00000000-0000-8000-8002-000000000012", "skill:expert:monkeyai-design:short-drama-image-prompts", false},
	{"00000000-0000-8000-8002-000000000013", "skill:expert:monkeyai-design:short-drama-novel-analyze", false},
	{"00000000-0000-8000-8002-000000000014", "skill:expert:monkeyai-design:short-drama-review", false},
	{"00000000-0000-8000-8002-000000000015", "skill:builtin:pet-motion-director", false},
}
