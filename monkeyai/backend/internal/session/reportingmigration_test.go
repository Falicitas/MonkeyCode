package session

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/reportcatalog"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func reportingMigration(t *testing.T, s *Service, dir string) {
	t.Helper()
	b, err := os.ReadFile("../../migrations/000075_session_reporting." + dir + ".sql")
	if err != nil {
		t.Fatal(err)
	}
	turnExec(t, s, string(b))
}

func TestReportingRollbackAfterObservation(t *testing.T) {
	s, _, _, _ := sessionDBFixture(t)
	turnCutover(t, s)
	turnExec(t, s, "SELECT session_finish_turn_observation()")

	// 第一次回退要移除观察期内新增的列，之后的升级和回退都应跳过旧表。
	for _, dir := range []string{"down", "down", "up", "up", "down", "down"} {
		reportingMigration(t, s, dir)
		var columns int
		err := s.pool.QueryRow(t.Context(), `SELECT count(*) FROM pg_attribute
			WHERE attrelid IN ('session_turns_legacy'::regclass, 'session_turns_original'::regclass)
			AND NOT attisdropped AND attname IN ('expert_id','report_hash_version','snapshot_covered_types','usage_covered_types')`).Scan(&columns)
		if err != nil || columns != 0 {
			t.Fatalf("%s 后旧表和视图的上报字段数为 %d：%v", dir, columns, err)
		}
	}
}

func TestReportingUpgradeAcrossPartitionPhases(t *testing.T) {
	for _, phase := range []string{"backfill", "partitioned", "observation_done"} {
		t.Run(phase, func(t *testing.T) {
			s, _, user, _ := sessionDBFixture(t)
			reportingMigration(t, s, "down")
			oldTime := time.Now().UTC()
			id := turnSeedSession(t, s, user, oldTime)
			turnSeed(t, s, id, 1, oldTime)
			if phase != "backfill" {
				turnCutover(t, s)
			}
			if phase == "observation_done" {
				turnExec(t, s, "SELECT session_finish_turn_observation()")
			}
			reportingMigration(t, s, "up")
			var preserved bool
			err := s.pool.QueryRow(t.Context(), `SELECT input_text='monthly text' AND
				to_regclass('session_turn_content') IS NULL AND NOT EXISTS (
					SELECT FROM pg_attribute WHERE attrelid='sessions'::regclass AND attname='machine_id' AND NOT attisdropped
				) FROM session_turns WHERE session_id=$1 AND turn_index=1`, id).Scan(&preserved)
			if err != nil || !preserved {
				t.Fatalf("升级应保留原始轮次且不新增重复存储：%v", err)
			}
			turnSeed(t, s, id, 2, oldTime.Add(time.Second))
			turnExec(t, s, "UPDATE session_turns SET expert_id='00000000-0000-8000-8000-000000000001',snapshot_covered_types=ARRAY['skill'] WHERE session_id=$1 AND turn_index=2", id)
			const usage = "INSERT INTO session_turn_resource_usages(session_id,turn_index,resource_type,use_count,failed_count) VALUES($1,2,'skill',1,1)"
			turnExec(t, s, usage, id)
			reportingMigration(t, s, "up")
			err = s.pool.QueryRow(t.Context(), `SELECT t.expert_id='00000000-0000-8000-8000-000000000001'
				AND t.snapshot_covered_types=ARRAY['skill'] AND u.use_count=1 AND u.failed_count=1
				FROM session_turns t JOIN session_turn_resource_usages u USING(session_id,turn_index)
				WHERE t.session_id=$1 AND t.turn_index=2`, id).Scan(&preserved)
			if err != nil || !preserved {
				t.Fatalf("重复升级未保留轮次和用量：%v", err)
			}
			if _, err := s.pool.Exec(t.Context(), usage, id); err == nil {
				t.Fatal("无键失败分组重复")
			}
			if phase == "backfill" {
				turnCutover(t, s)
			}
			var n int
			err = s.pool.QueryRow(t.Context(), `SELECT count(*) FROM pg_constraint
				WHERE conrelid='session_turns'::regclass AND NOT convalidated
				AND conname IN ('reporting_snapshot_types','reporting_usage_types')
				AND to_regclass('session_turns_expert_window') IS NULL
				AND to_regclass('session_turns_expert_coverage') IS NULL
				AND to_regclass('sessions_reporting_cohort') IS NULL`).Scan(&n)
			if err != nil || n != 2 {
				t.Fatalf("存量库应延迟索引构建和历史校验：%d %v", n, err)
			}
			if _, err = s.pool.Exec(t.Context(), "UPDATE session_turns SET usage_covered_types=ARRAY['expert'] WHERE session_id=$1", id); err == nil || !strings.Contains(err.Error(), "reporting_usage_types") {
				t.Fatalf("延迟校验期间仍应拒绝新写入的无效覆盖类型：%v", err)
			}
			turnInvariant(t, s, phase != "observation_done")
			turnExec(t, s, "DELETE FROM session_turns WHERE session_id=$1 AND turn_index=2", id)
			if phase == "observation_done" {
				turnExec(t, s, "DELETE FROM session_turns WHERE session_id=$1", id)
				tx, err := s.pool.Begin(t.Context())
				if err != nil {
					t.Fatal(err)
				}
				defer rollback(t.Context(), tx)
				if err := purgeLegacy(t.Context(), tx, []string{id}); err != nil {
					t.Fatal(err)
				}
				if err := tx.Commit(t.Context()); err != nil {
					t.Fatal(err)
				}
				if err := s.pool.QueryRow(t.Context(), "SELECT count(*) FROM session_turns_legacy WHERE session_id=$1", id).Scan(&n); err != nil || n != 0 {
					t.Fatal("旧镜像残留", n, err)
				}
			}
			if err := s.pool.QueryRow(t.Context(), "SELECT count(*) FROM session_turn_resource_usages").Scan(&n); err != nil || n != 0 {
				t.Fatalf("清除后残留 %d: %v", n, err)
			}
		})
	}
}

