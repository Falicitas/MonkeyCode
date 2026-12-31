package main

import (
	"flag"
	"fmt"
	"strconv"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/engine/internal/envquery"
)

func queryFlags(f *flag.FlagSet, q *envquery.Options, gc bool) {
	fields := "id、driver、status、created_at、started_at、stopped_at、deleted_at、updated_at、confirmed_at"
	if gc {
		fields += "、size、reclaimable"
	}
	f.Func("order", "字段[:asc|desc]："+fields, func(value string) error {
		if value == "" {
			return fmt.Errorf("排序字段不能为空")
		}
		q.Order = value
		return nil
	})
	f.Func("status", "按环境状态筛选，如 running、stopped、deleted", func(value string) error {
		if value == "" {
			return fmt.Errorf("环境状态不能为空")
		}
		q.Status = value
		return nil
	})
	f.Func("limit", "最多返回或处理的数量（正整数）", func(value string) error {
		n, err := strconv.Atoi(value)
		if err != nil || n < 1 {
			return fmt.Errorf("数量必须是正整数")
		}
		q.Limit = n
		return nil
	})
	f.IntVar(&q.Offset, "offset", 0, "跳过的记录数，从 0 开始")
}

func localTime(t *time.Time) string {
	if t == nil {
		return ""
	}
	return t.Local().Format("2006-01-02 15:04")
}

func elapsed(t *time.Time) string {
	if t == nil {
		return ""
	}
	age := time.Since(*t)
	if age < 0 {
		return ""
	}
	if age >= 24*time.Hour {
		return fmt.Sprintf("%dd%dh", int(age/(24*time.Hour)), int(age/time.Hour)%24)
	}
	return age.Truncate(time.Second).String()
}
