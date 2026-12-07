package acp_test

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

func TestSessionsWorkInTheirFurtherFolders(t *testing.T) {
	for _, supported := range []bool{true, false} {
		name := "advertised"
		if !supported {
			name = "not advertised"
		}
		t.Run(name, func(t *testing.T) {
			root, workspace := t.TempDir(), t.TempDir()
			store, err := sqlitestore.New(root)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = store.Close() })
			repo, plain := t.TempDir(), t.TempDir()
			for _, args := range [][]string{
				{"init", "-q", "-b", "main"},
				{"config", "user.email", "test@jaz"},
				{"config", "user.name", "jaz"},
				{"commit", "-q", "--allow-empty", "-m", "init"},
			} {
				if out, err := exec.Command("git", append([]string{"-C", repo}, args...)...).CombinedOutput(); err != nil {
					t.Fatalf("git %v: %v %s", args, err, out)
				}
			}
			requestLog := filepath.Join(root, "requests.jsonl")
			env := map[string]string{"JAZ_FAKE_ACP_RESUME": "1", "JAZ_FAKE_ACP_REQUEST_LOG": requestLog}
			if supported {
				env["JAZ_FAKE_ACP_ADDITIONAL_DIRECTORIES"] = "1"
			}
			newManager := func() *acp.Manager {
				return newFakeNamedAgentManagerWithOptions(t, store, root, acp.AgentCodex, env, "", "", func(cfg *acp.Config) { cfg.Workspace = workspace })
			}

			first := newManager()
			t.Cleanup(first.Close)
			session, err := first.CreateSession(t.Context(), acp.SpawnRequest{
				ACPAgent: acp.AgentCodex,
				Slug:     "folders",
				Folders:  []acp.Folder{{Path: repo, Worktree: true}, {Path: plain}},
			})
			if err != nil {
				t.Fatal(err)
			}
			worktree := filepath.Join(workspace, ".worktrees", session.Slug+".1")
			wantRepo, err := filepath.EvalSymlinks(repo)
			if err != nil {
				t.Fatal(err)
			}
			want := []storage.RuntimeDirectory{{Cwd: worktree, ProjectPath: wantRepo}, {Cwd: plain}}
			stored, err := store.LoadSession(session.ID)
			if err != nil || !slices.Equal(stored.RuntimeRef.AdditionalDirectories, want) {
				t.Fatalf("stored folders = %+v %v, want %+v", stored.RuntimeRef, err, want)
			}
			branch, err := exec.Command("git", "-C", worktree, "rev-parse", "--abbrev-ref", "HEAD").Output()
			if err != nil || strings.TrimSpace(string(branch)) != "jaz/"+session.Slug+".1" {
				t.Fatalf("folder worktree branch = %q %v", branch, err)
			}
			sendAndWait(t, t.Context(), first, session.ID, "Check both folders.")
			first.Close()

			if out, err := exec.Command("git", "-C", repo, "worktree", "remove", "--force", worktree).CombinedOutput(); err != nil {
				t.Fatalf("remove worktree: %v %s", err, out)
			}
			second := newManager()
			t.Cleanup(second.Close)
			sendAndWait(t, t.Context(), second, session.ID, "Carry on.")
			if _, err := os.Stat(worktree); err != nil {
				t.Fatalf("folder worktree not restored on resume: %v", err)
			}

			var sent []string
			for _, request := range readFakeACPRequests(t, requestLog) {
				if request.Method != "session/new" && request.Method != "session/resume" {
					continue
				}
				var params struct {
					AdditionalDirectories []string `json:"additionalDirectories"`
				}
				if err := json.Unmarshal(request.Params, &params); err != nil {
					t.Fatal(err)
				}
				sent = append(sent, request.Method)
				wantDirs := []string{worktree, plain}
				if !supported {
					wantDirs = nil
				}
				if !slices.Equal(params.AdditionalDirectories, wantDirs) {
					t.Fatalf("%s additionalDirectories = %q, want %q", request.Method, params.AdditionalDirectories, wantDirs)
				}
			}
			if !slices.Equal(sent, []string{"session/new", "session/resume"}) {
				t.Fatalf("session requests = %q", sent)
			}
		})
	}
}
