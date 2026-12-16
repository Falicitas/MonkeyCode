package runtimeupdate

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
)

func TestHostCache(t *testing.T) {
	cache, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cache = filepath.Join(cache, "runtime-cache")
	full, files := officialPackageFixture("26.1215.4")
	raw := full
	raw.Files = map[string]lifecycle.RuntimeFile{"monkeyai-runtime": full.Files["monkeyai-runtime"]}
	var downloads, preparations atomic.Int32
	var fail atomic.Bool
	newEnv := func(image string) *Manager {
		root := t.TempDir()
		if err := os.Chmod(root, 0755); err != nil {
			t.Fatal(err)
		}
		return New(root, nil).WithCache(cache, lifecycle.Spec{ImageDigest: image}).WithFetcher(func(_ context.Context, _ lifecycle.RuntimePackage, name string) (io.ReadCloser, error) {
			downloads.Add(1)
			return io.NopCloser(bytes.NewReader(files[name])), nil
		}).WithPreparer(func(_ context.Context, _, dst string, _ lifecycle.RuntimePackage, _ []string) (lifecycle.RuntimePackage, error) {
			preparations.Add(1)
			if fail.Load() {
				return full, errors.New("准备失败")
			}
			for _, name := range []string{"ohmyagent", "bundle.json", "LICENSES.txt"} {
				if err := os.WriteFile(filepath.Join(dst, name), files[name], 0755); err != nil {
					return full, err
				}
			}
			return full, nil
		})
	}
	start := func(m *Manager) string {
		t.Helper()
		if err := m.Update(t.Context(), raw); err != nil {
			t.Fatal(err)
		}
		if got, err := m.Current(); err != nil || got.Version != raw.Version {
			t.Fatal(got, err)
		}
		return filepath.Join(m.root, directory, "releases", raw.Version)
	}
	first, second := newEnv("image-a"), newEnv("image-a")
	done := make(chan error, 2)
	for _, m := range []*Manager{first, second} {
		go func() { done <- m.Update(t.Context(), raw) }()
	}
	for range 2 {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	if downloads.Load() != 1 || preparations.Load() != 1 {
		t.Fatal("同一发行并发重复准备", downloads.Load(), preparations.Load())
	}
	dir := start(first)
	if err := os.WriteFile(filepath.Join(dir, "ohmyagent"), []byte("changed"), 0755); err != nil {
		t.Fatal(err)
	}
	for _, m := range []*Manager{second, newEnv("image-a")} {
		got, err := os.ReadFile(filepath.Join(start(m), "ohmyagent"))
		if err != nil || !bytes.Equal(got, files["ohmyagent"]) {
			t.Fatal("环境间程序未隔离", err)
		}
	}
	if downloads.Load() != 1 || preparations.Load() != 1 {
		t.Fatal("缓存命中仍下载或准备")
	}
	agents, err := filepath.Glob(filepath.Join(cache, "*", "ohmyagent"))
	if err != nil || len(agents) != 1 {
		t.Fatal(agents, err)
	}
	damaged := bytes.Clone(files["ohmyagent"])
	damaged[len(damaged)-1] ^= 1
	if err := os.WriteFile(agents[0], damaged, 0755); err != nil {
		t.Fatal(err)
	}
	fail.Store(true)
	retry := newEnv("image-a")
	if err := retry.Update(t.Context(), raw); err == nil {
		t.Fatal("接受损坏缓存")
	}
	if got, err := retry.Current(); err != nil || got.Version != "" {
		t.Fatal("准备失败后错误激活", got, err)
	}
	fail.Store(false)
	start(retry)
	start(newEnv("image-a"))
	if downloads.Load() != 3 || preparations.Load() != 3 {
		t.Fatal("损坏重建或重试异常", downloads.Load(), preparations.Load())
	}
	start(newEnv("image-b"))
	if downloads.Load() != 4 {
		t.Fatal("跨镜像复用了隔离准备结果")
	}
	changed := raw
	changed.Files = map[string]lifecycle.RuntimeFile{"monkeyai-runtime": {SHA256: strings.Repeat("f", 64), Size: raw.Files["monkeyai-runtime"].Size}}
	if err := newEnv("image-a").Update(t.Context(), changed); err == nil || downloads.Load() != 5 {
		t.Fatal("同版本更换摘要仍使用旧缓存")
	}
	start(newEnv("image-a"))
	if downloads.Load() != 5 {
		t.Fatal("换包失败影响旧缓存")
	}
	for _, image := range []string{"image-c", "image-d", "image-e"} {
		start(newEnv(image))
	}
	manifests, err := filepath.Glob(filepath.Join(cache, "*", "package.json"))
	if err != nil || len(manifests) != 4 {
		t.Fatal("未回收旧缓存", manifests, err)
	}
}
