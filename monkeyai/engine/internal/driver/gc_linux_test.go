package driver

import (
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/dockerapi"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/storage"
)

func TestCollectDockerVolumes(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("准备卷需要 Linux root")
	}
	dir := t.TempDir()
	s := sample()
	m, err := storage.New(filepath.Join(dir, "data"))
	if err != nil {
		t.Fatal(err)
	}
	mounts, err := m.Ensure(t.Context(), s)
	if err != nil {
		t.Fatal(err)
	}
	s.DesiredState = lifecycle.DesiredDeleted
	socket := filepath.Join(dir, "docker.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	var busy atomic.Bool
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/v1.47/containers/json" || r.URL.Query().Get("all") != "true" {
			t.Error(r.Method, r.URL)
			w.WriteHeader(400)
			return
		}
		if busy.Load() {
			json.NewEncoder(w).Encode([]map[string]any{{"State": "exited", "Mounts": []map[string]string{{"Source": mounts[2].Source}}}})
			return
		}
		json.NewEncoder(w).Encode([]containerRef{})
	})}
	go server.Serve(listener)
	defer server.Close()
	d := &Driver{client: dockerapi.New(socket), root: filepath.Join(dir, "instances"), volumes: m}
	defer d.Close()
	if paths, err := d.Collect(t.Context(), s, false); err != nil || len(paths.Paths) != 3 {
		t.Fatal(paths, err)
	}
	busy.Store(true)
	if _, err := d.Collect(t.Context(), s, true); err == nil {
		t.Fatal("忽略了已停止容器的引用")
	}
	for _, mount := range mounts {
		if _, err := os.Stat(mount.Source); err != nil {
			t.Fatal(err)
		}
	}
	busy.Store(false)
	if paths, err := d.Collect(t.Context(), s, true); err != nil || len(paths.Paths) != 3 {
		t.Fatal(paths, err)
	}
	if paths, err := d.Collect(t.Context(), s, true); err != nil || len(paths.Paths) != 0 {
		t.Fatal(paths, err)
	}
}
