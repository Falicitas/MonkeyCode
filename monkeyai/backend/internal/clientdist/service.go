package clientdist

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/clientdist/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/enginehost"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed official.json
var official json.RawMessage

const vendor = "https://release.monkeycode-ai.com/public/monkeyai/"
const publicObjects = "/client-objects/"
const clientDownloads = "/client-dl/"

type Uploads interface {
	WithClientUpload(context.Context, string, string, bool, func(pgx.Tx, io.ReaderAt, int64, string) error) error
}
type Service struct {
	db              *pgxpool.Pool
	uploads         Uploads
	public, keyfile string
}

func New(db *pgxpool.Pool, uploads Uploads, public, stateDir string) *Service {
	if stateDir == "" {
		stateDir = "data/runtime"
	}
	return &Service{db, uploads, public, filepath.Join(stateDir, "client-dist.key")}
}

type State struct {
	Mode        string      `json:"mode"`
	Destination Destination `json:"destination"`
	Revision    int64       `json:"revision"`
	Active      string      `json:"active"`
	Previous    string      `json:"previous"`
	Version     string      `json:"version"`
	HasSecret   bool        `json:"has_secret"`
	activeKind  string
	secret      []byte
}

func (s *Service) state(ctx context.Context) (State, error) {
	var v State
	row, err := sqlc.New(s.db).ReadState(ctx)
	if err != nil {
		return v, err
	}
	v = State{Mode: row.Mode, Revision: row.Revision, Active: row.ActiveID, Previous: row.PreviousID, Version: row.Version, secret: row.Secret}
	err = json.Unmarshal(row.Destination, &v.Destination)
	v.activeKind = s.releaseKind(v.Destination, row.ActiveKind, row.ActiveRoot, row.ActiveID)
	v.HasSecret = len(v.secret) > 0
	return v, err
}
func (s *Service) storage(v State) (*store, error) {
	var secret []byte
	if v.Destination.Kind == "oss" {
		key, e := enginehost.EnrollmentKey(s.keyfile)
		if e != nil {
			return nil, e
		}
		a, e := crypt(key)
		if e != nil {
			return nil, e
		}
		secret, e = a.Open(nil, nil, v.secret, secretBinding(v.Destination))
		if e != nil {
			return nil, e
		}
	}
	return newStore(v.Destination, string(secret), s.public)
}

type storageInput struct {
	Destination Destination `json:"destination"`
	Secret      string      `json:"secret"`
	Revision    int64       `json:"revision"`
}

func (s *Service) saveStorage(ctx context.Context, input storageInput, actor string) error {
	if _, _, e := input.Destination.resolve(); e != nil {
		return resource.Invalid(e.Error()).WithCause(e)
	}
	var enc []byte
	if input.Destination.Kind == "oss" {
		if input.Secret != "" {
			key, e := enginehost.EnrollmentKey(s.keyfile)
			if e != nil {
				return e
			}
			a, e := crypt(key)
			if e != nil {
				return e
			}
			enc = a.Seal(nil, nil, []byte(input.Secret), secretBinding(input.Destination))
		} else {
			v, e := s.state(ctx)
			if e != nil {
				return e
			}
			if !v.HasSecret || (v.Destination != input.Destination && v.Destination.forForm() != input.Destination) {
				return resource.Invalid("修改 OSS 目标时请重新输入密钥")
			}
			input.Destination = v.Destination // 复用密文时保留原始密钥绑定。
			enc = v.secret
		}
	}
	raw, e := json.Marshal(struct {
		Destination Destination `json:"destination"`
		Secret      []byte      `json:"secret,omitempty"`
	}{input.Destination, enc})
	if e != nil {
		return e
	}
	cmd, e := sqlc.New(s.db).SaveStorage(ctx, sqlc.SaveStorageParams{Config: raw, Actor: actor, Revision: input.Revision})
	if e == nil && cmd != 1 {
		return resource.Conflict
	}
	return e
}
func respond(w http.ResponseWriter, r *http.Request, data any, err error) {
	w.Header().Set("Cache-Control", "no-store")
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, 200, data)
}
func (s *Service) instanceRoot() string {
	if root := os.Getenv("MONKEYAI_CLIENT_DOWNLOAD_ROOT"); root != "" {
		return root
	}
	return strings.TrimRight(s.public, "/") + publicObjects
}

