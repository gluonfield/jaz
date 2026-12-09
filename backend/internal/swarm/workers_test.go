package swarm

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/threads"
	wire "github.com/gluonfield/jaz/protocol/swarm"
)

func workerTestService(t *testing.T) (*Service, *testRuntime, string) {
	t.Helper()
	dir := t.TempDir()
	store, err := sqlite.New(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	root, err := store.CreateSession(storage.CreateSession{Runtime: storage.RuntimeACP, Model: "original",
		RuntimeRef: &storage.RuntimeRef{Agent: "codex", Cwd: dir}})
	if err != nil {
		t.Fatal(err)
	}
	startSwarmTestTurn(t, store, root.ID)
	runtime := &testRuntime{Store: store, working: make(map[string]bool)}
	return New(store, store, threads.NewService(nil, store), runtime, sessionevents.New(), log.New(os.Stderr)), runtime, root.ID
}

func TestAddSerializesDuplicateAdmissionBeforeCreatingWorkers(t *testing.T) {
	svc, runtime, root := workerTestService(t)
	entered := make(chan struct{})
	release := make(chan struct{})
	var starts atomic.Int32
	runtime.onCreate = func() {
		if starts.Add(1) == 1 {
			close(entered)
			<-release
		}
	}
	results := make(chan error, 2)
	add := func() {
		_, err := svc.Add(t.Context(), root, AddInput{Name: "builder", Brief: "Build"})
		results <- err
	}
	go add()
	<-entered
	if unlock, ok := svc.locks.TryLock(root); ok {
		unlock()
		t.Error("worker creation began before board admission was locked")
	}
	go add()
	close(release)
	var successes int
	for range 2 {
		err := <-results
		if err == nil {
			successes++
		} else if !strings.Contains(err.Error(), `worker name "builder" is unavailable`) {
			t.Fatalf("duplicate admission: %v", err)
		}
	}
	board, err := svc.Overview(t.Context(), root, 0)
	if err != nil || successes != 1 || starts.Load() != 1 || len(board.Members) != 2 {
		t.Fatalf("successes = %d, worker creations = %d, roster = %+v, err = %v", successes, starts.Load(), board.Members, err)
	}
}

func TestAddCapsEntireRosterBeforeStagingAnyWorker(t *testing.T) {
	svc, runtime, root := workerTestService(t)
	ctx := t.Context()
	var starts int
	runtime.onCreate = func() { starts++ }
	for i := range 4 {
		if _, err := svc.Add(ctx, root, AddInput{Name: fmt.Sprintf("batch-%d", i), Brief: "Build", N: 16}); err != nil {
			t.Fatal(err)
		}
	}
	if err := svc.Kill(ctx, root, "batch-0-1"); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Add(ctx, root, AddInput{Name: "overflow", Brief: "Build"}); err == nil || !strings.Contains(err.Error(), "65 members") {
		t.Fatalf("over-cap admission = %v", err)
	}
	board, err := svc.Overview(ctx, root, 0)
	if err != nil || len(board.Members) != 65 || starts != 64 {
		t.Fatalf("roster size = %d, worker creations = %d, err = %v", len(board.Members), starts, err)
	}
}

func TestModelPublishesUpdatedRosterAndStagesActiveSelfSwitch(t *testing.T) {
	svc, runtime, root := workerTestService(t)
	ctx := t.Context()
	workers, err := svc.Add(ctx, root, AddInput{Name: "worker", Brief: "Build"})
	if err != nil {
		t.Fatal(err)
	}
	peer := workers[0].ThreadID
	sub := svc.events.Subscribe(ctx, peer, wire.EventUpdated)
	choice := ModelChoice{Agent: "claude", Model: "next-model"}
	if err := runtime.StartSessionTurn(root, storage.Turn{StartedAt: time.Now().UTC()}); err != nil {
		t.Fatal(err)
	}
	runtime.working[root] = true
	if err := svc.Model(ctx, root, "", choice); err != nil {
		t.Fatal(err)
	}
	select {
	case <-sub:
		board, err := svc.Overview(ctx, peer, 0)
		if err != nil || board.Members[0].Agent != choice.Agent || board.Members[0].Model != choice.Model {
			t.Fatalf("published roster = %+v, %v", board.Members, err)
		}
	case <-time.After(time.Second):
		t.Fatal("peer did not receive the model update")
	}
	session, err := runtime.LoadSession(root)
	if err != nil || session.Model != "original" || session.RuntimeRef.Agent != "codex" {
		t.Fatalf("active session changed before turn completion: %+v, %v", session, err)
	}
	if err := runtime.FinishSessionTurn(root, storage.StatusIdle, "", time.Now().UTC(), nil); err != nil {
		t.Fatal(err)
	}
	session, err = runtime.LoadSession(root)
	if err != nil || session.Model != choice.Model || session.RuntimeRef.Agent != choice.Agent || session.Turn != nil {
		t.Fatalf("next session = %+v, %v", session, err)
	}
	runtime.working[root] = false

	runtime.modelError = errors.New("native model selection failed")
	if err := svc.Model(ctx, root, Coordinator, choice); !errors.Is(err, runtime.modelError) {
		t.Fatalf("failed model change = %v", err)
	}
	select {
	case <-sub:
		t.Fatal("unsuccessful model change notified the board")
	default:
	}
}

func TestSwarmPostAndAssignmentUseByteLimit(t *testing.T) {
	svc, _, root := workerTestService(t)
	ctx := t.Context()
	text := strings.Repeat("é", 16<<10)
	if _, err := svc.Add(ctx, root, AddInput{Name: "worker", Brief: text}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Post(ctx, root, text); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Add(ctx, root, AddInput{Name: "oversize", Brief: text + "x"}); err == nil {
		t.Fatal("accepted an assignment over 32 KiB")
	}
	if _, err := svc.Post(ctx, root, text+"x"); err == nil {
		t.Fatal("accepted a post over 32 KiB")
	}
}
