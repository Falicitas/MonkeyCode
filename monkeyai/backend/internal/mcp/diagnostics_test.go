package mcp

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
)

func TestRPCFailureLogsWrappedCause(t *testing.T) {
	var logs bytes.Buffer
	h := web.New(logging.New(&logs, slog.LevelWarn)).Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		err := fmt.Errorf("读取连接器：%w", failure("mcp_connect_failed", errors.New("连接池已关闭")))
		rpcFail(r.Context(), w, json.RawMessage("1"), err)
	}))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("POST", "/mcp", nil))
	if w.Code != 502 || !strings.Contains(w.Body.String(), "mcp_connect_failed") || strings.Contains(w.Body.String(), "连接池已关闭") {
		t.Fatalf("MCP 响应异常：%d %s", w.Code, w.Body.String())
	}
	if !strings.Contains(logs.String(), `"event":"mcp.request.failed"`) || !strings.Contains(logs.String(), "连接池已关闭") {
		t.Fatalf("MCP 失败日志缺少原始原因：%s", logs.String())
	}
}

func TestRPCFailureLog(t *testing.T) {
	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(logging.New(&logs, slog.LevelWarn))
	t.Cleanup(func() { slog.SetDefault(prev) })
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"id":2,"jsonrpc":"2.0","error":{"code":-32042,"message":"工具不可用 private-key","data":{"reason":"空间不存在"}}}`)
	}))
	defer server.Close()
	c := remoteClient{http: server.Client(), target: server.URL, headers: map[string]string{"Authorization": "Bearer private-key"}}
	_, err := c.call(t.Context(), 2, "tools/call", nil)
	var rpc *rpcError
	if !errors.As(err, &rpc) || rpc.Code != -32042 || strings.Contains(err.Error(), "工具不可用") || !strings.Contains(logs.String(), "工具不可用") || !strings.Contains(logs.String(), "空间不存在") || strings.Contains(logs.String(), "private-key") {
		t.Fatalf("错误=%v 日志=%s", err, logs.String())
	}
}
