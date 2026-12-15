package upstream

import (
	"net/url"
	"regexp"
	"strings"
)

// 上游失败响应可能在描述中回显认证头或含签名的地址。
var credentialValue = regexp.MustCompile(`(?i)(\b(?:bearer\s+|(?:access_token|refresh_token|id_token|client_secret|api[_-]?key|password|authorization|cookie|secret|token)"?\s*[:=]\s*"?(?:bearer\s+)?))[^"&\s,}]+`)

var diagnosticURL = regexp.MustCompile(`(?i)[a-z][a-z0-9+.-]*://[^\s"<>]+`)

func credentialKey(key string) bool {
	switch strings.ToLower(key) {
	case "password", "secret", "client_secret", "api_key", "api-key", "apikey", "x-api-key", "authorization", "proxy-authorization",
		"cookie", "set-cookie", "token", "access_token", "refresh_token", "id_token", "code_verifier", "signature", "x-amz-signature":
		return true
	}
	return false
}

// 按原顺序保留普通参数，包括重复参数，不重新编码整个 URL。
func redactURL(raw string) string {
	base, query, hasQuery := strings.Cut(raw, "?")
	if u, err := url.Parse(base); err == nil && u.User != nil {
		base = u.Redacted()
	}
	if !hasQuery {
		return base
	}
	parts := strings.Split(query, "&")
	for i, part := range parts {
		key, _, ok := strings.Cut(part, "=")
		if name, err := url.QueryUnescape(key); ok && err == nil && (credentialKey(name) || name == "code") {
			parts[i] = key + "=[REDACTED]"
		}
	}
	return base + "?" + strings.Join(parts, "&")
}

func redactDetail(value string, secrets ...string) string {
	for _, secret := range secrets {
		if secret != "" {
			value = strings.ReplaceAll(value, secret, "[REDACTED]")
		}
	}
	if strings.Contains(value, "://") {
		value = diagnosticURL.ReplaceAllStringFunc(value, redactURL)
	}
	return credentialValue.ReplaceAllString(value, "${1}[REDACTED]")
}