// 历史包没有来源标记，只有一个可信根地址完整匹配时才允许同源自动发布。
func (s *Service) releaseKind(d Destination, kind, root, id string) string {
	if kind != "" {
		return kind
	}
	instance := s.instanceRoot()
	matchInstance := validEndpoint(instance, true) && strings.HasSuffix(instance, "/") && root == instance+id+"/"
	oss, _, err := d.resolve()
	matchOSS := err == nil && oss.Kind == "oss" && root == oss.Root+id+"/"
	if matchInstance == matchOSS {
		return "unknown"
	}
	if matchInstance {
		return "instance"
	}
	return "oss"
}

func (s *Service) distribution(ctx context.Context) (resource.Object, error) {
	v, err := sqlc.New(s.db).ReadDistribution(ctx)
	if err != nil {
		return nil, err
	}
	var d Destination
	if err := json.Unmarshal(v.Destination, &d); err != nil {
		return nil, err
	}
	var releases []resource.Object
	if err := json.Unmarshal(v.Releases, &releases); err != nil {
		return nil, err
	}
	for _, r := range releases {
		r["storage_kind"] = s.releaseKind(d, r.String("storage_kind"), r.String("root_url"), r.String("id"))
		delete(r, "root_url")
	}
	return resource.Object{
		"mode": v.Mode, "revision": v.Revision, "active": v.ActiveID, "previous": v.PreviousID,
		"version": v.Version, "storage_kind": d.Kind, "releases": releases,
	}, nil
}

func (s *Service) RegisterAdmin(r chi.Router) {
	r.Route("/settings/object-storage", func(r chi.Router) {
		r.Get("/", func(w http.ResponseWriter, r *http.Request) {
			v, e := s.state(r.Context())
			respond(w, r, resource.Object{"destination": v.Destination.forForm(), "has_secret": v.HasSecret, "revision": v.Revision}, e)
		})
		r.Put("/", func(w http.ResponseWriter, r *http.Request) {
			var v storageInput
			e := resource.Decode(w, r, &v)
			if e == nil {
				actor, _ := identity.UserFromContext(r.Context())
				e = s.saveStorage(r.Context(), v, actor.ID)
			}
			respond(w, r, struct{}{}, e)
		})
		r.Post("/test", func(w http.ResponseWriter, r *http.Request) {
			v, e := s.state(r.Context())
			if e != nil {
				logging.Bind(r.Context(), slog.String("module", "clientdist"), slog.String("phase", "load_storage_config"))
				respond(w, r, nil, (&resource.Error{Status: http.StatusInternalServerError, Code: "client_storage_load"}).WithCause(e))
				return
			} else {
				var dest *store
				dest, e = s.storage(v)
				if e == nil {
					e = dest.probe(r.Context())
				} else {
					e = storageFailure(r.Context(), "storage_config", "client_storage_config", e, 0)
				}
			}
			respond(w, r, struct{}{}, e)
		})
	})
	r.Route("/client-distribution", func(r chi.Router) {
		r.Get("/", func(w http.ResponseWriter, r *http.Request) {
			v, e := s.distribution(r.Context())
			respond(w, r, v, e)
		})
		r.Patch("/mode", func(w http.ResponseWriter, r *http.Request) {
			var input struct {
				Mode     string `json:"mode"`
				Target   string `json:"target"`
				Revision int64  `json:"revision"`
			}
			e := resource.Decode(w, r, &input)
			if e == nil {
				if input.Target != "" {
					if input.Mode != "offline" {
						e = resource.Invalid("官方更新源不接受指定版本")
					} else {
						e = s.selectRelease(r.Context(), input.Revision, input.Target, true)
					}
				} else if input.Mode != "online" && input.Mode != "offline" {
					e = resource.Invalid("更新模式无效")
				} else {
					var n int64
					n, e = sqlc.New(s.db).SaveMode(r.Context(), sqlc.SaveModeParams{Mode: input.Mode, Revision: input.Revision})
					if pgErr, ok := errors.AsType[*pgconn.PgError](e); ok && pgErr.ConstraintName == "client_distribution_offline_requires_release" {
						e = resource.Invalid("请先上传并发布客户端资源包，再切换到离线源").WithCause(e)
					} else if e == nil && n != 1 {
						e = resource.Conflict
					}
				}
			}
			respond(w, r, struct{}{}, e)
		})
		r.Post("/preview", s.importer(false))
		r.Post("/publish", s.importer(true))
		r.Post("/rollback", func(w http.ResponseWriter, r *http.Request) {
			var v struct {
				Revision int64  `json:"revision"`
				Target   string `json:"target"`
			}
			e := resource.Decode(w, r, &v)
			if e == nil {
				e = s.selectRelease(r.Context(), v.Revision, v.Target, false)
			}
			respond(w, r, struct{}{}, e)
		})
		r.Delete("/releases/{id}", func(w http.ResponseWriter, r *http.Request) {
			id := chi.URLParam(r, "id")
			revision, err := strconv.ParseInt(r.URL.Query().Get("revision"), 10, 64)
			if err == nil {
				err = uuid.Validate(id)
			}
			if err != nil || revision < 1 {
				respond(w, r, nil, resource.Invalid("无效的客户端包或修订号").WithCause(err))
				return
			}
			n, err := sqlc.New(s.db).DeleteRelease(r.Context(), sqlc.DeleteReleaseParams{Target: id, Revision: revision})
			if err == nil && n != 1 {
				err = resource.Conflict
			}
			respond(w, r, struct{}{}, err)
		})
	})
}

