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
	cfg := ShareConfig{Grants: []FolderGrant{{ID: "workspace", RootPath: alias, Mode: AccessReadWrite}}}
	other := filepath.Join(base, "second-alias")
	if err := os.Symlink(parent, other); err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{parent, child, filepath.Join(alias, "project")} {
		if got, err := resolveFolder(cfg.Grants, dir); err != nil || got.GrantID != "workspace" {
			t.Fatalf("inherited access for %q = %+v, %v", dir, got, err)
		}
	}
	if err := cfg.ShareProjectFolders("project", map[string]string{"child": child}); err != nil || len(cfg.Grants) != 1 {
		t.Fatalf("redundant project grant: %+v, %v", cfg.Grants, err)
	}
	if got, err := resolveFolder(cfg.Grants, sibling); err != nil || got.GrantID != "" {
		t.Fatalf("sibling access = %+v, %v", got, err)
	}
	for _, root := range []string{parent, alias, other} {
		err := cfg.ShareProjectFolders("project", map[string]string{"link": filepath.Join(root, "escape")})
		if !errors.Is(err, ErrSymlinkEscape) || len(cfg.Grants) != 1 {
			t.Fatalf("shared a symlink escape via %s: %+v, %v", root, cfg.Grants, err)
		}
	}
	if _, err := resolveFolder(cfg.Grants, escape+"/../default"); !errors.Is(err, ErrPathOutsideGrant) {
		t.Fatalf("accepted traversal through symlink: %v", err)
	}
	cfg.Grants = append(cfg.Grants, FolderGrant{ID: "nested", RootPath: filepath.Join(parent, "project"), Mode: AccessReadOnly})
	cfg.AllowExec = true
	status := BridgeStatus{Connected: true, Config: cfg}
	if got, err := status.Folder(child); err != nil || got.GrantID != "nested" || got.Mode != AccessReadOnly {
		t.Fatalf("more specific read-only grant = %+v, %v", got, err)
	}
	for _, id := range []string{"workspace", "nested"} {
		if _, err := status.ExecutionFolder(child, id, ""); !errors.Is(err, ErrAccessDenied) {
			t.Fatalf("read-only project accepted grant %q: %v", id, err)
		}
	}
}

func TestProjectGrantReplacedByExplicitParent(t *testing.T) {
	parent := t.TempDir()
	child := filepath.Join(parent, "repo")
	if err := os.Mkdir(child, 0o755); err != nil {
		t.Fatal(err)
	}
	var cfg ShareConfig
	folders := map[string]string{"repo": child}
	if err := cfg.ShareProjectFolders("project", folders); err != nil {
		t.Fatal(err)
	}
	cfg.Grants[0].Mode = AccessReadOnly
	if err := cfg.ShareProjectFolders("project", folders); err != nil || len(cfg.Grants) != 1 || cfg.Grants[0].Mode != AccessReadOnly {
		t.Fatalf("project update upgraded read-only access: %+v, %v", cfg.Grants, err)
	}
	cfg.Grants[0].Mode = AccessReadWrite
	cfg.Grants = append(cfg.Grants, FolderGrant{ID: "docs", RootPath: parent, Mode: AccessReadOnly})
	if err := cfg.ShareProjectFolders("project", folders); err != nil {
		t.Fatal(err)
	}
	if len(cfg.Grants) != 1 || cfg.Grants[0].ID != "docs" {
		t.Fatalf("retained automatic write permission: %+v", cfg.Grants)
	}
}

func TestMissingGrantCannotLoosenOverlappingAccess(t *testing.T) {
	parent := t.TempDir()
	alias := filepath.Join(t.TempDir(), "alias")
	if err := os.Symlink(parent, alias); err != nil {
		t.Fatal(err)
	}
	missing := filepath.Join(alias, "private")
	status := BridgeStatus{Connected: true, Config: ShareConfig{Enabled: true, AllowExec: true, Grants: []FolderGrant{
		{ID: "outer", RootPath: parent, Mode: AccessReadWrite},
		{ID: "inner", RootPath: missing, Mode: AccessReadOnly},
	}}}
	if _, err := status.ExecutionFolder(parent, "outer", ""); err == nil {
		t.Fatal("allowed the parent of a missing read-only share through an alias")
	}
	child := filepath.Join(parent, "public")
	if err := os.Mkdir(child, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := status.ExecutionFolder(child, "outer", ""); err != nil {
		t.Fatalf("unrelated canonical sibling: %v", err)
	}
	changed := status.Config.Clone()
	changed.Grants[1].Mode = AccessReadWrite
	if _, err := NormalizeShareConfig(changed, "desktop", status.Config.Grants); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("changed permissions for a missing folder: %v", err)
	}
	if err := os.Symlink(filepath.Join(parent, "absent"), missing); err != nil {
		t.Fatal(err)
	}
	if _, err := status.ExecutionFolder(child, "outer", ""); err == nil {
		t.Fatal("ignored a dangling grant alias")
	}
	if _, err := NormalizeShareConfig(status.Config, "desktop", status.Config.Grants); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("accepted a dangling link as an absent folder: %v", err)
	}
}
