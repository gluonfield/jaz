package worktrees

import (
	"context"
	"fmt"
	"path/filepath"

	"github.com/gluonfield/jaz/backend/internal/gitinfo"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

func Adopt(ctx context.Context, workspace, cwd, project string, sessions []storage.Session) error {
	cwd, err := filepath.Abs(cwd)
	if err != nil {
		return err
	}
	project, err = filepath.Abs(project)
	if err != nil {
		return err
	}
	if checkoutPath(workspace, cwd) != cwd || IsJobDirectory(workspace, cwd) {
		return fmt.Errorf("select a standalone checkout directly under the workspace .worktrees")
	}
	for _, session := range sessions {
		for _, worktree := range All(workspace, session) {
			if worktree.Cwd == cwd {
				return fmt.Errorf("%s belongs to thread %s", cwd, session.ID)
			}
		}
	}
	rev, ok := gitinfo.MergedCheckout(ctx, cwd, project)
	if !ok {
		return fmt.Errorf("adoption requires a clean checkout with a branch already merged into the main checkout")
	}
	home, err := newJobHome(workspace)
	if err != nil {
		return err
	}
	if err := writeRegistration(home, storage.WorktreeRegistration{Path: cwd, Project: project, Branch: rev.Branch, MergedHead: rev.Head}); err != nil {
		return err
	}
	if err := gitinfo.StampWorktreeAdoption(ctx, cwd, filepath.Base(home)); err != nil {
		return err
	}
	return finishJob(home)
}

func releaseAdoption(ctx context.Context, workspace string, job storage.WorktreeRegistration, store sessionReader) error {
	groups, err := managedDirectories(store, workspace)
	if err != nil {
		return err
	}
	if groups[job.Path] != nil {
		return fmt.Errorf("adopted checkout has a thread owner")
	}
	rev, ok := gitinfo.MergedCheckout(ctx, job.Path, job.Project)
	if !ok || rev.Head != job.MergedHead || rev.Branch != job.Branch {
		return fmt.Errorf("adopted checkout changed")
	}
	return gitinfo.RemoveCleanWorktree(ctx, job.Path, rev)
}
