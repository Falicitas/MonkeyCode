package session

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func TestReusedSnapshotCatalog(t *testing.T) {
	s, _, user, _ := sessionDBFixture(t)
	ctx := t.Context()
	at := time.Now().UTC()
	sid := turnSeedSession(t, s, user, at)
	other := turnSeedSession(t, s, user, at)
	rule, original := resource.ID(), resource.ID()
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
		want := rule
		if i > 1 {
			var previous *string
			if i == 3 {
				previous = &original
				want = original
			}
			if _, err = tx.Exec(ctx, "UPDATE session_resource_snapshot_items SET catalog_resource_id=$1 WHERE session_id=$2", previous, sid); err != nil {
				t.Fatal(err)
			}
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
		err = tx.QueryRow(ctx, `SELECT count(*) FILTER(WHERE session_id=$1 AND catalog_resource_id=$2)=1
			AND count(*) FILTER(WHERE session_id=$3 AND catalog_resource_id IS NULL)=1 FROM session_resource_snapshot_items WHERE snapshot_id=$4`, sid, want, other, key).Scan(&ok)
		if err != nil || !ok {
			t.Fatalf("第 %d 轮未按当前会话补齐空归属或覆盖了旧归属：%v", i, err)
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
	err = tx.QueryRow(ctx, `SELECT count(*)=8 AND bool_and(use_count=1 AND failed_count=(turn_index=2)::int AND
		CASE WHEN turn_index=4 OR turn_index>=6 THEN resource_id IS NULL AND reported_key IS NOT DISTINCT FROM $4::text
		ELSE resource_id IS NOT DISTINCT FROM CASE WHEN turn_index=3 THEN $3::uuid ELSE $2::uuid END END)
		FROM session_turn_resource_usages WHERE session_id=$1 AND resource_type='skill'`, sid, first, second, key).Scan(&valid)
	if err != nil || !valid {
		t.Fatal("改绑后补传技能事件归属或失败次数错误", err)
	}
	err = tx.QueryRow(ctx, `SELECT count(*)=3 AND count(catalog_resource_id)=0 FROM session_resource_snapshot_items
		WHERE session_id=$1 AND snapshot_id IN ($2,$3,$4)`, sid, late.input.SnapshotID, wrongVersion.input.SnapshotID, noDigest.input.SnapshotID).Scan(&valid)
	if err != nil || !valid {
		t.Fatal("无法证明归属的首次快照不应绑定到当前技能", err)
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
		err := s.pool.QueryRow(ctx, `SELECT t.expert_id='00000000-0000-8000-8000-000000000001'
			AND u.resource_id='00000000-0000-8000-8001-000000000001' AND u.reported_key IS NULL
			AND i.catalog_resource_id=u.resource_id AND i.resource_id=$2
			AND NOT EXISTS (SELECT FROM experts) AND NOT EXISTS (SELECT FROM skills) AND NOT EXISTS (SELECT FROM expert_skills)
			FROM session_turns t JOIN session_turn_resource_usages u USING(session_id,turn_index)
			JOIN session_resource_snapshot_items i ON i.session_id=t.session_id AND i.snapshot_id=t.resources_snapshot_id
			WHERE t.session_id=$1 AND u.resource_type='skill'`, sid, key).Scan(&mapped)
		if err != nil || !mapped {
			t.Fatalf("内置专家或技能未归属: %v", err)
		}
	}
	check()
	turnCutover(t, s)
	check()
}
