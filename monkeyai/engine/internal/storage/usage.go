package storage

import (
	"context"
	"errors"
	"io/fs"
	"math"
	"os"
	"syscall"
)

type DiskUsage struct {
	Used, Reclaimable int64
}

// Measure 按已分配块统计，硬链接首次出现计入占用，全部链接都在本环境内才计入可回收量。
func Measure(ctx context.Context, paths []string) (DiskUsage, error) {
	type inode struct{ dev, ino uint64 }
	links := make(map[inode]uint64)
	var usage DiskUsage
	for _, root := range paths {
		if err := ctx.Err(); err != nil {
			return DiskUsage{}, err
		}
		info, err := os.Lstat(root)
		if errors.Is(err, os.ErrNotExist) {
			// 允许上次清理中断后仅剩卷登记。
			continue
		}
		if err != nil {
			return DiskUsage{}, err
		}
		base, ok := info.Sys().(*syscall.Stat_t)
		if !ok || !info.IsDir() {
			return DiskUsage{}, errors.New("回收目标不是普通目录")
		}
		// 运行中的环境可并发替换目录项，遍历范围限定在已打开的卷内。
		dir, err := os.OpenRoot(root)
		if err != nil {
			return DiskUsage{}, err
		}
		err = fs.WalkDir(dir.FS(), ".", func(path string, entry fs.DirEntry, err error) error {
			if path != "." && errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			if err != nil {
				return err
			}
			if err := ctx.Err(); err != nil {
				return err
			}
			entryInfo, err := dir.Lstat(path)
			if path != "." && errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			if err != nil {
				return err
			}
			if path == "." && !os.SameFile(info, entryInfo) || entry.IsDir() != entryInfo.IsDir() {
				return errors.New("统计时目录发生变化")
			}
			stat, ok := entryInfo.Sys().(*syscall.Stat_t)
			if !ok || stat.Dev != base.Dev {
				return errors.New("回收目录包含其他文件系统或无法核实设备")
			}
			if stat.Blocks < 0 || stat.Blocks > (math.MaxInt64-usage.Used)/512 {
				return errors.New("持久数据的物理占用无效")
			}
			bytes := stat.Blocks * 512
			if !entryInfo.IsDir() && stat.Nlink > 1 {
				key := inode{uint64(stat.Dev), uint64(stat.Ino)}
				links[key]++
				if links[key] == 1 {
					usage.Used += bytes
				}
				if links[key] != uint64(stat.Nlink) {
					return nil
				}
			} else {
				usage.Used += bytes
			}
			usage.Reclaimable += bytes
			return nil
		})
		dir.Close()
		if err != nil {
			return DiskUsage{}, err
		}
	}
	return usage, nil
}
