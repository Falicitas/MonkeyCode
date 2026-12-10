package directory

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"github.com/go-ldap/ldap/v3"
	"github.com/google/uuid"
	"go.opentelemetry.io/otel/trace"
)

func TestDirectorySecurity(t *testing.T) {
	dir := t.TempDir()
	secret, e := Seal(dir, "read-only")
	if e != nil || bytes.Contains(secret, []byte("read-only")) {
		t.Fatal("未加密", e)
	}
	got, e := Open(dir, secret)
	if e != nil || got != "read-only" {
		t.Fatal("无法解密", e)
	}
	secret[len(secret)-1] ^= 1
	if _, e = Open(dir, secret); e == nil {
		t.Fatal("接受了篡改的密文")
	}
	c := Config{URL: "ldaps://host", Login: "uid", ID: "entryUUID", Email: "mail", Name: "cn", Base: "dc=test", BindDN: "cn=r", Filter: "(objectClass=person)"}
	if _, _, e = c.validate(); e != nil {
		t.Fatal(e)
	}
	for _, change := range []func(*Config){func(v *Config) { v.URL = "http://host" }, func(v *Config) { v.CA = "invalid" }, func(v *Config) { v.ID = "" }, func(v *Config) { v.Filter = "broken" }} {
		v := c
		change(&v)
		if _, _, e = v.validate(); e == nil {
			t.Fatal("接受了无效配置")
		}
	}
	empty := ""
	if _, e = c.Lookup(context.Background(), "service", "x", false, &empty); !errors.Is(e, ErrDenied) {
		t.Fatal("发送了空密码")
	}
	id := uuid.MustParse("00112233-4455-6677-8899-aabbccddeeff")
	swapGUID(id[:])
	if id.String() != "33221100-5544-7766-8899-aabbccddeeff" {
		t.Fatal("AD GUID 字节序错误")
	}
}

func TestServiceBindDiagnostics(t *testing.T) {
	var buf bytes.Buffer
	old := slog.Default()
	slog.SetDefault(logging.New(&buf, slog.LevelWarn))
	t.Cleanup(func() { slog.SetDefault(old) })
	sc := trace.NewSpanContext(trace.SpanContextConfig{TraceID: trace.TraceID{1}, SpanID: trace.SpanID{2}})
	ctx := trace.ContextWithSpanContext(t.Context(), sc)
	const password = "test-only-secret"
	const reason = "00002028: The server requires binds to turn on integrity checking"
	handler := logging.HTTP(slog.Default())(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		err := serviceBindError(r.Context(), ldap.NewError(ldap.LDAPResultStrongAuthRequired, errors.New(reason+" "+password)), password)
		if err.Error() != "目录服务账号绑定失败" {
			t.Error("对外错误中不应包含目录诊断")
		}
		w.WriteHeader(http.StatusBadRequest)
	}))
	handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, http.MethodPost, "/", nil))
	if strings.Contains(buf.String(), password) {
		t.Fatal("绑定诊断泄露密码")
	}
	var row map[string]any
	if err := json.Unmarshal(buf.Bytes(), &row); err != nil {
		t.Fatal(err)
	}
	msg, _ := row["error_message"].(string)
	if row["event"] != "ldap.service_bind.failed" || row["ldap_result_code"] != float64(8) || row["trace_id"] != sc.TraceID().String() || !strings.Contains(msg, reason) {
		t.Fatalf("缺少绑定诊断字段: %v", row)
	}
}

func TestDirectoryEmailOwner(t *testing.T) {
	c := Config{ID: "objectGUID", Email: "mail"}
	id := []byte{0, 1, 255}
	row := func(subject []byte, emails ...string) *ldap.Entry {
		return ldap.NewEntry("cn=test", map[string][]string{"objectGUID": {string(subject)}, "mail": emails})
	}
	email := "user@example.test"
	owner := row(id, "USER@example.test")
	for _, tc := range []struct {
		result ldap.SearchResult
		want   bool
	}{
		{ldap.SearchResult{Entries: []*ldap.Entry{owner}}, true},
		{ldap.SearchResult{}, false},
		{ldap.SearchResult{Entries: []*ldap.Entry{owner, owner}}, false},
		{ldap.SearchResult{Entries: []*ldap.Entry{owner}, Referrals: []string{"elsewhere"}}, false},
		{ldap.SearchResult{Entries: []*ldap.Entry{row([]byte("other"), email)}}, false},
		{ldap.SearchResult{Entries: []*ldap.Entry{row(id, email, "alias@example.test")}}, false},
		{ldap.SearchResult{Entries: []*ldap.Entry{row(id, "changed@example.test")}}, false},
	} {
		if c.sameEmailOwner(&tc.result, id, email) != tc.want {
			t.Fatalf("邮箱所有者判断错误：%+v", tc.result)
		}
	}
}

func TestLDAPTransport(t *testing.T) {
	for _, tc := range []struct {
		scheme   string
		startTLS bool
		wantOK   bool
	}{{"ldap", false, true}, {"ldap", true, false}, {"ldaps", false, false}} {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		go func() {
			// 此端点不支持任何 TLS 握手。
			if c, err := ln.Accept(); err == nil {
				c.Close()
			}
		}()
		cfg := Config{URL: tc.scheme + "://" + ln.Addr().String(), StartTLS: tc.startTLS, Login: "uid", ID: "entryUUID", Email: "mail", Name: "cn", Base: "dc=test", BindDN: "cn=r", Filter: "(objectClass=person)"}
		conn, err := cfg.connect(t.Context())
		if conn != nil {
			conn.Close()
		}
		ln.Close()
		if (err == nil) != tc.wantOK {
			t.Fatalf("%s StartTLS=%t: %v", tc.scheme, tc.startTLS, err)
		}
	}
}

func TestStoredTransport(t *testing.T) {
	for raw, want := range map[string]bool{
		`{"url":"ldap://directory"}`:                   true,
		`{"url":"ldap://directory","start_tls":false}`: false,
		`{"url":"ldaps://directory"}`:                  false,
	} {
		cfg, err := StoredConfig([]byte(raw))
		if err != nil || cfg.StartTLS != want {
			t.Fatalf("%s: StartTLS=%t, err=%v", raw, cfg.StartTLS, err)
		}
	}
}
