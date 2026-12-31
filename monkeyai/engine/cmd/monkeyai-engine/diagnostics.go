package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math"
	"os/exec"
	"regexp"
	"strconv"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/envquery"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/lifecycle"
	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/worker"
)

func diagnostics(ctx context.Context, args []string, out, stderr io.Writer) int {
	f := flag.NewFlagSet("environment "+args[0], flag.ContinueOnError)
	f.SetOutput(stderr)
	var id string
	var follow, asJSON bool
	var query envquery.Options
	var all bool
	if args[0] != "list" {
		f.StringVar(&id, "id", "", "环境 ID")
	}
	if args[0] == "history" {
		f.BoolVar(&follow, "follow", false, "持续查看新事件")
	} else if args[0] == "list" {
		queryFlags(f, &query, false)
		f.BoolVar(&all, "all", false, "列出全部匹配环境（表格默认前 50 条，JSON 默认全部）")
		f.BoolVar(&asJSON, "json", false, "输出 JSON")
	}
	if err := f.Parse(args[1:]); err == flag.ErrHelp {
		return 0
	} else if err != nil || f.NArg() != 0 {
		return 2
	}
	if args[0] != "list" && !lifecycle.ValidEnvironmentID(id) {
		fmt.Fprintln(stderr, "需要有效的 --id")
		return 2
	}
	if args[0] == "history" {
		argv := []string{"--no-pager", "-u", "monkeyai-engine.service", "-o", "short-iso-precise", "--grep", "(?:^|[[:space:]])environment_id=" + regexp.QuoteMeta(id) + "(?:[[:space:]]|$)"}
		if follow {
			argv = append(argv, "--follow")
		}
		cmd := exec.CommandContext(ctx, "journalctl", argv...)
		cmd.Stdout = out
		cmd.Stderr = stderr
		if err := cmd.Run(); err != nil {
			fmt.Fprintln(stderr, "读取环境历史失败：", err)
			return 1
		}
		return 0
	}
	if args[0] == "list" {
		if err := query.Validate(false); err != nil {
			fmt.Fprintln(stderr, err)
			return 2
		}
		if all && (query.Limit != 0 || query.Offset != 0) {
			fmt.Fprintln(stderr, "--all 不能与分页同时使用")
			return 2
		}
		if !asJSON && !all && query.Limit == 0 {
			query.Limit = 50
		}
	}
	limit := query.Limit
	if !asJSON && limit > 0 && limit < math.MaxInt {
		query.Limit++
	}
	rows, err := worker.QueryPage(ctx, worker.SocketPath, id, query)
	if err == nil && args[0] == "status" {
		if len(rows) != 1 {
			err = errors.New("宿主未接到该环境的目标")
		} else {
			row := rows[0]
			info := struct {
				worker.Summary
				LocalPhase      lifecycle.Phase `json:"local_phase,omitempty"`
				ProviderRef     string          `json:"provider_ref,omitempty"`
				LocalGeneration int64           `json:"local_generation,omitempty"`
			}{Summary: row}
			s, e := (lifecycle.FileStore{Root: "/var/lib/monkeyai-engine/control/environments/states"}).Load(id)
			if e == nil {
				info.LocalPhase = s.Phase
				info.ProviderRef = s.ProviderRef
				info.LocalGeneration = s.Spec.Generation
			} else if !errors.Is(e, lifecycle.ErrNotFound) {
				err = e
			}
			if err == nil {
				err = json.NewEncoder(out).Encode(info)
			}
		}
	} else if err == nil && asJSON {
		err = json.NewEncoder(out).Encode(rows)
	} else if err == nil {
		more := limit > 0 && len(rows) > limit
		if more {
			rows = rows[:limit]
		}
		err = writeList(out, rows)
		if err == nil && more {
			_, err = fmt.Fprintf(out, "下一页：--offset %d --limit %d\n", query.Offset+limit, limit)
		}
	}
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	return 0
}

func writeList(out io.Writer, rows []worker.Summary) error {
	header := []string{"环境 ID", "驱动", "代次", "目标", "调度", "执行结果", "上报回执", "创建时间", "状态变更时间", "存在时长", "删除确认时间"}
	cells := make([][]string, 0, len(rows))
	for _, r := range rows {
		ack := "否"
		if r.Acknowledged {
			ack = "是"
		}
		cells = append(cells, []string{
			r.EnvironmentID, r.Driver, strconv.FormatInt(r.Generation, 10), r.Desired, r.Activity, r.Phase, ack,
			localTime(r.CreatedAt), localTime(r.UpdatedAt), elapsed(r.CreatedAt), localTime(r.ConfirmedAt),
		})
	}
	return writeTable(out, header, cells)
}
