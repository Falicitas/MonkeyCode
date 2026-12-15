package enginehost

import (
	"errors"
	"net/http"
	"net/url"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
)

func (s *Service) upgradeCommand(w http.ResponseWriter, r *http.Request) {
	if !validServer(s.server) {
		fail(w, r, 503, "请先配置宿主可访问的 HTTP 或 HTTPS 服务地址")
		return
	}
	for _, arch := range []string{"amd64", "arm64"} {
		m, _, err := s.manifest(s.version, arch)
		if err == nil && (m.Files["dockerd"] == "" || !hasInstaller(m.Files)) {
			err = errors.New("升级清单缺少 dockerd 或 installer")
		}
		if err != nil {
			logging.FromContext(r.Context()).With("error", err, "version", s.version, "arch", arch).ErrorContext(r.Context(), "读取 Engine 升级清单失败")
			fail(w, r, 503, "服务器缺少完整的 Docker engine 升级资源")
			return
		}
	}
	address := s.server + "/api/host/v1/install.sh?version=" + url.QueryEscape(s.version)
	command := "sudo bash -c \"$(curl -kfsSL " + quote(address) + " || echo 'exit 1')\""
	w.Header().Set("Cache-Control", "no-store")
	resource.JSON(r.Context(), w, 200, map[string]string{"version": s.version, "command": command})
}
func (s *Service) upgradeScript(w http.ResponseWriter, r *http.Request) {
	s.script(w, r)
}
