package worktrees

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionlock"
	"github.com/gluonfield/jaz/backend/internal/storage"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
)

func TestRunExpiryPreservesDeliveredFilesAndLiveWork(t *testing.T) {
	root := t.TempDir()
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	thread, err := store.CreateSession(storage.CreateSession{Slug: "test", Runtime: storage.RuntimeACP})
	if err != nil {
		t.Fatal(err)
	}
	env, err := Environment(root, thread.ID)
	if err != nil {
		t.Fatal(err)
	}
	dir := env["JAZ_RUN_DIR"]
	draft := filepath.Join(dir, "throwaway")
	delivered := filepath.Join(dir, "a report.md")
	output := filepath.Join(env["JAZ_OUTPUT_DIR"], "answer.txt")
	for _, path := range []string{draft, delivered, output} {
		if err := os.WriteFile(path, []byte("kept"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.AppendSessionEvents(thread.ID, sessionevents.Event{Type: sessionevents.TypeACPMessage, Content: "100% done [report](<" + strings.ReplaceAll(delivered, " ", "%20") + ">)"}); err != nil {
		t.Fatal(err)
	}
	live := true
	p := Pruner{Workspace: root, Store: store, Lock: sessionlock.New().Lock, Terminal: func(string) bool { return live }, Log: log.Default()}
	sweep := func(at time.Time) {
		if err := p.sweepRuns(t.Context(), at, 10<<30, 0); err != nil {
			t.Fatal(err)
		}
	}
	sweep(time.Now().Add(25 * time.Hour))
	if _, err := os.Stat(draft); err != nil {
		t.Fatal("live terminal lost scratch")
	}
	live = false
	sweep(time.Now())
	if _, err := os.Stat(draft); err != nil {
		t.Fatal("premature expiry")
	}
	sweep(time.Now().Add(25 * time.Hour))
	if _, err := os.Stat(draft); !os.IsNotExist(err) {
		t.Fatal("expired scratch remains")
	}
	if err := os.Remove(filepath.Join(store.SessionsDir(), thread.ID, "events.jsonl")); err != nil {
		t.Fatal(err)
	}
	sweep(time.Now().Add(50 * time.Hour))
	for _, path := range []string{delivered, output} {
		if got, err := os.ReadFile(path); err != nil || string(got) != "kept" {
			t.Fatalf("lost %q: %v", path, err)
		}
	}
}

func TestSharedCacheBudgetAndPressure(t *testing.T) {
	root := t.TempDir()
	a, err := Environment(root, "a")
	if err != nil {
		t.Fatal(err)
	}
	b, err := Environment(root, "b")
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"GOCACHE", "BUN_INSTALL_CACHE_DIR", "npm_config_cache"} {
		if a[key] == "" || a[key] != b[key] {
			t.Fatalf("not shared: %s", key)
		}
	}
	if a["JAZ_RUN_DIR"] == b["JAZ_RUN_DIR"] {
		t.Fatal("scratch shared")
	}
	dir := a["GOCACHE"]
	old := filepath.Join(dir, "old")
	newPath := filepath.Join(dir, "new")
	for _, path := range []string{old, newPath} {
		if err := os.WriteFile(path, []byte("12345"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	at := time.Now().Add(-48 * time.Hour)
	if err := os.Chtimes(old, at, at); err != nil {
		t.Fatal(err)
	}
	if err := trimBuildCache(t.Context(), dir, 5, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Fatal("cache exceeded budget")
	}
	if _, err := os.Stat(newPath); err != nil {
		t.Fatal(err)
	}
	if err := trimBuildCache(t.Context(), dir, 100, ^uint64(0)); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(newPath); err != nil {
		t.Fatal("recent build file removed under pressure")
	}
	if err := os.Chtimes(newPath, at, at); err != nil {
		t.Fatal(err)
	}
	if err := trimBuildCache(t.Context(), dir, 100, ^uint64(0)); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(newPath); !os.IsNotExist(err) {
		t.Fatal("free-space pressure ignored")
	}
}

func TestSimulatorExpiryTargetsOnlyPrivateSet(t *testing.T) {
	dir := t.TempDir()
	var commands []string
	run := func(_ context.Context, args ...string) ([]byte, error) {
		commands = append(commands, strings.Join(args, " "))
		return []byte(`{"devices":{"ios":[{"udid":"9E70BC94-FFAA-4B67-B6F6-586740A98E73","state":"Booted"}]}}`), nil
	}
	if err := expireSimulators(t.Context(), dir, run); err != nil {
		t.Fatal(err)
	}
	want := "--set " + dir + " "
	if len(commands) != 3 || commands[0] != want+"list devices --json" || commands[1] != want+"shutdown 9E70BC94-FFAA-4B67-B6F6-586740A98E73" || commands[2] != want+"delete 9E70BC94-FFAA-4B67-B6F6-586740A98E73" {
		t.Fatal(commands)
	}
}

func TestStorageReviewSeparatesRunsAndRejectsReplacedDirectories(t *testing.T) {
	workspace, _ := jobRepo(t)
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	p := Pruner{Workspace: workspace, Store: store, Lock: sessionlock.New().Lock, Terminal: func(string) bool { return false }}
	one := filepath.Join(workspace, "runs", "first")
	two := filepath.Join(workspace, "runs", "second")
	for _, dir := range []string{one, two} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "data"), []byte("test"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	view, err := p.Inspect(t.Context(), "")
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Items) != 2 || view.Items[0].Token == "" || view.Items[0].Path != one || view.Items[1].Path != two {
		t.Fatalf("expected individual runs: %+v", view.Items)
	}
	if err := os.Rename(one, one+".moved"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(two, one); err != nil {
		t.Fatal(err)
	}
	if err := p.Reclaim(t.Context(), view.Items[0]); err == nil {
		t.Fatal("followed replacement symlink")
	}
	if _, err := os.Stat(filepath.Join(two, "data")); err != nil {
		t.Fatal(err)
	}
}

func TestDeliveredBundleDoesNotEvictFreshScratch(t *testing.T) {
	root := t.TempDir()
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	p := Pruner{Store: store, Workspace: root, Lock: sessionlock.New().Lock, Terminal: func(string) bool { return false }, Log: log.Default()}
	var paths []string
	for _, slug := range []string{"delivered", "recent"} {
		thread, err := store.CreateSession(storage.CreateSession{Slug: slug})
		if err != nil {
			t.Fatal(err)
		}
		env, err := Environment(root, thread.ID)
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(env["JAZ_RUN_DIR"], "file")
		if err := os.WriteFile(path, []byte("value"), 0600); err != nil {
			t.Fatal(err)
		}
		paths = append(paths, path)
		if slug == "delivered" {
			if err := store.AppendSessionEvents(thread.ID, sessionevents.Event{Type: sessionevents.TypeACPMessage, Content: path}); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := p.sweepRuns(t.Context(), time.Now(), 5, 0); err != nil {
		t.Fatal(err)
	}
	for _, path := range paths {
		if _, err := os.Stat(path); err != nil {
			t.Fatalf("delivery counted against scratch limit: %v", err)
		}
	}
}
