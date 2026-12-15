package identity

import (
	"context"
	"log/slog"
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/license"
)

func (s *Service) WithLicense(reader license.Reader) *Service {
	s.license = reader
	return s
}

func (s *Service) capabilities(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	writeJSON(ctx, w, http.StatusOK, struct {
		license.Capabilities
		AllowMobileClient bool `json:"allow_mobile_client"`
	}{license.Read(ctx, s.license), s.allowMobileClient(ctx)})
}

func (s *Service) allowMobileClient(ctx context.Context) bool {
	if s.settings == nil {
		return false
	}
	raw, err := s.settings.GetValue(ctx, "authentication")
	if err == nil {
		var policy map[string]bool
		policy, err = ClientSwitches(raw)
		if err == nil {
			return policy["monkeyai-mobile"]
		}
	}
	slog.With("error", err).ErrorContext(ctx, "读取移动客户端登录策略失败")
	return false
}
