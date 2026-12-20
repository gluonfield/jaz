package server

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/gitinfo"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

func TestArchiveProtectsUnclassifiedIgnoredFiles(t *testing.T) {
	workspace, repo, tree, store, session := managedWorktreeSession(t, "protect-local", storage.RuntimeACP)
	if err := os.WriteFile(filepath.Join(tree, "file.txt"), []byte("one\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, ".git", "info", "exclude"), []byte(".env\n"), 0600); err != nil {
		t.Fatal(err)
	}
	local := filepath.Join(tree, ".env")
	if err := os.WriteFile(local, []byte("important"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := store.SetArchived(session.ID, true); err != nil {
		t.Fatal(err)
	}
	s := &Server{Store: store, Workspace: workspace}
	s.PruneManagedWorktrees(t.Context())
	if got, err := os.ReadFile(local); err != nil || string(got) != "important" {
		t.Fatalf("lost ignored file: %s %v", got, err)
	}
}

func TestStorageReviewRequiresExplicitSelection(t *testing.T) {
	workspace, repo, _, store, _ := managedWorktreeSession(t, "legacy", storage.RuntimeACP)
	path := filepath.Join(workspace, "repo", "runs")
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, ".git", "info", "exclude"), []byte("runs/\n"), 0600); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(path, "old.txt")
	if err := os.WriteFile(file, []byte("old"), 0600); err != nil {
		t.Fatal(err)
	}
	s := &Server{Store: store, Workspace: workspace}
	h := s.Handler()
	request := func(method string, body []byte, want int) []byte {
		t.Helper()
		r := httptest.NewRequest(method, "http://localhost/v1/local/storage", bytes.NewReader(body))
		r.RemoteAddr = "127.0.0.1:2345"
		r.Header.Set("Content-Type", "application/json")
		res := httptest.NewRecorder()
		h.ServeHTTP(res, r)
		if res.Code != want {
			t.Fatalf("storage: %d %s", res.Code, res.Body.String())
		}
		return res.Body.Bytes()
	}
	selectRuns := func() []byte {
		t.Helper()
		var view struct {
			Items []struct{ Path, Token string }
		}
		if err := json.Unmarshal(request("GET", nil, 200), &view); err != nil {
			t.Fatal(err)
		}
		for _, item := range view.Items {
			if item.Path == path && item.Token != "" {
				raw, _ := json.Marshal(map[string]string{"token": item.Token})
				return raw
			}
		}
		t.Fatalf("runs missing: %v", view)
		return nil
	}
	previous := selectRuns()
	old := selectRuns()
	request("POST", previous, 409)
	s.MaintainStorage(t.Context())
	if _, err := os.Stat(file); err != nil {
		t.Fatal("legacy runs removed automatically")
	}
	if err := os.WriteFile(file, []byte("user edit"), 0600); err != nil {
		t.Fatal(err)
	}
	request("POST", old, 409)
	request("POST", []byte(`{"token":"../repo"}`), 409)
	request("POST", selectRuns(), 200)
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("approved runs remain")
	}
	if _, err := os.Stat(filepath.Join(repo, "file.txt")); err != nil {
		t.Fatal(err)
	}
}

func TestExternalMergeReleasesAndRestoresExactBranch(t *testing.T) {
	workspace, repo, tree, store, session := managedWorktreeSession(t, "external-merge", storage.RuntimeACP)
	s := &Server{Store: store, Workspace: workspace}
	if err := gitinfo.CommitAll(t.Context(), tree, "ready"); err != nil {
		t.Fatal(err)
	}
	tip := gitinfo.CurrentRevision(t.Context(), tree)
	s.PruneManagedWorktrees(t.Context())
	if _, err := os.Stat(tree); err != nil {
		t.Fatalf("unmerged work was removed: %v", err)
	}
	if out, err := exec.Command("git", "-C", repo, "merge", "--ff-only", tip.Branch).CombinedOutput(); err != nil {
		t.Fatalf("merge: %v %s", err, out)
	}
	s.PruneManagedWorktrees(t.Context())
	if _, err := os.Stat(tree); !os.IsNotExist(err) {
		t.Fatalf("merged tree retained: %v", err)
	}
	if out, err := exec.Command("git", "-C", repo, "branch", "-d", tip.Branch).CombinedOutput(); err != nil {
		t.Fatalf("delete merged branch: %v %s", err, out)
	}
	if info, ok := s.missingWorktreeInfo(t.Context(), session); !ok || !info.WorktreeRestorable {
		t.Fatalf("cannot restore after branch removal: %+v", info)
	}
	other := filepath.Join(workspace, "unrelated")
	if out, err := exec.Command("git", "-C", repo, "worktree", "add", "-b", "unrelated", other).CombinedOutput(); err != nil {
		t.Fatalf("%v %s", err, out)
	}
	if err := os.Rename(other, other+"-offline"); err != nil {
		t.Fatal(err)
	}
	if err := s.ensureManagedWorktree(t.Context(), session); err != nil {
		t.Fatal(err)
	}
	s.PruneManagedWorktrees(t.Context())
	if _, err := os.Stat(filepath.Join(repo, ".git", "worktrees", "unrelated", "HEAD")); err != nil {
		t.Error("restoring one checkout pruned another")
	}
	if got := gitinfo.CurrentRevision(t.Context(), tree); got != tip {
		t.Fatalf("restored %v want %v", got, tip)
	}
}
