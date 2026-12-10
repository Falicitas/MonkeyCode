package videogen

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestVideoProxyChecksDestination(t *testing.T) {
	var received string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		received = r.URL.Host
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	client := (&Service{client: providerClient()}).clientFor(server.URL, false)
	response, err := client.Get("http://192.0.2.8/v1/tasks/1")
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if received != "192.0.2.8:80" {
		t.Fatalf("代理应收到已校验地址: %q", received)
	}
	if _, err := client.Get("http://127.0.0.1/v1/tasks/1"); !errors.Is(err, errAddressBlocked) {
		t.Fatalf("内网 IP 应被拦截: %v", err)
	}
}

func TestDownloadClientKeepsProxyModeScoped(t *testing.T) {
	s := &Service{client: providerClient()}
	for _, restricted := range []bool{false, true} {
		client := s.clientFor("http://proxy.invalid:10080", restricted)
		if downloadClient(client).Transport.(videoProxy).proxyDNS != restricted {
			t.Fatalf("下载未遵守出口设置：%t", restricted)
		}
	}
	if direct := downloadClient(s.clientFor("", true)); direct.Transport != s.client.Transport {
		t.Fatal("下载不得改变直连路径")
	}
}
