package enginehost

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/enginehost/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

type Commands interface {
	ExchangeAt(context.Context, string, json.RawMessage, time.Time) (any, error)
}

func (s *Service) WithCommands(commands Commands) *Service { s.commands = commands; return s }

func (s *Service) exchange(w http.ResponseWriter, r *http.Request) {
	var in struct {
		HostID    string          `json:"host_id"`
		At        time.Time       `json:"at"`
		Payload   json.RawMessage `json:"payload"`
		Signature []byte          `json:"signature"`
	}
	if !decode(w, r, &in) {
		return
	}
	if !idPattern.MatchString(in.HostID) || !validReportTime(in.At, time.Now()) || len(in.Payload) > 32<<10 || !json.Valid(in.Payload) {
		fail(w, r, 400, "同步消息格式无效")
		return
	}
	q := sqlc.New(s.pool)
	public, err := q.HostKey(r.Context(), in.HostID)
	if err != nil {
		fail(w, r, 401, "宿主不可用")
		return
	}
	message := []byte("monkeyai-engine/exchange/v2\n" + s.server + "\n" + in.HostID + "\n" + in.At.UTC().Format(time.RFC3339Nano) + "\n" + hash(in.Payload))
	if len(public) != ed25519.PublicKeySize || !ed25519.Verify(public, message, in.Signature) {
		fail(w, r, 401, "宿主签名无效")
		return
	}
	if s.commands == nil {
		fail(w, r, 503, "环境命令服务尚未配置")
		return
	}
	payload, ids, err := deletionChecks(in.Payload)
	if err != nil {
		fail(w, r, 400, "删除核验请求无效")
		return
	}
	out, err := s.commands.ExchangeAt(r.Context(), in.HostID, payload, in.At)
	if err != nil {
		fail(w, r, 409, "同步未接受，请保留本地结果并重试")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	// 业务事务已经提交。补充确认失败不应丢掉本次指令、回执或运行时授权。
	reply, err := withConfirmations(r.Context(), q, in.HostID, ids, out)
	if err != nil {
		slog.WarnContext(r.Context(), "本轮同步未附带删除确认", "host_id", in.HostID, "error", err)
		resource.JSON(r.Context(), w, 200, out)
		return
	}
	resource.JSON(r.Context(), w, 200, reply)
}

// 先验签再分离历史核验字段，业务扩展仍按原协议严格解码，不重放旧报告。
func deletionChecks(raw json.RawMessage) (json.RawMessage, []string, error) {
	var in struct {
		Checks  []string `json:"deletion_checks"`
		Results []struct {
			ID    string `json:"environment_id"`
			Phase string `json:"phase"`
		} `json:"results"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return nil, nil, err
	}
	if len(in.Checks) > 16 || len(in.Results) > 16 {
		return nil, nil, errors.New("核验数量超限")
	}
	for _, id := range in.Checks {
		if !idPattern.MatchString(id) {
			return nil, nil, errors.New("环境 ID 无效")
		}
	}
	if in.Checks != nil {
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(raw, &fields); err != nil {
			return nil, nil, err
		}
		delete(fields, "deletion_checks")
		body, err := json.Marshal(fields)
		if err != nil {
			return nil, nil, err
		}
		raw = body
	}
	ids := in.Checks
	for _, r := range in.Results {
		if r.Phase == "deleted" && idPattern.MatchString(r.ID) {
			ids = append(ids, r.ID)
		}
	}
	return raw, ids, nil
}

// 空对象表示支持历史补齐，缺少该字段则按旧协议处理。ACK 不能代替落库确认。
func withConfirmations(ctx context.Context, q *sqlc.Queries, host string, ids []string, out any) (map[string]json.RawMessage, error) {
	raw, err := json.Marshal(out)
	if err != nil {
		return nil, err
	}
	var reply map[string]json.RawMessage
	if err := json.Unmarshal(raw, &reply); err != nil || reply == nil {
		return nil, errors.New("同步响应无效")
	}
	confirmed := make(map[string]resource.Object, len(ids))
	if len(ids) > 0 {
		ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		rows, err := q.ConfirmedDeletions(ctx, sqlc.ConfirmedDeletionsParams{HostID: host, Ids: ids})
		if err != nil {
			return nil, err
		}
		for _, row := range rows {
			confirmed[row.ID] = resource.Object{"host_id": host, "environment_id": row.ID, "instance_id": row.InstanceID, "generation": row.Generation, "confirmed_at": row.DeletedAt.UTC()}
		}
	}
	proofs, err := json.Marshal(confirmed)
	if err != nil {
		return nil, err
	}
	if len(raw)+len(proofs)+32 >= 64<<10 {
		return nil, errors.New("同步响应超过兼容大小")
	}
	reply["confirmed_deletions"] = proofs
	return reply, nil
}
