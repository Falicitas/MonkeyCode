package worker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/envquery"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
)

const SocketPath = "/var/lib/monkeyai-engine/control/worker.sock"

type Summary struct {
	envquery.Times
	Driver           string     `json:"driver"`
	EnvironmentID    string     `json:"environment_id"`
	Generation       int64      `json:"generation"`
	Desired          string     `json:"desired"`
	Activity         string     `json:"activity"`
	ActiveGeneration int64      `json:"active_generation,omitempty"`
	Started          *time.Time `json:"started_at,omitempty"`
	Phase            string     `json:"reported_phase,omitempty"`
	Reason           string     `json:"reason,omitempty"`
	Acknowledged     bool       `json:"acknowledged"`
}

func summarize(e entry) Summary {
	row := Summary{Times: e.timeline(), Driver: e.Target.Driver, EnvironmentID: e.Target.EnvironmentID, Generation: e.Target.Generation, Desired: string(e.Target.DesiredState), Activity: "queued", Acknowledged: e.Acknowledged}
	if e.Result != nil {
		row.Phase = e.Result.Phase
		row.Reason = e.Result.Reason
		row.Activity = "idle"
	}
	return row
}

func (s Summary) key() envquery.Key {
	status := s.Phase
	if status == "" {
		status = "queued"
	}
	return envquery.Key{ID: s.EnvironmentID, Status: status, Driver: s.Driver, Times: s.Times}
}

func (w *Worker) snapshot(id string) []Summary {
	return w.page(id, envquery.Options{})
}

func (w *Worker) page(id string, q envquery.Options) []Summary {
	w.mu.Lock()
	rows := []Summary{}
	add := func(row Summary) {
		if q.Status != "" && q.Status != row.key().Status {
			return
		}
		if j, ok := w.active[row.EnvironmentID]; ok {
			row.Activity = "applying"
			if j.inspect {
				row.Activity = "inspecting"
			}
			row.ActiveGeneration = j.generation
			started := j.started
			row.Started = &started
		}
		rows = append(rows, row)
	}
	lookup := func(id string) {
		if e, ok := w.entries[id]; ok {
			add(summarize(e))
		} else if t, ok := w.history[id]; ok {
			add(t.summary)
		}
	}
	if id != "" {
		lookup(id)
		w.mu.Unlock()
		return envquery.Page(rows, q)
	}
	// 已删除的 ID 仍可查询，只有首次收到新 ID 才需重建列表索引。
	if q.Status == "" && (q.Order == "" || q.Order == "id" || q.Order == "id:asc") {
		ids := w.listed
		if len(ids) != len(w.entries)+len(w.history) {
			ids = make([]string, 0, len(w.entries)+len(w.history))
			for key := range w.entries {
				ids = append(ids, key)
			}
			for key := range w.history {
				ids = append(ids, key)
			}
			w.mu.Unlock()
			slices.Sort(ids)
			w.mu.Lock()
			if len(ids) == len(w.entries)+len(w.history) {
				w.listed = ids
			}
		}
		ids = envquery.Page(ids, q)
		rows = make([]Summary, 0, len(ids))
		for _, key := range ids {
			lookup(key)
		}
		w.mu.Unlock()
		return rows
	}
	capacity := len(w.entries)
	if q.Status == "" || q.Status == "deleted" {
		capacity += len(w.history)
	}
	rows = make([]Summary, 0, capacity)
	for _, e := range w.entries {
		add(summarize(e))
	}
	if q.Status == "" || q.Status == "deleted" {
		for _, t := range w.history {
			add(t.summary)
		}
	}
	w.mu.Unlock()
	return pageRows(rows, q)
}

func pageRows(rows []Summary, q envquery.Options) []Summary {
	slices.SortFunc(rows, func(a, b Summary) int { return q.Compare(a.key(), b.key()) })
	return envquery.Page(rows, q)
}

