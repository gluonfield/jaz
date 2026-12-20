package worktrees

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

const (
	scratchBudget  = 10 << 30
	buildBudget    = 25 << 30
	jobCacheBudget = 8 << 30
	freeFloor      = 10 << 30
	freeTarget     = 20 << 30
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

func CheckSpace(ctx context.Context, workspace string) error {
	if err := os.MkdirAll(workspace, 0700); err != nil {
		return err
	}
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
