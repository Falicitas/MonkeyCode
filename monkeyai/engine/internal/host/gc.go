package host

import (
	"context"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sync"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/control"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/envquery"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/storage"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/worker"
)

type GCOptions struct {
	envquery.Options
	NoSize    bool
	Workers   int
	IDs       []string // nil 表示全部已删除环境，显式空列表不能扩大范围。
	OlderThan time.Duration
	Apply     bool
	Force     bool
}

type GCReport struct {
	Total            int        `json:"total"`
	DryRun           bool       `json:"dry_run"`
	Force            bool       `json:"force,omitempty"`
	DiskUsageBytes   *int64     `json:"disk_usage_bytes,omitempty"`
	Cutoff           time.Time  `json:"cutoff"`
	Environments     []GCResult `json:"environments"`
	ReclaimableBytes *int64     `json:"reclaimable_bytes,omitempty"`
}

type GCResult struct {
	envquery.Times
	EnvironmentID    string          `json:"environment_id"`
	Driver           string          `json:"driver"`
	Phase            lifecycle.Phase `json:"phase"`
	DiskUsageBytes   *int64          `json:"disk_usage_bytes,omitempty"`
	Status           string          `json:"status"`
	Reason           string          `json:"reason,omitempty"`
	UsageError       string          `json:"usage_error,omitempty"`
	ReclaimableBytes *int64          `json:"reclaimable_bytes,omitempty"`
}

func GC(ctx context.Context, opts GCOptions) (GCReport, error) {
	if runtime.GOOS != "linux" || os.Geteuid() != 0 {
		return GCReport{}, errors.New("环境回收需要 Linux root")
	}
	cfg, err := loadConfig()
	if err != nil {
		return GCReport{}, err
	}
	var disks diskInventory
	return collectEnvironments(ctx, root, opts, gcOps{hostID: cfg.HostID, collect: disks.collect, usage: disks.usage})
}

// 驱动返回已核对的回收目录。正式清理不复用预跑快照。
type collectFunc func(context.Context, lifecycle.Spec, bool) (storage.Collection, error)

type gcOps struct {
	hostID  string
	collect collectFunc
	usage   func(context.Context, lifecycle.Spec) (int64, error)
}

func (opts GCOptions) Validate() error {
	if err := opts.Options.Validate(true); err != nil {
		return err
	}
	if opts.Workers < 0 || opts.Workers > 8 {
		return errors.New("--workers 必须为 1 至 8")
	}
	if opts.Apply && (opts.Status != "" || opts.Offset != 0) {
		return errors.New("--status 和 --offset 仅用于预跑")
	}
	if opts.NoSize && opts.BySize() {
		return errors.New("--no-size 不能与按大小排序同时使用")
	}
	if opts.OlderThan <= 0 {
		return errors.New("回收必须指定正保留期")
	}
	if opts.Force && len(opts.IDs) == 0 {
		return errors.New("强制回收必须指定环境 ID")
	}
	if opts.IDs != nil && len(opts.IDs) == 0 {
		return errors.New("指定的环境列表不能为空")
	}
	for _, id := range opts.IDs {
		if !lifecycle.ValidEnvironmentID(id) {
			return errors.New("环境 ID 无效")
		}
	}
	return nil
}

type gcItem struct {
	GCResult
	instance   string
	generation int64
	eligible   bool
	plan       storage.Collection
}

func (r gcItem) key() envquery.Key {
	return envquery.Key{ID: r.EnvironmentID, Driver: r.Driver, Status: string(r.Phase), Times: r.Times, Size: r.DiskUsageBytes, Reclaimable: r.ReclaimableBytes}
}

type gcScan struct {
	gcOps
	store    lifecycle.FileStore
	commands string
	cutoff   time.Time
	force    bool
	pinned   map[string]bool
}

func collectEnvironments(ctx context.Context, dir string, opts GCOptions, ops gcOps) (GCReport, error) {
	if err := opts.Validate(); err != nil {
		return GCReport{}, err
	}
	if opts.Workers == 0 {
		opts.Workers = 2
	}
	if opts.Order == "" {
		opts.Order = "confirmed_at"
	}
	g := gcScan{gcOps: ops, store: lifecycle.FileStore{Root: filepath.Join(dir, "states")}, commands: filepath.Join(filepath.Dir(dir), "commands"), cutoff: time.Now().UTC().Add(-opts.OlderThan), force: opts.Force, pinned: map[string]bool{}}
	rows, err := g.candidates(ctx, opts)
	if err != nil {
		return GCReport{}, err
	}
	report := GCReport{Total: len(rows), DryRun: !opts.Apply, Force: opts.Force, Cutoff: g.cutoff, Environments: []GCResult{}}
	// 预跑和执行共用选取逻辑，正式清理前持环境锁重新核对本地确认。
	if opts.Limit > 0 && !opts.BySize() {
		rows, err = g.metadataPage(ctx, rows, opts.Options)
		if err != nil {
			return GCReport{}, err
		}
	} else {
		err = scanGC(ctx, rows, opts.Workers, func(r *gcItem) {
			if r.eligible {
				g.check(ctx, r, false)
			}
			if opts.BySize() && (!opts.Apply || r.Status == "planned") {
				g.measure(ctx, r)
			}
		})
		if err != nil {
			return GCReport{}, err
		}
		slices.SortFunc(rows, func(a, b gcItem) int {
			if (a.Status == "planned") != (b.Status == "planned") {
				if a.Status == "planned" {
					return -1
				}
				return 1
			}
			return opts.Compare(a.key(), b.key())
		})
		rows = envquery.Page(rows, opts.Options)
	}
	if report.DryRun && !opts.NoSize {
		report.DiskUsageBytes = new(int64)
		report.ReclaimableBytes = new(int64)
		if !opts.BySize() {
			if err := scanGC(ctx, rows, opts.Workers, func(r *gcItem) { g.measure(ctx, r) }); err != nil {
				return GCReport{}, err
			}
		}
	}
	failed := 0
	for j := range rows {
		if err := ctx.Err(); err != nil {
			return report, err
		}
		row := &rows[j]
		if opts.Apply {
			row.DiskUsageBytes, row.ReclaimableBytes = nil, nil
			if row.Status == "planned" {
				g.check(ctx, row, true)
			}
		}
		if row.Status == "failed" {
			failed++
		}
		if row.DiskUsageBytes != nil {
			if *row.DiskUsageBytes > math.MaxInt64-*report.DiskUsageBytes {
				return report, errors.New("磁盘占用总量溢出")
			}
			*report.DiskUsageBytes += *row.DiskUsageBytes
			if row.ReclaimableBytes != nil {
				*report.ReclaimableBytes += *row.ReclaimableBytes
			}
		}
		report.Environments = append(report.Environments, row.GCResult)
	}
	if failed > 0 {
		return report, fmt.Errorf("%d 个环境回收检查或清理失败", failed)
	}
	return report, ctx.Err()
}

