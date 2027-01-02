package gitinfo

import (
	"os"
	"path/filepath"
	"testing"
)

func TestRemoveCleanWorktreeRechecksLocalFiles(t *testing.T) {
	repo := commitFixture(t)
	writeRemovalFixture(t, filepath.Join(repo, "file.txt"), "base")
	commitGit(t, repo, "add", "file.txt")
	commitGit(t, repo, "commit", "-qm", "track file")
	dir, _, err := AddWorktree(t.Context(), t.TempDir(), repo, "recheck", "")
	if err != nil {
		t.Fatal(err)
	}
	rev := CurrentRevision(t.Context(), dir)
	writeRemovalFixture(t, filepath.Join(repo, ".git", "info", "exclude"), ".env\n")
	ignored := filepath.Join(dir, ".env")
	writeRemovalFixture(t, ignored, "local")
	if err := RemoveCleanWorktree(t.Context(), dir, rev); err != ErrIgnoredFiles {
		t.Fatalf("ignored file: %v", err)
	}
	if err := os.Remove(ignored); err != nil {
		t.Fatal(err)
	}
	writeRemovalFixture(t, filepath.Join(dir, "file.txt"), "edit")
	if err := RemoveCleanWorktree(t.Context(), dir, rev); err != ErrLocalChanges {
		t.Fatalf("unstaged edit: %v", err)
	}
	commitGit(t, dir, "add", "file.txt")
	if err := RemoveCleanWorktree(t.Context(), dir, rev); err != ErrLocalChanges {
		t.Fatalf("staged edit: %v", err)
	}
	if got := commitGit(t, dir, "show", ":file.txt"); got != "edit" {
		t.Fatalf("staged content changed: %q", got)
	}
}

func TestRemoveManagedWorktreePreservesUntrackedFilesHiddenByStatusConfig(t *testing.T) {
	repo := commitFixture(t)
	commitGit(t, repo, "config", "status.showUntrackedFiles", "no")
	worktree, _, err := AddWorktree(t.Context(), t.TempDir(), repo, "untracked", "")
	if err != nil {
		t.Fatal(err)
	}
	writeRemovalFixture(t, filepath.Join(repo, ".git", "info", "exclude"), "cache.log\n")
	writeRemovalFixture(t, filepath.Join(worktree, "cache.log"), "generated\n")
	file := filepath.Join(worktree, "notes.txt")
	writeRemovalFixture(t, file, "keep me\n")

	if err := RemoveManagedWorktree(t.Context(), worktree, "jaz/untracked", "snapshot"); err == nil {
		t.Fatal("pruned a checkout with untracked user work")
	}
	if got, err := os.ReadFile(file); err != nil || string(got) != "keep me\n" {
		t.Fatalf("untracked file = %q, %v", got, err)
	}
}

