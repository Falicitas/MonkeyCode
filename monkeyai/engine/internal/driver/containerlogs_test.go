package driver

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/standalone"
)

func TestServeRecordRetainsOriginalInvocation(t *testing.T) {
	var old serveRecord
	if err := json.Unmarshal([]byte(`{"ID":"exec","Fingerprint":"spec"}`), &old); err != nil {
		t.Fatal(err)
	}
	files := standalone.Files{Binary: "/tmp/path with spaces", Engine: "/runtime/engine"}
	normal := serveCommand(files, old.ContainerLogs)
	if normal[0] != files.Binary {
		t.Fatal("旧记录必须检查原二进制")
	}
	wrapped := serveCommand(files, true)
	if !slices.Equal(wrapped[4:], normal) {
		t.Fatal("重定向不能改变 runtime 的参数")
	}
}

func TestServeLogPassthrough(t *testing.T) {
	dir := t.TempDir()
	binary := filepath.Join(dir, "runtime with spaces")
	script := `#!/bin/sh
echo "pid=$$"
printf '%s\n' '{"token_count":42}'
printf '%09000d' 0
printf 'status=503 reason=expired_token' >&2
exit 23
`
	if err := os.WriteFile(binary, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	args := serveCommand(standalone.Files{Binary: binary, Engine: "unused"}, true)
	args[2] = strings.ReplaceAll(args[2], "/proc/1/fd/", "./")
	cmd := exec.CommandContext(t.Context(), args[0], args[1:]...)
	cmd.Dir = dir
	if raw, err := cmd.CombinedOutput(); err == nil || cmd.ProcessState.ExitCode() != 23 || len(raw) != 0 {
		t.Fatalf("未保留退出码或输出未重定向: %v, %q", err, raw)
	}
	for fd, want := range map[string]string{
		"1": "pid=" + strconv.Itoa(cmd.Process.Pid) + "\n{\"token_count\":42}\n" + strings.Repeat("0", 9000),
		"2": "status=503 reason=expired_token",
	} {
		data, err := os.ReadFile(filepath.Join(dir, fd))
		if err != nil || string(data) != want {
			t.Errorf("流 %s 未原样输出，实际 %d 字节，预期 %d 字节: %v", fd, len(data), len(want), err)
		}
	}
}

func TestContainerStdStreams(t *testing.T) {
	image := os.Getenv("MONKEYAI_TEST_LOG_IMAGE")
	if image == "" {
		t.Skip("未提供本地环境镜像")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	run := func(args ...string) string {
		t.Helper()
		out, err := exec.CommandContext(ctx, "docker", args...).CombinedOutput()
		if err != nil {
			t.Fatalf("Docker 验证失败: %v: %s", err, out)
		}
		return strings.TrimSpace(string(out))
	}
	id := run("run", "--pull=never", "-d", "--init", "--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "1000:1000", "--entrypoint", "/bin/sleep", image, "infinity")
	defer func() {
		if out, err := exec.Command("docker", "rm", "-f", id).CombinedOutput(); err != nil {
			t.Error(err, string(out))
		}
	}()
	files := standalone.Files{Binary: "/tmp/test runtime", Engine: "/tmp/engine"}
	run("exec", id, "/bin/sh", "-ec", `printf '%s
' '#!/bin/sh' 'echo serve-out' 'echo serve-err reason=expired_token >&2' > '/tmp/test runtime'; chmod 700 '/tmp/test runtime'`)
	if out := run(append([]string{"exec", id}, serveCommand(files, false)...)...); !strings.Contains(out, "serve-out") {
		t.Fatal(out)
	}
	if out := run("logs", id); out != "" {
		t.Fatal("未启用时输出进入容器日志", out)
	}
	if out := run(append([]string{"exec", id}, serveCommand(files, true)...)...); out != "" {
		t.Fatal("输出没有重定向", out)
	}
	cmd := exec.CommandContext(ctx, "docker", "logs", id)
	out, err := cmd.Output()
	if err != nil || strings.TrimSpace(string(out)) != "serve-out" {
		t.Fatal(err, string(out))
	}
	both := run("logs", id)
	if !strings.Contains(both, "serve-err reason=expired_token") {
		t.Fatal("stderr 未原样转发", both)
	}
}
