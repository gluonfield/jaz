package worktrees

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"time"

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
	record   registration
}

func (p Pruner) Prune(ctx context.Context) error {
	return p.prune(ctx, "", time.Now())
}

func (p Pruner) PruneThread(ctx context.Context, owner string) error {
	return p.prune(ctx, owner, time.Now())
}

const (
	inactiveBytes = 15 << 30
	inactiveCount = 15
)

func (p Pruner) prune(ctx context.Context, owner string, now time.Time) error {
	if err := checkRoot(p.Workspace); err != nil {
		return err
	}
	groups, err := managedDirectories(p.Store, p.Workspace)
	if err != nil {
		return err
	}
	var candidates []*directory
	for _, item := range groups {
		if item.owner == nil || p.Terminal(item.owner.ID) || (owner != "" && item.owner.ID != owner) || slices.ContainsFunc(item.sessions, busy) {
			continue
		}
		if info, err := os.Lstat(item.worktree.Cwd); err != nil || !info.IsDir() {
			continue
		}
		record, err := readRegistration(p.Workspace, item.worktree.Cwd)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			p.Log.Warn("invalid registration", "error", err)
			continue
		}
		if record.Owner != item.owner.ID || record.Project != item.worktree.ProjectPath || record.Base == "" {
			continue
		}
		item.record = record
		candidates = append(candidates, item)
	}
	slices.SortFunc(candidates, func(a, b *directory) int {
		if a.archived() != b.archived() {
			if a.archived() {
				return -1
			}
			return 1
		}
		return b.lastUse().Compare(a.lastUse())
	})
	budget := idleBudget{now: now}
	for _, item := range candidates {
		if err := ctx.Err(); err != nil {
			return err
		}
		if !item.archived() && (owner != "" || len(item.sessions) > 1) {
			continue
		}
		if err := p.release(ctx, item, &budget); err != nil {
			if owner != "" {
				return err
			}
			p.Log.Warn("kept worktree", "path", item.worktree.Cwd, "error", err)
		}
	}
	return nil
}

func (d *directory) archived() bool {
	return !slices.ContainsFunc(d.sessions, func(s storage.Session) bool { return !s.Archived })
}

func (d *directory) lastUse() time.Time {
	latest := d.record.BoundAt
	for _, s := range d.sessions {
		for _, at := range []time.Time{s.UpdatedAt, s.LastAttentionAt, s.CompletedAt, s.CreatedAt} {
			if at.After(latest) {
				latest = at
			}
		}
	}
	return latest
}

func managedDirectories(store sessionReader, workspace string) (map[string]*directory, error) {
	sessions, err := allSessions(store)
	if err != nil {
		return nil, err
	}
	groups := map[string]*directory{}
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
	return groups, nil
}

func allSessions(store sessionReader) ([]storage.Session, error) {
	var all []storage.Session
	for _, archived := range []bool{false, true} {
		sessions, err := store.ListSessions(storage.SessionFilter{IncludeChildren: true, IncludeSourced: true, Archived: archived})
		if err != nil {
			return nil, err
		}
		all = append(all, sessions...)
	}
	return all, nil
}

func busy(session storage.Session) bool {
	if session.SourceType == storage.SourceSwarmWorker && session.SourceID == "" && session.Status != storage.StatusError {
		return true
	}
	return active(session) || (session.SourceType != "" && session.SourceType != storage.SourceBotWorker && session.SourceType != storage.SourceSwarmWorker)
}

func active(session storage.Session) bool {
	return session.BackgroundWork || session.Pinned || session.Status == storage.StatusRunning ||
		session.Turn != nil || len(session.QueuedMessages) != 0 ||
		session.PendingSteer != nil
}

type idleBudget struct {
	now   time.Time
	count int
	bytes uint64
}

func (b *idleBudget) keep(ctx context.Context, item *directory) bool {
	size, err := cacheBytes(ctx, item.worktree.Cwd)
	if err != nil {
		return true
	}
	b.count++
	b.bytes += size
	return b.count <= inactiveCount && b.bytes <= inactiveBytes
}

func (p Pruner) release(ctx context.Context, item *directory, budget *idleBudget) error {
	ids := make([]string, 0, len(item.sessions))
	for _, session := range item.sessions {
		ids = append(ids, session.ID)
	}
	return p.withStopped(ids, func() error {
		defer LockCheckout(p.Workspace, item.worktree.Cwd)()
		worktree := item.worktree
		record, err := readRegistration(p.Workspace, worktree.Cwd)
		if err != nil || record != item.record {
			return errors.New("worktree registration changed")
		}
		if err := checkRoot(p.Workspace); err != nil {
			return err
		}
		if err := gitinfo.CheckWorktreeAdoption(ctx, worktree.Cwd, item.record.Ticket); err != nil {
			return err
		}
		rev := gitinfo.CurrentRevision(ctx, worktree.Cwd)
		if rev.Branch != worktree.Branch || rev.Head == "" {
			return errors.New("unexpected worktree revision")
		}
		merged := !item.archived() && rev.Head != record.Base && gitinfo.IncludedIn(ctx, worktree.ProjectPath, record.Target, rev.Head)
		if !item.archived() && !merged && budget.now.Sub(item.lastUse()) < time.Hour {
			return nil
		}
		if err := gitinfo.CheckClean(ctx, worktree.Cwd); err != nil {
			return err
		}
		if !item.archived() && !merged && budget.keep(ctx, item) {
			return nil
		}
		if err := gitinfo.CheckWorktree(ctx, worktree.Cwd, worktree.ProjectPath); err != nil {
			return err
		}
		currentGroups, err := managedDirectories(p.Store, p.Workspace)
		if err != nil {
			return err
		}
		currentItem := currentGroups[item.worktree.Cwd]
		if currentItem == nil || len(currentItem.sessions) != len(ids) {
			return nil
		}
		for _, session := range currentItem.sessions {
			if !slices.Contains(ids, session.ID) || busy(session) || p.Terminal(session.ID) {
				return nil
			}
		}
		currentItem.record = record
		if currentItem.owner == nil || currentItem.owner.ID != item.record.Owner || currentItem.worktree != worktree ||
			currentItem.archived() != item.archived() || !currentItem.lastUse().Equal(item.lastUse()) {
			return nil
		}
		if merged && !gitinfo.IncludedIn(ctx, worktree.ProjectPath, record.Target, rev.Head) {
			return nil
		}
		if err := gitinfo.PinRevision(ctx, worktree.Cwd, rev.Head); err != nil {
			return err
		}
		item.record.Released = rev.Head
		if err := item.record.save(p.Workspace, worktree.Cwd); err != nil {
			return err
		}
		if err := gitinfo.RemoveCleanWorktree(ctx, worktree.Cwd, rev); err != nil {
			return err
		}
		p.Log.Info("removed worktree", "session", item.record.Owner, "path", worktree.Cwd)
		return nil
	})
}

func (p Pruner) withStopped(ids []string, remove func() error) error {
	defer p.Lock(ids...)()
	if p.Runtime == nil {
		return remove()
	}
	return p.Runtime.WithStoppedSessions(ids, remove)
}
