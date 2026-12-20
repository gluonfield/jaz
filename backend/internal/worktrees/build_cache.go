package worktrees

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"time"
)

func trimCaches(ctx context.Context, workspace string, target uint64) error {
	path := filepath.Join(workspace, stateDir, "cache", "go")
	if _, err := os.Lstat(path); os.IsNotExist(err) {
		return nil
	}
	if _, err := managedDir(workspace, "cache", "go"); err != nil {
		return err
	}
	return trimBuildCache(ctx, path, buildBudget, target)
}

func trimBuildCache(ctx context.Context, dir string, budget, target uint64) error {
	var files []jobCache
	var total uint64
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if !d.Type().IsRegular() {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		size := uint64(info.Size())
		total += size
		// Go refreshes cache mtimes on use. Leave recent entries for ongoing builds.
		if time.Since(info.ModTime()) < time.Hour {
			return nil
		}
		files = append(files, jobCache{path: path, bytes: size, finished: info.ModTime()})
		return nil
	})
	if err != nil {
		return err
	}
	if total <= budget && target == 0 {
		return nil
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	slices.SortFunc(files, func(a, b jobCache) int { return a.finished.Compare(b.finished) })
	var nextCheck time.Time
	for _, file := range files {
		if err := ctx.Err(); err != nil {
			return err
		}
		if total <= budget {
			if target == 0 {
				break
			}
			if time.Now().After(nextCheck) {
				free, err := freeBytes(dir)
				if err != nil {
					return err
				}
				if free >= target {
					break
				}
				nextCheck = time.Now().Add(100 * time.Millisecond)
			}
		}
		rel, err := filepath.Rel(dir, file.path)
		if err != nil {
			return err
		}
		info, err := root.Lstat(rel)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		if !info.ModTime().Equal(file.finished) || !info.Mode().IsRegular() {
			continue
		}
		if err := root.Remove(rel); err != nil && !os.IsNotExist(err) {
			return err
		}
		total -= file.bytes
	}
	return nil
}
