package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/host"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
)

func gcOptions(f *flag.FlagSet, args []string) (host.GCOptions, error) {
	var opts host.GCOptions
	queryFlags(f, &opts.Options, true)
	f.BoolVar(&opts.NoSize, "no-size", false, "跳过磁盘占用统计，不能按大小排序")
	f.IntVar(&opts.Workers, "workers", 2, "只读扫描并发数（1 至 8）；实际回收始终串行")
	f.BoolVar(&opts.Apply, "apply", false, "永久回收符合条件的数据；不指定 --id 时处理本机全部符合条件的环境")
	f.BoolVar(&opts.Force, "force", false, "仅对 --id 指定且已确认删除的环境跳过保留期；仍需 --apply 才执行")
	f.Func("id", "仅处理指定环境 ID，可重复传入以选择多个环境", func(id string) error {
		if !lifecycle.ValidEnvironmentID(id) {
			return errors.New("环境 ID 无效")
		}
		opts.IDs = append(opts.IDs, id)
		return nil
	})
	f.Func("older-than", "删除确认后的保留期，例如 7d 或 48h（默认 7d）", func(value string) error {
		if days, ok := strings.CutSuffix(value, "d"); ok {
			n, err := strconv.ParseUint(days, 10, 32)
			if err != nil {
				return errors.New("天数必须是正整数")
			}
			value = strconv.FormatUint(n*24, 10) + "h"
		}
		duration, err := time.ParseDuration(value)
		if err != nil || duration <= 0 {
			return errors.New("保留期必须是有效正时长")
		}
		opts.OlderThan = duration
		return nil
	})
	if err := f.Parse(args); err != nil {
		return opts, err
	}
	if f.NArg() != 0 {
		return opts, errors.New("gc 不接受位置参数，指定环境请使用 --id")
	}
	if opts.Force && (len(opts.IDs) == 0 || opts.OlderThan != 0) {
		return opts, errors.New("--force 必须指定 --id，且不能与 --older-than 同时使用")
	}
	if opts.OlderThan == 0 {
		opts.OlderThan = 7 * 24 * time.Hour
	}
	if opts.Workers == 0 {
		return opts, errors.New("--workers 必须为 1 至 8")
	}
	return opts, opts.Validate()
}

func writeGCReport(out io.Writer, report host.GCReport, asJSON bool) error {
	if asJSON {
		return json.NewEncoder(out).Encode(report)
	}
	if report.Force {
		if _, err := fmt.Fprintln(out, "强制模式：仅跳过指定环境的保留期，不跳过删除确认与占用检查。"); err != nil {
			return err
		}
	}
	if report.DryRun {
		if _, err := fmt.Fprintln(out, "预跑：未删除数据。确认后加 --apply 执行。"); err != nil {
			return err
		}
	}
	header := []string{"环境 ID", "驱动", "环境状态", "状态变更时间", "删除确认时间", "已确认时长", "磁盘占用", "预计可回收", "回收结果", "原因"}
	rows := make([][]string, 0, len(report.Environments))
	statuses := map[string]string{"planned": "待回收", "skipped": "跳过", "failed": "失败", "collected": "已回收"}
	for _, row := range report.Environments {
		var used, free string
		if report.DiskUsageBytes != nil {
			used, free = gcSize(row.DiskUsageBytes), gcSize(row.ReclaimableBytes)
		}
		reason := row.Reason
		if row.UsageError != "" {
			reason = strings.TrimPrefix(reason+"；占用未统计："+row.UsageError, "；")
		}
		rows = append(rows, []string{
			row.EnvironmentID, row.Driver, string(row.Phase), localTime(row.UpdatedAt),
			localTime(row.ConfirmedAt), elapsed(row.ConfirmedAt), used, free, statuses[row.Status],
			strings.Join(strings.Fields(reason), " "),
		})
	}
	if err := writeTable(out, header, rows); err != nil {
		return err
	}
	if report.DiskUsageBytes != nil {
		_, err := fmt.Fprintf(out, "已统计磁盘占用：%s，预计可回收：%s\n", gcSize(report.DiskUsageBytes), gcSize(report.ReclaimableBytes))
		return err
	}
	return nil
}

func gcSize(n *int64) string {
	if n == nil {
		return ""
	}
	if *n < 1024 {
		return fmt.Sprintf("%d B", *n)
	}
	size := float64(*n)
	units := [...]string{"KiB", "MiB", "GiB", "TiB", "PiB", "EiB"}
	for _, unit := range units {
		size /= 1024
		if size < 1024 {
			return fmt.Sprintf("%.2f %s", size, unit)
		}
	}
	return fmt.Sprintf("%d B", *n)
}
