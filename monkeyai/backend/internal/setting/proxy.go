package setting

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"strconv"
	"strings"
)

type outboundProxy struct {
	ID                   string `json:"id"`
	Name                 string `json:"name"`
	URL                  string `json:"url"`
	Username             string `json:"username"`
	Password             string `json:"password"`
	RestrictsVideoEgress bool   `json:"restricts_video_egress,omitempty"`
}

func validateProxies(raw json.RawMessage) error {
	var proxies []outboundProxy
	if err := json.Unmarshal(raw, &proxies); err != nil || proxies == nil {
		if err != nil {
			slog.Warn("操作失败", "module", "setting", "operation", "validateProxies", "error", err)
		}
		return errors.New("proxies 必须是数组")
	}
	seen := map[string]bool{}
	for _, proxy := range proxies {
		address, err := url.Parse(proxy.URL)
		if err != nil || (address.Scheme != "http" && address.Scheme != "https" && address.Scheme != "socks5") || address.Host == "" || address.User != nil || address.RawQuery != "" || address.Fragment != "" || address.Path != "" || address.Hostname() == "" || address.Port() == "" {
			if err != nil {
				slog.Warn("操作失败", "module", "setting", "operation", "validateProxies", "error", err)
			}
			return errors.New("代理 URL 必须是 http、https 或 socks5 地址（含端口）")
		}
		port, err := strconv.Atoi(address.Port())
		if err != nil || port < 1 || port > 65535 {
			if err != nil {
				slog.Warn("操作失败", "module", "setting", "operation", "validateProxies", "error", err)
			}
			return errors.New("代理端口无效")
		}
		if proxy.ID == "" || proxy.Name == "" || seen[proxy.ID] || strings.TrimSpace(proxy.Name) != proxy.Name || (proxy.Password != "" && proxy.Username == "") {
			return errors.New("代理配置缺少名称、用户名或 ID 重复")
		}
		seen[proxy.ID] = true
	}
	return nil
}

func (s *Service) ProxyURL(ctx context.Context, id string) (string, error) {
	address, _, err := s.VideoProxy(ctx, id)
	return address, err
}

// 同一次读取返回地址及出口约束，避免在配置更新时把约束套在另一个地址上。
func (s *Service) VideoProxy(ctx context.Context, id string) (string, bool, error) {
	if id == "" {
		return "", false, nil
	}
	raw, err := s.GetValue(ctx, "proxies")
	if err != nil {
		return "", false, fmt.Errorf("读取系统代理: %w", err)
	}
	var config struct {
		Proxies []outboundProxy `json:"proxies"`
	}
	if err := json.Unmarshal(raw, &config); err != nil {
		return "", false, err
	}
	for _, proxy := range config.Proxies {
		if proxy.ID != id {
			continue
		}
		address, err := url.Parse(proxy.URL)
		if err != nil {
			return "", false, err
		}
		if proxy.Username != "" {
			address.User = url.UserPassword(proxy.Username, proxy.Password)
		}
		return address.String(), proxy.RestrictsVideoEgress, nil
	}
	return "", false, errors.New("引用的系统代理不存在")
}
