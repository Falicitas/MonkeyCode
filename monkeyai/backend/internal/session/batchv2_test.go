package session

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func TestLegacyExpertReplay(t *testing.T) {
	s, _, owner, _ := sessionDBFixture(t)
	at := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	sid := turnSeedSession(t, s, owner, at)
	// 旧版 v1 报文的摘要固定在 TestTurnHashCompatibility。
	turnExec(t, s, `INSERT INTO session_turns(session_id,turn_index,facts_version,report_hash,input_seq,started_at,ended_at,stop_reason,resources_snapshot_id,input_kind)
		VALUES($1,1,1,decode('e377c917fa281fb23bbbb21a43264925bbdbe2a2f3f012c8e07d50b112951e11','hex'),1,$2,$2::timestamptz+interval '1 second','complete','snapshot','prompt')`, sid, at)
	tx, err := s.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer rollback(t.Context(), tx)
	in := turnInput{
		TurnIndex: 1, InputSeq: 1, StartedAt: &timeValue{Time: at}, EndedAt: &timeValue{Time: at.Add(time.Second)},
		StopReason: "complete", ResourcesID: "snapshot", Input: &inputInfo{Kind: "prompt"},
	}
	replay := func(expert string, conflict bool) {
		t.Helper()
		in.ExpertID = json.RawMessage(expert)
		turn, err := prepareTurn(in, new(int32(1)))
		if err != nil {
			t.Fatal(err)
		}
		_, duplicates, err := s.applyBatch(t.Context(), tx, sid, sessionRow{}, 1, nil, []preparedTurn{turn})
		if conflict {
			if code(err) != "report_conflict" {
				t.Fatalf("应拒绝内容变更，得到 %v", err)
			}
		} else if err != nil || duplicates != 1 {
			t.Fatalf("旧版重试失败，重复轮次数 %d: %v", duplicates, err)
		}
	}
	replay("null", false)
	replay(`""`, false)
	replay(`"monkeyai-design"`, false)
	in.InputSeq++
	replay(`"monkeyai-design"`, true)
}

func TestLegacyV2Replay(t *testing.T) {
	s, _, owner, _ := sessionDBFixture(t)
	at := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	sid := turnSeedSession(t, s, owner, at)
	in := turnInput{
		TurnIndex: 1, InputSeq: 1, StartedAt: &timeValue{Time: at}, EndedAt: &timeValue{Time: at.Add(time.Second)},
		StopReason: "complete", ResourcesID: "snapshot", Input: &inputInfo{Kind: "prompt"}, FactsVersion: new(int32(2)),
	}
	// 旧版接受正整数版本，反序列化时忽略当时不存在的字段。
	hash, err := turnHash(in, 2)
	if err != nil {
		t.Fatal(err)
	}
	turnExec(t, s, `INSERT INTO session_turns(session_id,turn_index,facts_version,report_hash,input_seq,started_at,ended_at,stop_reason,resources_snapshot_id,input_kind)
		VALUES($1,1,2,$2,1,$3,$3::timestamptz+interval '1 second','complete','snapshot','prompt')`, sid, hash, at)
	tx, err := s.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer rollback(t.Context(), tx)
	in.CoveredTypes = []string{"rule"}
	in.UsageCoverage = []string{"rule"}
	in.ResourceUsage = []turnResource{{Kind: "rule", ID: resource.ID(), Count: 1}}
	for _, expert := range []string{"", `"monkeyai-design"`} {
		in.ExpertID = json.RawMessage(expert)
		turn, err := prepareTurn(in, new(int32(1)))
		if err != nil {
			t.Fatal(err)
		}
		_, duplicates, err := s.applyBatch(t.Context(), tx, sid, sessionRow{}, 1, nil, []preparedTurn{turn})
		if err != nil || duplicates != 1 {
			t.Fatalf("旧版 v2 重试失败，重复轮次数 %d: %v", duplicates, err)
		}
	}
}

