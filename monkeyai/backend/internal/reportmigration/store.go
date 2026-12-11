package reportmigration

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/sys/unix"
)

type State struct {
	Version  int     `json:"version"`
	End      *string `json:"end_session"`
	Session  *string `json:"session"`
	Turn     *int    `json:"turn"`
	Checked  int64   `json:"checked"`
	Complete bool    `json:"complete"`
}

type Store struct{ Root string }

type queryer interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func (s Store) directory(ctx context.Context, pool queryer) (string, error) {
	if s.Root == "" {
		return "", fmt.Errorf("未指定迁移状态目录")
	}
	var generation string
	if err := pool.QueryRow(ctx, "SELECT reporting_generation()::text").Scan(&generation); err != nil {
		return "", err
	}
	return filepath.Join(s.Root, "migrations", "session-reporting", generation), nil
}
func load(dir string) (State, error) {
	var st State
	b, err := os.ReadFile(filepath.Join(dir, "state.json"))
	if errors.Is(err, os.ErrNotExist) {
		return st, nil
	}
	if err != nil {
		return st, err
	}
	if err = json.Unmarshal(b, &st); err != nil {
		return st, err
	}
	if st.Version != 75 || (st.Turn != nil && st.Session == nil) {
		return st, fmt.Errorf("无效的上报迁移进度文件")
	}
	return st, nil
}
func (s Store) Ready(ctx context.Context, p queryer) (bool, error) {
	dir, err := s.directory(ctx, p)
	if err != nil {
		return false, err
	}
	st, err := load(dir)
	return st.Complete, err
}
func write(dir, name string, v any) error {
	f, err := os.CreateTemp(dir, ".pending-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(v)
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err = os.Rename(f.Name(), filepath.Join(dir, name)); err != nil {
		return err
	}
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

// 数据库先提交，再在同一把宿主文件锁下落盘异常和游标。中断只会重放一个幂等批次。
func (s Store) Step(ctx context.Context, p *pgxpool.Pool, admin string, limit int) (bool, error) {
	dir, err := s.directory(ctx, p)
	if err != nil {
		return false, err
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		return false, err
	}
	lock, err := os.OpenFile(filepath.Join(dir, "worker.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return false, err
	}
	defer lock.Close()
	if err = unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB); errors.Is(err, unix.EWOULDBLOCK) {
		return false, nil
	} else if err != nil {
		return false, err
	}
	st, err := load(dir)
	if err != nil || st.Complete {
		return false, err
	}
	tx, err := p.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx)
	var ready bool
	if err = tx.QueryRow(ctx, "SELECT NOT session_turns_backfilling() AND pg_try_advisory_xact_lock(hashtextextended(current_schema() || ':reporting-facts',0))").Scan(&ready); err != nil || !ready {
		return false, err
	}
	if st.Version == 0 {
		var owner *string
		if err = tx.QueryRow(ctx, "SELECT (SELECT id::text FROM users WHERE role='admin' AND status='active' AND deleted_at IS NULL ORDER BY (lower(email)=lower($1)) DESC, joined_at,id LIMIT 1)", admin).Scan(&owner); err != nil || owner == nil {
			return false, err
		}
		if _, err = tx.Exec(ctx, "SELECT reporting_seed_catalog($1)", *owner); err != nil {
			return false, err
		}
		if err = tx.QueryRow(ctx, "SELECT (SELECT id::text FROM sessions ORDER BY id DESC LIMIT 1)").Scan(&st.End); err != nil {
			return false, err
		}
		st.Version = 75
	}
	var raw []byte
	if err = tx.QueryRow(ctx, "SELECT reporting_backfill_batch($1,$2,$3,$4)", limit, st.End, st.Session, st.Turn).Scan(&raw); err != nil {
		return false, err
	}
	var batch struct {
		Session  *string
		Turn     *int
		Count    int
		Complete bool
		Issues   []json.RawMessage
	}
	if err = json.Unmarshal(raw, &batch); err != nil {
		return false, err
	}
	if err = tx.Commit(ctx); err != nil {
		return false, err
	}
	if len(batch.Issues) > 0 {
		start := 0
		if st.Turn != nil {
			start = *st.Turn
		}
		if err = write(dir, fmt.Sprintf("issues-%s-%d.json", *batch.Session, start), batch.Issues); err != nil {
			return false, err
		}
	}
	st.Checked += int64(batch.Count)
	st.Session = batch.Session
	st.Turn = batch.Turn
	st.Complete = batch.Complete
	return !st.Complete, write(dir, "state.json", st)
}
