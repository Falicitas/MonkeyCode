package clientdist

import (
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/clientdist/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestReleaseHistory(t *testing.T) {
	t.Setenv("MONKEYAI_CLIENT_DOWNLOAD_ROOT", "")
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行客户端包历史测试")
	}
	ctx := t.Context()
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	cfg.MaxConns = 1 // 临时表仅在本次连接中可见。
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`CREATE TEMP TABLE settings (key text PRIMARY KEY,value jsonb);
	CREATE TEMP TABLE client_releases (
		id uuid PRIMARY KEY,publisher text,release_id text,digest text,version text,root_url text NOT NULL,
		downloads jsonb NOT NULL,targets jsonb NOT NULL,actor uuid,created_at timestamptz DEFAULT now()
	);
	CREATE TEMP TABLE client_distribution (
		singleton boolean PRIMARY KEY, mode text, active uuid REFERENCES client_releases(id),
		previous uuid REFERENCES client_releases(id),revision bigint
	);`)
	q := sqlc.New(db)
	a, b, c, removed := resource.ID(), resource.ID(), resource.ID(), resource.ID()
	const local = "https://example.test/client-objects/"
	const oss = "https://cdn.example.test/client-objects/"
	for id, root := range map[string]string{a: local, b: oss, c: oss, removed: local} {
		if err := q.InsertRelease(ctx, sqlc.InsertReleaseParams{ID: id, Publisher: "test", ReleaseID: id, Digest: "original", Version: "1", RootUrl: root + id + "/", Downloads: []byte(`{}`), Targets: []byte(`[]`), ActorID: resource.ID()}); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO client_distribution VALUES (true,'online',$1,$2,1)`, removed, b)
	router := chi.NewRouter()
	service := New(db, nil, "https://example.test", "")
	service.RegisterAdmin(router)
	call := func(method, path, body string, want int) string {
		t.Helper()
		r := httptest.NewRequest(method, "/client-distribution"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	bKind := "unknown"
	check := func(mode, active, previous string, count int) {
		t.Helper()
		var state struct {
			Mode, Active, Previous string
			Releases               []struct {
				ID   string
				Kind string `json:"storage_kind"`
			}
		}
		raw := call("GET", "/", "", 200)
		if strings.Contains(raw, "root_url") || strings.Contains(raw, "access_key") {
			t.Fatal("版本列表不得返回内部存储配置")
		}
		if json.Unmarshal([]byte(raw), &state) != nil || state.Active != active || state.Previous != previous || state.Mode != mode || len(state.Releases) != count {
			t.Fatal(raw)
		}
		for _, r := range state.Releases {
			if r.ID == a && r.Kind != "instance" || r.ID == b && r.Kind != bKind {
				t.Fatal(raw)
			}
		}
	}
	check("online", removed, b, 4)
	call("POST", "/rollback", `{"revision":1,"target":"`+a+`"}`, 200)
	check("online", a, removed, 4)
	call("DELETE", "/releases/"+a+"?revision=2", "", 412)
	call("DELETE", "/releases/"+removed+"?revision=1", "", 412)
	call("DELETE", "/releases/"+removed+"?revision=2", "", 200)
	check("online", a, "", 3)
	call("DELETE", "/releases/"+removed+"?revision=3", "", 412)
	call("POST", "/rollback", `{"revision":3,"target":"`+removed+`"}`, 412)
	conflict, err := q.ReleaseConflict(ctx, sqlc.ReleaseConflictParams{Publisher: "test", ReleaseID: removed, Digest: "other"})
	if err != nil || !conflict {
		t.Fatal("撤下版本后发布标识仍须防止冲突", err)
	}
	call("PATCH", "/mode", `{"mode":"offline","revision":3,"target":"`+b+`"}`, 200)
	check("offline", b, a, 3)
	call("POST", "/rollback", `{"revision":4}`, 200)
	check("offline", a, b, 3)
	stage := func(target string, revision int64, want string) {
		t.Helper()
		state, err := service.state(ctx)
		if err != nil {
			t.Fatal(err)
		}
		kind := "oss"
		if target == a {
			kind = "instance"
		}
		active, err := q.PublishRelease(ctx, sqlc.PublishReleaseParams{Release: target, Revision: revision, SameStorage: state.activeKind == kind})
		if want == "" && errors.Is(err, pgx.ErrNoRows) {
			return
		}
		if err != nil || active != want {
			t.Fatalf("发布返回 active=%v，期望 %s：%v", active, want, err)
		}
	}
	const configure = `INSERT INTO settings VALUES ('object_storage','{"destination":{"kind":"oss","endpoint":"https://s3.example.test","bucket":"clients","access_key":"fixture","download_root":"https://cdn.example.test/client-objects/"}}')`
	exec(configure)
	bKind = "oss"
	stage(removed, 5, "")
	stage(c, 5, a)
	check("offline", a, b, 3)
	stage(c, 5, "")
	call("PATCH", "/mode", `{"revision":5,"mode":"offline","target":"`+c+`"}`, 412)
	call("PATCH", "/mode", `{"revision":6,"mode":"offline","target":"`+c+`"}`, 200)
	check("offline", c, a, 3)
	stage(b, 7, b)
	check("offline", b, c, 3)
	stage(a, 8, b)
	check("offline", b, c, 3)
	// 旧 OSS 包与实例下载路径相同，但域名不同；无法确认时两种发布都不能自动切换。
	exec("DELETE FROM settings WHERE key='object_storage'")
	bKind = "unknown"
	stage(a, 9, b)
	stage(c, 10, b)
	check("offline", b, c, 3)
	exec(configure)
	bKind = "oss"
	stage(a, 11, b)
	check("offline", b, c, 3)
	stage(c, 12, c)
	check("offline", c, b, 3)
}
