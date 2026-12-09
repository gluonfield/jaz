package swarm

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/threads"
	wire "github.com/gluonfield/jaz/protocol/swarm"
)

type runTestStore struct {
	storage.SwarmStore
	ticking chan struct{}
	barrier chan struct{}
}

func (s runTestStore) SwarmRoots(ctx context.Context) ([]string, error) {
	select {
	case s.ticking <- struct{}{}:
	default:
	}
	return s.SwarmStore.SwarmRoots(ctx)
}

func (s runTestStore) SwarmRoot(ctx context.Context, thread string) (string, error) {
	if thread == "after-board-event" {
		s.barrier <- struct{}{}
		return "", storage.ErrSwarmNotFound
	}
	return s.SwarmStore.SwarmRoot(ctx, thread)
}

func TestSwarmRunRetriesPeerWakeWhileBoardIsLocked(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	dir := t.TempDir()
	store, err := sqlite.New(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	root, err := store.CreateSession(storage.CreateSession{Runtime: storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{Agent: "codex", Cwd: dir}})
	if err != nil {
		t.Fatal(err)
	}
	startSwarmTestTurn(t, store, root.ID)
	events := sessionevents.New()
	boardStore := runTestStore{store, make(chan struct{}, 1), make(chan struct{}, 1)}
	runtime := &testRuntime{Store: store}
	svc := New(boardStore, store, threads.NewService(nil, store), runtime, events, log.New(os.Stderr))
	members, err := svc.Add(ctx, root.ID, AddInput{Name: "peer", Brief: "Start", N: 2})
	if err != nil {
		t.Fatal(err)
	}
	for _, member := range members {
		worker, err := store.LoadSession(member.ThreadID)
		if err != nil {
			t.Fatal(err)
		}
		worker.QueuedMessages = nil
		if err := store.SaveSession(worker); err != nil {
			t.Fatal(err)
		}
	}

	dispatched := make(chan string, 8)
	done := make(chan struct{})
	go func() {
		defer close(done)
		svc.Run(ctx, func(thread string) { dispatched <- thread })
	}()
	defer func() {
		cancel()
		<-done
	}()
	await := func(ch <-chan struct{}, step string) {
		t.Helper()
		select {
		case <-ch:
		case <-time.After(2 * time.Second):
			t.Fatal(step)
		}
	}
	await(boardStore.ticking, "initial sweep did not start")
	barrier := func() {
		events.Publish(sessionevents.Event{Type: sessionevents.TypeSession, SessionID: "after-board-event"})
		await(boardStore.barrier, "runner did not consume the preceding events")
	}
	barrier()

	// Commit the peer post with a separate event bus, then deliver its event
	// while another mutation holds the board lock.
	posting := New(store, store, threads.NewService(nil, store), runtime, sessionevents.New(), log.New(os.Stderr))
	if _, err := posting.Post(ctx, members[0].ThreadID, "@"+members[1].Name+" review this"); err != nil {
		t.Fatal(err)
	}
	func() {
		defer svc.locks.Lock(root.ID)()
		events.Publish(sessionevents.Event{Type: wire.EventUpdated, SessionID: root.ID})
		barrier()
	}()
	select {
	case thread := <-dispatched:
		if thread != members[1].ThreadID {
			t.Fatalf("dispatched %s, want peer %s", thread, members[1].ThreadID)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("peer wake was dropped until the periodic sweep")
	}
}
