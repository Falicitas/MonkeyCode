package envquery

import (
	"cmp"
	"errors"
	"fmt"
	"strings"
	"time"
)

type Times struct {
	CreatedAt     *time.Time `json:"created_at,omitempty"`
	LastStartedAt *time.Time `json:"last_started_at,omitempty"`
	StoppedAt     *time.Time `json:"stopped_at,omitempty"`
	DeletedAt     *time.Time `json:"deleted_at,omitempty"`
	UpdatedAt     *time.Time `json:"updated_at,omitempty"`
	ConfirmedAt   *time.Time `json:"confirmed_at,omitempty"`
}

type Options struct {
	Status string
	Order  string
	Limit  int
	Offset int
}

func (o Options) Validate(gc bool) error {
	if o.Limit < 0 || o.Offset < 0 {
		return errors.New("分页参数不能为负数")
	}
	valid := false
	switch o.Status {
	case "", "running", "stopped", "deleted", "failed":
		valid = true
	case "pending", "preparing", "starting", "stopping", "deleting":
		valid = gc
	case "queued", "protected":
		valid = !gc
	}
	if !valid {
		return fmt.Errorf("不支持的环境状态 %q", o.Status)
	}
	if o.Order == "" {
		return nil
	}
	field, dir, ok := strings.Cut(o.Order, ":")
	if ok && dir != "asc" && dir != "desc" {
		return errors.New("排序方向须为 asc 或 desc")
	}
	switch field {
	case "id", "status", "driver", "created_at", "started_at", "stopped_at", "deleted_at", "updated_at", "confirmed_at":
		return nil
	case "size", "reclaimable":
		if gc {
			return nil
		}
	}
	return fmt.Errorf("不支持的排序字段 %q", field)
}

func (o Options) BySize() bool {
	field, _, _ := strings.Cut(o.Order, ":")
	return field == "size" || field == "reclaimable"
}

type Key struct {
	ID, Status, Driver string
	Times
	Size, Reclaimable *int64
}

// 缺失值总是排在最后，同值按 ID 升序，翻页不受 map 遍历顺序影响。
func (o Options) Compare(a, b Key) int {
	field, dir, _ := strings.Cut(o.Order, ":")
	var n int
	switch field {
	case "status":
		n = cmp.Compare(a.Status, b.Status)
	case "driver":
		n = cmp.Compare(a.Driver, b.Driver)
	case "id", "":
		n = cmp.Compare(a.ID, b.ID)
	case "size", "reclaimable":
		x, y := a.Size, b.Size
		if field == "reclaimable" {
			x, y = a.Reclaimable, b.Reclaimable
		}
		if x == nil || y == nil {
			return missing(x == nil, y == nil, a.ID, b.ID)
		}
		n = cmp.Compare(*x, *y)
	default:
		x, y := a.at(field), b.at(field)
		if x == nil || y == nil {
			return missing(x == nil, y == nil, a.ID, b.ID)
		}
		n = x.Compare(*y)
	}
	if dir == "desc" {
		n = -n
	}
	return cmp.Or(n, cmp.Compare(a.ID, b.ID))
}

func missing(a, b bool, x, y string) int {
	if a == b {
		return cmp.Compare(x, y)
	}
	if a {
		return 1
	}
	return -1
}

func (t Times) at(field string) *time.Time {
	switch field {
	case "created_at":
		return t.CreatedAt
	case "started_at":
		return t.LastStartedAt
	case "stopped_at":
		return t.StoppedAt
	case "deleted_at":
		return t.DeletedAt
	case "updated_at":
		return t.UpdatedAt
	default:
		return t.ConfirmedAt
	}
}

func Page[T any](rows []T, o Options) []T {
	rows = rows[min(o.Offset, len(rows)):]
	if o.Limit > 0 && o.Limit < len(rows) {
		rows = rows[:o.Limit]
	}
	return rows
}
