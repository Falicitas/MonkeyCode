package stats

import (
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberscope"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func TestAdoptionRequiresObservedUsage(t *testing.T) {
	s, owner, _ := fixture(t)
	sid, rule := resource.ID(), resource.ID()
	at := s.now().Add(-time.Hour)
	conversationSession(t, s, owner, sid, "合成会话", at)
	conversationTurn(t, s, sid, 1, at, "complete", nil, 0, 0)
	exec(t, s, "UPDATE session_turns SET snapshot_covered_types=ARRAY['rule'] WHERE session_id=$1", sid)
	exec(t, s, "INSERT INTO session_resource_snapshot_items(session_id,snapshot_id,resource_id,catalog_resource_id,kind,enabled,available) VALUES($1,'snapshot',$2::uuid::text,$2,'rule',true,true)", sid, rule)
	read := func() map[string]any {
		out := request(t, s, "/statistics/session-reporting/resources/panel?kind=rule", 200)
		return out["items"].([]any)[0].(map[string]any)
	}
	row := read()
	number(t, row, "available", 1)
	if row["adopted"] != nil {
		t.Fatal("仅有可用快照不能判断未采用")
	}
	exec(t, s, "UPDATE session_turns SET usage_covered_types=ARRAY['rule'] WHERE session_id=$1", sid)
	number(t, read(), "adopted", 0)
}

func TestResourcePanelHourlyWindow(t *testing.T) {
	s, user, _ := fixture(t)
	sid := resource.ID()
	now := s.now()
	conversationSession(t, s, user, sid, "小时窗口", now.Add(-48*time.Hour))
	for i, offset := range []time.Duration{-24*time.Hour - time.Second, -24 * time.Hour, -90 * time.Minute, -80 * time.Minute, -10 * time.Minute, 0} {
		conversationTurn(t, s, sid, i+1, now.Add(offset), "complete", nil, 0, 0)
	}
	exec(t, s, "UPDATE session_turns SET report_hash_version=2 WHERE session_id=$1", sid)
	out := request(t, s, "/statistics/session-reporting/resources/panel?kind=expert&days=1", 200)
	number(t, out["summary"].(map[string]any), "uses", 4)
	number(t, out["previous_summary"].(map[string]any), "uses", 1)
	trend := out["trend"].([]any)
	if len(trend) != 3 {
		t.Fatalf("期望三个有使用记录的小时，得到 %d", len(trend))
	}
	middle := trend[1].(map[string]any)
	number(t, middle, "uses", 2)
	if middle["day"] != now.Add(-90*time.Minute).In(time.FixedZone("上海", 8*3600)).Format("2006-01-02 15:00") {
		t.Fatal("趋势未按上海时间整点分组")
	}
}

func TestPanelGroupsReportedNullExpertsAsGeneral(t *testing.T) {
	s, user, _ := fixture(t)
	sid := resource.ID()
	at := s.now().Add(-time.Hour)
	conversationSession(t, s, user, sid, "测试", at)
	for i := 1; i <= 4; i++ {
		conversationTurn(t, s, sid, i, at, "complete", nil, 0, 0)
	}
	conversationTurn(t, s, sid, 5, at.AddDate(0, 0, -30), "complete", nil, 0, 0)
	exec(t, s, "UPDATE session_turns SET expert_id='00000000-0000-8000-8000-000000000001' WHERE session_id=$1 AND turn_index=4", sid)
	exec(t, s, "UPDATE session_turns SET report_hash_version=2 WHERE session_id=$1", sid)
	conversationTurn(t, s, sid, 6, at, "complete", nil, 0, 0)
	out := request(t, s, "/statistics/session-reporting/resources/panel?kind=expert&resource=general", 200)
	number(t, out["summary"].(map[string]any), "resources", 2)
	prior := out["previous_summary"].(map[string]any)
	number(t, prior, "resources", 1)
	number(t, prior, "uses", 1)
	number(t, out["summary"].(map[string]any), "uses", 4)
	week := request(t, s, "/statistics/session-reporting/resources/panel?kind=expert&days=7", 200)
	if week["previous_summary"] != nil {
		t.Fatal("上周无数据，不应构造零基线")
	}
	rows := out["items"].([]any)
	if len(rows) != 2 {
		t.Fatalf("期望通用助理及一个目录专家，得到 %d 组", len(rows))
	}
	general := rows[0].(map[string]any)
	if general["key"] != "general" {
		t.Fatal("缺少通用助理分组")
	}
	number(t, general, "uses", 3)
	expert := rows[1].(map[string]any)
	if expert["name"] != "设计专家" || expert["source"] != "builtin" {
		t.Fatal("未从内置映射解析专家", expert)
	}
	number(t, general, "tasks", 1)
	number(t, out["trend"].([]any)[0].(map[string]any), "uses", 3)
	day := out["card_trend"].([]any)[0].(map[string]any)
	number(t, day, "resources", 2)
	number(t, day, "users", 1)
	number(t, day, "tasks", 1)
	number(t, day, "uses", 4)
}

