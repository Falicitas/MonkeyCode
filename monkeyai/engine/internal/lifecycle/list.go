package lifecycle

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
)

func (s FileStore) List() ([]State, error) {
	states := []State{}
	err := s.Walk(context.Background(), func(state State) error { states = append(states, state); return nil })
	if err != nil {
		return nil, err
	}
	return states, nil
}

// 逐条验证而不保留所有执行规格；已删除的历史记录不占用活动环境名额。
func (s FileStore) Walk(ctx context.Context, visit func(State) error) error {
	entries, err := os.ReadDir(s.Root)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	resolved, err := filepath.EvalSymlinks(s.Root)
	if err != nil || resolved != s.Root {
		return errors.New("环境状态目录不可安全核对")
	}
	active := 0
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		if filepath.Ext(entry.Name()) != ".json" {
			continue
		}
		state, err := s.Load(strings.TrimSuffix(entry.Name(), ".json"))
		if err != nil {
			return err
		}
		if state.Phase != PhaseDeleted {
			active++
			if active > 10000 {
				return errors.New("未删除环境数量超过限制")
			}
		}
		if err := visit(state); err != nil {
			return err
		}
	}
	return nil
}
