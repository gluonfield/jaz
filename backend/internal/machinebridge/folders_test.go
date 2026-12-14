package machinebridge

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestProjectFolderInheritance(t *testing.T) {
	base := t.TempDir()
	parent := filepath.Join(base, "default")
	child := filepath.Join(parent, "project", ".worktrees", "feature")
	sibling := filepath.Join(base, "default2")
	for _, dir := range []string{child, sibling} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	alias := filepath.Join(base, "workspace")
	escape := filepath.Join(parent, "escape")
	if err := os.Symlink(parent, alias); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(sibling, escape); err != nil {
		t.Fatal(err)
	}
	cfg := DefaultShareConfig(alias, "desktop")
	for _, dir := range []string{parent, child, filepath.Join(alias, "project")} {
		if got, err := ResolveFolder(cfg.Grants, dir); err != nil || got.GrantID != "workspace" {
			t.Fatalf("inherited access for %q = %+v, %v", dir, got, err)
		}
	}
	if err := cfg.ShareProjectFolders("project", map[string]string{"child": child}); err != nil || len(cfg.Grants) != 1 {
		t.Fatalf("redundant project grant: %+v, %v", cfg.Grants, err)
	}
	if got, err := ResolveFolder(cfg.Grants, sibling); err != nil || got.GrantID != "" {
		t.Fatalf("sibling access = %+v, %v", got, err)
	}
	if err := cfg.ShareProjectFolders("project", map[string]string{"link": filepath.Join(alias, "escape")}); !errors.Is(err, ErrSymlinkEscape) || len(cfg.Grants) != 1 {
		t.Fatalf("shared a symlink escape: %+v, %v", cfg.Grants, err)
	}
	cfg.Grants = append(cfg.Grants, FolderGrant{ID: "nested", RootPath: filepath.Join(parent, "project"), Mode: AccessReadOnly})
	if got, err := ResolveFolder(cfg.Grants, child); err != nil || got.GrantID != "nested" {
		t.Fatalf("more specific read-only grant = %+v, %v", got, err)
	}
}
