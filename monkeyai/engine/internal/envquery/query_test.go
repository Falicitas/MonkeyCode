package envquery

import (
	"math"
	"slices"
	"testing"
	"time"
)

func TestOrderAndPage(t *testing.T) {
	early := time.Unix(1, 0)
	late := early.Add(time.Hour)
	zero, large := int64(0), int64(1<<34)
	rows := []Key{{ID: "b", Times: Times{CreatedAt: &early}, Size: &zero}, {ID: "c", Times: Times{CreatedAt: &late}, Size: &large}, {ID: "a", Times: Times{CreatedAt: &early}, Size: &zero}, {ID: "d"}}
	for order, want := range map[string]string{"id:desc": "dcba", "created_at": "abcd", "created_at:desc": "cabd", "size:asc": "abcd", "size:desc": "cabd", "reclaimable:desc": "abcd"} {
		o := Options{Order: order, Offset: 1, Limit: 2}
		if err := o.Validate(true); err != nil {
			t.Fatal(err)
		}
		slices.SortFunc(rows, o.Compare)
		got := ""
		for _, r := range rows {
			got += r.ID
		}
		if got != want || Page(rows, o)[0].ID != want[1:2] || len(Page(rows, o)) != 2 {
			t.Fatal(order, got)
		}
	}
	if len(Page(rows, Options{Offset: math.MaxInt, Limit: math.MaxInt})) != 0 || len(Page(rows, Options{Offset: 1, Limit: math.MaxInt})) != 3 {
		t.Fatal("分页越界")
	}
	for _, q := range []Options{{Status: "gone"}, {Order: "size"}, {Order: "id:DESC"}, {Order: "id:"}, {Order: ":asc"}, {Order: "id:asc:desc"}, {Limit: -1}, {Offset: -1}} {
		if q.Validate(false) == nil {
			t.Fatal(q)
		}
	}
}
