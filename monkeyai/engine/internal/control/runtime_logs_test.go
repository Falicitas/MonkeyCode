package control

import (
	"encoding/json"
	"testing"
)

func TestRuntimeContainerLogs(t *testing.T) {
	for _, tc := range []struct {
		config string
		want   bool
	}{
		{`{}`, true},
		{`{"runtime_container_logs":true}`, true},
		{`{"runtime_container_logs":false}`, false},
	} {
		var cfg Config
		if err := json.Unmarshal([]byte(tc.config), &cfg); err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(cfg)
		if err != nil {
			t.Fatal(err)
		}
		var saved Config
		if err := json.Unmarshal(raw, &saved); err != nil {
			t.Fatal(err)
		}
		if got := saved.RuntimeLogsEnabled(); got != tc.want {
			t.Errorf("配置 %s 的日志开关为 %t，期望 %t", tc.config, got, tc.want)
		}
	}
}
