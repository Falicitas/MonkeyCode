package driver

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/dockerapi"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/storage"
)

func (d *Driver) Collect(ctx context.Context, s lifecycle.Spec, apply bool) (storage.Collection, error) {
	if _, err := os.Lstat(d.instanceDir(s)); !errors.Is(err, os.ErrNotExist) {
		return storage.Collection{}, errors.New("容器实例控制目录仍存在或无法核对")
	}
	paths, err := d.volumes.Collect(ctx, s, apply, func(paths []string) error {
		paths = storage.ReferencePaths(s, paths)
		refs, err := ReadReferences(ctx, d.client)
		if err != nil {
			return err
		}
		if err := refs.Check(d.root, s, paths); err != nil {
			return err
		}
		return storage.CheckMounts(paths)
	})
	return storage.Collection{Paths: paths}, err
}

type containerRef struct {
	Names  []string
	Labels map[string]string
	Mounts []struct{ Source string }
}

type References struct {
	envs, names, sources map[string]bool
	ordered              []string
}

// 逐容器读取，无须把整个 Docker JSON 留在内存。截断或非数组响应一律拒绝。
func ReadReferences(ctx context.Context, client *dockerapi.Client) (*References, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	stream, err := client.Stream(ctx, "GET", "/containers/json?all=true", nil)
	if err != nil {
		return nil, err
	}
	defer stream.Close()
	return parseReferences(stream)
}

func parseReferences(reader io.Reader) (*References, error) {
	refs := &References{envs: map[string]bool{}, names: map[string]bool{}, sources: map[string]bool{}}
	dec := json.NewDecoder(reader)
	if t, err := dec.Token(); err != nil || t != json.Delim('[') {
		return nil, errors.New("无法确认 Docker 容器列表")
	}
	for dec.More() {
		var c *containerRef
		if err := dec.Decode(&c); err != nil {
			return nil, err
		}
		if c == nil {
			return nil, errors.New("无效 Docker 容器记录")
		}
		refs.add(*c)
	}
	if t, err := dec.Token(); err != nil || t != json.Delim(']') {
		return nil, errors.New("Docker 容器列表不完整")
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, errors.New("Docker 容器列表包含多余内容")
	}
	slices.Sort(refs.ordered)
	return refs, nil
}

func (refs *References) add(c containerRef) {
	refs.envs[c.Labels["io.monkeyai.environment"]] = true
	for _, name := range c.Names {
		refs.names[name] = true
	}
	for _, mount := range c.Mounts {
		if mount.Source == "" {
			continue
		}
		src := filepath.Clean(mount.Source)
		if !refs.sources[src] {
			refs.sources[src] = true
			refs.ordered = append(refs.ordered, src)
		}
	}
}

func (refs *References) Check(root string, s lifecycle.Spec, paths []string) error {
	if _, err := os.Lstat(filepath.Join(root, instanceKey(s))); !errors.Is(err, os.ErrNotExist) {
		return errors.New("容器实例控制目录仍存在或无法核对")
	}
	if refs.envs[s.EnvironmentID] || refs.names["/"+containerName(s)] || refs.names["/"+instanceKey(s)] {
		return errors.New("仍有 Docker 容器引用环境")
	}
	for _, p := range paths {
		for dir := p; ; dir = filepath.Dir(dir) {
			if refs.sources[dir] {
				return errors.New("仍有 Docker 容器引用持久卷")
			}
			if filepath.Dir(dir) == dir {
				break
			}
		}
		j, _ := slices.BinarySearch(refs.ordered, p+"/")
		if j < len(refs.ordered) && strings.HasPrefix(refs.ordered[j], p+"/") {
			return errors.New("仍有 Docker 容器引用持久卷子目录")
		}
	}
	return nil
}
