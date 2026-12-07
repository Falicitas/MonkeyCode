package directory

import (
	"bytes"
	"context"
	"errors"
	"github.com/go-ldap/ldap/v3"
	"github.com/google/uuid"
	"testing"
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
