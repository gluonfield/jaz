package swarm

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/threads"
	wire "github.com/gluonfield/jaz/protocol/swarm"
)

type testRuntime struct {
	*sqlite.Store
	working    map[string]bool
	stopped    string
	killed     []string
	onKill     func()
	onCreate   func()
	modelError error
}

func (r *testRuntime) CreateWorker(_ context.Context, parent storage.Session, worker Worker) (storage.Session, error) {
	if r.onCreate != nil {
		r.onCreate()
	}
	return r.CreateSession(storage.CreateSession{Title: worker.Name, Runtime: storage.RuntimeACP,
		RuntimeRef: parent.RuntimeRef, Model: worker.Model, ParentID: parent.ID, SourceType: storage.SourceSwarmWorker})
}

func (r *testRuntime) Activity(id string) Activity {
	if id == r.stopped {
		return Activity{State: wire.Stopped, Wakeable: true}
	}
	session, _ := r.LoadSession(id)
	queued := len(session.QueuedMessages) > 0
	if queued || r.working[id] {
		return Activity{State: wire.Working, Queued: queued, Wakeable: true}
	}
	return Activity{State: wire.Waiting, Wakeable: !session.Archived}
}

func (r *testRuntime) Kill(_ context.Context, id string, _ bool) error {
	r.killed = append(r.killed, id)
	if r.onKill != nil {
		r.onKill()
	}
	return nil
}

func (r *testRuntime) DiscardWorker(_ context.Context, id string, _ bool) error {
	return r.DeleteThread(id)
}

func (r *testRuntime) SetModel(_ context.Context, id string, choice ModelChoice) error {
	if r.modelError != nil {
		return r.modelError
	}
	return r.UpdateSessionModel(id, choice.Model, choice.Thinking)
}

func (r *testRuntime) SetNextModel(ctx context.Context, id string, choice ModelChoice) error {
	return r.StageSwarmModel(ctx, id, storage.AgentSelection{Agent: choice.Agent, Model: choice.Model})
}

