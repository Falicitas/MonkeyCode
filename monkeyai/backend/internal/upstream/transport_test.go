package upstream

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strings"
	"syscall"
	"testing"
)

func TestTransportAttrsKeepCauseWithoutInferredCode(t *testing.T) {
	for _, test := range []struct {
		name string
		err  error
	}{
		{"DNS", &net.DNSError{Name: "private-host", Err: "private-detail"}},
		{"拒绝连接", syscall.ECONNREFUSED},
		{"重置连接", syscall.ECONNRESET},
		{"主机不可达", syscall.EHOSTUNREACH},
		{"网络不可达", syscall.ENETUNREACH},
		{"证书", x509.HostnameError{Host: "private-host"}},
		{"取消", context.Canceled},
		{"超时", context.DeadlineExceeded},
	} {
		t.Run(test.name, func(t *testing.T) {
			err := fmt.Errorf("private-wrapper: %w", &url.Error{Op: "private-operation", URL: "https://private-user:private-password@example.test?token=private-token", Err: test.err})
			attrs := TransportAttrs(err)
			values := map[string]string{}
			for _, a := range attrs {
				values[a.Key] = a.Value.String()
				if a.Key != "error" && strings.Contains(a.Value.String(), "private-") {
					t.Fatal("错误分类泄漏秘密", a)
				}
			}
			want := strings.NewReplacer("private-password", "xxxxx", "private-token", "[REDACTED]").Replace(err.Error())
			if values["error"] != want {
				t.Fatalf("原始错误丢失: %v", values)
			}
			if values["code"] != "" || values["error_code"] != "" || values["error_type"] != "" || values["cause_type"] != "" {
				t.Fatalf("不应自动推断错误码或输出类型：%v", values)
			}
		})
	}
}

func TestTransportDetails(t *testing.T) {
	for _, test := range []struct {
		name       string
		err        error
		key, value string
	}{
		{"域名不匹配", &tls.CertificateVerificationError{Err: x509.HostnameError{Host: "private-host"}}, "tls_reason", "hostname_mismatch"},
		{"未知 CA", &tls.CertificateVerificationError{Err: x509.UnknownAuthorityError{}}, "tls_reason", "unknown_authority"},
		{"证书过期", &tls.CertificateVerificationError{Err: x509.CertificateInvalidError{Reason: x509.Expired}}, "tls_reason", "expired"},
		{"代理连接", &net.OpError{Op: "proxyconnect", Net: "tcp", Err: syscall.ECONNREFUSED}, "net_op", "proxyconnect"},
		{"TLS 告警", &net.OpError{Op: "remote error", Err: errors.New("private-alert")}, "net_op", "remote_error"},
	} {
		t.Run(test.name, func(t *testing.T) {
			values := map[string]string{}
			for _, a := range TransportAttrs(&url.Error{Op: "Get", URL: "https://private-host/path", Err: test.err}) {
				values[a.Key] = a.Value.String()
			}
			if values[test.key] != test.value {
				t.Fatalf("传输细节错误: %v", values)
			}
		})
	}
}

func TestTransportAttrsKeepURLRootCause(t *testing.T) {
	err := &url.Error{Op: "Get", URL: "https://private-user:private-password@example.test/path?token=private-token", Err: domainError{code: "upstream_address_blocked"}}
	values := map[string]string{}
	for _, a := range TransportAttrs(err) {
		values[a.Key] = a.Value.String()
		if a.Key != "error" && (strings.Contains(a.Value.String(), "private-") || strings.Contains(a.Value.String(), "example.test")) {
			t.Fatal("根错误分类泄漏秘密", a)
		}
	}
	if values["code"] != "upstream_address_blocked" || !strings.Contains(values["error"], "domain failure") {
		t.Fatalf("缺少业务码或底层错误：%v", values)
	}
}

type domainError struct{ code string }

func (e domainError) Error() string          { return "domain failure" }
func (e domainError) DiagnosticCode() string { return e.code }