func scanGC(ctx context.Context, rows []gcItem, workers int, visit func(*gcItem)) error {
	jobs := make(chan *gcItem)
	var wg sync.WaitGroup
	for range min(workers, len(rows)) {
		wg.Go(func() {
			for row := range jobs {
				if ctx.Err() != nil {
					return
				}
				visit(row)
			}
		})
	}
send:
	for j := range rows {
		select {
		case jobs <- &rows[j]:
		case <-ctx.Done():
			break send
		}
	}
	close(jobs)
	wg.Wait()
	return ctx.Err()
}

func (g *gcScan) measure(ctx context.Context, r *gcItem) {
	if len(r.plan.Paths) > 0 || r.plan.ReleaseCapacity {
		usage, err := storage.Measure(ctx, r.plan.Paths)
		if err != nil {
			r.UsageError = err.Error()
			return
		}
		r.DiskUsageBytes = &usage.Used
		if r.Status == "planned" {
			r.ReclaimableBytes = &usage.Reclaimable
		}
		return
	}
	if r.eligible && r.Status == "skipped" {
		r.DiskUsageBytes = new(int64)
		return
	}
	state, err := g.store.Load(r.EnvironmentID)
	if err == nil && (state.Spec.InstanceID != r.instance || state.Spec.Generation != r.generation || state.Phase != r.Phase) {
		err = errors.New("环境状态已变化")
	}
	if err == nil {
		var used int64
		used, err = g.usage(ctx, state.Spec)
		if err == nil {
			r.DiskUsageBytes = &used
			return
		}
	}
	r.UsageError = err.Error()
}

func (g *gcScan) check(ctx context.Context, r *gcItem, apply bool) {
	if err := g.collectLocked(ctx, r, apply); err != nil {
		r.Status, r.Reason = "failed", err.Error()
	}
}

func (g *gcScan) collectLocked(ctx context.Context, r *gcItem, apply bool) error {
	dir := filepath.Dir(g.store.Root)
	// 与 apply、inspect 和手动销毁共用环境锁；列表快照不能作为删除依据。
	unlock, err := control.Lock(filepath.Join(dir, "locks", storage.Key(r.EnvironmentID)+".lock"))
	if err != nil {
		return err
	}
	defer unlock()
	state, err := g.store.Load(r.EnvironmentID)
	if err != nil {
		return err
	}
	s := state.Spec
	r.Phase = state.Phase
	if state.Phase != lifecycle.PhaseDeleted || state.ProviderRef != "" || s.Driver != r.Driver || s.DesiredState != lifecycle.DesiredDeleted || s.Generation != r.generation || s.InstanceID != r.instance {
		return errors.New("环境尚未完成删除或状态发生变化")
	}
	times, received, err := worker.Timeline(g.commands, s, g.hostID)
	if err != nil {
		return err
	}
	if !received || r.ConfirmedAt == nil || !r.eligible || times.ConfirmedAt == nil || !times.ConfirmedAt.Equal(*r.ConfirmedAt) {
		return errors.New("后台删除确认已变化")
	}
	if !g.force && !r.ConfirmedAt.Before(g.cutoff) {
		return errors.New("未超过保留期")
	}
	if s.Driver == "gvisor" {
		for _, v := range s.Volumes {
			if g.pinned[v.ID] {
				return fmt.Errorf("持久卷 %s 仍被未删除环境引用", v.ID)
			}
		}
	}
	plan, err := g.collect(ctx, s, apply)
	if err != nil {
		return err
	}
	r.plan = plan
	if plan.ReleaseCapacity {
		r.Reason = "仅释放残留的逻辑容量预留"
	}
	switch {
	case len(plan.Paths) == 0 && !plan.ReleaseCapacity:
		r.Status, r.Reason = "skipped", "没有待回收数据"
	case apply:
		r.Status = "collected"
	default:
		r.Status = "planned"
	}
	return nil
}