func TestOfflineUsageAfterRevocation(t *testing.T) {
	s, _, user, _ := sessionDBFixture(t)
	owner, expert, rule, kb := resource.ID(), resource.ID(), resource.ID(), resource.ID()
	turnExec(t, s, "INSERT INTO users(id,name,email) VALUES($1,'所有者','owner@invalid')", owner)
	turnExec(t, s, "INSERT INTO experts(id,ownership_type,owner_user_id,created_by_user_id,name,description,prompt) VALUES($1,'user',$2,$2,'共享专家','','测试')", expert, owner)
	turnExec(t, s, "INSERT INTO rules(id,name,content,ownership_type,owner_user_id) VALUES($1,'规则','内容','user',$2)", rule, owner)
	turnExec(t, s, "INSERT INTO knowledge_bases(id,name,ownership_type,owner_user_id,created_by_user_id) VALUES($1,'知识库','user',$2,$2)", kb, owner)
	turnExec(t, s, "INSERT INTO resource_access_grants(resource_type,resource_id,user_id,access_level,granted_by_user_id) VALUES('expert',$1,$2,'read_only',$3)", expert, user, owner)
	turnExec(t, s, "INSERT INTO expert_rules(expert_id,rule_id) VALUES($1,$2)", expert, rule)
	turnExec(t, s, "INSERT INTO expert_knowledge_bases(expert_id,kb_id) VALUES($1,$2)", expert, kb)
	at := time.Now().UTC().Add(-time.Hour)
	sid := turnSeedSession(t, s, user, at)
	turn, err := prepareTurn(turnInput{
		TurnIndex: 1, InputSeq: 1, StartedAt: &timeValue{Time: at}, EndedAt: &timeValue{Time: at.Add(time.Second)},
		StopReason: "complete", ResourcesID: "snapshot", Input: &inputInfo{Kind: "prompt"}, ExpertID: json.RawMessage(fmt.Sprintf("%q", expert)),
		UsageCoverage: []string{"knowledge_base", "rule"}, ResourceUsage: []turnResource{
			{Kind: "rule", ID: rule, Count: 1}, {Kind: "knowledge_base", ID: strings.ToUpper(kb), Count: 3},
			{Kind: "rule", ID: kb, Count: 1}, {Kind: "knowledge_base", ID: resource.ID(), Count: 1},
		},
	}, new(int32(2)))
	if err != nil {
		t.Fatal(err)
	}
	turnExec(t, s, "DELETE FROM resource_access_grants WHERE resource_type='expert' AND resource_id=$1", expert)
	turnExec(t, s, "DELETE FROM expert_rules WHERE expert_id=$1", expert)
	turnExec(t, s, "DELETE FROM expert_knowledge_bases WHERE expert_id=$1", expert)
	turnExec(t, s, "UPDATE rules SET enabled=false WHERE id=$1", rule)
	turnExec(t, s, "UPDATE knowledge_bases SET enabled=false WHERE id=$1", kb)
	ctx := t.Context()
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer rollback(ctx, tx)
	for _, after := range []int32{0, 1} {
		accepted, duplicates, err := s.applyBatch(ctx, tx, sid, sessionRow{OwnerUserID: user}, after, nil, []preparedTurn{turn})
		if err != nil || accepted != 1-int(after) || duplicates != int(after) {
			t.Fatal(accepted, duplicates, err)
		}
	}
	var valid bool
	err = tx.QueryRow(ctx, `SELECT count(*)=2
		AND count(*) FILTER(WHERE resource_type='rule' AND resource_id=$2 AND use_count=1)=1
		AND count(*) FILTER(WHERE resource_type='knowledge_base' AND resource_id=$3 AND use_count=3)=1
		FROM session_turn_resource_usages WHERE session_id=$1`, sid, rule, kb).Scan(&valid)
	if err != nil || !valid {
		t.Fatal("撤权、解绑、停用后应按资源类型和 ID 保留历史用量且不重复计数", err)
	}
}

func TestReportedUsageValidation(t *testing.T) {
	id := "abcdefab-1234-4567-89ab-abcdefabcdef"
	for _, rows := range [][]turnResource{
		{{Kind: "rule", ID: id, Count: 2}},
		{{Kind: "knowledge_base", ID: id, Count: 0}},
		{{Kind: "knowledge_base", ID: id, Count: 10001}},
		{{Kind: "rule", ID: "bad-id", Count: 1}},
		{{Kind: "skill", ID: id, Count: 1}},
		{{Kind: "rule", ID: id, Count: 1}, {Kind: "rule", ID: strings.ToUpper(id), Count: 1}},
	} {
		turn := preparedTurn{input: turnInput{ResourceUsage: rows}, facts: 2}
		err := turn.prepareExtensions()
		if code(err) != "invalid_state" {
			t.Fatalf("应拒绝无效用量 %v，得到 %v", rows, err)
		}
	}
}

