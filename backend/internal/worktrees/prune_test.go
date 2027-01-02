package worktrees

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/gitinfo"
	"github.com/gluonfield/jaz/backend/internal/sessionlock"
	"github.com/gluonfield/jaz/backend/internal/storage"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
)

func newTestPruner(t *testing.T, workspace string) (Pruner, *jsonstore.Store) {
	t.Helper()
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return Pruner{
		Workspace: workspace,
		Store:     store,
		Lock:      sessionlock.New().Lock,
		Terminal:  func(string) bool { return false },
		Log:       log.Default(),
	}, store
}

func TestPruneKeepsLocalFilesQuietly(t *testing.T) {
	repo, git := jobRepo(t)
	root := t.TempDir()
	p, store := newTestPruner(t, root)
	s := registeredThread(t, store, root, repo, "local")
	if err := store.SetArchived(s.ID, true); err != nil {
		t.Fatal(err)
	}
	var warnings bytes.Buffer
	p.Log = log.NewWithOptions(&warnings, log.Options{Level: log.WarnLevel})
	dir := s.RuntimeRef.Cwd
	if err := os.WriteFile(filepath.Join(repo, ".git", "info", "exclude"), []byte("runs/\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, "runs"), 0700); err != nil {
		t.Fatal(err)
	}
	git("config", "status.showUntrackedFiles", "no")
	for _, step := range []struct {
		name string
		want error
	}{
		{"runs/result", gitinfo.ErrIgnoredFiles},
		{"notes.txt", gitinfo.ErrLocalChanges},
	} {
		path := filepath.Join(dir, step.name)
		if err := os.WriteFile(path, []byte("keep"), 0600); err != nil {
			t.Fatal(err)
		}
		for range 2 {
			if err := p.Prune(t.Context()); err != nil {
				t.Fatal(err)
			}
		}
		if warnings.Len() != 0 {
			t.Fatalf("unexpected warnings for %s: %s", step.name, warnings.String())
		}
		if err := p.PruneThread(t.Context(), s.ID); err != step.want {
			t.Fatalf("explicit cleanup for %s: got %v, want %v", step.name, err, step.want)
		}
		if data, err := os.ReadFile(path); err != nil || string(data) != "keep" {
			t.Fatalf("lost %s: %q, %v", step.name, data, err)
		}
	}
	git("-C", dir, "switch", "--detach")
	if err := p.Prune(t.Context()); err != nil {
		t.Fatal(err)
	}
	if warnings.Len() == 0 {
		t.Fatal("unexpected revision went unreported")
	}
}

func TestInactiveCheckoutLimitAndResume(t *testing.T) {
	repo, git := jobRepo(t)
	root := t.TempDir()
	p, store := newTestPruner(t, root)
	var threads []storage.Session
	for i := 0; i < inactiveCount+2; i++ {
		s := registeredThread(t, store, root, repo, fmt.Sprintf("idle-%02d", i))
		if i == 0 {
			s.Pinned = true
			if err := store.SaveSession(s); err != nil {
				t.Fatal(err)
			}
		}
		threads = append(threads, s)
	}
	old := threads[1]
	git("-C", old.RuntimeRef.Cwd, "commit", "--allow-empty", "-qm", "unpublished")
	tip := gitinfo.CurrentRevision(t.Context(), old.RuntimeRef.Cwd)
	if err := p.Prune(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(old.RuntimeRef.Cwd); err != nil {
		t.Fatal("recent checkout removed")
	}
	if err := p.prune(t.Context(), "", time.Now().Add(2*time.Hour)); err != nil {
		t.Fatal(err)
	}
	for i, s := range threads {
		_, err := os.Stat(s.RuntimeRef.Cwd)
		if i == 1 && !os.IsNotExist(err) || i != 1 && err != nil {
			t.Fatalf("unexpected retention at %d: %v", i, err)
		}
	}
	if err := Ensure(t.Context(), store, root, old); err != nil {
		t.Fatal(err)
	}
	if got := gitinfo.CurrentRevision(t.Context(), old.RuntimeRef.Cwd); got != tip {
		t.Fatal(got)
	}
}

func TestRegistrationFailurePreventsCheckout(t *testing.T) {
	repo, _ := jobRepo(t)
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, stateDir), 0700); err != nil {
		t.Fatal(err)
	}
	if _, _, err := Create(t.Context(), root, repo, "unsafe", "", "thread", nil); err == nil {
		t.Fatal("adopted unknown storage")
	}
	if gitinfo.BranchExists(t.Context(), repo, "jaz/unsafe") {
		t.Fatal("Git checkout preceded registration")
	}
}

func TestRefuseRedirectedWorktrees(t *testing.T) {
	repo, _ := jobRepo(t)
	root := t.TempDir()
	if err := os.Symlink(t.TempDir(), filepath.Join(root, ".worktrees")); err != nil {
		t.Fatal(err)
	}
	if _, _, err := Create(t.Context(), root, repo, "redirected", "", "thread", nil); err == nil {
		t.Fatal("created checkout outside managed root")
	}
}