// 旧客户端不传目标时仍回退到上一版本。显式选择更新源时，一并切换分发模式。
func (s *Service) selectRelease(ctx context.Context, revision int64, target string, switchSource bool) error {
	if target != "" {
		if err := uuid.Validate(target); err != nil {
			return resource.Invalid("无效的客户端包").WithCause(err)
		}
	}
	n, err := sqlc.New(s.db).SelectRelease(ctx, sqlc.SelectReleaseParams{Revision: revision, Target: target, SwitchSource: switchSource})
	if err == nil && n != 1 {
		return resource.Conflict
	}
	return err
}

func (s *Service) importer(publish bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		var in struct {
			Upload      string `json:"upload_id"`
			Destination string `json:"destination"`
			SHA         string `json:"package_sha256"`
			Revision    int64  `json:"revision"`
		}
		if e := resource.Decode(w, r, &in); e != nil {
			respond(w, r, nil, e)
			return
		}
		actor, ok := identity.UserFromContext(ctx)
		if !ok || actor.Role != "admin" {
			respond(w, r, nil, resource.NotFound)
			return
		}
		st, e := s.state(ctx)
		if e != nil {
			respond(w, r, nil, e)
			return
		}
		if publish && st.Revision != in.Revision {
			respond(w, r, nil, resource.Conflict)
			return
		}
		// 单次发布可选用实例存储，保留已配置的外部存储及其加密凭据。
		switch in.Destination {
		case "":
		case "instance":
			st.Destination = Destination{Kind: "instance"}
		case "oss":
			if st.Destination.Kind != "oss" || !st.HasSecret {
				respond(w, r, nil, resource.Invalid("请先配置外部对象存储"))
				return
			}
		default:
			respond(w, r, nil, resource.Invalid("无效的发布存储"))
			return
		}
		var out resource.Object
		e = s.uploads.WithClientUpload(ctx, in.Upload, actor.ID, publish, func(tx pgx.Tx, reader io.ReaderAt, size int64, sha string) error {
			if publish && (in.SHA == "" || in.SHA != sha) {
				return resource.Invalid("请先预览并确认同一资源包")
			}
			p, e := Parse(ctx, reader, size)
			if e != nil {
				return resource.Invalid(e.Error()).WithCause(e)
			}
			m := p.Manifest
			out = resource.Object{"publisher_id": m.Publisher, "release_id": m.Release, "version": m.Dist.Version, "targets": m.Dist.Targets, "oem_profile": m.Dist.OEM, "package_sha256": sha, "revision": st.Revision, "destination": st.Destination.Kind}
			if !publish {
				return nil
			}
			var conflict bool
			conflict, e = sqlc.New(tx).ReleaseConflict(ctx, sqlc.ReleaseConflictParams{Publisher: m.Publisher, ReleaseID: m.Release, Digest: m.SHA})
			if e != nil {
				return e
			}
			if conflict {
				return resource.Invalid("发布标识已用于其他内容")
			}
			dst, e := s.storage(st)
			if e != nil {
				return storageFailure(ctx, "storage_config", "client_storage_config", e, 0)
			}
			if e = dst.probe(ctx); e != nil {
				return e
			}
			id := resource.ID()
			root := dst.root + id + "/"
			var written []string
			clean := func() {
				c, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
				defer cancel()
				for _, k := range written {
					if err := dst.remove(c, k); err != nil {
						slog.With("error", err, "release", id).WarnContext(c, "回收未发布文件失败")
					}
				}
			}
			if e = dst.upload(ctx, id, p, func(key string) { written = append(written, key) }); e != nil {
				clean()
				return e
			}
			links := p.Downloads(root)
			downloads, _ := json.Marshal(links)
			targets, _ := json.Marshal(m.Dist.Targets)
			e = sqlc.New(tx).InsertRelease(ctx, sqlc.InsertReleaseParams{ID: id, Publisher: m.Publisher, ReleaseID: m.Release, Digest: m.SHA, Version: m.Dist.Version, RootUrl: root, Downloads: downloads, Targets: targets, ActorID: actor.ID, StorageKind: st.Destination.Kind})
			if e == nil {
				out["active"], e = sqlc.New(tx).PublishRelease(ctx, sqlc.PublishReleaseParams{Release: id, Revision: st.Revision, ActiveKind: st.activeKind})
				if errors.Is(e, pgx.ErrNoRows) {
					e = resource.Conflict
				}
			}
			if e != nil {
				clean()
				return e
			}
			out["id"] = id
			out["mode"] = st.Mode
			out["revision"] = st.Revision + 1
			return nil
		})
		respond(w, r, out, e)
	}
}
func (s *Service) source(ctx context.Context) (mode, root string, err error) {
	row, err := sqlc.New(s.db).Source(ctx)
	mode, root = row.Mode, row.Root
	return
}
func (s *Service) Updates(ctx context.Context) (any, error) {
	mode, root, e := s.source(ctx)
	if e != nil {
		return nil, e
	}
	if mode == "online" {
		root = vendor
	} else if root != "" && validEndpoint(s.public, true) {
		root = strings.TrimRight(s.public, "/") + clientDownloads
	}
	feeds := map[string]string{}
	if root != "" {
		feeds = map[string]string{"desktop": root + "desktop/", "mobile": root + "mobile/", "runtime": root + "desktop/runtime/"}
	}
	return resource.Object{"mode": mode, "feed_urls": feeds}, nil
}
func (s *Service) RegisterPublic(r chi.Router) {
	r.Get("/downloads.json", func(w http.ResponseWriter, r *http.Request) {
		raw, e := sqlc.New(s.db).Downloads(r.Context(), sqlc.DownloadsParams{Official: official, Prefix: clientDownloads})
		v := json.RawMessage(raw)
		respond(w, r, v, e)
	})
	redirect := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		name, ok := strings.CutPrefix(r.URL.Path, publicObjects)
		if !ok {
			name = strings.TrimPrefix(r.URL.Path, clientDownloads)
		}
		if !safeName(name) || (!strings.HasPrefix(name, "desktop/") && !strings.HasPrefix(name, "mobile/")) {
			resource.Fail(r.Context(), w, resource.NotFound)
			return
		}
		mode, root, e := s.source(r.Context())
		if e != nil {
			respond(w, r, nil, e)
			return
		}
		if mode != "offline" || root == "" {
			resource.Fail(r.Context(), w, resource.NotFound)
			return
		}
		u, _ := url.Parse(root)
		u.Path += name
		http.Redirect(w, r, u.String(), http.StatusTemporaryRedirect)
	}
	r.Get(publicObjects+"*", redirect)
	r.Head(publicObjects+"*", redirect)
	r.Get(clientDownloads+"*", redirect)
	r.Head(clientDownloads+"*", redirect)
}
