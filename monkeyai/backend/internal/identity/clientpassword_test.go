package identity

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestClientPassword(t *testing.T) {
	s := newTestService(emailDatabase(t), authenticationStub{json.RawMessage(`{"password_enabled":true}`)}, "https://ai.example.com")
	const current, next = "current-password-123", "changed-password-456"
	hash, err := hashPassword(current)
	if err != nil {
		t.Fatal(err)
	}
	user, err := s.insertUser(t.Context(), "普通成员", "client@example.test", "user", hash)
	if err != nil {
		t.Fatal(err)
	}
	token := grantToken(t, s, user.ID, "")
	other := grantToken(t, s, user.ID, "files:read")
	cookie := authCall(t, s, "/login", emailInput{Email: user.Email, Password: current}, 200).Result().Cookies()[0]
	router := chi.NewRouter()
	router.Use(s.RequireAgent)
	s.RegisterAgent(router)
	change := func(bearer string, fields map[string]string, want int) *httptest.ResponseRecorder {
		t.Helper()
		body, err := json.Marshal(fields)
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest(http.MethodPost, "/me/password", strings.NewReader(string(body)))
		r.AddCookie(cookie) // 有 Cookie 也不能代替 Bearer 或触发浏览器会话轮换。
		if bearer != "" {
			r.Header.Set("Authorization", "Bearer "+bearer)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("改密状态为 %d，期望 %d：%s", w.Code, want, w.Body.String())
		}
		return w
	}
	fields := map[string]string{"current_password": current, "new_password": next}
	change("", fields, 401)
	fields["user_id"] = user.ID
	change(token.AccessToken, fields, 400)
	delete(fields, "user_id")
	fields["current_password"] = "wrong"
	pairingError(t, change(token.AccessToken, fields, 403), "invalid_password")
	fields["current_password"] = current
	for _, invalid := range []string{"", "短密码", strings.Repeat("新", 342), current} {
		fields["new_password"] = invalid
		change(token.AccessToken, fields, 400)
	}
	fields["new_password"] = next
	w := change(token.AccessToken, fields, 204)
	if w.Body.Len() != 0 || len(w.Result().Cookies()) != 0 {
		t.Fatal("客户端改密不应返回响应体或 Cookie")
	}
	change(token.AccessToken, fields, 401)
	tokenPrincipal(t, s, other.AccessToken, 401)
	_, err = s.Refresh(t.Context(), "monkeyai-desktop", token.RefreshToken)
	oauthCode(t, err, "invalid_grant")
	r := httptest.NewRequest("GET", "/profile", nil)
	r.AddCookie(cookie)
	if _, ok := s.BrowserUser(r); ok {
		t.Fatal("客户端改密未撤销旧浏览器会话")
	}
	authCall(t, s, "/login", emailInput{Email: user.Email, Password: current}, 401)
	authCall(t, s, "/login", emailInput{Email: user.Email, Password: next}, 200)
}

func TestClientPasswordRejectsRuntime(t *testing.T) {
	s, _, cookie, _ := deviceService(t)
	device := deviceApplication(t, s)
	view := deviceView(t, s, device, cookie)
	deviceDecide(t, s, view, cookie, "approve", runtimeScopes, false, view["csrf_token"].(string), 200)
	token, err := s.ExchangeDeviceCode(t.Context(), RuntimeClientID, device.DeviceCode)
	if err != nil {
		t.Fatal(err)
	}
	router := chi.NewRouter()
	router.Use(s.RequireAgent)
	s.RegisterAgent(router)
	r := httptest.NewRequest("POST", "/me/password", nil)
	r.Header.Set("Authorization", "Bearer "+token.AccessToken)
	w := httptest.NewRecorder()
	router.ServeHTTP(w, r)
	if w.Code != http.StatusForbidden {
		t.Fatalf("运行端令牌应被拒绝：%d %s", w.Code, w.Body.String())
	}
	pairingError(t, w, "permission_denied")
}
