package relay

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
)

func TestRelayLogIncludesRequestPathAndMetrics(t *testing.T) {
	s := &Service{}
	budget := newDataBudget(&s.metrics)
	permit := budget.reserve("terminal", false, func() {})
	defer permit.release()
	var output bytes.Buffer
	logger := logging.New(&output, slog.LevelDebug)
	const path = "/api/v1/endpoints/device-1/proxy/terminal"
	handler := logging.HTTP(logger)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		logger.DebugContext(r.Context(), "远程代理流结束", "event", "relay.stream.completed",
			"metrics", s.metricValues(), "remaining_budget", slog.GroupValue(slog.Int("regular", 1), slog.Int("terminal", 1)))
	}))
	handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", path, nil))
	var event struct {
		Event   string           `json:"event"`
		Path    string           `json:"path"`
		Metrics map[string]int64 `json:"metrics"`
		Budget  map[string]int   `json:"remaining_budget"`
	}
	if err := json.NewDecoder(&output).Decode(&event); err != nil {
		t.Fatal(err)
	}
	if event.Event != "relay.stream.completed" || event.Path != path || event.Metrics["regular_terminal_streams"] != 1 || event.Budget["terminal"] != 1 {
		t.Fatalf("终端诊断字段不完整: %+v", event)
	}
}
