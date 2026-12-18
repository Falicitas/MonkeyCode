package app

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/config"
)

func TestDeleteEmailKeepsAdminLogin(t *testing.T) {
	pool := designAppDatabase(t)
	ctx := t.Context()
	storage := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) }))
	t.Cleanup(storage.Close)
	t.Setenv("MONKEYAI_S3_ENDPOINT", storage.URL)
	t.Setenv("MONKEYAI_S3_ACCESS_KEY", "test")
	t.Setenv("MONKEYAI_S3_SECRET_KEY", "test-only-secret")
	h, err := newMemberTestHandler(ctx, slog.New(slog.NewTextHandler(io.Discard, nil)), pool, config.Config{
		PublicURL: "http://localhost", RuntimeStateDir: t.TempDir(),
		InitialAdminName: "管理员", InitialAdminEmail: "admin@example.test", InitialAdminPassword: "test-password",
	})
	if err != nil {
		t.Fatal(err)
	}
	login := httptest.NewRecorder()
	h.ServeHTTP(login, httptest.NewRequest("POST", "/api/auth/v1/admin/login", strings.NewReader(`{"email":"admin@example.test","password":"test-password"}`)))
	if login.Code != 200 || len(login.Result().Cookies()) == 0 {
		t.Fatalf("管理员登录失败: %d %s", login.Code, login.Body.String())
	}
	exec := func(sql string) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	remove := func(want int) {
		t.Helper()
		r := httptest.NewRequest("DELETE", "/api/admin/v1/settings/email", nil)
		r.AddCookie(login.Result().Cookies()[0])
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want || (want == 409 && !strings.Contains(w.Body.String(), "last_admin_login")) {
			t.Fatalf("移除发信配置应返回 %d，实际 %d %s", want, w.Code, w.Body.String())
		}
		var kept, enabled, registration, domains bool
		err := pool.QueryRow(ctx, `SELECT
			EXISTS (SELECT FROM settings WHERE key='email' AND value->>'smtp_password'='saved'),
			(value->>'email_code_enabled')::boolean, (value->>'email_code_auto_registration_enabled')::boolean,
			value->'email_code_auto_registration_domains' = '["example.test"]'::jsonb
			FROM settings WHERE key='authentication'`).Scan(&kept, &enabled, &registration, &domains)
		if err != nil || kept != (want == 409) || enabled != kept || registration != kept || !domains {
			t.Fatalf("移除发信配置后状态错误: %v %v %v %v %v", kept, enabled, registration, domains, err)
		}
	}
	const smtp = `INSERT INTO settings(key,value,updated_by_user_id)
		SELECT 'email','{"smtp_password":"saved"}',id FROM users WHERE role='admin'`
	exec(smtp)
	exec(`INSERT INTO settings(key,value,updated_by_user_id) SELECT 'authentication',
		'{"password_enabled":false,"email_code_enabled":true,"email_code_auto_registration_enabled":true,
		"email_code_auto_registration_domains":["example.test"]}',id FROM users WHERE role='admin'`)
	remove(409)
	exec(`UPDATE settings SET value=value || '{"oauth_connections":[{"provider":"github","enabled":true}]}' WHERE key='authentication'`)
	remove(409)
	exec(`INSERT INTO user_identities(user_id,provider,issuer,provider_subject)
		SELECT id,'github','github','subject' FROM users WHERE role='admin'`)
	remove(204)
	remove(204)
	exec(smtp)
	exec(`UPDATE settings SET value=(value - 'oauth_connections') ||
		'{"password_enabled":true,"email_code_enabled":true,"email_code_auto_registration_enabled":true}' WHERE key='authentication'`)
	remove(204)
	// 旧版允许在没有 SMTP 记录时启用验证码；删除仍需清理两个开关并保留域名。
	exec(`UPDATE settings SET value=value || '{"email_code_enabled":true,"email_code_auto_registration_enabled":true}' WHERE key='authentication'`)
	remove(204)
	remove(204)
	for _, codes := range []string{"true", "false"} {
		body := `{"schema_version":1,"value":{"password_enabled":false,"email_code_enabled":` + codes + `}}`
		r := httptest.NewRequest("PUT", "/api/admin/v1/settings/authentication", strings.NewReader(body))
		r.AddCookie(login.Result().Cookies()[0])
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 409 {
			t.Fatalf("旧表单或关闭全部入口应返回冲突：%d %s", w.Code, w.Body.String())
		}
	}
	var retained bool
	if err := pool.QueryRow(ctx, `SELECT value @> '{"password_enabled":true,"email_code_enabled":false}' FROM settings WHERE key='authentication'`).Scan(&retained); err != nil || !retained {
		t.Fatal("冲突后应保留密码登录并禁用验证码", err)
	}
}
