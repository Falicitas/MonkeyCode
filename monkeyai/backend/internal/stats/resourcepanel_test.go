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

func TestPanelSnapshotIsNotUsage(t *testing.T) {
	s, owner, _ := fixture(t)
	sid, rule, kb := resource.ID(), resource.ID(), resource.ID()
	at := s.now().Add(-time.Hour)
	conversationSession(t, s, owner, sid, "可用快照", at)
	conversationTurn(t, s, sid, 1, at, "complete", nil, 0, 0)
	conversationTurn(t, s, sid, 2, at.Add(time.Second), "complete", nil, 0, 0)
	exec(t, s, "INSERT INTO rules(id,name,content,ownership_type,owner_user_id) VALUES($1,'规则','内容','user',$2)", rule, owner)
	exec(t, s, "INSERT INTO knowledge_bases(id,name,ownership_type,owner_user_id,created_by_user_id) VALUES($1,'知识库','user',$2,$2)", kb, owner)
	for kind, id := range map[string]string{"rule": rule, "knowledge_base": kb, "expert": "monkeyai-design", "skill": "skill:expert:monkeyai-design:craft-color"} {
		namedSnapshot(t, s, sid, "snapshot", kind, id, nil, "可用资源")
		out := request(t, s, "/statistics/session-reporting/resources/panel?kind="+kind, 200)
		rows := out["items"].([]any)
		if len(rows) != 1 || out["summary_observed"] != false || out["previous_summary"] != nil || len(out["trend"].([]any)) != 0 {
			t.Fatalf("%s 可用快照不能证明已使用：%v", kind, out)
		}
		row := rows[0].(map[string]any)
		number(t, row, "available", 1)
		if row["observed"] != false || row["adopted"] != nil {
			t.Fatal(row)
		}
		for _, key := range []string{"users", "tasks", "uses"} {
			if v, ok := row[key]; !ok || v != nil || out["summary"].(map[string]any)[key] != nil {
				t.Fatal(out)
			}
		}
	}
}

func TestResourcePanelHourlyWindow(t *testing.T) {
	s, user, _ := fixture(t)
	sid := resource.ID()
	now := s.now()
	conversationSession(t, s, user, sid, "小时窗口", now.Add(-48*time.Hour))
	for i, offset := range []time.Duration{-24*time.Hour - time.Second, -24 * time.Hour, -90 * time.Minute, -80 * time.Minute, -10 * time.Minute, 0} {
		conversationTurn(t, s, sid, i+1, now.Add(offset), "complete", nil, 0, 0)
	}
	expert := resource.ID()
	exec(t, s, "INSERT INTO experts(id,owner_user_id,created_by_user_id,name,description,prompt) VALUES($1,$2,$2,'专家','','测试')", expert, user)
	exec(t, s, "UPDATE sessions SET expert_id=$2 WHERE id=$1", sid, expert)
	namedSnapshot(t, s, sid, "snapshot", "expert", expert, nil, "专家")
	namedSnapshot(t, s, sid, "snapshot", "expert", "monkeyai-design", nil, "可用但未选择")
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

func TestPanelConnectorScopeAndRoot(t *testing.T) {
	s, user, _ := fixture(t)
	outside, connector, tool := resource.ID(), resource.ID(), resource.ID()
	exec(t, s, "INSERT INTO users(id,name,email) VALUES($1,'其他员工','another@invalid')", outside)
	exec(t, s, "INSERT INTO connectors(id,owner_user_id,name,url,authorization_mode) VALUES($1,$2,'连接器','https://example.com','none')", connector, user)
	exec(t, s, "INSERT INTO mcp_tools(id,connector_id,name,config_revision) VALUES($1,$2,'工具',1)", tool, connector)
	at := s.now().Add(-time.Hour)
	root, child, other := resource.ID(), resource.ID(), resource.ID()
	conversationSession(t, s, user, root, "主会话", at)
	conversationSession(t, s, user, child, "子会话", at)
	conversationSession(t, s, outside, other, "不可见会话", at)
	exec(t, s, "UPDATE sessions SET parent_session_id=$2 WHERE id=$1", child, root)
	for _, c := range []struct{ sid, owner, status string }{{root, user, "succeeded"}, {child, user, "failed"}, {other, outside, "succeeded"}} {
		exec(t, s, `INSERT INTO mcp_tool_calls(session_id,user_id,connector_id,tool_id,status,started_at,completed_at)
			VALUES($1,$2,$3,$4,$5,$6,$6)`, c.sid, c.owner, connector, tool, c.status, at)
	}
	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", "/statistics/session-reporting/resources/panel?kind=connector&resource="+connector, nil)
	s.resourcePanel(w, r, memberscope.Managed(user, []string{user}))
	var out resource.Object
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || w.Code != 200 {
		t.Fatal(w.Body.String(), err)
	}
	row := out["items"].([]any)[0].(map[string]any)
	number(t, row, "uses", 2)
	number(t, row, "users", 1)
	number(t, row, "tasks", 1)
	number(t, row, "failed", 1)
	number(t, out["tools"].([]any)[0].(map[string]any), "calls", 2)
}

func TestResourcePanelStrictAdoption(t *testing.T) {
	s, user, _ := fixture(t)
	path := "/statistics/session-reporting/resources/panel?kind=skill"
	const skill = "00000000-0000-8000-8001-000000000001"
	at := s.now().Add(-time.Hour)
	for i := 0; i < 2; i++ {
		sid := resource.ID()
		conversationSession(t, s, user, sid, "合成任务", at)
		conversationTurn(t, s, sid, 1, at, "complete", nil, 0, 0)
		conversationTurn(t, s, sid, 2, at.Add(time.Minute), "complete", nil, 0, 0)
		namedSnapshot(t, s, sid, "enabled", "skill", skill, nil, "技能")
		exec(t, s, "UPDATE session_turns SET resources_snapshot_id='enabled' WHERE session_id=$1 AND turn_index=1", sid)
		exec(t, s, "INSERT INTO session_skill_events(session_id,turn_index,ordinal,skill_id,trigger,ok) VALUES($1,$2,0,$3,'user',true)", sid, i+1, skill)
		out := request(t, s, path+"&block=items", 200)
		row := out["items"].([]any)[0].(map[string]any)
		number(t, row, "available", float64(i+1))
		number(t, row, "tasks", float64(i+1))
		if i == 0 {
			number(t, row, "adopted", 1)
		} else if row["adopted"] != nil {
			t.Fatal("不能用另一轮的调用推断同轮采用率", row)
		}
	}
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
	exec(t, s, `INSERT INTO session_turn_tools(session_id,turn_index,ordinal,category,resource_id,calls,failed,duration_ms)
		VALUES($1,2,0,'skill',$2,1,0,1)`, sid, skill)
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
	if err := s.pool.QueryRow(t.Context(), "SELECT count(*) FROM session_skill_events WHERE session_id=$1", sid).Scan(&n); err != nil || n != 4 {
		t.Fatal("读取面板不应补写历史数据", n, err)
	}
}
