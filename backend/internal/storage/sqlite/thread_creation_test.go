package sqlite

import (
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func TestCanonicalPreparationReservesSlugWithoutBlockingOtherThreads(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	ready := make(chan string, 1)
	finish := make(chan struct{})
	first := make(chan error, 1)
	input := storage.CreateSession{Slug: "shared-title"}
	go func() {
		_, err := store.CreateThread(t.Context(), input, storage.ThreadCreation{Key: "first"}, func(session *storage.Session) error {
			ready <- session.Slug
			<-finish
			return nil
		})
		first <- err
	}()
	reserved := <-ready
	type creation struct {
		slug string
		err  error
	}
	second := make(chan creation, 1)
	go func() {
		session, err := store.CreateSession(input)
		second <- creation{session.Slug, err}
	}()
	select {
	case created := <-second:
		close(finish)
		if err := <-first; err != nil {
			t.Fatal(err)
		}
		if created.err != nil || created.slug == "" || created.slug == reserved {
			t.Fatalf("concurrent thread = %+v, reserved slug = %q", created, reserved)
		}
	case <-time.After(3 * time.Second):
		close(finish)
		<-first
		<-second
		t.Fatal("another thread blocked behind worktree preparation")
	}
}
