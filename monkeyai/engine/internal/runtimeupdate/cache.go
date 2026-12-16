package runtimeupdate

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/control"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/storage"
)

type hostCache struct {
	dir, imageDigest string
	log              *slog.Logger
}

func (m *Manager) WithCache(dir string, spec lifecycle.Spec) *Manager {
	m.cache = &hostCache{dir: dir, imageDigest: spec.ImageDigest, log: slog.With("environment_id", spec.EnvironmentID, "generation", spec.Generation)}
	return m
}

func (m *Manager) populate(ctx context.Context, stage string, wanted lifecycle.RuntimePackage) (lifecycle.RuntimePackage, error) {
	if m.cache == nil || m.cache.dir == "" || m.cache.imageDigest == "" {
		return m.prepareFiles(ctx, stage, wanted)
	}
	// 隔离准备在指定系统镜像中执行，不能跨镜像信任其产物。
	raw, _ := json.Marshal(wanted)
	entry := filepath.Join(m.cache.dir, control.Digest(append(raw, m.cache.imageDigest...)))
	started := time.Now()
	log := m.cache.log.With("version", wanted.Version)
	err := storage.PrivateDir(m.cache.dir)
	if err == nil {
		err = owned(m.cache.dir, true)
	}
	if err != nil {
		log.With("error", err).WarnContext(ctx, "宿主 runtime 缓存目录不可用，改为独立准备")
		return m.prepareFiles(ctx, stage, wanted)
	}
	// 允许并行命中；等到独占锁后重新检查，避免并发冷启动重复下载。
	unlock, err := control.WaitReadLock(ctx, entry+".lock")
	if err != nil {
		return wanted, err
	}
	cached, err := restore(ctx, entry, stage, wanted)
	unlock()
	if err == nil {
		log.InfoContext(ctx, "宿主 runtime 缓存命中", "elapsed", time.Since(started))
		return cached, nil
	}
	unlock, err = control.WaitLock(ctx, entry+".lock")
	if err != nil {
		return wanted, err
	}
	defer unlock()
	cached, err = restore(ctx, entry, stage, wanted)
	if err == nil {
		log.InfoContext(ctx, "宿主 runtime 缓存命中", "elapsed", time.Since(started))
		return cached, nil
	}
	if ctx.Err() != nil {
		return wanted, ctx.Err()
	}
	if !errors.Is(err, os.ErrNotExist) {
		log.With("error", err).WarnContext(ctx, "宿主 runtime 缓存校验失败，重新准备")
	}
	if err := os.RemoveAll(entry); err != nil {
		return wanted, err
	}
	release, err := m.prepareFiles(ctx, stage, wanted)
	if err != nil {
		return wanted, err
	}
	if err := publish(ctx, entry, stage, release); err != nil {
		log.With("error", err).WarnContext(ctx, "写入宿主 runtime 缓存失败")
	} else {
		pruneCache(m.cache.dir)
	}
	log.InfoContext(ctx, "宿主 runtime 缓存未命中，已完成准备", "elapsed", time.Since(started))
	return release, nil
}

func restore(ctx context.Context, entry, stage string, wanted lifecycle.RuntimePackage) (lifecycle.RuntimePackage, error) {
	if err := owned(entry, true); err != nil {
		return wanted, err
	}
	path := filepath.Join(entry, "package.json")
	if err := owned(path, false); err != nil {
		return wanted, err
	}
	info, err := os.Stat(path)
	if err != nil || info.Size() > 16<<10 {
		return wanted, errors.New("runtime 缓存清单大小无效")
	}
	raw, err := os.ReadFile(path)
	var release lifecycle.RuntimePackage
	if err != nil || json.Unmarshal(raw, &release) != nil || release.Validate() != nil || release.SingleFile() || !matchesRelease(release, wanted) {
		return wanted, errors.New("runtime 缓存与发行清单不一致")
	}
	if err := validateFiles(entry, release, false); err != nil {
		return wanted, err
	}
	err = copyRelease(ctx, entry, stage, release)
	if err == nil {
		err = validateBinaries(stage, release)
	}
	if err != nil {
		for name := range release.Files {
			_ = os.Remove(filepath.Join(stage, name))
		}
		return wanted, err
	}
	return release, nil
}

func copyRelease(ctx context.Context, src, dst string, release lifecycle.RuntimePackage) error {
	for name, expected := range release.Files {
		if err := ctx.Err(); err != nil {
			return err
		}
		f, err := os.Open(filepath.Join(src, name))
		if err != nil {
			return err
		}
		err = writeVerified(filepath.Join(dst, name), name, f, expected)
		f.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

func publish(ctx context.Context, entry, stage string, release lifecycle.RuntimePackage) error {
	tmp := entry + ".partial"
	if err := os.RemoveAll(tmp); err != nil {
		return err
	}
	if err := os.Mkdir(tmp, 0700); err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	if err := copyRelease(ctx, stage, tmp, release); err != nil {
		return err
	}
	raw, _ := json.Marshal(release)
	if err := control.Write(filepath.Join(tmp, "package.json"), raw, 0600); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return os.Rename(tmp, entry)
}

func pruneCache(dir string) {
	const keep = 4
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	var releases []os.FileInfo
	for _, e := range entries {
		if !e.IsDir() || len(e.Name()) != 64 || strings.Trim(e.Name(), "0123456789abcdef") != "" {
			continue
		}
		if info, err := e.Info(); err == nil {
			releases = append(releases, info)
		}
	}
	slices.SortFunc(releases, func(a, b os.FileInfo) int { return b.ModTime().Compare(a.ModTime()) })
	for _, info := range releases[min(keep, len(releases)):] {
		entry := filepath.Join(dir, info.Name())
		if unlock, err := control.Lock(entry + ".lock"); err == nil {
			if current, err := os.Lstat(entry); err == nil && os.SameFile(info, current) {
				_ = os.RemoveAll(entry)
			}
			unlock()
		}
	}
}