func TestVersionedBatchReplayAndPurge(t *testing.T) {
	for _, size := range []int{1, 10, 50} {
		t.Run(fmt.Sprint(size), func(t *testing.T) {
			s, auth, user, token := sessionDBFixture(t)
			policy := &indexSettings{enabled: true, level: "full"}
			s.WithReportingSettings(policy)
			s.WithPurgeAuthorizer(func(context.Context) bool { return true })
			router := chi.NewRouter()
			router.Use(auth.RequireAgent)
			s.RegisterAgent(router)
			s.RegisterAdmin(router)
			rule, kb, owner, machine := resource.ID(), resource.ID(), resource.ID(), resource.ID()
			turnExec(t, s, "INSERT INTO users(id,name,email) VALUES($1,'另一用户','other@invalid')", owner)
			turnExec(t, s, "INSERT INTO rules(id,name,content,ownership_type,owner_user_id) VALUES($1,'规则','内容','user',$2)", rule, user)
			turnExec(t, s, "INSERT INTO knowledge_bases(id,name,ownership_type,owner_user_id,created_by_user_id) VALUES($1,'受限库','user',$2,$2)", kb, owner)
			// PostgreSQL 会将这个报文时间向上舍入；已确认的同摘要重传不能再用数据库时间拒绝。
			at := time.Now().UTC().Add(-time.Hour).Truncate(time.Second).Add(900 * time.Nanosecond)
			snap := fmt.Sprintf("sha256:%x", sha256.Sum256([]byte("[]")))
			sid := resource.ID()
			base := "/sessions/" + sid
			call := func(method, path string, body any, want int) resource.Object {
				t.Helper()
				data, err := json.Marshal(body)
				if err != nil {
					t.Fatal(err)
				}
				var buf bytes.Buffer
				if method == "POST" {
					z := gzip.NewWriter(&buf)
					if _, err = z.Write(data); err != nil {
						t.Fatal(err)
					}
					if err = z.Close(); err != nil {
						t.Fatal(err)
					}
				} else {
					buf.Write(data)
				}
				r := httptest.NewRequest(method, path, &buf)
				r.Header.Set("Authorization", "Bearer "+token)
				r.Header.Set("X-MAI-Machine-ID", machine)
				r.Header.Set("X-Confirm-Session-ID", sid)
				if method == "POST" {
					r.Header.Set("Content-Encoding", "gzip")
				}
				w := httptest.NewRecorder()
				router.ServeHTTP(w, r)
				if w.Code != want {
					t.Fatalf("%s %s 返回 %d，期望 %d：%s", method, path, w.Code, want, w.Body.String())
				}
				var out resource.Object
				if want != 204 {
					if err = json.Unmarshal(w.Body.Bytes(), &out); err != nil {
						t.Fatal(err)
					}
				}
				return out
			}
			meta := resource.Object{"title": "测试标题", "state_seq": 1, "session_type": "conversation", "started_at": at, "client": resource.Object{"machine_id": machine, "type": "desktop"}}
			meta["expert_id"] = "00000000-0000-8000-8000-000000000001"
			meta["title_source"] = "prompt"
			call("PUT", base, meta, 200)
			turns := make([]resource.Object, size)
			for i := range turns {
				turns[i] = resource.Object{"facts_version": 2, "turn_index": i + 1, "input_seq": i + 1, "started_at": at.Add(time.Duration(i) * time.Second), "ended_at": at.Add(time.Duration(i+1) * time.Second), "stop_reason": "complete", "resources_snapshot_id": snap, "input": resource.Object{"kind": "prompt", "text": "测试正文"}, "snapshot_covered_types": []string{"skill"}, "usage_covered_types": []string{"rule", "knowledge_base"}, "expert_id": "monkeyai-design", "resource_usage": []resource.Object{{"type": "rule", "id": rule, "use_count": 1}, {"type": "knowledge_base", "id": kb, "use_count": 2}}}
				switch i % 5 {
				case 1:
					turns[i]["expert_id"] = nil
				case 2:
					turns[i]["expert_id"] = "unknown-local"
					if i == 2 {
						turns[i]["expert_id"] = ""
					}
				case 3:
					delete(turns[i], "expert_id")
				case 4:
					turns[i]["expert_id"] = "00000000-0000-4000-8000-000000000099"
				}
			}
			batch := resource.Object{"facts_version": 1, "snapshots": []resource.Object{{"snapshot_id": snap, "items": []any{}}}, "turns": turns}
			post := base + "/turns?after_turn="
			out := call("POST", post+"0", batch, 200)
			if out["acked_turn"] != float64(size) || out["accepted"] != float64(size) {
				t.Fatal(out)
			}
			call("PUT", base, meta, 200)
			after := post + fmt.Sprint(size)
			out = call("POST", after, batch, 200)
			if out["duplicates"] != float64(size) {
				t.Fatal(out)
			}
			if size == 10 {
				turns[2]["expert_id"] = nil
				call("POST", after, batch, 409)
				turns[2]["expert_id"] = ""
			}
			var valid bool
			err := s.pool.QueryRow(t.Context(), `SELECT
                (SELECT count(*)=$2 AND bool_and(CASE WHEN (turn_index-1)%5=0
                    THEN expert_id IS NOT DISTINCT FROM '00000000-0000-8000-8000-000000000001'::uuid
                    ELSE expert_id IS NULL END)
                    AND count(*) FILTER(WHERE input_text='测试正文')=$2 FROM session_turns WHERE session_id=$1)
                AND (SELECT count(*) FILTER(WHERE resource_type='rule' AND resource_id=$3 AND use_count=1)=$2
                    AND count(*) FILTER(WHERE resource_type='knowledge_base' AND resource_id=$5 AND use_count=2)=$2
                    FROM session_turn_resource_usages WHERE session_id=$1)
                AND (SELECT title='测试标题' AND device_id=$4 AND expert_id IS NULL FROM sessions WHERE id=$1)
                AND (SELECT count(*)=1 FROM session_resource_snapshots WHERE session_id=$1)`, sid, int64(size), rule, machine, kb).Scan(&valid)
			if err != nil || !valid {
				t.Fatalf("数据归属、隐私或去重不正确：%v", err)
			}
			turns[0]["expert_id"] = nil
			call("POST", after, batch, 409)
			meta["state_seq"] = 2
			delete(meta, "title_source")
			call("PUT", base, meta, 200)
			for i := range turns {
				turns[i]["turn_index"] = size + i + 1
				turns[i]["input_seq"] = size + i + 1
				turns[i]["started_at"] = at.Add(time.Duration(size+i) * time.Second)
				turns[i]["ended_at"] = at.Add(time.Duration(size+i+1) * time.Second)
			}
			// MonkeyAIX 将开轮专家放在 v1 批次中，轮次本身不带版本。
			clientTurn := turns[0]
			for _, key := range []string{"facts_version", "snapshot_covered_types", "usage_covered_types", "resource_usage"} {
				delete(clientTurn, key)
			}
			if size == 1 {
				delete(clientTurn, "expert_id")
			} else {
				clientTurn["expert_id"] = "monkeyai-office"
			}
			delete(batch, "snapshots")
			out = call("POST", after, batch, 200)
			if out["acked_turn"] != float64(2*size) {
				t.Fatal(out)
			}
			err = s.pool.QueryRow(t.Context(), "SELECT count(*)=$2 AND count(*) FILTER (WHERE input_text='测试正文')=$2 FROM session_turns WHERE session_id=$1", sid, int64(2*size)).Scan(&valid)
			if err != nil || !valid {
				t.Fatalf("full 批次未正确保存正文：%v", err)
			}
			if size > 1 {
				var expert string
				err = s.pool.QueryRow(t.Context(), `SELECT expert_id FROM session_turns WHERE session_id=$1 AND turn_index=$2 AND facts_version=1`, sid, size+1).Scan(&expert)
				if err != nil || expert != "00000000-0000-8000-8000-000000000002" {
					t.Fatalf("客户端办公专家归属错误 %s: %v", expert, err)
				}
			}
			retry := post + fmt.Sprint(2*size)
			call("POST", retry, batch, 200)
			if size == 1 {
				// 同一个 v1 报文，只有摘要版本为空的历史轮次才能忽略扩展字段。
				clientTurn["snapshot_covered_types"] = []string{"skill"}
				call("POST", retry, batch, 400)
				// 旧轮次不含扩展字段，它的摘要仍包含正文。
				turnExec(t, s, "UPDATE session_turns SET report_hash_version=NULL,report_hash=substring(report_hash FROM 1 FOR 32) WHERE session_id=$1 AND turn_index=2", sid)
				call("POST", retry, batch, 200)
				clientTurn["expert_id"] = 123
				clientTurn["usage_covered_types"] = []string{"legacy"}
				clientTurn["resource_usage"] = "legacy"
				call("POST", retry, batch, 200)
				policy.level = "stats"
				call("PUT", base, meta, 200)
				// 旧请求只更新了标题；数据库仍保留上一个序号的标题来源。
				turnExec(t, s, "UPDATE sessions SET state_hash=substring(state_hash FROM 1 FOR 32),state_hash_version=NULL WHERE id=$1", sid)
				delete(meta, "title")
				call("PUT", base, meta, 200)
				meta["title"] = "修改后的标题"
				call("PUT", base, meta, 409)
				meta["state_seq"] = 3
				call("PUT", base, meta, 200)
				fresh := resource.Object{"turn_index": 3, "input_seq": 3, "started_at": at.Add(2 * time.Second), "ended_at": at.Add(3 * time.Second), "stop_reason": "complete", "resources_snapshot_id": snap, "title": "新标题", "title_source": "user", "input": resource.Object{"kind": "prompt", "text": "新正文", "text_truncated": true}}
				clientTurn["input"] = resource.Object{"kind": "prompt"}
				mixed := resource.Object{"facts_version": 1, "finished_turns": []resource.Object{clientTurn, fresh}}
				fresh["usage_covered_types"] = []string{"rule"}
				call("POST", retry, mixed, 400)
				delete(fresh, "usage_covered_types")
				result := call("POST", retry, mixed, 200)
				if result["duplicates"] != float64(1) || result["accepted"] != float64(1) {
					t.Fatal(result)
				}
				err = s.pool.QueryRow(t.Context(), `SELECT s.title='测试标题' AND s.title_source='prompt' AND t.input_text IS NULL AND NOT t.input_text_truncated AND t.title IS NULL AND t.title_source IS NULL AND t.report_hash_version=3
					FROM session_turns t JOIN sessions s ON s.id=t.session_id WHERE t.session_id=$1 AND t.turn_index=3`, sid).Scan(&valid)
				if err != nil || !valid {
					t.Fatal("混合批次写入了新正文或改写了历史标题", err)
				}
				policy.level = "full"
				call("PUT", base, meta, 200)
				clientTurn["input"] = resource.Object{"kind": "prompt", "text": "测试正文"}
				call("POST", post+"3", mixed, 200)
				clientTurn["input"] = resource.Object{"kind": "prompt", "text": "篡改历史正文"}
				call("POST", post+"3", mixed, 409)
			} else {
				policy.level = "stats"
				call("POST", retry, batch, 200)
				if size == 10 {
					delete(meta, "title")
					call("PUT", base, meta, 200)
					meta["expert_id"] = "00000000-0000-8000-8000-000000000002"
					call("PUT", base, meta, 409)
					clientTurn["input"] = resource.Object{"kind": "prompt"}
					redacted := resource.Object{"facts_version": 1, "turns": []resource.Object{clientTurn}}
					call("POST", retry, redacted, 200)
					clientTurn["input_seq"] = 999
					call("POST", retry, redacted, 409)
					clientTurn["input_seq"] = size + 1
					err := s.pool.QueryRow(t.Context(), `SELECT s.title='测试标题' AND t.input_text='测试正文' AND octet_length(s.state_hash)=64 AND octet_length(t.report_hash)=64
						FROM sessions s JOIN session_turns t ON s.id=t.session_id WHERE s.id=$1 AND t.turn_index=$2`, sid, size+1).Scan(&valid)
					if err != nil || !valid {
						t.Fatal("降级重试不能覆盖完整内容和双摘要", err)
					}
				}
				clientTurn["expert_id"] = "monkeyai-design"
				call("POST", retry, batch, 409)
				policy.level = "full"
			}
			call("DELETE", base, nil, 204)
			call("POST", after, batch, 410)
			err = s.pool.QueryRow(t.Context(), "SELECT NOT EXISTS(SELECT FROM session_turns WHERE session_id=$1) AND NOT EXISTS(SELECT FROM session_turn_resource_usages WHERE session_id=$1) AND NOT EXISTS(SELECT FROM session_resource_snapshots WHERE session_id=$1)", sid).Scan(&valid)
			if err != nil || !valid {
				t.Fatalf("清除后还有明细：%v", err)
			}
		})
	}
}
