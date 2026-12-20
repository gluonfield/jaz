package worktrees

import (
	"context"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/pathsafe"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
)

type scratchRun struct {
	id      string
	updated time.Time
	lastUse time.Time
	entries []fs.FileInfo
	bytes   uint64
}

func (p Pruner) sweepRuns(ctx context.Context, now time.Time, budget, target uint64) error {
	dir := filepath.Join(p.Workspace, stateDir, "runs")
	if _, err := os.Lstat(dir); os.IsNotExist(err) {
		return nil
	}
	if _, err := managedDir(p.Workspace, "runs"); err != nil {
		return err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	var runs []scratchRun
	var total uint64
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		if !entry.IsDir() {
			continue
		}
		run, err := p.scratch(ctx, entry.Name())
		if err != nil {
			p.Log.Warn("kept scratch", "session", entry.Name(), "error", err)
			continue
		}
		if len(run.entries) > 0 {
			runs = append(runs, run)
			total += run.bytes
		}
	}
	slices.SortFunc(runs, func(a, b scratchRun) int { return a.lastUse.Compare(b.lastUse) })
	for _, run := range runs {
		if err := ctx.Err(); err != nil {
			return err
		}
		if now.Sub(run.lastUse) < 24*time.Hour && total <= budget {
			if target == 0 {
				break
			}
			free, err := freeBytes(dir)
			if err != nil {
				return err
			}
			if free >= target {
				break
			}
		}
		err := p.withStopped([]string{run.id}, func() error {
			s, err := p.Store.LoadSession(run.id)
			if err != nil {
				return err
			}
			if s.ID != run.id || active(s) || !s.UpdatedAt.Equal(run.updated) {
				return nil
			}
			if err := run.expire(ctx, p.Workspace); err != nil {
				return err
			}
			total -= run.bytes
			return nil
		})
		if err != nil {
			p.Log.Warn("kept scratch", "session", run.id, "error", err)
		}
	}
	return nil
}

// Delivery protects a whole top-level bundle, including relative assets. Persist
// the decision so compacted history cannot later turn a delivery into scratch.
func (p Pruner) scratch(ctx context.Context, id string) (scratchRun, error) {
	dir := filepath.Join(p.Workspace, stateDir, "runs", id)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return scratchRun{}, err
	}
	pins := filepath.Join(p.Workspace, stateDir, "delivered", id)
	entries = slices.DeleteFunc(entries, func(entry fs.DirEntry) bool {
		_, err := os.Lstat(filepath.Join(pins, entry.Name()))
		return !os.IsNotExist(err)
	})
	if len(entries) == 0 {
		return scratchRun{}, nil
	}
	s, err := p.Store.LoadSession(id)
	if err != nil || s.ID != id || active(s) || p.Terminal(id) {
		return scratchRun{}, err
	}
	events, err := p.Store.LoadSessionEvents(id)
	if err != nil {
		return scratchRun{}, err
	}
	links := deliveryText(events)
	run := scratchRun{id: id, updated: s.UpdatedAt, lastUse: s.UpdatedAt}
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return run, err
		}
		name := entry.Name()
		path := filepath.Join(dir, name)
		if strings.Contains(links, filepath.ToSlash(path)) {
			if _, err := managedDir(p.Workspace, "delivered", id, name); err != nil {
				return run, err
			}
			continue
		}
		info, err := entry.Info()
		if err != nil {
			return run, err
		}
		size, err := cacheBytes(ctx, path)
		if err != nil {
			return run, err
		}
		run.bytes += size
		run.entries = append(run.entries, info)
		if info.ModTime().After(run.lastUse) {
			run.lastUse = info.ModTime()
		}
	}
	return run, nil
}

func deliveryText(events []sessionevents.Event) string {
	var text strings.Builder
	for _, event := range events {
		if event.Type == sessionevents.TypeACPMessage {
			text.WriteString(event.Content)
		}
	}
	for _, word := range strings.Fields(text.String()) {
		if strings.Contains(word, "%") {
			if decoded, err := url.PathUnescape(word); err == nil {
				text.WriteString(decoded)
				text.WriteByte('\n')
			}
		}
	}
	return filepath.ToSlash(text.String())
}

func (run scratchRun) expire(ctx context.Context, workspace string) error {
	root, err := pathsafe.OpenDir(workspace, stateDir, "runs", run.id)
	if err != nil {
		return err
	}
	defer root.Close()
	for _, entry := range run.entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		name := entry.Name()
		current, err := root.Lstat(name)
		if err != nil || !os.SameFile(entry, current) || !current.ModTime().Equal(entry.ModTime()) {
			return ErrChanged
		}
		if name == "simulators" && entry.IsDir() {
			if err := expireSimulators(ctx, filepath.Join(root.Name(), name), simctl); err != nil {
				return err
			}
		}
		if err := root.RemoveAll(name); err != nil {
			return err
		}
	}
	return nil
}
