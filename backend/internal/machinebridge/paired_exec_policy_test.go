package machinebridge

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/gluonfield/jaz-harness/executor"
)

func TestPairedWorkspaceUnderReadOnlyParent(t *testing.T) {
	root := t.TempDir()
	project := filepath.Join(root, "shared", "project")
	if err := os.MkdirAll(project, 0o755); err != nil {
		t.Fatal(err)
	}
	guard, err := NewPolicyGuard([]FolderGrant{{ID: "work", RootPath: root, Mode: AccessReadWriteDelete}})
	if err != nil {
		t.Fatal(err)
	}
	defer guard.Close()
	policy, err := guard.pairedExecPolicy(ExecStartRequest{
		GrantID: "work", Cwd: "shared/project", ReadOnlyDirs: []string{"shared"},
	})
	if err != nil {
		t.Fatal(err)
	}
	workspace := policy.workspaceAccess()
	defer workspace.Root.Close()
	if name, err := workspace.Resolve(filepath.Join(project, "file"), executor.FileRead); err != nil || name != "file" {
		t.Fatalf("absolute project file = %q, %v", name, err)
	}
	if _, err := workspace.Resolve(filepath.Join(root, "elsewhere"), executor.FileRead); !errors.Is(err, ErrPathOutsideGrant) {
		t.Fatalf("file outside project = %v", err)
	}
	for _, access := range []executor.FileAccess{executor.FileWrite, executor.FileDelete} {
		if _, err := workspace.Resolve("file", access); !errors.Is(err, os.ErrPermission) {
			t.Fatalf("access %v under read-only parent = %v", access, err)
		}
	}
	if _, err := guard.Resolve("work", "elsewhere", OpWrite); err != nil {
		t.Fatalf("session changed the underlying grant: %v", err)
	}
}
