package enginehost

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type commandHandler struct {
	db    *pgxpool.Pool
	mu    sync.Mutex
	calls int
	host  string
}

func (h *commandHandler) ExchangeAt(ctx context.Context, id string, _ json.RawMessage, at time.Time) (any, error) {
	// 模拟环境业务事务对报告时间的原子推进。
	n, err := h.db.Exec(ctx, "UPDATE hosts SET environment_synced_at=$2 WHERE id=$1 AND (environment_synced_at IS NULL OR environment_synced_at<$2)", id, at)
	if err != nil {
		return nil, err
	}
	if n.RowsAffected() != 1 {
		return nil, errors.New("报告已过期或重复")
	}
	h.mu.Lock()
	h.calls++
	h.host = id
	h.mu.Unlock()
	return map[string]any{"protocol": 1, "targets": []any{}}, nil
}

func TestDeletionChecksPreserveExchange(t *testing.T) {
	id := resource.ID()
	raw := json.RawMessage(`{"protocol":1,"results":[],"cursor":"round-2","deletion_checks":["` + id + `"],"runtime":[{"number":9007199254740993}]}`)
	clean, ids, err := deletionChecks(raw)
	if err != nil || len(ids) != 1 || ids[0] != id || string(clean) != `{"cursor":"round-2","protocol":1,"results":[],"runtime":[{"number":9007199254740993}]}` {
		t.Fatal(string(clean), ids, err)
	}
	if _, _, err := deletionChecks(json.RawMessage(`{"deletion_checks":["../bad"]}`)); err == nil {
		t.Fatal("未拒绝异常 ID")
	}
	reply, err := withConfirmations(t.Context(), nil, "host", nil, map[string]any{"protocol": 1, "cursor": "next", "targets": []any{}, "runtime": []any{}, "acknowledged": []any{}})
	if err != nil || string(reply["confirmed_deletions"]) != "{}" || string(reply["cursor"]) != `"next"` || len(reply) != 6 {
		t.Fatal(reply, err)
	}
}

func TestConfirmedDeletions(t *testing.T) {
	db := testPool(t)
	ctx := t.Context()
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	host, other := resource.ID(), resource.ID()
	for _, id := range []string{host, other} {
		public := pub
		if id == other {
			public, _, err = ed25519.GenerateKey(rand.Reader)
			if err != nil {
				t.Fatal(err)
			}
		}
		if _, err := db.Exec(ctx, "INSERT INTO hosts(id,user_id,name,architecture,version,public_key,status) VALUES($1,$2,'test','amd64','v1',$3,'active')", id, testAdmin, []byte(public)); err != nil {
			t.Fatal(err)
		}
	}
	var ids []string
	for _, tc := range []struct {
		host, phase string
		observed    int
		confirmed   bool
	}{
		{host, "deleted", 5, true}, {host, "deleted", 4, false}, {host, "failed", 5, false}, {other, "deleted", 5, true}, {host, "deleted", 5, false},
	} {
		id := resource.ID()
		ids = append(ids, id)
		_, err := db.Exec(ctx, `INSERT INTO environments(id,user_id,host_id,instance_id,name,generation,desired,phase,observed_generation,deleted_at,spec,cpu_millis,memory_bytes)
		VALUES($1,$2,$3,$1,'test',5,'deleted',$4,$5,CASE WHEN $6 THEN now() END,'{}',1,1)`, id, testAdmin, tc.host, tc.phase, tc.observed, tc.confirmed)
		if err != nil {
			t.Fatal(err)
		}
	}
	s := NewService(db).WithInstallation("https://console.example", "", "v1").WithCommands(&commandHandler{db: db})
	router := chi.NewRouter()
	s.Register(router)
	if router.Match(chi.NewRouteContext(), "POST", "/api/host/v1/deletions") {
		t.Fatal("仍注册了旧核验接口")
	}
	for i, request := range []any{
		map[string]any{"protocol": 1, "results": []map[string]string{{"environment_id": ids[0], "phase": "deleted"}}},
		map[string]any{"protocol": 1, "results": []any{}, "deletion_checks": ids},
		map[string]any{"protocol": 1, "results": []any{}, "deletion_checks": ids},
	} {
		if i == 2 {
			// 在临时测试 schema 中让补充查询失败，已成功的普通交换仍要返回。
			if _, err := db.Exec(ctx, "ALTER TABLE environments RENAME COLUMN deleted_at TO unavailable_deleted_at"); err != nil {
				t.Fatal(err)
			}
		}
		payload, err := json.Marshal(request)
		if err != nil {
			t.Fatal(err)
		}
		at := time.Now().UTC().Add(time.Duration(i) * time.Millisecond)
		message := "monkeyai-engine/exchange/v2\n" + s.server + "\n" + host + "\n" + at.Format(time.RFC3339Nano) + "\n" + hash(payload)
		body := map[string]any{"host_id": host, "at": at, "payload": json.RawMessage(payload), "signature": ed25519.Sign(key, []byte(message))}
		w := call(router, "POST", "/api/host/v1/exchange", body)
		var out struct {
			Protocol  int               `json:"protocol"`
			Targets   []json.RawMessage `json:"targets"`
			Confirmed map[string]struct {
				Host        string    `json:"host_id"`
				Environment string    `json:"environment_id"`
				Instance    string    `json:"instance_id"`
				Generation  int64     `json:"generation"`
				At          time.Time `json:"confirmed_at"`
			} `json:"confirmed_deletions"`
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &out) != nil || out.Protocol != 1 || out.Targets == nil {
			t.Fatal(w.Code, w.Body.String())
		}
		if i == 2 {
			if out.Confirmed != nil {
				t.Fatal("查询失败不应返回已经核验的信号", w.Body.String())
			}
			continue
		}
		if proof := out.Confirmed[ids[0]]; len(out.Confirmed) != 1 || proof.Host != host || proof.Environment != ids[0] || proof.Instance != ids[0] || proof.Generation != 5 || proof.At.IsZero() {
			t.Fatal(proof)
		}
	}
}

