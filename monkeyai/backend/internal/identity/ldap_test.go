package identity

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/directory"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/member"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

type directoryTestWriter struct{ testUserWriter }

func (w directoryTestWriter) CreateDirectoryUser(ctx context.Context, tx pgx.Tx, name, email string) (member.User, error) {
	return readTestUser(tx.QueryRow(ctx, "INSERT INTO users(name,email,role) VALUES($1,$2,'user') RETURNING "+testUserColumns, name, email))
}
func TestDirectoryFirstLogin(t *testing.T) {
	db := emailDatabase(t)
	s := newTestService(db, authenticationStub{json.RawMessage("{}")}, "").WithDirectory(t.TempDir())
	s.writer = directoryTestWriter{testUserWriter{pool: db}}
	ctx := t.Context()
	if _, e := db.Exec(ctx, `UPDATE ldap_connections SET enabled=true,config='{"auto_register":true}'`); e != nil {
		t.Fatal(e)
	}
	v, e := loadDirectory(ctx, db, "")
	if e != nil {
		t.Fatal(e)
	}
	p := directory.Entry{Subject: "subject-one", Name: "员工", Email: "alice@example.test"}
	var wg sync.WaitGroup
	ids := make(chan string, 4)
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			u, e := s.directoryMember(ctx, v, p, false)
			if e != nil {
				t.Error(e)
				return
			}
			ids <- u.ID
		}()
	}
	wg.Wait()
	close(ids)
	id := ""
	for v := range ids {
		if id != "" && id != v {
			t.Fatal("并发建了重复成员")
		}
		id = v
	}
	p.Subject = "reallocated"
	p.Email = "ALICE@example.test"
	if _, e = s.directoryMember(ctx, v, p, false); !errors.Is(e, directory.ErrDenied) {
		t.Fatal("同邮箱被认领", e)
	}
	if _, e = db.Exec(ctx, "UPDATE users SET password_hash='not-a-password' WHERE id=$1", id); e == nil {
		t.Fatal("目录成员获得本地密码")
	}
	if e = s.createBrowserSession(ctx, id, "opaque", "email_code", time.Now().Add(time.Hour)); e == nil {
		t.Fatal("邮箱验证码会话绕行")
	}
	p.Subject = "subject-one"
	if _, e = s.directoryMember(ctx, v, p, true); !errors.Is(e, directory.ErrDenied) {
		t.Fatal("获得管理权限")
	}
	p.Email = "renamed@example.test"
	u, e := s.directoryMember(ctx, v, p, false)
	if e != nil || u.ID != id {
		t.Fatal("改名后未保持身份", e)
	}
}
func TestDirectoryAutoBind(t *testing.T) {
	db := emailDatabase(t)
	ctx := t.Context()
	s := newTestService(db, authenticationStub{json.RawMessage("{}")}, "")
	var id string
	if err := db.QueryRow(ctx, "INSERT INTO users(name,email,password_hash) VALUES('原成员','Alice@example.test','old') RETURNING id").Scan(&id); err != nil {
		t.Fatal(err)
	}
	if err := s.createBrowserSession(ctx, id, "old-session", "password", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	set := func(query string) {
		t.Helper()
		if _, err := db.Exec(ctx, query); err != nil {
			t.Fatal(err)
		}
	}
	set("INSERT INTO users(name,email,role,password_hash) VALUES('应急管理员','recovery@example.test','admin','local')")
	set("UPDATE ldap_connections SET enabled=true")
	entry := directory.Entry{Subject: "stable-id", Email: "alice@example.test", UniqueEmail: true}
	login := func(p directory.Entry, admin bool) (User, error) {
		t.Helper()
		v, err := loadDirectory(ctx, db, "")
		if err != nil {
			t.Fatal(err)
		}
		return s.directoryMember(ctx, v, p, admin)
	}
	deny := func(p directory.Entry, admin bool) {
		t.Helper()
		if _, err := login(p, admin); !errors.Is(err, directory.ErrDenied) {
			t.Fatalf("应拒绝绑定，得到 %v", err)
		}
	}
	deny(entry, false)
	set(`UPDATE ldap_connections SET config='{"auto_bind_by_email":true}'`)
	deny(entry, true)
	unknown := entry
	unknown.Email = "new@example.test"
	deny(unknown, false)
	ambiguous := entry
	ambiguous.UniqueEmail = false
	deny(ambiguous, false)
	set("UPDATE users SET role='admin' WHERE name='原成员'")
	deny(entry, false)
	set("UPDATE users SET role='user',status='disabled' WHERE name='原成员'")
	deny(entry, false)
	set("UPDATE users SET status='active' WHERE name='原成员'")
	set("INSERT INTO user_identities(user_id,provider,issuer,provider_subject) SELECT id,'oidc','previous','subject' FROM users WHERE name='原成员'")
	deny(entry, false)
	set("UPDATE user_identities SET deleted_at=now() WHERE issuer='previous'")
	results := make(chan error, 2)
	v, err := loadDirectory(ctx, db, "")
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		go func() {
			u, e := s.directoryMember(ctx, v, entry, false)
			if e == nil && u.ID != id {
				e = errors.New("未复用原成员")
			}
			results <- e
		}()
	}
	for range 2 {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
	var converted bool
	err = db.QueryRow(ctx, `SELECT password_hash IS NULL AND name='原成员' AND (SELECT count(*)=1 FROM audits WHERE action='bind_ldap' AND target_id=users.id) AND NOT EXISTS(SELECT FROM browser_sessions WHERE user_id=users.id AND revoked_at IS NULL) FROM users WHERE id=$1`, id).Scan(&converted)
	if err != nil || !converted {
		t.Fatal("未保留成员、撤销旧凭据或记录唯一审计", err)
	}
	reassigned := entry
	reassigned.Subject = "new-owner"
	deny(reassigned, false)
	entry.Email = "renamed@example.test"
	entry.UniqueEmail = false
	if u, err := login(entry, false); err != nil || u.ID != id {
		t.Fatal("后续登录未按稳定 ID 匹配", err)
	}
}

func TestDeleteDirectory(t *testing.T) {
	db := emailDatabase(t)
	ctx := t.Context()
	service := newTestService(db, authenticationStub{json.RawMessage("{}")}, "").WithDirectory(t.TempDir())
	service.writer = directoryTestWriter{testUserWriter{pool: db}}
	admin, err := service.insertUser(ctx, "管理员", "admin@example.test", "admin", "local")
	if err != nil {
		t.Fatal(err)
	}
	router := chi.NewRouter()
	service.RegisterAdmin(router)
	remove := func(actor User, revision int64, want int) {
		t.Helper()
		body, _ := json.Marshal(directoryInput{Revision: revision})
		request := httptest.NewRequest("POST", "/ldap/delete", strings.NewReader(string(body)))
		response := httptest.NewRecorder()
		router.ServeHTTP(response, request.WithContext(context.WithValue(ctx, userContextKey{}, actor)))
		if response.Code != want {
			t.Fatalf("删除目录返回 %d，预期 %d：%s", response.Code, want, response.Body.String())
		}
	}
	if _, err = db.Exec(ctx, `UPDATE ldap_connections SET enabled=true, revision=1, config='{"url":"ldaps://example.test","auto_register":true}', secret='fixture'`); err != nil {
		t.Fatal(err)
	}
	before, err := loadDirectory(ctx, db, "")
	if err != nil {
		t.Fatal(err)
	}
	entry := directory.Entry{Subject: "member", Name: "成员", Email: "member@example.test"}
	user, err := service.directoryMember(ctx, before, entry, false)
	if err != nil {
		t.Fatal(err)
	}
	if err = service.createBrowserSession(ctx, user.ID, "session", "ldap", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	remove(user, before.Revision, 403)
	remove(admin, before.Revision-1, 409)
	remove(admin, before.Revision, 200)
	after, err := loadDirectory(ctx, db, "")
	if err != nil {
		t.Fatal(err)
	}
	if after.Enabled || after.ID == before.ID || after.Revision <= before.Revision || after.Config != (directory.Config{}) || after.secret != nil {
		t.Fatal("目录未清空或仍在沿用旧身份")
	}
	var revoked bool
	err = db.QueryRow(ctx, `SELECT ldap_managed($1)
		AND NOT EXISTS (SELECT FROM browser_sessions WHERE user_id=$1 AND revoked_at IS NULL)
		AND EXISTS (SELECT FROM audits WHERE action='delete_ldap' AND target_id=$2)`, user.ID, before.ID).Scan(&revoked)
	if err != nil || !revoked {
		t.Fatal("删除后应保留成员的目录限制、撤销会话并记录审计", err)
	}
	if _, err = db.Exec(ctx, `UPDATE ldap_connections SET config='{"url":"ldaps://other.test"}', revision=revision+1`); err != nil {
		t.Fatal(err)
	}
	remove(admin, before.Revision, 409)
	remove(admin, after.Revision+1, 200)
}

func TestDirectoryLive(t *testing.T) {
	url := os.Getenv("MONKEYAI_TEST_LDAP_URL")
	if url == "" {
		t.Skip("设置 MONKEYAI_TEST_LDAP_URL 和测试目录凭据运行")
	}
	ca, e := os.ReadFile(os.Getenv("MONKEYAI_TEST_LDAP_CA"))
	if e != nil {
		t.Fatal(e)
	}
	db := emailDatabase(t)
	ctx := t.Context()
	s := newTestService(db, authenticationStub{json.RawMessage("{}")}, "").WithDirectory(t.TempDir())
	s.writer = directoryTestWriter{testUserWriter{pool: db}}
	h, e := hashPassword("fixture-local-password")
	if e != nil {
		t.Fatal(e)
	}
	admin, e := s.insertUser(ctx, "应急", "admin@example.test", "admin", h)
	if e != nil {
		t.Fatal(e)
	}
	user, e := s.insertUser(ctx, "原成员", "Alice@example.test", "user", h)
	if e != nil {
		t.Fatal(e)
	}
	conf := directory.Config{URL: url, Base: "dc=example,dc=test", BindDN: "cn=manager,dc=example,dc=test", CA: string(ca), Login: "uid", ID: "entryUUID", Name: "cn", Email: "mail", Filter: "(objectClass=inetOrgPerson)", Auto: true}
	in := directoryInput{Config: conf, Sample: "alice", Password: os.Getenv("MONKEYAI_TEST_LDAP_BIND_PASSWORD")}
	call := func(path string, body any, want int) []byte {
		t.Helper()
		data, _ := json.Marshal(body)
		req := httptest.NewRequest("POST", "/ldap/"+path, strings.NewReader(string(data)))
		req = req.WithContext(context.WithValue(req.Context(), userContextKey{}, admin))
		w := httptest.NewRecorder()
		if path == "bind" || path == "lookup" {
			s.ldapBind(w, req)
		} else {
			s.ldapAdmin(w, req)
		}
		if w.Code != want {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body.String())
		}
		return w.Body.Bytes()
	}
	call("test", in, 200)
	v, _ := loadDirectory(ctx, db, "")
	if v.Enabled || v.Revision != 0 {
		t.Fatal("试连修改了配置")
	}
	call("save", in, 200)
	v, e = loadDirectory(ctx, db, "")
	if e != nil || !v.Enabled {
		t.Fatal(e)
	}
	password := os.Getenv("MONKEYAI_TEST_LDAP_USER_PASSWORD")
	login := map[string]string{"username": "alice", "password": password}
	authCall(t, s, "/ldap/login", login, 401)
	var preview struct {
		Entry    directory.Entry
		MemberID string `json:"member_id"`
	}
	b := map[string]any{"revision": v.Revision, "login": "alice", "email": user.Email}
	if e = json.Unmarshal(call("lookup", b, 200), &preview); e != nil {
		t.Fatal(e)
	}
	b["subject"] = preview.Entry.Subject
	b["memberID"] = admin.ID
	call("bind", b, 409)
	b["memberID"] = preview.MemberID
	call("bind", b, 200)
	authCall(t, s, "/login", map[string]string{"email": user.Email, "password": "fixture-local-password"}, 401)
	authCall(t, s, "/admin/ldap/login", login, 401)
	w := authCall(t, s, "/ldap/login", login, 200)
	cookie := w.Result().Cookies()[0]
	who, _, e := s.userByBrowserToken(ctx, tokenHash(cookie.Value))
	if e != nil || who.ID != user.ID {
		t.Fatal("登录未关联原成员", e)
	}
	if _, e = db.Exec(ctx, "UPDATE user_identities SET directory_valid_until=now()-interval '1 second' WHERE provider='ldap'"); e != nil {
		t.Fatal(e)
	}
	if e = s.directoryAccess(ctx, user.ID, "ldap"); e != nil {
		t.Fatal("按稳定 ID 复查失败", e)
	}
	token := grantToken(t, s, user.ID, "session:read")
	tokenPrincipal(t, s, token.AccessToken, 204)
	// 模拟目录成员移出准入组，并令资格缓存到期；不改共享测试目录的数据。
	if _, e = db.Exec(ctx, `UPDATE ldap_connections SET config=jsonb_set(config,'{filter}',to_jsonb('(uid=not-admitted)'::text))`); e != nil {
		t.Fatal(e)
	}
	if _, e = db.Exec(ctx, "UPDATE user_identities SET directory_valid_until=now()-interval '1 second' WHERE user_id=$1", user.ID); e != nil {
		t.Fatal(e)
	}
	if _, e = s.Refresh(ctx, "monkeyai-desktop", token.RefreshToken); e == nil {
		t.Fatal("资格失效后仍能刷新令牌")
	}
	tokenPrincipal(t, s, token.AccessToken, 401)
	if _, _, e = s.userByBrowserToken(ctx, tokenHash(cookie.Value)); e == nil {
		t.Fatal("移出准入后浏览器仍可访问")
	}
	if _, e = db.Exec(ctx, "UPDATE ldap_connections SET config=$1", conf); e != nil {
		t.Fatal(e)
	}
	cookie = authCall(t, s, "/ldap/login", login, 200).Result().Cookies()[0]
	token = grantToken(t, s, user.ID, "session:read")
	call("disable", map[string]any{"revision": v.Revision}, 200)
	if _, e = s.Refresh(ctx, "monkeyai-desktop", token.RefreshToken); e == nil {
		t.Fatal("停用后仍能刷新令牌")
	}
	if _, _, e = s.userByBrowserToken(ctx, tokenHash(cookie.Value)); e == nil {
		t.Fatal("停用后旧会话仍有效")
	}
	authCall(t, s, "/ldap/login", login, 403)
	authCall(t, s, "/admin/login", map[string]string{"email": admin.Email, "password": "fixture-local-password"}, 200)
}
