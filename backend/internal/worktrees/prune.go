package worktrees

import (
	"cmp"
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/gitinfo"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type Runtime interface {
	WithStoppedSessions([]string, func() error) error
}

type Pruner struct {
	Store     sessionReader
	Workspace string
	Runtime   Runtime
	Lock      func(...string) func()
	Terminal  func(string) bool
	Log       *log.Logger
}

type directory struct {
	worktree Worktree
	// owner is the session the worktree is named after, when it is listed.
	owner    *storage.Session
	sessions []storage.Session
}

func (p Pruner) Prune(ctx context.Context) error {
	return p.prune(ctx, "")
}

func (p Pruner) PruneThread(ctx context.Context, owner string) error {
	return p.prune(ctx, owner)
}

func (p Pruner) prune(ctx context.Context, owner string) error {
	groups, err := managedDirectories(p.Store, p.Workspace)
	if err != nil {
		return err
	}
	for _, item := range groups {
		if owner != "" && (item.owner == nil || item.owner.ID != owner) {
			continue
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if _, err := os.Stat(item.worktree.Cwd); err != nil {
			if !os.IsNotExist(err) {
				p.Log.Warn("stat worktree failed", "path", item.worktree.Cwd, "error", err)
			}
			continue
		}
		if !slices.ContainsFunc(item.sessions, retained) {
			if err := p.remove(ctx, item); err != nil {
				if owner != "" {
					return err
				}
				p.Log.Warn("remove worktree failed", "path", item.worktree.Cwd, "error", err)
			}
		}
	}
	return nil
}

func managedDirectories(store sessionReader, workspace string) (map[string]*directory, error) {
	groups := map[string]*directory{}
	for _, archived := range []bool{false, true} {
		sessions, err := store.ListSessions(storage.SessionFilter{IncludeChildren: true, IncludeSourced: true, Archived: archived})
		if err != nil {
			return nil, err
		}
		for _, session := range sessions {
			for _, worktree := range All(workspace, session) {
				item := groups[worktree.Cwd]
				if item == nil {
					item = &directory{worktree: worktree}
					groups[worktree.Cwd] = item
				}
				if worktree.Branch == "jaz/"+filepath.Base(worktree.Cwd) {
					item.worktree, item.owner = worktree, &session
				}
				item.sessions = append(item.sessions, session)
			}
		}
	}
	return groups, nil
}

func retained(session storage.Session) bool {
	if session.SourceType == storage.SourceSwarmWorker && session.SourceID == "" && session.Status != storage.StatusError {
		return true
	}
	return !session.Archived || session.Pinned || session.Status == storage.StatusRunning ||
		session.Turn != nil || len(session.QueuedMessages) != 0 ||
		session.PendingSteer != nil || (session.SourceType != "" && session.SourceType != storage.SourceBotWorker && session.SourceType != storage.SourceSwarmWorker)
}

func (p Pruner) remove(ctx context.Context, item *directory) error {
	ids := make([]string, 0, len(item.sessions))
	for _, session := range item.sessions {
		ids = append(ids, session.ID)
	}
	defer p.Lock(ids...)()
	remove := func() error {
		defer LockCheckout(p.Workspace, item.worktree.Cwd)()
		currentGroups, err := managedDirectories(p.Store, p.Workspace)
		if err != nil {
			return err
		}
		currentItem := currentGroups[item.worktree.Cwd]
		if currentItem == nil || len(currentItem.sessions) != len(ids) {
			return nil
		}
		for _, session := range currentItem.sessions {
			if !slices.Contains(ids, session.ID) || retained(session) || p.Terminal(session.ID) {
				return nil
			}
		}
		owner, worktree := currentItem.owner, currentItem.worktree
		if owner == nil {
			return nil
		}
		if err := gitinfo.CheckWorktree(ctx, worktree.Cwd, worktree.ProjectPath); err != nil {
			return err
		}
		message := cmp.Or(strings.TrimSpace(owner.Title), "jaz session changes")
		if err := gitinfo.RemoveManagedWorktree(ctx, worktree.Cwd, worktree.Branch, message); err != nil {
			return err
		}
		p.Log.Info("removed worktree", "session", owner.ID, "path", worktree.Cwd)
		return nil
	}
	if p.Runtime == nil {
		return remove()
	}
	return p.Runtime.WithStoppedSessions(ids, remove)
}