func TestLegacyCheckoutRequiresReviewAndStillMergedTip(t *testing.T) {
	repo, git := jobRepo(t)
	workspace := t.TempDir()
	path := filepath.Join(workspace, ".worktrees", "legacy")
	git("worktree", "add", "-b", "jaz/legacy", path)
	p, store := newTestPruner(t, workspace)
	thread, err := store.CreateSession(storage.CreateSession{Slug: "legacy", RuntimeRef: &storage.RuntimeRef{Cwd: path, ProjectPath: repo}})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SetArchived(thread.ID, true); err != nil {
		t.Fatal(err)
	}
	if err := p.Prune(t.Context()); err != nil {
		t.Fatal(err)
	}
	selectItem := func() Item {
		t.Helper()
		view, err := p.Inspect(t.Context(), "")
		if err != nil {
			t.Fatal(err)
		}
		if len(view.Items) != 1 || view.Items[0].Token == "" {
			t.Fatalf("missing legacy checkout: %+v", view)
		}
		return view.Items[0]
	}
	old := selectItem()
	git("-C", path, "commit", "--allow-empty", "-qm", "new work")
	if err := p.Reclaim(t.Context(), old); err == nil {
		t.Fatal("removed new work")
	}
	git("merge", "--ff-only", "jaz/legacy")
	if err := p.Reclaim(t.Context(), selectItem()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(path); !os.IsNotExist(err) {
		t.Fatalf("checkout remains: %v", err)
	}
	if err := Ensure(t.Context(), store, workspace, thread); err != nil {
		t.Fatal(err)
	}
}

func TestResumeRefusesReplacementCheckout(t *testing.T) {
	repo, git := jobRepo(t)
	workspace := t.TempDir()
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s := registeredThread(t, store, workspace, repo, "replaced")
	path := s.RuntimeRef.Cwd
	git("worktree", "remove", path)
	git("worktree", "add", path, "jaz/replaced")
	if err := Ensure(t.Context(), store, workspace, s); err == nil {
		t.Fatal("resumed inside a replacement checkout")
	}
}

func TestJobRetentionRejectsRedirectedRoot(t *testing.T) {
	workspace := t.TempDir()
	external := t.TempDir()
	if err := os.Mkdir(filepath.Dir(jobRoot(workspace)), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(external, jobRoot(workspace)); err != nil {
		t.Fatal(err)
	}
	if err := SweepJobs(t.Context(), workspace, nil, log.Default()); err == nil {
		t.Fatal("followed a redirected job root")
	}
}

func TestReleasedRegistrationSurvivesSlugReuse(t *testing.T) {
	repo, git := jobRepo(t)
	root := t.TempDir()
	p, store := newTestPruner(t, root)
	s := registeredThread(t, store, root, repo, "original")
	if err := store.SetArchived(s.ID, true); err != nil {
		t.Fatal(err)
	}
	if err := p.Prune(t.Context()); err != nil {
		t.Fatal(err)
	}
	git("branch", "-d", "jaz/original")
	if _, _, err := Create(t.Context(), root, repo, s.Slug, "", "different", nil); err == nil {
		t.Fatal("replaced a released thread's registration")
	}
	if err := Ensure(t.Context(), store, root, s); err != nil {
		t.Fatal(err)
	}
}

func TestLegacyReviewProtectsAdditionalDirectories(t *testing.T) {
	repo, git := jobRepo(t)
	root := t.TempDir()
	cwd := filepath.Join(root, ".worktrees", "additional")
	git("worktree", "add", "-b", "additional", cwd)
	sessions := []storage.Session{{ID: "thread", RuntimeRef: &storage.RuntimeRef{AdditionalDirectories: []storage.RuntimeDirectory{{Cwd: cwd}}}}}
	if paths, err := Review(root, sessions); err != nil || len(paths) != 0 {
		t.Errorf("offered a thread directory for adoption: %v %v", paths, err)
	}
	if err := Adopt(t.Context(), root, cwd, repo, sessions); err == nil {
		t.Fatal("adopted a thread directory")
	}
}

// registeredThread records git's project path on the thread as ACP does.
func registeredThread(t *testing.T, store *jsonstore.Store, workspace, repo, slug string) storage.Session {
	t.Helper()
	s, err := store.CreateSession(storage.CreateSession{Slug: slug, RuntimeRef: &storage.RuntimeRef{}})
	if err != nil {
		t.Fatal(err)
	}
	_, _, err = Create(t.Context(), workspace, repo, slug, "", s.ID, func(cwd, project string) error {
		s.RuntimeRef.Cwd = cwd
		s.RuntimeRef.ProjectPath = project
		return store.SaveSession(s)
	})
	if err != nil {
		t.Fatal(err)
	}
	return s
}
