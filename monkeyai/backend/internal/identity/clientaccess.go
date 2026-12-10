package identity

import (
	"encoding/json"
	"errors"
)

const ClientAccessPolicyKey = "client_access_policy"

// ClientSwitches 只返回已注册客户端的登录开关，不包含其他认证设置。
func ClientSwitches(raw json.RawMessage) (map[string]bool, error) {
	var auth map[string]json.RawMessage
	if err := json.Unmarshal(raw, &auth); err != nil {
		return nil, err
	}
	policy := make(map[string]bool, len(Clients))
	for id := range Clients {
		policy[id] = true
	}
	if value, ok := auth[ClientAccessPolicyKey]; ok {
		var overrides map[string]*bool
		if err := json.Unmarshal(value, &overrides); err != nil {
			return nil, err
		}
		if overrides == nil {
			return nil, errors.New("客户端策略不是对象")
		}
		for id, enabled := range overrides {
			if _, known := policy[id]; known {
				if enabled == nil {
					return nil, errors.New("客户端策略值不是布尔值")
				}
				policy[id] = *enabled
			}
		}
	}
	return policy, nil
}