func TestSwarmPeerWakeOnParkAndRestart(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	store, err := sqlite.New(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	root, err := store.CreateSession(storage.CreateSession{Title: "Swarm root", Runtime: storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{Agent: "codex", Cwd: dir}})
	if err != nil {
		t.Fatal(err)
	}
	startSwarmTestTurn(t, store, root.ID)
	events := sessionevents.New()
	runtime := &testRuntime{Store: store, working: make(map[string]bool)}
	svc := New(store, store, threads.NewService(nil, store), runtime, events, log.New(os.Stderr))
	workers, err := svc.Add(ctx, root.ID, AddInput{Name: "build", Brief: "Read the brief", Tasks: []string{"A", "B"}})
	if err != nil {
		t.Fatal(err)
	}
	a, b := workers[0], workers[1]
	staleWorker, err := store.LoadSession(a.ThreadID)
	if err != nil {
		t.Fatal(err)
	}
	staged, err := store.CreateSession(storage.CreateSession{Title: "Interrupted setup", SourceType: storage.SourceSwarmWorker})
	if err != nil || !staged.Archived {
		t.Fatalf("worker staging = %+v, %v", staged, err)
	}
	if err := store.StartSessionTurn(staged.ID, storage.Turn{}); !errors.Is(err, storage.ErrArchivedWorker) {
		t.Fatalf("staged worker turn = %v", err)
	}
	if err := store.SetArchived(staged.ID, false); !errors.Is(err, storage.ErrArchivedWorker) {
		t.Fatalf("staged worker restore = %v", err)
	}
	checkQueue := func(id string, count int) []storage.QueuedMessage {
		t.Helper()
		session, err := store.LoadSession(id)
		if err != nil || len(session.QueuedMessages) != count {
			t.Fatalf("%s queue = %+v, %v", id, session.QueuedMessages, err)
		}
		return session.QueuedMessages
	}
	drain := func(id string) {
		t.Helper()
		session, err := store.LoadSession(id)
		if err == nil && len(session.QueuedMessages) > 0 {
			session.QueuedMessages = nil
			err = store.SaveSession(session)
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	if prompts := checkQueue(b.ThreadID, 1); !strings.Contains(prompts[0].Text, "Task slice: B") || !prompts[0].IsInternal() {
		t.Fatalf("assignment is missing from hidden queue: %+v", prompts)
	}
	drain(a.ThreadID)
	drain(b.ThreadID)
	if _, err := svc.Read(ctx, b.ThreadID, nil); err != nil {
		t.Fatal(err)
	}
	runtime.working[b.ThreadID] = true
	sub := events.Subscribe(ctx, b.ThreadID, wire.EventUpdated)
	post, err := svc.Post(ctx, a.ThreadID, "@BUILD-2 ready for review")
	if err != nil || post.Seq != 3 || !slices.Equal(post.Mentions, []string{b.Name}) {
		t.Fatalf("post = %+v, %v", post, err)
	}
	select {
	case <-sub:
	case <-time.After(time.Second):
		t.Fatal("peer did not receive board SSE notification")
	}
	if waiting, err := svc.Wait(ctx, b.ThreadID); err != nil || waiting {
		t.Fatalf("unread addressed post did not hold park: %v, %v", waiting, err)
	}
	if err := svc.reconcile(ctx, root.ID, time.Now(), func(string) {}); err != nil {
		t.Fatal(err)
	}
	checkQueue(b.ThreadID, 0)
	runtime.working[b.ThreadID] = false

	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store, err = sqlite.New(dir)
	if err != nil {
		t.Fatal(err)
	}
	recovered, err := store.LoadSession(staged.ID)
	if err != nil || !recovered.Archived || recovered.Status != storage.StatusError {
		t.Fatalf("interrupted worker staging = %+v, %v", recovered, err)
	}
	runtime.Store = store
	svc = New(store, store, threads.NewService(nil, store), runtime, events, log.New(os.Stderr))
	now := time.Now().UTC()
	if err := svc.reconcile(ctx, root.ID, now, func(string) {}); err != nil {
		t.Fatal(err)
	}
	if err := svc.reconcile(ctx, root.ID, now, func(string) {}); err != nil {
		t.Fatal(err)
	}
	if queued := checkQueue(b.ThreadID, 1); queued[0].Kind != storage.QueuedMessageKindSwarmWake || !strings.Contains(queued[0].Text, "#3") {
		t.Fatalf("restart peer wake = %+v", queued)
	}
	checkQueue(root.ID, 0)
	drain(b.ThreadID)
	page, err := svc.Read(ctx, b.ThreadID, nil)
	if err != nil || len(page.Messages) != 1 || page.Messages[0].Seq != 3 {
		t.Fatalf("read after restart = %+v, %v", page, err)
	}
	if waiting, err := svc.Wait(ctx, b.ThreadID); err != nil || !waiting {
		t.Fatalf("park after reading = %v, %v", waiting, err)
	}
	if err := svc.Model(ctx, b.ThreadID, a.Name, ModelChoice{Model: "test-model"}); err == nil || !strings.Contains(err.Error(), "not permitted") {
		t.Fatalf("worker sibling switch = %v", err)
	}
	runtime.stopped = b.ThreadID
	if err := svc.Model(ctx, root.ID, b.Name, ModelChoice{Model: "test-model"}); err == nil || !strings.Contains(err.Error(), "must be waiting") {
		t.Fatalf("stopped worker model switch = %v", err)
	}
	runtime.stopped = ""
	if err := svc.Model(ctx, root.ID, b.Name, ModelChoice{Model: "test-model"}); err != nil {
		t.Fatal(err)
	}
	if err := svc.Plan(ctx, root.ID, wire.SwarmPlan{Goal: wire.SwarmGoal{Title: "Finish review"}}); err != nil {
		t.Fatal(err)
	}
	if err := svc.reconcile(ctx, root.ID, now.Add(time.Second), func(string) {}); err != nil {
		t.Fatal(err)
	}
	if err := svc.reconcile(ctx, root.ID, now.Add(stallDelay+time.Minute), func(string) {}); err != nil {
		t.Fatal(err)
	}
	wakes := checkQueue(root.ID, 1)
	if !strings.Contains(wakes[0].Text, "#4") {
		t.Fatalf("coordinator stall wake = %+v", wakes)
	}
	drain(root.ID)
	if err := svc.reconcile(ctx, root.ID, now.Add(2*stallDelay), func(string) {}); err != nil {
		t.Fatal(err)
	}
	checkQueue(root.ID, 0)
	if err := svc.Kill(ctx, a.ThreadID, b.Name); err == nil {
		t.Fatal("peer killed a sibling")
	}
	testBoardDuringCleanup(t, svc, runtime, root.ID)
	snapshot, err := svc.Overview(ctx, root.ID, 4)
	if err != nil || len(snapshot.Messages) != 3 || snapshot.HeadSeq != 4 ||
		snapshot.Members[2].State != wire.Killed || snapshot.Members[2].Model != "test-model" || len(runtime.killed) != 2 {
		t.Fatalf("final overview = %+v, %v, killed = %v", snapshot, err, runtime.killed)
	}
	if _, err := svc.Post(ctx, b.ThreadID, "still posting"); err == nil {
		t.Fatal("killed member could post")
	}
	if err := store.StartSessionTurn(b.ThreadID, storage.Turn{}); !errors.Is(err, storage.ErrArchivedWorker) {
		t.Fatalf("killed worker turn = %v", err)
	}
	if err := store.SaveSession(staleWorker); err != nil {
		t.Fatal(err)
	}
	killed, err := store.LoadSession(a.ThreadID)
	if err != nil || !killed.Archived || len(killed.QueuedMessages) != 0 || killed.SourceID != root.ID {
		t.Fatalf("stale save reopened a killed worker: %+v, %v", killed, err)
	}
	restore := false
	if _, err := store.PatchThreadUserState(a.ThreadID, storage.ThreadUserStatePatch{Archived: &restore}); !errors.Is(err, storage.ErrArchivedWorker) {
		t.Fatalf("killed worker direct restore = %v", err)
	}
	if err := store.SetArchived(root.ID, false); err != nil {
		t.Fatal(err)
	}
	if err := store.StartSessionTurn(a.ThreadID, storage.Turn{}); !errors.Is(err, storage.ErrArchivedWorker) {
		t.Fatalf("parent restore reopened a killed worker: %v", err)
	}
	if err := store.AppendSessionEvents(root.ID, sessionevents.Event{
		Type: sessionevents.TypeACPMessage, Content: "Coordinator reply from the native event journal", At: now,
		ACP: &sessionevents.ACPEvent{ID: root.ID},
	}); err != nil {
		t.Fatal(err)
	}
	forked, err := svc.Add(ctx, root.ID, AddInput{Name: "observer", Brief: "Inspect result", Fork: Coordinator})
	if err != nil {
		t.Fatal(err)
	}
	prompts := checkQueue(forked[0].ThreadID, 1)
	if !strings.Contains(prompts[0].Text, "assistant: Coordinator reply from the native event journal") {
		t.Fatalf("fork omitted the native transcript: %q", prompts[0].Text)
	}
}

func testBoardDuringCleanup(t *testing.T, svc *Service, runtime *testRuntime, root string) {
	t.Helper()
	cleaning := make(chan struct{})
	release := make(chan struct{})
	done := make(chan error, 1)
	runtime.onKill = func() {
		runtime.onKill = nil
		close(cleaning)
		<-release
	}
	var writeDone chan struct{}
	go func() { done <- svc.Kill(t.Context(), root, "build") }()
	defer func() {
		close(release)
		if err := <-done; err != nil {
			t.Error(err)
		}
		if writeDone != nil {
			<-writeDone
		}
	}()
	select {
	case <-cleaning:
	case <-time.After(2 * time.Second):
		t.Fatal("worker cleanup did not start")
	}
	written := make(chan error, 1)
	writeDone = make(chan struct{})
	go func() {
		defer close(writeDone)
		_, err := svc.Title(t.Context(), root, "Swarm root")
		written <- err
	}()
	select {
	case err := <-written:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("worker cleanup blocked a board mutation")
	}
}

func TestSwarmScreenshotPathStaysInAuthorWorkspace(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	store, err := sqlite.New(filepath.Join(dir, "store"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	authorDir := filepath.Join(dir, "author")
	if err := os.Mkdir(authorDir, 0o700); err != nil {
		t.Fatal(err)
	}
	png := []byte("\x89PNG\r\n\x1a\n")
	for _, path := range []string{filepath.Join(authorDir, "inside.png"), filepath.Join(dir, "outside.png")} {
		if err := os.WriteFile(path, png, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(filepath.Join(dir, "outside.png"), filepath.Join(authorDir, "alias.png")); err != nil {
		t.Fatal(err)
	}
	root, err := store.CreateSession(storage.CreateSession{Title: "Capture", Runtime: storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{Agent: "codex", Cwd: authorDir}})
	if err != nil {
		t.Fatal(err)
	}
	svc := New(store, store, threads.NewService(nil, store), &testRuntime{Store: store}, sessionevents.New(), log.New(os.Stderr))
	startSwarmTestTurn(t, store, root.ID)
	if _, err := svc.Title(ctx, root.ID, "Capture"); err != nil {
		t.Fatal(err)
	}
	message, err := svc.Post(ctx, root.ID, "Screenshot: inside.png\nScreenshot: ../outside.png\nScreenshot: alias.png")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(authorDir, "inside.png")); err != nil {
		t.Fatal(err)
	}
	image, err := svc.Screenshot(ctx, root.ID, message.Seq, 0)
	if err != nil || image.ContentType != "image/png" || !bytes.Equal(image.Data, png) {
		t.Fatalf("captured screenshot did not survive source cleanup: %+v, %v", image, err)
	}
	for _, i := range []int64{1, 2, 3} {
		if _, err := svc.Screenshot(ctx, root.ID, message.Seq, i); !errors.Is(err, storage.ErrSwarmNotFound) {
			t.Fatalf("path %d = %v", i, err)
		}
	}
}
