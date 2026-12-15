package upstream

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
)

func TestSecretAtLimit(t *testing.T) {
	const secret = "key-123-key-456"
	data := strings.Repeat("x", Limit-11) + secret
	for _, attr := range BodyAttrs([]byte(data), secret) {
		if strings.Contains(attr.Value.String(), "key-") {
			t.Fatal("密钥截断后仍保留了前缀")
		}
	}
}

func TestAuthAttrsRedactEscapedSecrets(t *testing.T) {
	const secret = "aa&bb\"<cc>"
	data, err := json.Marshal(map[string]any{
		"error": "invalid_client", "error_description": "认证失败：" + secret,
		"detail": []any{map[string]any{"message": secret, "access_token": "private-token"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	var logs bytes.Buffer
	logging.New(&logs, slog.LevelWarn).LogAttrs(t.Context(), slog.LevelWarn, "认证失败", AuthAttrs(data, secret)...)
	var record struct {
		Error string `json:"error"`
		Body  string `json:"upstream_body"`
	}
	if err := json.Unmarshal(logs.Bytes(), &record); err != nil {
		t.Fatal(err)
	}
	var body struct {
		Description string              `json:"error_description"`
		Detail      []map[string]string `json:"detail"`
	}
	if err := json.Unmarshal([]byte(record.Body), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Detail) != 1 {
		t.Fatal("缺少认证错误详情")
	}
	row := body.Detail[0]
	if record.Error != "认证失败：[REDACTED]" || body.Description != record.Error || row["message"] != "[REDACTED]" || row["access_token"] != "[REDACTED]" {
		t.Fatal("认证错误正文或结构化字段未正确遮盖转义密钥")
	}
}

func TestResponseSkipsSuccessfulBody(t *testing.T) {
	for _, status := range []int{200, 201, 202, 206, 299} {
		reader := strings.NewReader("private-result")
		resp := &http.Response{StatusCode: status, Header: http.Header{"X-Request-Id": {"req-1"}}, Body: io.NopCloser(reader)}
		fields := Response(t.Context(), resp, BodyAttrs).Value.Group()
		if reader.Len() != len("private-result") || len(fields) != 2 || fields[0].Value.String() != "req-1" || fields[1].Value.Int64() != int64(status) {
			t.Fatalf("HTTP %d 应只保留上游编号和状态：%v", status, fields)
		}
	}
}

func TestResponseFields(t *testing.T) {
	var logs bytes.Buffer
	logger := logging.New(&logs, slog.LevelWarn)
	message := strings.Repeat("不支持的参数：", 40) + "quality"
	body := `{"error":{"message":"` + message + `","code":401},"access_token":"private-token","debug":"private-key"}`
	resp := &http.Response{StatusCode: 401, Header: http.Header{"X-Request-Id": {"req-001"}}, Body: io.NopCloser(strings.NewReader(body))}
	defer resp.Body.Close()
	logger.WarnContext(t.Context(), "生成失败", Response(t.Context(), resp, BodyAttrs, "private-key"))
	var row map[string]any
	if err := json.Unmarshal(logs.Bytes(), &row); err != nil {
		t.Fatal(err)
	}
	if row["upstream_status"] != float64(401) || row["error"] != message || row["upstream_error_code"] != "401" || row["upstream_request_id"] != "req-001" || strings.Contains(logs.String(), "private-") {
		t.Fatal(logs.String())
	}
	logs.Reset()
	logger.LogAttrs(t.Context(), slog.LevelWarn, "响应过长", BodyAttrs([]byte(strings.Repeat("错", Limit)))...)
	if err := json.Unmarshal(logs.Bytes(), &row); err != nil || row["upstream_body_truncated"] != true {
		t.Fatal("未标记截断")
	}
}

func TestReadFailureKeepsOriginalErrorAndUpstreamBody(t *testing.T) {
	var logs bytes.Buffer
	logger := logging.New(&logs, slog.LevelWarn)
	attrs := BodyAttrs([]byte(`{"message":"额度已用尽","api_key":"private-key"}`))
	logger.WarnContext(t.Context(), "上游响应读取失败", slog.GroupAttrs("", attrs...), "error", io.ErrUnexpectedEOF)
	var row map[string]any
	if err := json.Unmarshal(logs.Bytes(), &row); err != nil {
		t.Fatal(err)
	}
	if strings.Count(logs.String(), `"error":`) != 1 || row["error_message"] != nil || strings.Contains(logs.String(), "private-key") {
		t.Fatalf("错误字段重复或凭据未脱敏：%s", logs.String())
	}
	body, _ := row["upstream_body"].(string)
	if !strings.Contains(body, "额度已用尽") || row["error"] != io.ErrUnexpectedEOF.Error() || row["error_type"] != nil {
		t.Fatalf("上游和读取错误应同时保留：%s", logs.String())
	}
}
