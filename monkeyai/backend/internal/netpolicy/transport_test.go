package netpolicy

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"testing"
)

func TestProxyConnectTarget(t *testing.T) {
	for _, tc := range []struct {
		name, port               string
		proxyDNS, deny, tlsProxy bool
	}{
		{name: "默认固定地址", port: "443"},
		{name: "代理接收原始域名", proxyDNS: true, port: "443"},
		{name: "HTTPS代理接收原始域名", proxyDNS: true, tlsProxy: true, port: "443"},
		{name: "使用下载地址指定的端口", proxyDNS: true, port: "8443"},
		{name: "禁止的地址不联系代理", proxyDNS: true, port: "443", deny: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			targets := make(chan string, 1)
			srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodConnect {
					t.Errorf("非 CONNECT 请求：%s", r.Method)
				}
				targets <- r.Host
				w.WriteHeader(http.StatusForbidden)
			}))
			if tc.tlsProxy {
				srv.StartTLS()
			} else {
				srv.Start()
			}
			defer srv.Close()
			proxyURL, err := url.Parse(srv.URL)
			if err != nil {
				t.Fatal(err)
			}
			var checked netip.Addr
			base := srv.Client().Transport.(*http.Transport).Clone()
			base.Proxy = http.ProxyURL(proxyURL)
			tr := Transport{Base: base, ProxyDNS: tc.proxyDNS,
				Check: func(_ context.Context, ips []netip.Addr) error {
					checked = ips[0].Unmap()
					if tc.deny {
						return ErrDenied
					}
					return nil
				}}
			u := "https://localhost"
			if tc.port != "443" {
				u += ":" + tc.port
			}
			_, err = (&http.Client{Transport: tr}).Get(u)
			if err == nil || !checked.IsValid() {
				t.Fatalf("未按预期执行校验：%v，%v", checked, err)
			}
			if tc.deny {
				if !errors.Is(err, ErrDenied) || len(targets) != 0 {
					t.Fatalf("未在连接前拒绝：%v", err)
				}
				return
			}
			host := checked.String()
			if tc.proxyDNS {
				host = "localhost"
			}
			select {
			case got := <-targets:
				if want := net.JoinHostPort(host, tc.port); got != want {
					t.Fatalf("代理收到 %q，期望 %q", got, want)
				}
			default:
				t.Fatalf("代理未收到请求：%v", err)
			}
		})
	}
}