// 由已持有 service.lock 的进程启动，socket 位于宿主私有控制目录。
func (w *Worker) Diagnostics() (func(), error) {
	path := filepath.Join(filepath.Dir(w.root), "worker.sock")
	if info, err := os.Lstat(path); err == nil {
		if info.Mode()&os.ModeSocket == 0 {
			return nil, errors.New("诊断 socket 路径已被占用")
		}
		if err = os.Remove(path); err != nil {
			return nil, err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	l, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if err = os.Chmod(path, 0600); err != nil {
		l.Close()
		return nil, err
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /environments", func(wr http.ResponseWriter, r *http.Request) {
		v := r.URL.Query()
		q := envquery.Options{Status: v.Get("status"), Order: v.Get("order")}
		for name, p := range map[string]*int{"limit": &q.Limit, "offset": &q.Offset} {
			if v.Has(name) {
				n, err := strconv.Atoi(v.Get(name))
				if err != nil {
					http.Error(wr, "无效分页参数", 400)
					return
				}
				*p = n
			}
		}
		if err := q.Validate(false); err != nil {
			http.Error(wr, err.Error(), 400)
			return
		}
		rows := w.page(v.Get("id"), q)
		wr.Header().Set("X-Engine-Query", "1")
		wr.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(wr).Encode(rows); err != nil {
			slog.Warn("输出环境列表失败", "error", err)
		}
	})
	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second, WriteTimeout: 10 * time.Second}
	go func() {
		if err := srv.Serve(l); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Error("诊断接口异常退出", "error", err)
		}
	}()
	return func() { srv.Close() }, nil
}
func Query(ctx context.Context, path, id string) ([]Summary, error) {
	return QueryPage(ctx, path, id, envquery.Options{})
}

func QueryPage(ctx context.Context, path, id string, opts envquery.Options) ([]Summary, error) {
	if err := opts.Validate(false); err != nil {
		return nil, err
	}
	tr := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", path)
	}}
	defer tr.CloseIdleConnections()
	client := http.Client{Transport: tr, Timeout: 10 * time.Second}
	req, err := http.NewRequestWithContext(ctx, "GET", "http://localhost/environments", nil)
	if err != nil {
		return nil, err
	}
	q := req.URL.Query()
	q.Set("id", id)
	q.Set("limit", strconv.Itoa(opts.Limit))
	q.Set("offset", strconv.Itoa(opts.Offset))
	q.Set("status", opts.Status)
	q.Set("order", opts.Order)
	req.URL.RawQuery = q.Encode()
	res, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("无法连接宿主引擎诊断接口: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("查询环境失败: HTTP %d", res.StatusCode)
	}
	var rows []Summary
	if err := json.NewDecoder(res.Body).Decode(&rows); err != nil {
		return nil, err
	}
	if res.Header.Get("X-Engine-Query") == "1" {
		return rows, nil
	}

	// 旧服务只返回调度摘要。按已有字段排序时，先分页再读取当前页的本地命令。
	rows = slices.DeleteFunc(rows, func(r Summary) bool { return opts.Status != "" && opts.Status != r.key().Status })
	field, _, _ := strings.Cut(opts.Order, ":")
	pageFirst := field == "" || field == "id" || field == "status"
	if pageFirst {
		rows = pageRows(rows, opts)
	}
	root := filepath.Join(filepath.Dir(path), "commands")
	for i := range rows {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		rows[i].fillLegacy(root)
	}
	if !pageFirst {
		rows = pageRows(rows, opts)
	}
	return rows, nil
}

func (r *Summary) fillLegacy(root string) {
	if !lifecycle.ValidEnvironmentID(r.EnvironmentID) {
		return
	}
	e, err := readEntry(filepath.Join(root, r.EnvironmentID+".json"))
	if err != nil || e.Target.Generation != r.Generation || string(e.Target.DesiredState) != r.Desired {
		return
	}
	if r.Driver == "" {
		r.Driver = e.Target.Driver
	}
	// 守护进程可能正在发布本代的新结果，不能把新时间拼到旧状态上。
	if r.Driver == e.Target.Driver && e.Acknowledged == r.Acknowledged && summarize(e).Phase == r.Phase && r.Times == (envquery.Times{}) {
		r.Times = e.timeline()
	}
}
