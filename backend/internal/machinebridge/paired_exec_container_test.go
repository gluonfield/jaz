//go:build linux || windows

package machinebridge

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cambridgeadvancedsystems/jaz-harness/executor"
	"github.com/cambridgeadvancedsystems/jaz-harness/executor/execserver"
)

func TestPairedContainerShell(t *testing.T) {
	if os.Getenv("JAZ_PAIRED_SHELL_IMAGE") == "" {
		t.Skip("requires a local paired shell engine and JAZ_PAIRED_SHELL_IMAGE")
	}
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	engine, err := findPairedContainerEngine(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("JAZ_PAIRED_TEST_SECRET", "backend-secret")
	base := t.TempDir()
	root := filepath.Join(base, "workspace")
	protected := filepath.Join(root, "nested", "protected")
	if err := os.MkdirAll(protected, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, filename := range []string{filepath.Join(base, "outside.txt"), filepath.Join(protected, "fixture.txt")} {
		if err := os.WriteFile(filename, []byte("fixture"), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	guard, err := NewPolicyGuard([]FolderGrant{
		{ID: "write", RootPath: root, Mode: AccessReadWrite},
		{ID: "delete", RootPath: root, Mode: AccessReadWriteDelete},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer guard.Close()
	launcher := newPairedExecLauncher(guard)
	defer launcher.Close()
	for _, test := range []struct {
		name, grant   string
		protectedDirs []string
		allowDelete   bool
	}{
		{name: "read-write", grant: "write"},
		{name: "read-write-delete", grant: "delete", allowDelete: true},
		{name: "protected-subtree", grant: "delete", protectedDirs: []string{"nested/protected"}},
	} {
		t.Run(test.name, func(t *testing.T) {
			session, err := launcher.Start(ctx, ExecStartRequest{GrantID: test.grant, RunID: "fixture", ReadOnlyDirs: test.protectedDirs})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = launcher.Stop(ctx, ExecStopRequest{SessionID: session.SessionID}) })
			client, err := execserver.Dial(ctx, session.Endpoint, session.AuthToken, session.Cwd)
			if err != nil {
				t.Fatal(err)
			}
			defer client.Close()
			run := func(command string, success bool) string {
				t.Helper()
				res, err := client.Exec(ctx, executor.ExecRequest{Command: command, Shell: true})
				if err != nil || (res.ExitCode == 0) != success {
					t.Fatalf("%q: %+v, %v", command, res, err)
				}
				return res.Stdout
			}
			if got := run(`printf '%s' "${JAZ_PAIRED_TEST_SECRET}"; printf 'inside' > allowed.txt; cat allowed.txt`, true); got != "inside" {
				t.Fatalf("stdout = %q", got)
			}
			location, err := client.Exec(ctx, executor.ExecRequest{Command: "pwd", Shell: true, Cwd: filepath.Join(root, "nested")})
			if err != nil || location.ExitCode != 0 || strings.TrimSpace(location.Stdout) != "/workspace/nested" {
				t.Fatalf("working directory = %+v, %v", location, err)
			}
			run("cat ../outside.txt", false)
			run("rm allowed.txt", test.allowDelete)
			if len(test.protectedDirs) != 0 {
				run("printf changed > nested/protected/fixture.txt", false)
				run("mv nested moved", false)
			}

			res, err := client.ExecStart(ctx, executor.ExecRequest{Command: "cat /etc/hostname; sleep 30 & wait", Shell: true, TimeoutMS: 500})
			containerID := strings.TrimSpace(res.Stdout)
			if err != nil || !res.Running || containerID == "" {
				t.Fatalf("start = %+v, %v", res, err)
			}
			if err := engine.command(ctx, "container", "inspect", containerID).Run(); err != nil {
				t.Fatalf("inspect running container: %v", err)
			}
			if err := launcher.Stop(ctx, ExecStopRequest{SessionID: session.SessionID}); err != nil {
				t.Fatal(err)
			}
			names, err := engine.command(ctx, "container", "ls", "--all", "--quiet", "--filter", "id="+containerID).Output()
			if err != nil || len(names) > 0 {
				t.Fatalf("containers after stop = %q, %v", names, err)
			}
		})
	}
}