func TestGeneralTurnCountsAsUnusedExpert(t *testing.T) {
	s, user, _ := fixture(t)
	sid, expert := resource.ID(), resource.ID()
	at := s.now().Add(-time.Hour)
	conversationSession(t, s, user, sid, "通用专家", at)
	conversationTurn(t, s, sid, 1, at, "complete", nil, 0, 0)
	exec(t, s, "UPDATE session_turns SET snapshot_covered_types=ARRAY['expert'] WHERE session_id=$1", sid)
	exec(t, s, `INSERT INTO session_resource_snapshot_items(session_id,snapshot_id,resource_id,catalog_resource_id,kind,enabled,available)
        VALUES($1,'snapshot',$2::uuid::text,$2,'expert',true,true)`, sid, expert)
	out := request(t, s, "/statistics/session-reporting/resources/panel?kind=expert", 200)
	rows := out["items"].([]any)
	if len(rows) != 2 {
		t.Fatal(rows)
	}
	general := rows[0].(map[string]any)
	unused := rows[1].(map[string]any)
	if general["key"] != "general" || unused["key"] != expert {
		t.Fatal(rows)
	}
	number(t, general, "uses", 1)
	number(t, unused, "available", 1)
	number(t, unused, "adopted", 0)
}

func TestResourcePanelMixedCoverage(t *testing.T) {
	s, user, _ := fixture(t)
	at := s.now().Add(-time.Hour)
	unknown, zero, used := resource.ID(), resource.ID(), resource.ID()
	for _, id := range []string{unknown, zero, used} {
		sid := resource.ID()
		conversationSession(t, s, user, sid, "知识库采集", at)
		conversationTurn(t, s, sid, 1, at, "complete", nil, 0, 0)
		exec(t, s, `INSERT INTO session_resource_snapshot_items(session_id,snapshot_id,resource_id,catalog_resource_id,kind,enabled,available)
			VALUES($1,'snapshot',$2::uuid::text,$2,'knowledge_base',true,true)`, sid, id)
		exec(t, s, "UPDATE session_turns SET snapshot_covered_types=ARRAY['knowledge_base'] WHERE session_id=$1", sid)
		if id == zero {
			exec(t, s, "UPDATE session_turns SET usage_covered_types=ARRAY['knowledge_base'] WHERE session_id=$1", sid)
		}
		if id == used {
			exec(t, s, "INSERT INTO session_turn_resource_usages(session_id,turn_index,resource_type,resource_id,use_count) VALUES($1,1,'knowledge_base',$2,10)", sid, id)
		}
	}
	out := request(t, s, "/statistics/session-reporting/resources/panel?kind=knowledge_base&block=items", 200)
	rows := out["items"].([]any)
	if len(rows) != 3 {
		t.Fatal(rows)
	}
	for i, id := range []string{used, zero, unknown} {
		r := rows[i].(map[string]any)
		if r["key"] != id || r["observed"] != (id != unknown) {
			t.Fatal(r)
		}
		for _, key := range []string{"users", "tasks", "uses"} {
			if id == unknown {
				if v, ok := r[key]; !ok || v != nil {
					t.Fatal(r)
				}
			} else if id == zero {
				number(t, r, key, 0)
			}
		}
		if id == used {
			number(t, r, "uses", 10)
		}
	}
}

