package identity

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/audit"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/directory"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/member"
	"github.com/jackc/pgx/v5"
)

type directoryState struct {
	ID       string           `json:"id"`
	Revision int64            `json:"revision"`
	Enabled  bool             `json:"enabled"`
	Config   directory.Config `json:"config"`
	secret   []byte
}
type ldapQuery interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func loadDirectory(ctx context.Context, db ldapQuery, lock string) (v directoryState, e error) {
	var raw []byte
	e = db.QueryRow(ctx, "SELECT id,revision,enabled,config,secret FROM ldap_connections WHERE singleton "+lock).Scan(&v.ID, &v.Revision, &v.Enabled, &raw, &v.secret)
	if e == nil {
		v.Config, e = directory.StoredConfig(raw)
	}
	return
}
func (s *Service) WithDirectory(dir string) *Service { s.ldapDir = dir; return s }
func (s *Service) directoryEntry(ctx context.Context, v directoryState, value string, byID bool, pass *string) (directory.Entry, error) {
	secret, e := directory.Open(s.ldapDir, v.secret)
	if e != nil {
		return directory.Entry{}, errors.New("目录凭据不可用")
	}
	return v.Config.Lookup(ctx, secret, value, byID, pass)
}

type ldapLimit struct {
	mu     sync.Mutex
	counts map[string]int
	end    time.Time
}