func TestRemoveManagedWorktreeProtectsHiddenTrackedFiles(t *testing.T) {
	repo := commitFixture(t)
	writeRemovalFixture(t, filepath.Join(repo, "file.txt"), "base\n")
	commitGit(t, repo, "add", "file.txt")
	commitGit(t, repo, "commit", "-qm", "track file")
	writeRemovalFixture(t, filepath.Join(repo, ".git", "info", "exclude"), "cache.log\n")

	for _, flag := range []string{"assume-unchanged", "skip-worktree"} {
		t.Run(flag, func(t *testing.T) {
			worktree, _, err := AddWorktree(t.Context(), t.TempDir(), repo, flag, "")
			if err != nil {
				t.Fatal(err)
			}
			commitGit(t, worktree, "update-index", "--"+flag, "file.txt")
			file := filepath.Join(worktree, "file.txt")
			writeRemovalFixture(t, file, "local edit\n")
			writeRemovalFixture(t, filepath.Join(worktree, "cache.log"), "generated\n")

			if err := RemoveManagedWorktree(t.Context(), worktree, "jaz/"+flag, "snapshot"); err == nil {
				t.Fatal("pruned a checkout with a hidden tracked edit")
			}
			if got, err := os.ReadFile(file); err != nil || string(got) != "local edit\n" {
				t.Fatalf("tracked file = %q, %v", got, err)
			}
		})
	}

	t.Run("sparse checkout", func(t *testing.T) {
		worktree, _, err := AddWorktree(t.Context(), t.TempDir(), repo, "sparse", "")
		if err != nil {
			t.Fatal(err)
		}
		commitGit(t, worktree, "sparse-checkout", "set", "--no-cone", "/other.txt")
		local := filepath.Join(worktree, "cache.log")
		writeRemovalFixture(t, local, "generated\n")
		if err := RemoveManagedWorktree(t.Context(), worktree, "jaz/sparse", "snapshot"); err == nil {
			t.Fatal("pruned a sparse checkout with an ignored file")
		}
		if err := os.Remove(local); err != nil {
			t.Fatal(err)
		}
		if err := RemoveManagedWorktree(t.Context(), worktree, "jaz/sparse", "snapshot"); err != nil {
			t.Fatalf("prune sparse checkout: %v", err)
		}
		if _, err := os.Stat(worktree); !os.IsNotExist(err) {
			t.Fatalf("sparse checkout still exists: %v", err)
		}
	})
}

func TestRemoveManagedWorktreePreservesPendingMerge(t *testing.T) {
	repo := commitFixture(t)
	worktree, _, err := AddWorktree(t.Context(), t.TempDir(), repo, "merging", "")
	if err != nil {
		t.Fatal(err)
	}
	commitGit(t, repo, "commit", "--allow-empty", "-qm", "upstream")
	commitGit(t, worktree, "commit", "--allow-empty", "-qm", "local")
	commitGit(t, worktree, "merge", "--no-commit", "main")
	before := commitGit(t, worktree, "rev-parse", "MERGE_HEAD")
	if status := commitGit(t, worktree, "status", "--porcelain"); status != "" {
		t.Fatalf("expected clean pending merge, got %q", status)
	}

	if err := RemoveManagedWorktree(t.Context(), worktree, "jaz/merging", "snapshot"); err == nil {
		t.Fatal("pruned a checkout with a pending merge")
	}
	if got := commitGit(t, worktree, "rev-parse", "MERGE_HEAD"); got != before {
		t.Fatalf("pending merge changed from %s to %s", before, got)
	}
}

func TestRemoveManagedWorktreePreservesUnmergedIndex(t *testing.T) {
	ctx := t.Context()
	repo := commitFixture(t)
	writeRemovalFixture(t, filepath.Join(repo, "file.txt"), "base\n")
	commitGit(t, repo, "add", "file.txt")
	commitGit(t, repo, "commit", "-qm", "track file")
	worktree, _, err := AddWorktree(ctx, t.TempDir(), repo, "conflicted", "")
	if err != nil {
		t.Fatal(err)
	}
	writeRemovalFixture(t, filepath.Join(repo, "file.txt"), "upstream\n")
	commitGit(t, repo, "commit", "-qam", "upstream edit")
	writeRemovalFixture(t, filepath.Join(worktree, "file.txt"), "local\n")
	commitGit(t, worktree, "commit", "-qam", "local edit")
	if _, err := git(ctx, worktree, "merge", "--squash", "main"); err == nil {
		t.Fatal("expected squash merge conflict")
	}
	before := commitGit(t, worktree, "ls-files", "--unmerged")
	if before == "" {
		t.Fatal("squash merge did not leave unmerged index entries")
	}

	if err := RemoveManagedWorktree(ctx, worktree, "jaz/conflicted", "snapshot"); err == nil {
		t.Fatal("pruned a checkout with unmerged index entries")
	}
	if got := commitGit(t, worktree, "ls-files", "--unmerged"); got != before {
		t.Fatalf("unmerged index entries changed: %q", got)
	}
}

func writeRemovalFixture(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}