func TestResourcePanelStrictAdoption(t *testing.T) {
	s, user, _ := fixture(t)
	path := "/statistics/session-reporting/resources/panel?kind=skill"
	if request(t, s, path, 200)["enabled"] != true {
		t.Fatal("新面板不应依赖历史回填状态")
	}
	const skill = "00000000-0000-8000-8001-000000000001"
	at := s.now().Add(-time.Hour)
	for i := 0; i < 3; i++ {
		sid := resource.ID()
		conversationSession(t, s, user, sid, "合成任务", at)
		conversationTurn(t, s, sid, 1, at, "complete", nil, 0, 0)
		conversationTurn(t, s, sid, 2, at.Add(time.Minute), "complete", nil, 0, 0)
		if i != 2 {
			exec(t, s, "INSERT INTO session_resource_snapshot_items(session_id,snapshot_id,resource_id,catalog_resource_id,kind,enabled,available) VALUES($1,'snapshot','skill',$2,'skill',true,true)", sid, skill)
			exec(t, s, "UPDATE session_turns SET snapshot_covered_types=ARRAY['skill'] WHERE session_id=$1 AND turn_index=1", sid)
		}
		idx := 2
		if i == 0 {
			idx = 1
		}
		exec(t, s, "INSERT INTO session_turn_resource_usages(session_id,turn_index,resource_type,resource_id,use_count,failed_count) VALUES($1,$2,'skill',$3,2,1)", sid, idx, skill)
	}
	out := request(t, s, path, 200)
	items := out["items"].([]any)
	if len(items) != 1 {
		t.Fatal(len(items))
	}
	row := items[0].(map[string]any)
	number(t, row, "available", 2)
	number(t, row, "adopted", 1)
	number(t, row, "tasks", 3)
	number(t, row, "uses", 6)
	number(t, row, "failed", 3)
	if len(request(t, s, path+"&user=不存在的成员", 200)["items"].([]any)) != 0 {
		t.Fatal("成员筛选未生效")
	}
}

