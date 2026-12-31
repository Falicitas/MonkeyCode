package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/host"
)

func TestGCOptions(t *testing.T) {
	for _, tc := range []struct {
		args  []string
		age   time.Duration
		apply bool
		ids   []string
	}{
		{nil, 168 * time.Hour, false, nil},
		{[]string{"--older-than", "24h"}, 24 * time.Hour, false, nil},
		{[]string{"--apply"}, 168 * time.Hour, true, nil},
		{[]string{"--apply=false"}, 168 * time.Hour, false, nil},
		{[]string{"--older-than", "7d", "--apply", "--id", "env-demo"}, 168 * time.Hour, true, []string{"env-demo"}},
		{[]string{"--id", "env-a", "--id=env-b"}, 168 * time.Hour, false, []string{"env-a", "env-b"}},
	} {
		opts, err := gcOptions(flag.NewFlagSet("gc", flag.ContinueOnError), tc.args)
		if err != nil || opts.Apply != tc.apply || opts.OlderThan != tc.age || !slices.Equal(opts.IDs, tc.ids) {
			t.Fatal(tc.args, opts, err)
		}
	}
	for _, apply := range []bool{false, true} {
		args := []string{"--force", "--id=env-a"}
		if apply {
			args = append(args, "--apply")
		}
		opts, err := gcOptions(flag.NewFlagSet("gc", flag.ContinueOnError), args)
		if err != nil || opts.Apply != apply || !opts.Force {
			t.Fatal(args, opts, err)
		}
	}
	for _, args := range [][]string{
		{"--status=", "--apply"}, {"--order=", "--apply"},
		{"--limit=0", "--apply"}, {"--limit=-2"}, {"--offset=-1"}, {"--offset=1", "--apply"}, {"--status=deleted", "--apply"},
		{"--status=unknown"}, {"--workers=0"}, {"--workers=9"}, {"--order=bad"}, {"--order=size:desc", "--no-size"},
		{"--yes", "--older-than=7d"}, {"--dry-run"}, {"--dry-run", "--apply"}, {"--force"}, {"--apply", "--force"},
		{"--id=env-a", "--force", "--older-than=7d"}, {"--older-than=0d"}, {"--older-than=-1h"},
		{"--older-than=999999999d"}, {"--older-than=7"}, {"--id="}, {"--id=../x"}, {"--id=env-a", "--id="}, {"7d"},
	} {
		var out, stderr bytes.Buffer
		if code := run(t.Context(), append([]string{"environment", "gc"}, args...), &out, &stderr); code != 2 || out.Len() != 0 {
			t.Fatal(args, code, out.String(), stderr.String())
		}
	}
}

func TestGCReport(t *testing.T) {
	at := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	used, free, stopped := int64(3<<30), int64(512<<20), int64(1<<30)
	total := used + stopped
	report := host.GCReport{DryRun: true, DiskUsageBytes: &total, ReclaimableBytes: &free, Environments: []host.GCResult{
		{EnvironmentID: "env-a", Driver: "gvisor", Phase: "deleted", Status: "planned", DiskUsageBytes: &used, ReclaimableBytes: &free},
		{EnvironmentID: "env-b", Driver: "firecracker", Phase: "stopped", Status: "skipped", Reason: "环境未删除", DiskUsageBytes: &stopped},
	}}
	var out bytes.Buffer
	report.Environments[0].ConfirmedAt = &at
	if err := writeGCReport(&out, report, false); err != nil {
		t.Fatal(err)
	}
	for _, s := range []string{"预跑", "--apply", "环境状态", "回收结果", "磁盘占用", "deleted", "待回收", "stopped", "跳过", "环境未删除", "3.00 GiB", "1.00 GiB", "512.00 MiB", "已统计磁盘占用：4.00 GiB"} {
		if !strings.Contains(out.String(), s) {
			t.Fatal(s, out.String())
		}
	}
	if !strings.Contains(out.String(), localTime(&at)) || !strings.Contains(out.String(), "删除确认时间") {
		t.Fatal(out.String())
	}
	out.Reset()
	if err := writeGCReport(&out, report, true); err != nil || !json.Valid(out.Bytes()) || !strings.Contains(out.String(), `"disk_usage_bytes":3221225472`) || !strings.Contains(out.String(), `"phase":"stopped"`) {
		t.Fatal(out.String(), err)
	}
	if !strings.Contains(out.String(), `"confirmed_at":"2026-01-02T03:04:05Z"`) {
		t.Fatal(out.String())
	}
	report.DiskUsageBytes, report.ReclaimableBytes = nil, nil
	out.Reset()
	if err := writeGCReport(&out, report, false); err != nil || strings.Contains(out.String(), "磁盘占用") {
		t.Fatal(out.String(), err)
	}
}

func TestListQueryFlags(t *testing.T) {
	for _, args := range [][]string{{"--order=size"}, {"--all", "--limit=1"}, {"--order=id:invalid"}, {"--limit=0"}, {"--offset=-1"}, {"--status=unknown"}} {
		var out, stderr bytes.Buffer
		if code := run(t.Context(), append([]string{"environment", "list"}, args...), &out, &stderr); code != 2 || out.Len() != 0 {
			t.Fatal(args, code, stderr.String())
		}
	}
}
