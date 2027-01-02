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

type maintenanceStore interface {
	sessionReader
	LoadSession(string) (storage.Session, error)
	storage.SessionEventReader
}

type Pruner struct {
	Store     maintenanceStore
	Workspace string
	Runtime   Runtime
	Lock      func(...string) func()
	Terminal  func(string) bool
	Log       *log.Logger
}

type directory struct {
	worktree Worktree
	record   registration
	owner    string
	ids      []string
	busy     bool
	archived bool
	lastUse  time.Time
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
		if item.owner == "" || item.busy || owner != "" && item.owner != owner {
			continue
		}
		if !item.archived && (owner != "" || len(item.ids) > 1) {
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
		if record.Owner != item.owner || record.Project != item.worktree.ProjectPath || record.Base == "" {
			continue
		}
		item.record = record
		item.touch(record.BoundAt)
		candidates = append(candidates, item)
	}
	slices.SortFunc(candidates, func(a, b *directory) int {
		if a.archived != b.archived {
			if a.archived {
				return -1
			}
			return 1
		}
		return b.lastUse.Compare(a.lastUse)
	})
	budget := idleBudget{now: now}
	for _, item := range candidates {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := p.release(ctx, item, &budget); err != nil {
			if owner != "" {
				return err
			}
			if errors.Is(err, gitinfo.ErrLocalChanges) || errors.Is(err, gitinfo.ErrIgnoredFiles) {
				continue
			}
			p.Log.Warn("kept worktree", "path", item.worktree.Cwd, "error", err)
		}
	}
	return nil
}

func (d *directory) touch(times ...time.Time) {
	for _, at := range times {
		if at.After(d.lastUse) {
			d.lastUse = at
		}
	}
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
				item = &directory{worktree: worktree, archived: true}
				groups[worktree.Cwd] = item
			}
			if worktree.Branch == "jaz/"+filepath.Base(worktree.Cwd) {
				item.worktree, item.owner = worktree, session.ID
			}
			item.ids = append(item.ids, session.ID)
			item.busy = item.busy || busy(session)
			item.archived = item.archived && session.Archived
			item.touch(session.UpdatedAt, session.LastAttentionAt, session.CompletedAt, session.CreatedAt)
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
	if b.count >= inactiveCount || size > inactiveBytes-b.bytes {
		return false
	}
	b.count++
	b.bytes += size
	return true
}

func (p Pruner) release(ctx context.Context, item *directory, budget *idleBudget) error {
	return p.withStopped(item.ids, func() error {
		worktree := item.worktree
		defer LockCheckout(p.Workspace, worktree.Cwd)()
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
		merged := !item.archived && rev.Head != record.Base && gitinfo.IncludedIn(ctx, worktree.ProjectPath, record.Target, rev.Head)
		inactive := !item.archived && !merged
		if inactive && budget.now.Sub(item.lastUse) < time.Hour {
			return nil
		}
		if err := gitinfo.CheckClean(ctx, worktree.Cwd); err != nil {
			return err
		}
		if inactive && budget.keep(ctx, item) {
			return nil
		}
		if err := gitinfo.CheckWorktree(ctx, worktree.Cwd, worktree.ProjectPath); err != nil {
			return err
		}
		currentGroups, err := managedDirectories(p.Store, p.Workspace)
		if err != nil {
			return err
		}
		current := currentGroups[worktree.Cwd]
		if current == nil || current.busy || current.owner != record.Owner || current.worktree != worktree ||
			current.archived != item.archived || !slices.Equal(current.ids, item.ids) {
			return nil
		}
		current.touch(record.BoundAt)
		if !current.lastUse.Equal(item.lastUse) {
			return nil
		}
		if merged && !gitinfo.IncludedIn(ctx, worktree.ProjectPath, record.Target, rev.Head) {
			return nil
		}
		if err := gitinfo.PinRevision(ctx, worktree.Cwd, rev.Head); err != nil {
			return err
		}
		record.Released = rev.Head
		if err := record.save(p.Workspace, worktree.Cwd); err != nil {
			return err
		}
		if err := gitinfo.RemoveCleanWorktree(ctx, worktree.Cwd, rev); err != nil {
			return err
		}
		p.Log.Info("removed worktree", "session", record.Owner, "path", worktree.Cwd)
		return nil
	})
}

func (p Pruner) withStopped(ids []string, remove func() error) error {
	defer p.Lock(ids...)()
	guarded := func() error {
		if slices.ContainsFunc(ids, p.Terminal) {
			return nil
		}
		return remove()
	}
	if p.Runtime == nil {
		return guarded()
	}
	return p.Runtime.WithStoppedSessions(ids, guarded)
}
