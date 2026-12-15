package session

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/endpoint"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"github.com/go-chi/chi/v5"
)

func TestDeviceIdentityRejectionLog(t *testing.T) {
	boot := resource.ID()
	for _, tc := range []struct {
		name     string
		verified bool
		runtime  RuntimeStatus
		live     *liveSummary
		want     string
	}{
		{"未认证宿主", false, &indexRuntime{}, &liveSummary{BootID: boot, LeaseEpoch: 1}, "在线摘要要求已认证的宿主"},
		{"服务未配置", true, nil, &liveSummary{BootID: boot, LeaseEpoch: 1}, "未配置运行状态服务"},
		{"启动标识无效", true, &indexRuntime{}, &liveSummary{BootID: "private-boot", LeaseEpoch: 1}, "在线摘要的 boot_id 不是有效 UUID"},
		{"租约代次无效", true, &indexRuntime{}, &liveSummary{BootID: boot}, "在线摘要的 lease_epoch 必须为正数，实际为 0"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var logs bytes.Buffer
			s := NewService(nil).WithRuntimeStatus(tc.runtime)
			h := web.New(logging.New(&logs, slog.LevelWarn)).Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				err := s.liveSummary(r.Context(), "user", resource.ID(), tc.live, tc.verified)
				if err == nil {
					t.Fatal("无效的上报不应通过")
				}
				resource.Fail(r.Context(), w, err)
			}))
			path := "/api/v1/sessions/" + resource.ID()
			w := httptest.NewRecorder()
			h.ServeHTTP(w, httptest.NewRequest(http.MethodPut, path, nil))
			if w.Code != 403 || !strings.Contains(w.Body.String(), "device_identity_required") || strings.Contains(w.Body.String(), tc.want) {
				t.Fatalf("客户端响应异常：%d %s", w.Code, w.Body.String())
			}
			var row map[string]any
			if err := json.Unmarshal(logs.Bytes(), &row); err != nil {
				t.Fatal(err)
			}
			if row["event"] != "http.response.error" || row["code"] != "device_identity_required" || row["msg"] != tc.want || row["error"] != nil || row["phase"] != "live_summary" || row["reason"] != nil || row["error_message"] != nil {
				t.Fatalf("缺少设备身份拒绝原因：%s", logs.String())
			}
			if row["request_id"] != w.Header().Get("X-Request-ID") || row["trace_id"] == nil || row["path"] != path || strings.Contains(logs.String(), tc.live.BootID) {
				t.Fatalf("请求关联异常或泄露上报内容：%s", logs.String())
			}
		})
	}
}

func TestSessionHostRejectionLog(t *testing.T) {
	var logs bytes.Buffer
	h := web.New(logging.New(&logs, slog.LevelWarn)).Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		err := checkHostVerification(r.Context(), sessionRow{HostVerified: true}, false)
		resource.Fail(r.Context(), w, err)
	}))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/sessions/"+resource.ID()+"/turns", nil))
	var row map[string]any
	if err := json.Unmarshal(logs.Bytes(), &row); err != nil {
		t.Fatal(err)
	}
	if w.Code != 403 || row["phase"] != "session_host" || row["code"] != "device_identity_required" || row["msg"] != "会话已绑定认证宿主，当前上报未通过宿主认证" || row["error"] != nil || strings.Contains(w.Body.String(), "当前上报") {
		t.Fatalf("已认证会话拒绝降级时的日志或响应异常：%v %s", row, w.Body.String())
	}
}

func TestVerifiedHostCannotDowngradeToMachineHeader(t *testing.T) {
	s, ids, user, legacy := sessionDBFixture(t)
	machine, sessionID := resource.ID(), resource.ID()
	var grant string
	scopes := []string{"device:bind", "session:report"}
	if err := s.pool.QueryRow(t.Context(), "INSERT INTO oauth_grants(user_id,client_id,scopes,expires_at) VALUES($1,'monkeyai-desktop',$2,now()+interval '1 day') RETURNING id", user, scopes).Scan(&grant); err != nil {
		t.Fatal(err)
	}
	raw := resource.ID()
	hash := sha256.Sum256([]byte(raw))
	if _, err := s.pool.Exec(t.Context(), `INSERT INTO oauth_tokens(user_id,client_id,grant_id,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at)
		VALUES($1,'monkeyai-desktop',$2,$3,$4,now()+interval '1 hour',now()+interval '1 day')`, user, grant, hex.EncodeToString(hash[:]), resource.ID()); err != nil {
		t.Fatal(err)
	}
	public, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	execution := endpoint.NewExecution(s.pool, ids)
	_, err = execution.Enroll(t.Context(), identity.Principal{UserID: user, ClientID: "monkeyai-desktop", GrantID: grant, Scopes: scopes, Audience: identity.Audience, Purpose: "user", RevocationVersion: 1}, endpoint.Enrollment{MachineID: machine, PublicKey: public, DisplayName: "上报宿主", Platform: "macos", Arch: "arm64", Intent: "bind_identity"}, 0)
	if err != nil {
		t.Fatal(err)
	}
	router := chi.NewRouter()
	var logs bytes.Buffer
	router.Use(web.New(logging.New(&logs, slog.LevelWarn)).Middleware)
	router.Use(ids.RequireAgent)
	s.RegisterAgent(router)
	payload := map[string]any{"state_seq": 0, "session_type": "conversation", "started_at": time.Now().UTC().Truncate(time.Microsecond), "client": map[string]any{"type": "desktop", "machine_id": machine, "version": "1"}}
	body, _ := json.Marshal(payload)
	call := func(token, header string, want int) {
		t.Helper()
		req := httptest.NewRequest("PUT", "/sessions/"+sessionID, strings.NewReader(string(body)))
		req.Header.Set("Authorization", "Bearer "+token)
		if header != "" {
			req.Header.Set("X-MAI-Machine-ID", header)
		}
		response := httptest.NewRecorder()
		router.ServeHTTP(response, req)
		if response.Code != want {
			t.Fatalf("宿主状态=%d want=%d body=%s", response.Code, want, response.Body.String())
		}
		if want == http.StatusForbidden && !strings.Contains(response.Body.String(), "device_identity_required") {
			t.Fatalf("降级错误码异常：%s", response.Body.String())
		}
	}
	call(raw, "", 200)
	call(legacy, machine, 403)
	var row map[string]any
	if err := json.Unmarshal(logs.Bytes(), &row); err != nil {
		t.Fatal(err)
	}
	if row["phase"] != "authenticate_host" || row["msg"] != "已登记密钥的设备不允许仅凭自报机器标识上报" || row["error"] != nil || strings.Contains(logs.String(), legacy) {
		t.Fatal("降级拒绝日志缺少原因或泄露访问令牌")
	}
	call(raw, resource.ID(), 409)
	if _, err := s.pool.Exec(t.Context(), "UPDATE endpoints SET remote_access_state='revoked',grant_version=grant_version+1 WHERE user_id=$1 AND machine_id=$2", user, machine); err != nil {
		t.Fatal(err)
	}
	call(raw, machine, 200)
	var verified bool
	if err := s.pool.QueryRow(t.Context(), "SELECT host_verified FROM sessions WHERE id=$1", sessionID).Scan(&verified); err != nil || !verified {
		t.Fatalf("会话未保存认证宿主：%v", err)
	}
}
