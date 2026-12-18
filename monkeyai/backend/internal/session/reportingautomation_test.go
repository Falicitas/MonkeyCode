package session

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func TestReusedSnapshotUnchanged(t *testing.T) {
	s, _, user, _ := sessionDBFixture(t)
	ctx := t.Context()
	at := time.Now().UTC()
	sid := turnSeedSession(t, s, user, at)
	other := turnSeedSession(t, s, user, at)
	rule := resource.ID()
	turnExec(t, s, "INSERT INTO rules(id,name,content,ownership_type,owner_user_id) VALUES($1,'可用规则','内容','user',$2)", rule, user)
	items, err := json.Marshal([]normalizedSnapshotItem{{ID: rule, Kind: "rule", Enabled: true, Available: true}})
	if err != nil {
		t.Fatal(err)
	}
	key := fmt.Sprintf("sha256:%x", sha256.Sum256(items))
	snapshot, err := prepareSnapshot(snapshotInput{SnapshotID: key, Items: []snapshotItem{{ID: rule, Kind: "rule", Enabled: boolPtr(true), Available: boolPtr(true)}}})
	if err != nil {
		t.Fatal(err)
	}
	for _, session := range []string{sid, other} {
		turnExec(t, s, "INSERT INTO session_resource_snapshots(session_id,snapshot_id,items) VALUES($1,$2,$3)", session, key, items)
		turnExec(t, s, "INSERT INTO session_resource_snapshot_items(session_id,snapshot_id,resource_id,kind,enabled,available) VALUES($1,$2,$3,'rule',true,true)", session, key, rule)
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer rollback(ctx, tx)
	for i := int32(1); i <= 3; i++ {
		var snapshots []preparedSnapshot
		if i > 1 {
			snapshots = []preparedSnapshot{snapshot}
		}
		turn, err := prepareTurn(turnInput{
			TurnIndex: i, InputSeq: int64(i), StartedAt: &timeValue{Time: at}, EndedAt: &timeValue{Time: at.Add(time.Second)},
			StopReason: "complete", ResourcesID: key, Input: &inputInfo{Kind: "prompt"},
			CoveredTypes: []string{"rule"}, UsageCoverage: []string{"rule"},
		}, new(int32(2)))
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err = s.applyBatch(ctx, tx, sid, sessionRow{OwnerUserID: user}, i-1, snapshots, []preparedTurn{turn}); err != nil {
			t.Fatal(err)
		}
		var ok bool
		err = tx.QueryRow(ctx, `SELECT count(*)=2 AND bool_and(resource_id=$1 AND enabled AND available AND xmin::text<>pg_current_xact_id()::text)
            FROM session_resource_snapshot_items WHERE snapshot_id=$2`, rule, key).Scan(&ok)
		if err != nil || !ok {
			t.Fatalf("第 %d 轮复用快照时改写了旧记录：%v", i, err)
		}
	}
}

func TestSkillUsageFollowsTurnSnapshot(t *testing.T) {
	s, _, user, _ := sessionDBFixture(t)
	ctx := t.Context()
	at := time.Now().UTC()
	sid := turnSeedSession(t, s, user, at)
	expert, first, second := resource.ID(), resource.ID(), resource.ID()
	turnExec(t, s, "INSERT INTO experts(id,ownership_type,owner_user_id,created_by_user_id,name,description,prompt) VALUES($1,'user',$2,$2,'专家','','测试')", expert, user)
	firstSHA, secondSHA := fmt.Sprintf("%x", sha256.Sum256([]byte("旧包"))), fmt.Sprintf("%x", sha256.Sum256([]byte("新包")))
	turnExec(t, s, `INSERT INTO skills(id,ownership_type,owner_user_id,name,description,package_file_name,package_s3_key,package_size_bytes,package_sha256,revision)
		VALUES ($1,'user',$3,'同名技能','','','',0,$4,1), ($2,'system',$3,'同名技能','','','',0,$5,2)`, first, second, user, firstSHA, secondSHA)
	turnExec(t, s, "INSERT INTO expert_skills(expert_id,skill_id) VALUES($1,$2)", expert, first)
	key := "skill:expert:" + expert + ":同名技能"
	snapshot := func(version, digest string) preparedSnapshot {
		t.Helper()
		items, err := json.Marshal([]normalizedSnapshotItem{{ID: key, Kind: "skill", Enabled: true, Available: true, Version: &version, Digest: &digest}})
		if err != nil {
			t.Fatal(err)
		}
		p, err := prepareSnapshot(snapshotInput{SnapshotID: fmt.Sprintf("sha256:%x", sha256.Sum256(items)), Items: []snapshotItem{{ID: key, Kind: "skill", Enabled: boolPtr(true), Available: boolPtr(true), Version: &version, Digest: &digest}}})
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	old, current := snapshot("1", firstSHA), snapshot("2", "sha256:"+secondSHA)
	turn := func(n int32, snapshotID string) preparedTurn {
		t.Helper()
		start := at.Add(time.Duration(n) * time.Second)
		p, err := prepareTurn(turnInput{TurnIndex: n, InputSeq: int64(n), StartedAt: &timeValue{Time: start}, EndedAt: &timeValue{Time: start.Add(time.Second)},
			StopReason: "complete", ResourcesID: snapshotID, Input: &inputInfo{Kind: "prompt"}, CoveredTypes: []string{"skill"},
			SkillEvents: []skillEventInput{{SkillID: &key, Trigger: "model", OK: n != 2}}}, new(int32(2)))
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer rollback(ctx, tx)
	apply := func(after int32, snapshots []preparedSnapshot, turns ...preparedTurn) {
		t.Helper()
		if _, _, err := s.applyBatch(ctx, tx, sid, sessionRow{OwnerUserID: user}, after, snapshots, turns); err != nil {
			t.Fatal(err)
		}
	}
	apply(0, []preparedSnapshot{old}, turn(1, old.input.SnapshotID))
	if _, err := tx.Exec(ctx, "UPDATE expert_skills SET skill_id=$2 WHERE expert_id=$1", expert, second); err != nil {
		t.Fatal(err)
	}
	// 同一批次包含改绑前后的快照，以及无法确认归属的事件。
	apply(1, []preparedSnapshot{current}, turn(2, old.input.SnapshotID), turn(3, current.input.SnapshotID), turn(4, "snapshot"))
	// 改绑后才首次到达的离线快照，不能与同批次的当前快照共用匹配结果。
	late, wrongVersion, noDigest := snapshot("2", firstSHA), snapshot("1", secondSHA), snapshot("2", "")
	apply(4, []preparedSnapshot{old, late, wrongVersion, noDigest, current}, turn(5, old.input.SnapshotID), turn(6, late.input.SnapshotID), turn(7, wrongVersion.input.SnapshotID), turn(8, noDigest.input.SnapshotID))
	var valid bool
	err = tx.QueryRow(ctx, `SELECT count(*)=8 AND bool_and(skill_id=$2 AND ok=(turn_index<>2))
		FROM session_skill_events WHERE session_id=$1`, sid, key).Scan(&valid)
	if err != nil || !valid {
		t.Fatal("改绑和补传不能改变原始技能键与成败记录", err)
	}
}

func TestBuiltinReportingWithoutCatalogWrites(t *testing.T) {
	s, _, user, _ := sessionDBFixture(t)
	ctx := t.Context()
	at := time.Now().UTC()
	sid := turnSeedSession(t, s, user, at)
	const key = "skill:expert:monkeyai-design:craft-color"
	items, err := json.Marshal([]normalizedSnapshotItem{{ID: key, Kind: "skill", Enabled: true, Available: true}})
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := prepareSnapshot(snapshotInput{SnapshotID: fmt.Sprintf("sha256:%x", sha256.Sum256(items)),
		Items: []snapshotItem{{ID: key, Kind: "skill", Enabled: boolPtr(true), Available: boolPtr(true)}}})
	if err != nil {
		t.Fatal(err)
	}
	version := int32(2)
	turn, err := prepareTurn(turnInput{
		TurnIndex: 1, InputSeq: 1, StartedAt: &timeValue{Time: at}, EndedAt: &timeValue{Time: at.Add(time.Second)},
		StopReason: "complete", ResourcesID: snapshot.input.SnapshotID, Input: &inputInfo{Kind: "prompt"},
		ExpertID:    json.RawMessage(`"monkeyai-design"`),
		SkillEvents: []skillEventInput{{SkillID: stringPtr(key), Trigger: "model", OK: true}},
	}, &version)
	if err != nil {
		t.Fatal(err)
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer rollback(ctx, tx)
	if _, _, err = s.applyBatch(ctx, tx, sid, sessionRow{OwnerUserID: user}, 0, []preparedSnapshot{snapshot}, []preparedTurn{turn}); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	check := func() {
		t.Helper()
		var mapped bool
		err := s.pool.QueryRow(ctx, `SELECT e.skill_id=$2 AND i.resource_id=e.skill_id AND e.ok
			AND NOT EXISTS (SELECT FROM experts) AND NOT EXISTS (SELECT FROM skills) AND NOT EXISTS (SELECT FROM expert_skills)
			FROM session_turns t JOIN session_skill_events e USING(session_id,turn_index)
			JOIN session_resource_snapshot_items i ON i.session_id=t.session_id AND i.snapshot_id=t.resources_snapshot_id
			WHERE t.session_id=$1 AND i.kind='skill'`, sid, key).Scan(&mapped)
		if err != nil || !mapped {
			t.Fatalf("内置技能未保留原始标识或意外写入目录: %v", err)
		}
	}
	check()
	turnCutover(t, s)
	check()
}
