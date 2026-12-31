package videogen

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/netpolicy"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/proxy"
)

func TestMiniMaxPrivateUpstream(t *testing.T) {
	t.Setenv("MONKEYAI_MCP_ALLOWED_CIDRS", "10.0.0.0/8")
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		switch r.Method + " " + r.URL.Path {
		case "POST /v2/video_generation":
			_, _ = io.WriteString(w, `{"task_id":"job"}`)
		case "GET /v2/query/video_generation/job":
			_, _ = io.WriteString(w, `{"task":{"status":"running"}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	var blocked []netip.Prefix
	s := (&Service{}).WithNetworkSettings(func(context.Context) ([]netip.Prefix, error) { return blocked, nil })
	target := proxy.Target{BaseURL: server.URL, UpstreamModel: "MiniMax-H3", OwnershipType: "user"}
	input := GenerateInput{Params: map[string]json.RawMessage{"duration_seconds": []byte("6"), "aspect_ratio": []byte(`"16:9"`)}}
	client := s.modelClient(target)
	if _, err := submitProvider(t.Context(), client, target, input); !errors.Is(err, netpolicy.ErrDenied) {
		t.Fatalf("个人模型不得向私网提交: %v", err)
	}
	if _, err := queryProvider(t.Context(), client, target, "job"); !errors.Is(err, netpolicy.ErrDenied) {
		t.Fatalf("个人模型不得向私网轮询: %v", err)
	}
	target.OwnershipType = "system"
	client = s.modelClient(target)
	id, err := submitProvider(t.Context(), client, target, input)
	if err != nil || id != "job" {
		t.Fatalf("提交失败: %q, %v", id, err)
	}
	if result, err := queryProvider(t.Context(), client, target, id); err != nil || result.Status != "running" {
		t.Fatalf("轮询失败: %+v, %v", result, err)
	}
	blocked = []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8")}
	if _, err := submitProvider(t.Context(), client, target, input); !errors.Is(err, netpolicy.ErrDenied) {
		t.Fatalf("提交应被拒绝: %v", err)
	}
	if _, err := queryProvider(t.Context(), client, target, id); !errors.Is(err, netpolicy.ErrDenied) || calls.Load() != 2 {
		t.Fatalf("黑名单请求不应到达上游: %v, 次数 %d", err, calls.Load())
	}
}

func TestVideoProxyChecksDestination(t *testing.T) {
	var received string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		received = r.URL.Host
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	var blocked []netip.Prefix
	s := (&Service{}).WithNetworkSettings(func(context.Context) ([]netip.Prefix, error) { return blocked, nil })
	target := proxy.Target{ProxyURL: server.URL, OwnershipType: "user"}
	const upstream = "http://192.168.1.10:8080/v2/query/video_generation/1"
	t.Setenv("MONKEYAI_MCP_ALLOWED_CIDRS", "192.168.0.0/16")
	if _, err := s.modelClient(target).Get(upstream); !errors.Is(err, netpolicy.ErrDenied) || received != "" {
		t.Fatalf("个人模型私网请求不应到达代理: %v, %q", err, received)
	}
	target.OwnershipType = "system"
	client := s.modelClient(target)
	response, err := client.Get(upstream)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if received != "192.168.1.10:8080" {
		t.Fatalf("代理应收到已校验地址: %q", received)
	}
	blocked = []netip.Prefix{netip.MustParsePrefix("192.168.1.0/24")}
	received = ""
	if _, err := client.Get(upstream); !errors.Is(err, netpolicy.ErrDenied) || received != "" {
		t.Fatalf("黑名单请求不应到达代理: %v, %q", err, received)
	}
}

func TestDownloadClientKeepsProxyModeScoped(t *testing.T) {
	s := &Service{}
	target := proxy.Target{BaseURL: "https://model.example", ProxyURL: "http://proxy.invalid:10080", OwnershipType: "system"}
	direct := target
	direct.ProxyURL = ""
	if s.outputClient(direct, "https://cdn.example/output.mp4").Transport.(netpolicy.Transport).ProxyDNS {
		t.Fatal("直连下载不应使用代理 DNS")
	}
	if s.modelClient(target).Transport.(videoProxy).policy.ProxyDNS {
		t.Fatal("提交和轮询不应使用代理 DNS")
	}
	ip := []netip.Addr{netip.MustParseAddr("192.168.1.10")}
	for _, owner := range []string{"user", ""} {
		personal := target
		personal.OwnershipType = owner
		policy := s.outputClient(personal, "https://model.example/output.mp4").Transport.(videoProxy).policy
		if err := policy.Check(t.Context(), ip); !errors.Is(err, errAddressBlocked) || policy.ProxyDNS {
			t.Fatalf("归属 %q 的同源下载不得访问私网或使用代理 DNS: %v", owner, err)
		}
	}
	for _, tc := range []struct {
		output string
		same   bool
	}{
		{"https://model.example:443/output.mp4", true},
		{"https://Model.EXAMPLE/output.mp4", true},
		{"https://Model.EXAMPLE:444/output.mp4", false},
		{"https://other.example/output.mp4", false},
	} {
		policy := downloadClient(s.outputClient(target, tc.output)).Transport.(videoProxy).policy
		err := policy.Check(t.Context(), ip)
		if tc.same {
			if err != nil || policy.ProxyDNS {
				t.Fatalf("同源视频 %s 应连接已校验地址: %v", tc.output, err)
			}
		} else if !errors.Is(err, errAddressBlocked) || !policy.ProxyDNS {
			t.Fatalf("跨源视频 %s 应限制私网并默认使用代理 DNS: %v", tc.output, err)
		}
	}
}
