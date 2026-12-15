package promptaudit

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/promptaudit/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

const testID = "bcebd40e-52d3-4b23-ab2e-bf072a243c77"
const modelID = "36c58784-73dc-494b-895a-65919513f53d"

type fixture struct {
	owner         string
	calls, writes int
	result        string
	err           error
	saveErr       error
	v             verdict
}

func (f *fixture) RulePrompt(context.Context, string) (string, error)  { return "规则正文", nil }
func (f *fixture) AuditPrompt(context.Context, string) (string, error) { return "技能正文", nil }
func (f *fixture) SaveRuleAudit(_ context.Context, p sqlc.SaveRuleAuditParams) (int64, error) {
	f.owner = "rule"
	f.v = verdict{p.Safe, p.Reason}
	f.writes++
	return 1, f.saveErr
}
func (f *fixture) SaveSkillAudit(_ context.Context, p sqlc.SaveSkillAuditParams) (int64, error) {
	f.owner = "skill"
	f.v = verdict{p.Safe, p.Reason}
	f.writes++
	return 1, f.saveErr
}
func (f *fixture) AuditText(_ context.Context, id, system, prompt string) (string, error) {
	if id != modelID || system == "" {
		panic("未使用指定模型或缺少审计指令")
	}
	f.calls++
	return f.result, f.err
}
func TestAuditEndpoint(t *testing.T) {
	f := &fixture{}
	router := chi.NewRouter()
	(&Service{f, f, f}).RegisterAdmin(router)
	send := func(payload map[string]any, status int) string {
		t.Helper()
		data, _ := json.Marshal(payload)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest("POST", "/prompt-audits", strings.NewReader(string(data))))
		if w.Code != status {
			t.Fatalf("status=%d, body=%s", w.Code, w.Body)
		}
		return w.Body.String()
	}
	in := map[string]any{"model_id": modelID, "rule_id": testID, "prompt": "规则正文"}
	f.result = `{"safe":true,"reason":null}`
	send(in, 200)
	if f.owner != "rule" || !f.v.Safe || f.v.Reason != nil {
		t.Fatal(f)
	}
	in["skill_id"] = testID
	send(in, 400)
	in["skill_id"] = nil
	send(in, 400)
	in["skill_id"] = testID
	delete(in, "rule_id")
	send(in, 409)
	in["prompt"] = "技能正文"
	f.result = `{"safe":false,"reason":"可能披露用户数据"}`
	send(in, 200)
	if f.owner != "skill" || f.v.Safe || f.v.Reason == nil || *f.v.Reason != "可能披露用户数据" {
		t.Fatal(f)
	}
	f.result = `{"safe":false}`
	send(in, 502)
	f.err = &web.Error{Status: 504, Code: "audit_timeout"}
	if !strings.Contains(send(in, 504), "audit_timeout") {
		t.Fatal("缺少超时错误码")
	}
	if f.writes != 2 || f.calls != 4 {
		t.Fatalf("calls=%d writes=%d", f.calls, f.writes)
	}
	delete(in, "skill_id")
	send(in, 400)
	in["rule_id"] = "not-id"
	send(in, 400)
	in["rule_id"] = testID
	delete(in, "model_id")
	send(in, 400)
}
func TestAuditSaveFailureLogsCause(t *testing.T) {
	const path = "/api/admin/v1/prompt-audits"
	for _, tc := range []struct{ field, prompt string }{
		{"rule_id", "规则正文"}, {"skill_id", "技能正文"},
	} {
		t.Run(tc.field, func(t *testing.T) {
			var logs bytes.Buffer
			logger := logging.New(&logs, slog.LevelWarn)
			cause := &pgconn.PgError{Code: "42703", Message: "column audit_safe does not exist", Detail: "private-row"}
			f := &fixture{result: `{"safe":false,"reason":"private-verdict"}`, saveErr: cause}
			s := &Service{f, f, f}
			body, err := json.Marshal(map[string]string{"model_id": modelID, tc.field: testID, "prompt": tc.prompt})
			if err != nil {
				t.Fatal(err)
			}
			w := httptest.NewRecorder()
			web.New(logger).Middleware(http.HandlerFunc(s.create)).ServeHTTP(w, httptest.NewRequest(http.MethodPost, path, bytes.NewReader(body)))
			if w.Code != 500 || !strings.Contains(w.Body.String(), `"code":"internal_error"`) || strings.Contains(w.Body.String(), "audit_safe") || strings.Contains(w.Body.String(), cause.Code) {
				t.Fatalf("客户端响应泄露内部信息或状态改变：%d %s", w.Code, w.Body.String())
			}
			if strings.Contains(logs.String(), tc.prompt) || strings.Contains(logs.String(), "private-") {
				t.Fatal("日志包含提示词、审核结果或数据库行详情")
			}
			var row map[string]any
			if err := json.NewDecoder(bytes.NewReader(logs.Bytes())).Decode(&row); err != nil {
				t.Fatal(err)
			}
			if row["level"] != "ERROR" || row["error_code"] != nil || row["error_type"] != nil || row["sqlstate"] != cause.Code || row["error"] != cause.Error() || row["error_message"] != nil {
				t.Fatalf("审核保存失败丢失原始数据库错误：%v", row)
			}
			if row["phase"] != "save_verdict" || row[tc.field] != testID || row["model_id"] != modelID || row["path"] != path || row["request_id"] != w.Header().Get("X-Request-ID") || row["trace_id"] == nil {
				t.Fatalf("缺少审核阶段或请求关联：%v", row)
			}
		})
	}
}

func TestAuditVerdictFailureLogsCause(t *testing.T) {
	for _, tc := range []struct{ result, cause string }{
		{`{"safe":"private-result"}`, "cannot unmarshal string"},
		{`{"safe":false}`, "缺少风险说明"},
		{`{"safe":true,"private-result":true}`, "未定义字段"},
	} {
		var logs bytes.Buffer
		f := &fixture{result: tc.result}
		s := &Service{f, f, f}
		h := web.New(logging.New(&logs, slog.LevelWarn)).Middleware(http.HandlerFunc(s.create))
		body, err := json.Marshal(map[string]string{"model_id": modelID, "rule_id": testID, "prompt": "规则正文"})
		if err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("POST", "/prompt-audits", bytes.NewReader(body)))
		if w.Code != 502 || f.writes != 0 || !strings.Contains(w.Body.String(), "audit_invalid_result") || strings.Contains(w.Body.String(), tc.cause) {
			t.Fatalf("审核结果处理异常：%d %s", w.Code, w.Body.String())
		}
		if !strings.Contains(logs.String(), tc.cause) || !strings.Contains(logs.String(), "parse_verdict") || strings.Contains(logs.String(), "private-result") || strings.Contains(logs.String(), "规则正文") {
			t.Fatalf("日志应说明解析失败原因但不输出正文：%s", logs.String())
		}
	}
}

func TestRejectUntrustedVerdicts(t *testing.T) {
	for _, v := range []string{`{}`, `{"safe":null}`, `{"safe":"true"}`, `{"safe":true,"safe":false,"reason":"a"}`, `{"safe":true,"reason":"reason"}`, `{"safe":false,"reason":" "}`, `{"safe":true} {}`, `{"safe":true,"extra":1}`, "拒绝回答"} {
		if _, err := parseVerdict(v); err == nil {
			t.Errorf("unexpected verdict: %q", v)
		}
	}
}