func (l *ldapLimit) allow(now time.Time, ip, login string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !now.Before(l.end) {
		l.end = now.Add(time.Minute)
		l.counts = map[string]int{}
	}
	addr := "ip:" + ip
	account := "account:" + strings.ToLower(login)
	if len(l.counts) > 20000 || l.counts[addr] >= 120 || l.counts[account] >= 8 {
		return false
	}
	l.counts[addr]++
	l.counts[account]++
	return true
}
func (s *Service) ldapLogin(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var in struct{ Username, Password string }
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&in) != nil || len(in.Username) > 256 || len(in.Password) > 1024 {
		writeError(ctx, w, 400, "invalid_request", "请求格式无效")
		return
	}
	in.Username = strings.TrimSpace(in.Username)
	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	if !s.ldapLimit.allow(s.now(), ip, in.Username) {
		writeError(ctx, w, 429, "rate_limited", "尝试过于频繁，请稍后重试")
		return
	}
	v, e := loadDirectory(ctx, s.db, "")
	if e != nil || !v.Enabled {
		writeError(ctx, w, 403, "method_disabled", "企业目录登录不可用")
		return
	}
	entry, e := s.directoryEntry(ctx, v, in.Username, false, &in.Password)
	in.Password = ""
	var u User
	if e == nil {
		u, e = s.directoryMember(ctx, v, entry, strings.Contains(r.URL.Path, "/admin/"))
	}
	if e != nil {
		if !errors.Is(e, directory.ErrDenied) {
			slog.With("error", e).WarnContext(ctx, "目录登录失败")
		}
		writeError(ctx, w, 401, "invalid_credentials", "账号不可用，请核对凭据或联系管理员")
		return
	}
	s.loginSession(w, r, u, "ldap", "")
}
func (s *Service) directoryMember(ctx context.Context, v directoryState, entry directory.Entry, admin bool) (u User, err error) {
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		state, e := loadDirectory(ctx, tx, "FOR SHARE")
		if e != nil {
			return e
		}
		if !state.Enabled || state.Revision != v.Revision {
			return directory.ErrDenied
		}
		if _, e = tx.Exec(ctx, "SELECT pg_advisory_xact_lock(741211)"); e != nil {
			return e
		}
		var id string
		e = tx.QueryRow(ctx, `SELECT user_id FROM user_identities WHERE provider='ldap' AND issuer=$1 AND provider_subject=$2 AND deleted_at IS NULL`, v.ID, entry.Subject).Scan(&id)
		if errors.Is(e, pgx.ErrNoRows) {
			if admin || (!state.Config.Auto && !state.Config.AutoBind) || entry.Subject == "" || !validEmail(entry.Email) {
				return directory.ErrDenied
			}
			id, e = s.firstDirectoryMember(ctx, tx, state, entry)
			if e != nil {
				return e
			}
		} else if e != nil {
			return e
		}
		u, e = readProfileUser(ctx, sqlc.New(tx), id)
		if e != nil {
			return e
		}
		if u.Status != "active" || admin && u.Role != "admin" {
			return directory.ErrDenied
		}
		_, e = tx.Exec(ctx, "UPDATE user_identities SET directory_valid_until=now()+interval '15 minutes' WHERE provider='ldap' AND user_id=$1 AND deleted_at IS NULL", id)
		return e
	})
	return
}
func (s *Service) firstDirectoryMember(ctx context.Context, tx pgx.Tx, state directoryState, entry directory.Entry) (string, error) {
	candidate, err := sqlc.New(tx).LockDirectoryLinkCandidate(ctx, entry.Email)
	if err == nil {
		if !state.Config.AutoBind || !entry.UniqueEmail || !candidate.Eligible {
			return "", directory.ErrDenied
		}
		id := candidate.ID
		return id, convertDirectoryMember(ctx, tx, id, id, state.ID, entry.Email, entry, "email")
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	if !state.Config.Auto {
		return "", directory.ErrDenied
	}
	creator, ok := s.writer.(interface {
		CreateDirectoryUser(context.Context, pgx.Tx, string, string) (member.User, error)
	})
	if !ok {
		return "", member.ErrWriterUnavailable
	}
	u, err := creator.CreateDirectoryUser(ctx, tx, entry.Name, entry.Email)
	if err != nil {
		return "", err
	}
	return u.ID, bindIdentity(ctx, tx, u.ID, state.ID, entry)
}

func bindIdentity(ctx context.Context, tx pgx.Tx, id, issuer string, p directory.Entry) error {
	_, e := tx.Exec(ctx, `INSERT INTO user_identities(user_id,provider,issuer,provider_subject,email) VALUES($1,'ldap',$2,$3,$4)`, id, issuer, p.Subject, p.Email)
	return e
}
func revokeDirectoryAccess(ctx context.Context, tx pgx.Tx, id, email string) error {
	q := sqlc.New(tx)
	if e := q.RevokeProfileDeviceApprovals(ctx, new(id)); e != nil {
		return e
	}
	if e := q.RevokeProfilePairings(ctx, id); e != nil {
		return e
	}
	if _, e := tx.Exec(ctx, "SELECT id FROM users WHERE id=$1 FOR UPDATE", id); e != nil {
		return e
	}
	if e := revokePasswordAccess(ctx, q, id, email); e != nil {
		return e
	}
	return q.DeleteEmailCode(ctx, sqlc.DeleteEmailCodeParams{Email: email, Purpose: "reset"})
}

// 网络故障不是账号删除的证据：拒绝过期资格，但不永久撤销授权。
func (s *Service) directoryAccess(ctx context.Context, id, method string) error {
	if s.db == nil {
		return nil
	}
	var issuer, subject string
	var fresh, enabled bool
	var revision int64
	e := s.db.QueryRow(ctx, `SELECT i.issuer,i.provider_subject,coalesce(i.directory_valid_until>now(),false),c.enabled AND c.id::text=i.issuer,c.revision FROM user_identities i CROSS JOIN ldap_connections c WHERE i.provider='ldap' AND i.user_id=$1 AND i.deleted_at IS NULL`, id).Scan(&issuer, &subject, &fresh, &enabled, &revision)
	if errors.Is(e, pgx.ErrNoRows) {
		if method == "ldap" {
			return directory.ErrDenied
		}
		return nil
	}
	if e != nil {
		return e
	}
	if !enabled || method != "" && method != "ldap" {
		return directory.ErrDenied
	}
	if fresh {
		return nil
	}
	v, e := loadDirectory(ctx, s.db, "")
	if e != nil {
		return e
	}
	if v.ID != issuer || v.Revision != revision || !v.Enabled {
		return directory.ErrDenied
	}
	entry, lookup := s.directoryEntry(ctx, v, subject, true, nil)
	if lookup != nil && !errors.Is(lookup, directory.ErrDenied) {
		return lookup
	}
	allowed := lookup == nil && entry.Subject == subject
	e = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		state, e := loadDirectory(ctx, tx, "FOR SHARE")
		if e != nil {
			return e
		}
		if state.Revision != revision {
			return directory.ErrDenied
		}
		if !allowed {
			var email string
			if e = tx.QueryRow(ctx, "SELECT email FROM users WHERE id=$1", id).Scan(&email); e != nil {
				return e
			}
			if e = revokeDirectoryAccess(ctx, tx, id, email); e != nil {
				return e
			}
			if e = audit.Write(ctx, tx, audit.Event{ActorID: id, Action: "revoke_ldap_access", Category: "security", TargetType: "user", TargetID: id, Params: map[string]string{"reason": "目录准入资格失效"}}); e != nil {
				return e
			}
		}
		tag, e := tx.Exec(ctx, `UPDATE user_identities SET directory_valid_until=CASE WHEN $4 THEN now()+interval '15 minutes' END WHERE provider='ldap' AND issuer=$1 AND provider_subject=$2 AND user_id=$3 AND deleted_at IS NULL`, issuer, subject, id, allowed)
		if e == nil && tag.RowsAffected() != 1 {
			return directory.ErrDenied
		}
		return e
	})
	if e != nil {
		return e
	}
	if !allowed {
		return directory.ErrDenied
	}
	return nil
}
