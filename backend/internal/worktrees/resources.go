package worktrees

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/pathsafe"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

const (
	scratchBudget = 10 << 30
	buildBudget   = 25 << 30
	freeFloor     = 40 << 30
	freeTarget    = 60 << 30
)

func Environment(workspace, id string) (map[string]string, error) {
	run, err := managedDir(workspace, "runs", id)
	if err != nil {
		return nil, err
	}
	return buildEnvironment(workspace, id, run)
}

func buildEnvironment(workspace, id, run string) (map[string]string, error) {
	env := map[string]string{"JAZ_RUN_DIR": run, "JAZ_SIMULATOR_SET": filepath.Join(run, "simulators")}
	for key, parts := range map[string][]string{
		"JAZ_OUTPUT_DIR":        {"outputs", id},
		"GOCACHE":               {"cache", "go"},
		"BUN_INSTALL_CACHE_DIR": {"cache", "bun"},
		"npm_config_cache":      {"cache", "npm"},
	} {
		dir, err := managedDir(workspace, parts...)
		if err != nil {
			return nil, err
		}
		env[key] = dir
	}
	return env, nil
}

func pressureTarget(workspace string) (uint64, error) {
	free, err := freeBytes(workspace)
	if err != nil {
		return 0, err
	}
	if free < freeFloor {
		return freeTarget, nil
	}
	return 0, nil
}

func (p Pruner) Maintain(ctx context.Context) error {
	target, err := pressureTarget(p.Workspace)
	if err != nil {
		return err
	}
	if err := p.sweepRuns(ctx, time.Now(), scratchBudget, target); err != nil {
		p.Log.Warn("scratch cleanup failed", "error", err)
	}
	if err := p.Prune(ctx); err != nil {
		return err
	}
	return trimCaches(ctx, p.Workspace, target)
}

type runStore interface {
	LoadSession(string) (storage.Session, error)
	LoadSessionEvents(string) ([]sessionevents.Event, error)
}

func (p Pruner) sweepRuns(ctx context.Context, now time.Time, budget, target uint64) error {
	dir := filepath.Join(p.Workspace, stateDir, "runs")
	entries, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if _, err := managedDir(p.Workspace, "runs"); err != nil {
		return err
	}
	store, ok := p.Store.(runStore)
	if !ok {
		return errors.New("thread history unavailable")
	}
	var runs []jobCache
	var total uint64
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		if !entry.IsDir() {
			continue
		}
		path := filepath.Join(dir, entry.Name())
		children, err := os.ReadDir(path)
		if err != nil || len(children) == 0 {
			continue
		}
		session, err := store.LoadSession(entry.Name())
		if err != nil || session.ID != entry.Name() || active(session) {
			continue
		}
		size, err := cacheBytes(ctx, path)
		if err != nil {
			return err
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		at := session.UpdatedAt
		if info.ModTime().After(at) {
			at = info.ModTime()
		}
		runs = append(runs, jobCache{path: path, bytes: size, finished: at})
		total += size
	}
	slices.SortFunc(runs, func(a, b jobCache) int { return a.finished.Compare(b.finished) })
	for _, run := range runs {
		if err := ctx.Err(); err != nil {
			return err
		}
		if now.Sub(run.finished) < 24*time.Hour && total <= budget {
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
		id := filepath.Base(run.path)
		err := p.withStopped([]string{id}, func() error {
			s, err := store.LoadSession(id)
			if err != nil {
				return err
			}
			if active(s) || s.UpdatedAt.After(run.finished) || p.Terminal(id) {
				return nil
			}
			events, err := store.LoadSessionEvents(id)
			if err != nil {
				return err
			}
			if err := expireRun(ctx, p.Workspace, id, events); err != nil {
				return err
			}
			size, err := cacheBytes(ctx, run.path)
			if err == nil && size < run.bytes {
				total -= run.bytes - size
			}
			return err
		})
		if err != nil {
			p.Log.Warn("kept scratch", "path", run.path, "error", err)
		}
	}
	return nil
}

// Retain a delivered file's top-level bundle in place, including relative assets.
func expireRun(ctx context.Context, workspace, id string, events []sessionevents.Event) error {
	path := filepath.Join(workspace, stateDir, "runs", id)
	var text strings.Builder
	for _, event := range events {
		if event.Type == sessionevents.TypeACPMessage {
			text.WriteString(event.Content)
		}
	}
	links := text.String()
	for _, word := range strings.Fields(links) {
		if strings.Contains(word, "%") {
			if decoded, err := url.PathUnescape(word); err == nil {
				text.WriteString("\n")
				text.WriteString(decoded)
			}
		}
	}
	links = text.String()
	root, err := pathsafe.OpenDir(workspace, stateDir, "runs", id)
	if err != nil {
		return err
	}
	defer root.Close()
	entries, err := fs.ReadDir(root.FS(), ".")
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		file := filepath.Join(path, entry.Name())
		if strings.Contains(links, file) || strings.Contains(links, filepath.ToSlash(file)) {
			// Remember delivery even if a later transcript compaction drops the link.
			if _, err := managedDir(workspace, "delivered", id, entry.Name()); err != nil {
				return err
			}
			continue
		}
		if _, err := os.Lstat(filepath.Join(workspace, stateDir, "delivered", id, entry.Name())); !os.IsNotExist(err) {
			if err != nil {
				return err
			}
			continue
		}
		if entry.Name() == "simulators" && entry.IsDir() {
			if err := expireSimulators(ctx, file, simctl); err != nil {
				return err
			}
		}
		if err := root.RemoveAll(entry.Name()); err != nil {
			return err
		}
	}
	return nil
}

func CheckSpace(ctx context.Context, workspace string) error {
	target, err := pressureTarget(workspace)
	if err != nil || target == 0 {
		return err
	}
	if err := trimCaches(ctx, workspace, target); err != nil {
		return err
	}
	free, err := freeBytes(workspace)
	if err != nil {
		return err
	}
	if free < freeFloor {
		return fmt.Errorf("only %d GiB free, need %d GiB for a build. Review Settings > Storage", free>>30, freeFloor>>30)
	}
	return nil
}
