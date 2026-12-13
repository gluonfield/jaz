package worktrees

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/gitinfo"
	"github.com/gluonfield/jaz/backend/internal/pathsafe"
	"github.com/gluonfield/jaz/backend/internal/sessionlock"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type Worktree struct {
	Cwd         string
	ProjectPath string
	Branch      string
}

type sessionReader interface {
	ListSessions(storage.SessionFilter) ([]storage.Session, error)
}

var checkoutLocks = sessionlock.New()

func LockCheckout(workspace, cwd string) func() {
	path := checkoutPath(workspace, cwd)
	if path == "" {
		return func() {}
	}
	return checkoutLocks.Lock(path)
}

func checkoutPath(workspace, cwd string) string {
	if workspace == "" || cwd == "" {
		return ""
	}
	root, err := filepath.Abs(filepath.Join(workspace, ".worktrees"))
	if err != nil {
		return ""
	}
	cwd, err = filepath.Abs(cwd)
	if err != nil || !pathsafe.Within(root, cwd) {
		return ""
	}
	relative, err := filepath.Rel(root, cwd)
	if err != nil || relative == "." {
		return ""
	}
	directory, _, _ := strings.Cut(relative, string(filepath.Separator))
	return filepath.Join(root, directory)
}

func Managed(workspace string, session storage.Session) (Worktree, bool) {
	if session.RuntimeRef == nil || session.Slug == "" {
		return Worktree{}, false
	}
	cwd := checkoutPath(workspace, session.RuntimeRef.Cwd)
	if cwd == "" {
		return Worktree{}, false
	}
	return Worktree{
		Cwd:         cwd,
		ProjectPath: strings.TrimSpace(session.RuntimeRef.ProjectPath),
		Branch:      "jaz/" + session.Slug,
	}, true
}

func AdditionalFolderName(slug string, index int) string {
	return fmt.Sprintf("%s.%d", slug, index+1)
}

// All returns a session's managed worktrees: its own and those of its further
// working directories, each named after its directory.
func All(workspace string, session storage.Session) []Worktree {
	var all []Worktree
	if worktree, ok := Managed(workspace, session); ok {
		all = append(all, worktree)
	}
	if session.RuntimeRef == nil {
		return all
	}
	for _, dir := range session.RuntimeRef.AdditionalDirectories {
		if cwd := checkoutPath(workspace, dir.Cwd); cwd != "" {
			var branch string
			if dir.ProjectPath != "" {
				branch = "jaz/" + filepath.Base(cwd)
			}
			all = append(all, Worktree{Cwd: cwd, ProjectPath: dir.ProjectPath, Branch: branch})
		}
	}
	return all
}

// AddWorktree names the directory after its owning thread. A reviewer can
// share that directory while keeping its own slug and project path.
func Owner(store sessionReader, workspace string, worktree Worktree) (Worktree, error) {
	slug := filepath.Base(worktree.Cwd)
	if worktree.Branch == "jaz/"+slug {
		return worktree, nil
	}
	for _, archived := range []bool{false, true} {
		sessions, err := store.ListSessions(storage.SessionFilter{IncludeChildren: true, IncludeSourced: true, Archived: archived})
		if err != nil {
			return Worktree{}, err
		}
		for _, session := range sessions {
			for _, owner := range All(workspace, session) {
				if owner.Cwd == worktree.Cwd && owner.Branch == "jaz/"+slug {
					return owner, nil
				}
			}
		}
	}
	return Worktree{}, fmt.Errorf("no owning thread for worktree %s", worktree.Cwd)
}

// Ensure restores each of the session's managed worktrees that is missing.
func Ensure(ctx context.Context, store sessionReader, workspace string, session storage.Session) error {
	for _, worktree := range All(workspace, session) {
		if err := ensure(ctx, store, workspace, worktree); err != nil {
			return err
		}
	}
	return nil
}

func ensure(ctx context.Context, store sessionReader, workspace string, worktree Worktree) error {
	defer LockCheckout(workspace, worktree.Cwd)()
	if _, err := os.Stat(worktree.Cwd); err == nil {
		return nil
	} else if !os.IsNotExist(err) {
		return err
	}
	worktree, err := Owner(store, workspace, worktree)
	if err != nil {
		return err
	}
	if worktree.ProjectPath == "" {
		return fmt.Errorf("session worktree is missing and has no project path")
	}
	return gitinfo.RestoreManagedWorktree(ctx, worktree.ProjectPath, worktree.Cwd, worktree.Branch)
}