func TestReportingRollbackPreservesLegacyState(t *testing.T) {
	s, _, user, _ := sessionDBFixture(t)
	reportingMigration(t, s, "down")
	id := turnSeedSession(t, s, user, time.Now().UTC())
	turnExec(t, s, "UPDATE sessions SET state_hash=decode(repeat('ab',32),'hex') WHERE id=$1", id)
	reportingMigration(t, s, "up")
	reportingMigration(t, s, "down")
	var preserved bool
	err := s.pool.QueryRow(t.Context(), `SELECT state_hash=decode(repeat('ab',32),'hex') AND NOT EXISTS (
		SELECT FROM pg_attribute WHERE attrelid='sessions'::regclass AND attname='state_hash_version' AND NOT attisdropped
	) FROM sessions WHERE id=$1`, id).Scan(&preserved)
	if err != nil || !preserved {
		t.Fatal("只有历史状态时应允许回退并保留原摘要", err)
	}
}

func TestReportingRollbackProtectsStateOnly(t *testing.T) {
	down, err := os.ReadFile("../../migrations/000075_session_reporting.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, level := range []string{"stats", "full"} {
		t.Run(level, func(t *testing.T) {
			s, auth, _, token := sessionDBFixture(t)
			s.WithReportingSettings(&indexSettings{enabled: true, level: level})
			router := chi.NewRouter()
			router.Use(auth.RequireAgent)
			s.RegisterAgent(router)
			id, machine := resource.ID(), resource.ID()
			body, err := json.Marshal(resource.Object{
				"state_seq": 1, "session_type": "conversation", "started_at": time.Now().UTC(), "title": "测试标题",
				"client": resource.Object{"type": "desktop", "machine_id": machine, "version": "1"},
			})
			if err != nil {
				t.Fatal(err)
			}
			req := httptest.NewRequest("PUT", "/sessions/"+id, bytes.NewReader(body))
			req.Header.Set("Authorization", "Bearer "+token)
			req.Header.Set("X-MAI-Machine-ID", machine)
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
			if w.Code != 200 {
				t.Fatal(w.Code, w.Body.String())
			}
			reportingMigration(t, s, "up")
			if _, err := s.pool.Exec(t.Context(), string(down)); err == nil || !strings.Contains(err.Error(), "sessions 已有新版") {
				t.Fatalf("只有新版会话状态、没有轮次时也必须阻止回退：%v", err)
			}
		})
	}
}

