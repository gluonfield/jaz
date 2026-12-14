package gitinfo

import (
	"os"
	"path/filepath"
	"testing"
)

func TestProjectWorktreeStaysInsideProject(t *testing.T) {
	project := commitFixture(t)
	outside := t.TempDir()
	parent := filepath.Join(project, ".worktrees")
	if err := os.Symlink(outside, parent); err != nil {
		t.Fatal(err)
	}
	if _, err := EnsureProjectWorktree(t.Context(), project, "cloud-test"); err == nil {
		t.Fatal("created a worktree through a symlink")
	}
	if err := os.Remove(parent); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		got, err := EnsureProjectWorktree(t.Context(), project, "cloud-test")
		if err != nil || got != filepath.Join(parent, "cloud-test") {
			t.Fatalf("create or reopen worktree: %q, %v", got, err)
		}
	}
	if err := os.Mkdir(filepath.Join(parent, "cloud-unrelated"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := EnsureProjectWorktree(t.Context(), project, "cloud-unrelated"); err == nil {
		t.Fatal("reopened an unrelated directory as a worktree")
	}
	if err := os.Symlink(outside, filepath.Join(parent, "cloud-other")); err != nil {
		t.Fatal(err)
	}
	if _, err := EnsureProjectWorktree(t.Context(), project, "cloud-other"); err == nil {
		t.Fatal("reopened a symlink as a worktree")
	}
}
