package main

import (
	"bytes"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/worker"
)

func TestTableTerminalWidth(t *testing.T) {
	var out bytes.Buffer
	err := writeTable(&out, []string{"环境 ID", "驱动", "代次", "后台确认", "时间"}, [][]string{
		{"a", "gvisor", "5", "是", ""},
		{"环境二", "", "11", "否", ""},
	})
	// 每列起点为第 1、10、18、24 格，不能把中文计成一格。
	want := "环境 ID  驱动    代次  后台确认\n" +
		"a        gvisor  5     是\n" +
		"环境二   —       11    否\n"
	if err != nil || out.String() != want {
		t.Fatalf("列宽不符：%q, %v", out.String(), err)
	}
	if cellWidth("Ａ中e\u0301") != 5 {
		t.Fatal("全角或组合字符宽度错误")
	}
}

func TestLegacyListColumns(t *testing.T) {
	rows := []worker.Summary{
		{EnvironmentID: "03abfc6d-3156-4fe9-a9cb-5d455c8e8265", Driver: "gvisor", Generation: 5, Desired: "stopped", Activity: "idle", Phase: "stopped", Acknowledged: true},
		{EnvironmentID: "other", Generation: 11, Desired: "deleted", Activity: "idle", Phase: "deleted", Acknowledged: true},
	}
	at := time.Date(2026, 12, 20, 13, 14, 15, 0, time.UTC)
	rows[1].ConfirmedAt = &at
	var out bytes.Buffer
	if err := writeList(&out, rows); err != nil {
		t.Fatal(err)
	}
	got := out.String()
	t.Log("\n" + got)
	for _, missing := range []string{"创建时间", "状态变更时间", "存在时长", "true", "\t"} {
		if strings.Contains(got, missing) {
			t.Fatal(missing, got)
		}
	}
	if !strings.Contains(got, "删除确认时间") || !strings.Contains(got, localTime(&at)) || !strings.Contains(got, "gvisor  5") {
		t.Fatal(got)
	}
	rows[0].CreatedAt = &at
	rows[0].UpdatedAt = &at
	out.Reset()
	if err := writeList(&out, rows); err != nil || !strings.Contains(out.String(), "状态变更时间") || !strings.Contains(out.String(), "存在时长") {
		t.Fatal(out.String(), err)
	}
}