func TestReportingRollbackProtectsData(t *testing.T) {
	s, _, user, _ := sessionDBFixture(t)
	var ready bool
	if err := s.pool.QueryRow(t.Context(), `SELECT count(*)=3 AND bool_and(indisvalid) FROM pg_index
		WHERE indexrelid IN ('session_turns_expert_window'::regclass, 'session_turns_expert_coverage'::regclass, 'sessions_reporting_cohort'::regclass)`).Scan(&ready); err != nil || !ready {
		t.Fatal("空库应直接建好索引", err)
	}
	at := time.Now().UTC()
	id := turnSeedSession(t, s, user, at)
	turnSeed(t, s, id, 1, at)
	turnExec(t, s, "UPDATE session_turns SET report_hash_version=2 WHERE session_id=$1", id)
	down, err := os.ReadFile("../../migrations/000075_session_reporting.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := s.pool.Exec(t.Context(), string(down)); err == nil || !strings.Contains(err.Error(), "已有新版") {
			t.Fatalf("有上报数据时应拒绝回退：%v", err)
		}
	}
	var preserved bool
	err = s.pool.QueryRow(t.Context(), `SELECT report_hash_version=2 AND to_regclass('session_turns_expert_window') IS NOT NULL
		FROM session_turns WHERE session_id=$1 AND turn_index=1`, id).Scan(&preserved)
	if err != nil || !preserved {
		t.Fatalf("回退失败后应保留上报数据和索引：%v", err)
	}
}

func TestReportingAmbiguousSkill(t *testing.T) {
	s, _, user, _ := sessionDBFixture(t)
	ctx := t.Context()
	expert := resource.ID()
	turnExec(t, s, "INSERT INTO experts(id,owner_user_id,created_by_user_id,name,description,prompt) VALUES($1,$2,$2,'测试专家','','测试')", expert, user)
	// 专家下有多个同名技能时，名称不能确定归属，但内置别名与显式 ID 仍可解析。
	turnExec(t, s, `WITH copies AS (
        INSERT INTO skills(ownership_type,owner_user_id,name,description,package_file_name,package_s3_key,package_size_bytes,package_sha256)
        VALUES ('system',$1,'craft-color','','','',0,repeat('a',64)), ('user',$1,'craft-color','','','',0,repeat('a',64))
        RETURNING id
    ) INSERT INTO expert_skills(expert_id,skill_id) SELECT $2,id FROM copies`, user, expert)
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer rollback(ctx, tx)
	const skill = "00000000-0000-8000-8001-000000000001"
	ambiguous := reportcatalog.Resource{Kind: "skill", Key: "skill:expert:" + expert + ":craft-color", Digest: strings.Repeat("a", 64)}
	builtin := reportcatalog.Resource{Kind: "skill", Key: "skill:expert:monkeyai-design:craft-color"}
	direct := reportcatalog.Resource{Kind: "skill", Key: skill}
	wrongKind := reportcatalog.Resource{Kind: "expert", Key: skill}
	ids, err := reportcatalog.Resolve(ctx, tx, []reportcatalog.Resource{ambiguous, builtin, direct, direct, wrongKind})
	if err != nil || ids[ambiguous] != "" || ids[builtin] != skill || ids[direct] != skill || ids[wrongKind] != "" {
		t.Fatal(ids, err)
	}
}
