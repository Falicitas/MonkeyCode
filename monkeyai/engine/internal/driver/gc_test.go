package driver

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestContainerReferences(t *testing.T) {
	s := sample()
	paths := []string{"/data/volumes/abc"}
	root := t.TempDir()
	referenced := func(c containerRef) bool {
		raw, err := json.Marshal([]containerRef{c})
		if err != nil {
			t.Fatal(err)
		}
		refs, err := parseReferences(bytes.NewReader(raw))
		if err != nil {
			t.Fatal(err)
		}
		return refs.Check(root, s, paths) != nil
	}
	for _, c := range []containerRef{
		{Names: []string{"/" + containerName(s)}},
		{Names: []string{"/" + instanceKey(s)}},
		{Labels: labels(s)},
	} {
		if !referenced(c) {
			t.Fatal(c)
		}
	}
	for _, src := range []string{"/data/volumes/abc", "/data/volumes/abc/state", "/data/volumes", "/", "/data/volumes/abcd"} {
		c := containerRef{Mounts: []struct{ Source string }{{src}}}
		if referenced(c) != (src != "/data/volumes/abcd") {
			t.Fatal(src)
		}
	}
}

func TestLargeContainerReferences(t *testing.T) {
	for _, bad := range []string{"null", "[null]", "[{}", "[]{}"} {
		if _, err := parseReferences(strings.NewReader(bad)); err == nil {
			t.Fatal(bad)
		}
	}
	data := `[` + strings.Repeat(`{"Image":"`+strings.Repeat("x", 1024)+`"},`, 4096) + `{"Mounts":[{"Source":"/data/abc/end"}]}]`
	refs, err := parseReferences(strings.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	if refs.Check(t.TempDir(), sample(), []string{"/data/abc"}) == nil {
		t.Fatal("忽略了 4 MiB 之后的引用")
	}
}
