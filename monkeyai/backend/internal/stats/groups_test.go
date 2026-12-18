package stats

import (
	"encoding/json"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberscope"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestScopedModelComparisonNeedsFullHistory(t *testing.T) {
	s, user, model := fixture(t)
	now := s.now()
	exec(t, s, "UPDATE stats_model_user_backfill SET from_hour=$1", now.AddDate(0, 0, -120))
	account := hourlyAccount(t, s, user)
	for _, days := range []int{130, 110, 40} {
		at := now.AddDate(0, 0, -days)
		call(t, s, user, model, "succeeded", at.Add(-time.Second), at, 100, 0, 10, nil)
		exec(t, s, `INSERT INTO credit_ledger_entries(account_id,user_id,entry_type,category,item_name,credit_delta,balance_after,occurred_at)
			VALUES($1,$2,'charge','model','历史用量',-5,0,$3)`, account, user, at)
	}
	path := "/statistics/models/overview?block=usage"
	global := request(t, s, path, 200)["previous_usage"].(map[string]any)
	number(t, global["90"].(map[string]any), "model_calls", 2)
	previous := scopedPreviousUsage(t, s, user)
	for _, key := range []string{"model_calls", "input_tokens", "output_tokens", "credits"} {
		if v, ok := previous["90"][key]; !ok || v != nil {
			t.Fatalf("跨过回填起点的 %s 不应参与环比，得到 %v", key, v)
		}
	}
	number(t, previous["30"], "model_calls", 1)
}

func scopedPreviousUsage(t *testing.T, s *Service, user string) map[string]resource.Object {
	t.Helper()
	w := httptest.NewRecorder()
	s.modelsOverview(w, httptest.NewRequest("GET", "/statistics/models/overview?block=usage", nil), memberscope.Managed(user, []string{user}))
	var result struct {
		Previous map[string]resource.Object `json:"previous_usage"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || w.Code != 200 {
		t.Fatal(w.Code, err)
	}
	return result.Previous
}

func TestModelComparisonAfterDeletingLastCall(t *testing.T) {
	s, user, model := fixture(t)
	at := s.now().Add(-36 * time.Hour)
	exec(t, s, "UPDATE stats_model_user_backfill SET from_hour=$1", s.now().AddDate(0, 0, -7))
	exec(t, s, `INSERT INTO credit_ledger_entries(account_id,user_id,entry_type,category,item_name,credit_delta,balance_after,occurred_at)
		VALUES($1,$2,'charge','model','历史用量',-5,0,$3)`, hourlyAccount(t, s, user), user, at)
	call(t, s, user, model, "succeeded", at.Add(-time.Second), at, 0, 0, 0, nil)
	before := scopedPreviousUsage(t, s, user)["1"]
	number(t, before, "model_calls", 1)
	number(t, before, "input_tokens", 0)
	number(t, before, "output_tokens", 0)
	exec(t, s, "DELETE FROM model_calls WHERE user_id=$1 AND completed_at=$2", user, at)
	after := scopedPreviousUsage(t, s, user)["1"]
	for _, key := range []string{"model_calls", "input_tokens", "output_tokens"} {
		if value, ok := after[key]; !ok || value != nil {
			t.Errorf("清除唯一调用后 %s 应为 null，得到 %v", key, value)
		}
	}
	if before["credits"] == nil || after["credits"] != before["credits"] {
		t.Fatal("调用清除不应改变积分流水统计", after)
	}
}

func TestStatisticsGroupScope(t *testing.T) {
	s, user, _ := fixture(t)
	parent, child, other, empty := resource.ID(), resource.ID(), resource.ID(), resource.ID()
	exec(t, s, "INSERT INTO groups(id,parent_id,name) VALUES($1,NULL,'主管组'),($2,$1,'子组'),($3,NULL,'无权组'),($4,$1,'空组')", parent, child, other, empty)
	exec(t, s, "INSERT INTO group_users(group_id,user_id,assigned_by_user_id,is_supervisor) VALUES($1,$4,$4,true),($2,$4,$4,false),($3,$4,$4,false)", parent, child, other, user)
	scope := memberscope.Managed(user, []string{user})
	r := chi.NewRouter()
	s.RegisterAdmin(r, func(p string, h memberscope.Handler) {
		r.Get(p, func(w http.ResponseWriter, r *http.Request) { h(w, r, scope) })
	})
	call := func(path string, status int) resource.Object {
		t.Helper()
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != status {
			t.Fatalf("响应码 %d，期望 %d", w.Code, status)
		}
		var obj resource.Object
		if err := json.Unmarshal(w.Body.Bytes(), &obj); err != nil {
			t.Fatal(err)
		}
		return obj
	}
	groups := func(n int) {
		t.Helper()
		if len(call("/statistics/groups", 200)["items"].([]any)) != n {
			t.Fatal("可选组范围错误")
		}
	}
	groups(3)
	filtered := membersOverviewPath + "?scope_group_id="
	number(t, call(filtered+parent, 200), "total_members", 1)
	number(t, call(filtered+child, 200), "total_members", 1)
	number(t, call(filtered+empty, 200), "total_members", 0)
	overview := "/statistics/overview?days=7&scope_group_id="
	call(overview+other, 404)
	number(t, call(overview+child, 200)["members"].(map[string]any), "total_members", 1)
	number(t, call(overview+empty, 200)["members"].(map[string]any), "total_members", 0)
	conversationSession(t, s, user, resource.ID(), "组内历史会话", s.now().AddDate(0, 0, -10))
	prior := call(filtered+child+"&days=7", 200)["previous_activity"].(map[string]any)
	number(t, prior, "messages", 0)
	number(t, prior, "active_sessions", 0)
	outside := call(filtered+empty+"&days=7", 200)["previous_activity"].(map[string]any)
	if outside["active_sessions"] != nil || outside["messages"] != nil {
		t.Fatal("空组不能使用其他组的历史会话作为环比基线")
	}
	call(filtered+other, 404)
	call("/statistics/session-reporting/resources?group_id="+other, 404)
	call(membersOverviewPath+"?scope_group_id=%ZZ", 400)
	member := call("/statistics/session-reporting/members/"+user, 200)["member"].(map[string]any)
	if len(member["groups"].([]any)) != 2 {
		t.Fatal("成员详情应仅列出授权组")
	}
	call(filtered+resource.ID(), 404)
	call(filtered+child+"&scope_group_id="+parent, 400)
	exec(t, s, "UPDATE group_users SET removed_at=now() WHERE group_id=$1 AND is_supervisor", parent)
	groups(0)
	call(filtered+child, 404)
	scope = memberscope.All()
	number(t, call(filtered+other, 200), "total_members", 1)
	exec(t, s, "UPDATE groups SET deleted_at=now() WHERE id=$1", other)
	call(filtered+other, 404)
}
