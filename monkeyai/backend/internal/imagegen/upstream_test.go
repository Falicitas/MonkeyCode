package imagegen

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/netpolicy"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/proxy"
)

func TestImageUpstreamNetworkPolicy(t *testing.T) {
	t.Setenv("MONKEYAI_MCP_ALLOWED_CIDRS", "10.0.0.0/8")
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	for _, via := range []string{"", server.URL} {
		var blocked []netip.Prefix
		read := func(context.Context) ([]netip.Prefix, error) { return blocked, nil }
		client := &http.Client{Transport: netpolicy.Wrap(proxy.DirectTransport(), read)}
		target := proxy.Target{BaseURL: server.URL, ProxyURL: via, OwnershipType: "user"}
		if via != "" {
			target.BaseURL = "http://192.168.1.10:8080"
		}
		if _, _, err := Call(t.Context(), client, target, "/images/generations", nil); !errors.Is(err, netpolicy.ErrDenied) {
			t.Fatalf("个人模型必须保留基础限制: %v", err)
		}
		target.OwnershipType = "system"
		if _, code, err := Call(t.Context(), client, target, "/images/generations", nil); err != nil || code != 200 {
			t.Fatalf("空黑名单应放行: %d, %v", code, err)
		}
		blocked = []netip.Prefix{netip.MustParsePrefix("0.0.0.0/0")}
		if _, _, err := Call(t.Context(), client, target, "/images/generations", nil); !errors.Is(err, netpolicy.ErrDenied) {
			t.Fatalf("应遵守更新后的模型黑名单: %v", err)
		}
	}
	if n := calls.Load(); n != 2 {
		t.Fatalf("黑名单请求不应到达上游或代理，共收到 %d 次请求", n)
	}
}