func TestCommandSignatureBindsPurposePayloadAndRejectsOldReports(t *testing.T) {
	db := testPool(t)
	pub, key, _ := ed25519.GenerateKey(rand.Reader)
	id := resource.ID()
	if _, err := db.Exec(t.Context(), "INSERT INTO hosts(id,user_id,name,architecture,version,public_key,status) VALUES($1,$2,'test','amd64','v1',$3,'active')", id, testAdmin, []byte(pub)); err != nil {
		t.Fatal(err)
	}
	handler := &commandHandler{db: db}
	s := NewService(db).WithInstallation("https://console.example", "", "v1").WithCommands(handler)
	router := chi.NewRouter()
	s.Register(router)
	at := time.Now().UTC()
	payload := json.RawMessage(`{"protocol":1,"cursor":"","results":[]}`)
	signature := func(purpose string, raw json.RawMessage, stamp time.Time) []byte {
		return ed25519.Sign(key, []byte("monkeyai-engine/"+purpose+"/v2\n"+s.server+"\n"+id+"\n"+stamp.UTC().Format(time.RFC3339Nano)+"\n"+hash(raw)))
	}
	body := map[string]any{"host_id": id, "at": at, "payload": payload, "signature": signature("heartbeat", payload, at)}
	if w := call(router, "POST", "/api/host/v1/exchange", body); w.Code != 401 {
		t.Fatal("允许跨用途签名", w.Code)
	}
	body["signature"] = signature("exchange", json.RawMessage(`{}`), at)
	if w := call(router, "POST", "/api/host/v1/exchange", body); w.Code != 401 {
		t.Fatal("接受篡改内容", w.Code)
	}
	body["signature"] = signature("exchange", payload, at)
	if w := call(router, "POST", "/api/host/v1/exchange", body); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := call(router, "POST", "/api/host/v1/exchange", body); w.Code != 409 {
		t.Fatal("重复报告被执行", w.Code)
	}
	for _, stamp := range []time.Time{at.Add(-2 * time.Minute), at.Add(time.Minute)} {
		body["at"] = stamp
		body["signature"] = signature("exchange", payload, stamp)
		if w := call(router, "POST", "/api/host/v1/exchange", body); w.Code != 400 {
			t.Fatal("过期或未来报告被接受", w.Code)
		}
	}
	if handler.calls != 1 || handler.host != id {
		t.Fatal("报告重复执行或宿主身份错误")
	}
}
