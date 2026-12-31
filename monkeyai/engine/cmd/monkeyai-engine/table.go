package main

import (
	"bufio"
	"fmt"
	"io"
	"strings"
	"unicode"

	"golang.org/x/text/width"
)

// tabwriter 按字符数填充，而中文和全角字符在终端通常占两个单元格。
func cellWidth(s string) int {
	n := 0
	for _, r := range s {
		if r < 128 {
			n++
			continue
		}
		if unicode.Is(unicode.Mn, r) || unicode.Is(unicode.Cf, r) {
			continue
		}
		switch width.LookupRune(r).Kind() {
		case width.EastAsianWide, width.EastAsianFullwidth:
			n += 2
		default:
			n++
		}
	}
	return n
}

// 空字符串表示该列无数据；只隐藏整页都为空的列，单行缺值仍保留位置。
func writeTable(out io.Writer, header []string, rows [][]string) error {
	if len(rows) == 0 {
		_, err := fmt.Fprintln(out, "没有匹配的环境")
		return err
	}
	widths := make([]int, len(header))
	for _, row := range rows {
		for i, cell := range row {
			widths[i] = max(widths[i], cellWidth(cell))
		}
	}
	last := 0
	for i, n := range widths {
		if n > 0 {
			widths[i] = max(n, cellWidth(header[i]))
			last = i
		}
	}
	w := bufio.NewWriter(out)
	line := func(row []string) {
		for i, cell := range row {
			if widths[i] == 0 {
				continue
			}
			if cell == "" {
				cell = "—"
			}
			w.WriteString(cell)
			if i != last {
				w.WriteString(strings.Repeat(" ", widths[i]-cellWidth(cell)+2))
			}
		}
		w.WriteByte('\n')
	}
	line(header)
	for _, row := range rows {
		line(row)
	}
	return w.Flush()
}