func TestTurnContentSearchScope(t *testing.T) {
	s, owner, _ := fixture(t)
	outside := resource.ID()
	exec(t, s, "INSERT INTO users(id,name,email) VALUES($1,'其他员工','another@invalid')", outside)
	at := s.now().Add(-time.Hour)
	for _, uid := range []string{owner, outside} {
		sid := resource.ID()
		conversationSession(t, s, uid, sid, "测试任务", at)
		conversationTurn(t, s, sid, 1, at, "complete", "验收%_a", 0, 0)
		conversationTurn(t, s, sid, 2, at.Add(time.Second), "complete", "历史正文", 0, 0)
	}
	search := func(token string, want int) {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/statistics/conversations?content="+url.QueryEscape(token), nil)
		s.conversations(w, r, memberscope.Managed(owner, []string{owner}))
		var out struct {
			Items []struct {
				User string `json:"user_id"`
			} `json:"items"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || w.Code != 200 || len(out.Items) != want {
			t.Fatal("正文搜索范围错误", w.Code, err, len(out.Items))
		}
		for _, item := range out.Items {
			if item.User != owner {
				t.Fatal("正文命中跨越成员范围")
			}
		}
	}
	search("%_A", 1)
	search("不存在的内容", 0)
	search("历史正文", 1)
}

func TestResourcePanelWithoutBackfill(t *testing.T) {
	s, user, _ := fixture(t)
	at := s.now().Add(-time.Hour)
	sid := resource.ID()
	conversationSession(t, s, user, sid, "历史会话", at)
	conversationTurn(t, s, sid, 1, at, "complete", nil, 0, 0)
	const panel = "/statistics/session-reporting/resources/panel?kind="
	for _, kind := range []string{"expert", "rule", "knowledge_base"} {
		out := request(t, s, panel+kind, 200)
		if out["enabled"] != true || out["summary_observed"] != false || out["previous_summary"] != nil || len(out["items"].([]any)) != 0 {
			t.Fatalf("%s 没有采集依据，不应推断为实际使用或零基线：%v", kind, out)
		}
	}
	exec(t, s, "UPDATE session_turns SET usage_covered_types=ARRAY['knowledge_base'] WHERE session_id=$1", sid)
	out := request(t, s, panel+"knowledge_base", 200)
	if out["summary_observed"] != true {
		t.Fatal("已采集但没有使用的知识库应显示零次")
	}
	number(t, out["summary"].(map[string]any), "uses", 0)
}

func TestResourcePanelHistoricalSkillRebinding(t *testing.T) {
	s, user, _ := fixture(t)
	sid, expert, oldSkill, newSkill := resource.ID(), resource.ID(), resource.ID(), resource.ID()
	at := s.now().Add(-time.Hour)
	conversationSession(t, s, user, sid, "历史技能", at)
	conversationTurn(t, s, sid, 1, at, "complete", nil, 0, 0)
	exec(t, s, "INSERT INTO experts(id,ownership_type,owner_user_id,created_by_user_id,name,description,prompt) VALUES($1,'user',$2,$2,'专家','','测试')", expert, user)
	exec(t, s, `INSERT INTO skills(id,ownership_type,owner_user_id,name,description,package_file_name,package_s3_key,package_size_bytes,package_sha256)
		VALUES ($1,'user',$3,'同名技能','','','',0,''), ($2,'system',$3,'同名技能','','','',0,'')`, oldSkill, newSkill, user)
	exec(t, s, "INSERT INTO expert_skills(expert_id,skill_id) VALUES($1,$2)", expert, oldSkill)
	exec(t, s, `INSERT INTO session_skill_events(session_id,turn_index,ordinal,skill_id,trigger,ok)
		VALUES ($1,1,0,$2,'model',true),($1,1,1,$3,'model',false)`, sid, oldSkill, "skill:expert:"+expert+":同名技能")
	check := func() {
		t.Helper()
		out := request(t, s, "/statistics/session-reporting/resources/panel?kind=skill", 200)
		rows := out["items"].([]any)
		if len(rows) != 2 {
			t.Fatal(rows)
		}
		for _, v := range rows {
			r := v.(map[string]any)
			number(t, r, "uses", 1)
			switch r["key"] {
			case oldSkill:
				number(t, r, "failed", 0)
			case "unattributed":
				number(t, r, "failed", 1)
			default:
				t.Fatal("历史事件不应归到当前同名技能", r)
			}
		}
		number(t, out["summary"].(map[string]any), "uses", 2)
	}
	check()
	exec(t, s, "UPDATE expert_skills SET skill_id=$2 WHERE expert_id=$1", expert, newSkill)
	check()
}

func TestResourcePanelSkillEventsWithoutDoubleCounting(t *testing.T) {
	s, user, _ := fixture(t)
	const skill = "00000000-0000-8000-8001-000000000001"
	const panel = "/statistics/session-reporting/resources/panel?kind=skill"
	at := s.now().Add(-time.Hour)
	sid := resource.ID()
	conversationSession(t, s, user, sid, "混合上报", at)
	for i, d := range []int{0, 0, -30} {
		conversationTurn(t, s, sid, i+1, at.AddDate(0, 0, d), "complete", nil, 0, 0)
	}
	exec(t, s, `INSERT INTO session_skill_events(session_id,turn_index,ordinal,skill_id,trigger,ok) VALUES
		($1,1,0,'skill:expert:monkeyai-design:craft-color','model',true),
		($1,1,1,'skill:expert:00000000-0000-8000-8000-000000000001:craft-color','model',false),
		($1,2,0,$2,'model',true),($1,3,0,$2,'model',true)`, sid, skill)
	exec(t, s, `INSERT INTO session_turn_resource_usages(session_id,turn_index,resource_type,resource_id,use_count,failed_count)
		VALUES($1,2,'skill',$2,1,0)`, sid, skill)
	out := request(t, s, panel+"&resource="+skill, 200)
	items := out["items"].([]any)
	if len(items) != 1 || items[0].(map[string]any)["key"] != skill {
		t.Fatal(items)
	}
	row := items[0].(map[string]any)
	if row["name"] != "craft-color" || row["source"] != "builtin" {
		t.Fatal("未从内置映射解析技能", row)
	}
	number(t, row, "failed", 1)
	number(t, row, "known", 3)
	number(t, row, "tasks", 1)
	number(t, out["summary"].(map[string]any), "uses", 3)
	number(t, out["previous_summary"].(map[string]any), "uses", 1)
	number(t, out["trend"].([]any)[0].(map[string]any), "uses", 3)
	var n int
	if err := s.pool.QueryRow(t.Context(), "SELECT count(*) FROM session_turn_resource_usages WHERE session_id=$1", sid).Scan(&n); err != nil || n != 1 {
		t.Fatal("读取面板不应补写历史数据", n, err)
	}
}
