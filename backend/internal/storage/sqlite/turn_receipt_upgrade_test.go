package sqlite

import (
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func TestCloudSteerMigrationPreservesWaitingReceipts(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	session, err := store.CreateSession(storage.CreateSession{SourceType: storage.SourceCloudLocalExec, SourceID: "thread"})
	if err != nil {
		t.Fatal(err)
	}
	receipt := storage.TurnReceipt{RequestID: "follow-up", Fingerprint: "pending", TurnID: "waiting", CreatedAt: time.Now().UTC().Truncate(time.Millisecond)}
	if err := store.SaveSessionQueue(session.ID, storage.QueueUpdate{Receipt: &receipt}); err != nil {
		t.Fatal(err)
	}
	downgradeSchema(t, store, 120)
	if err := store.migrate(); err != nil {
		t.Fatal(err)
	}
	saved, found, err := store.LoadTurnReceipt(session.ID, receipt.RequestID)
	if err != nil || !found || saved != receipt {
		t.Fatalf("upgraded receipt = %+v, found %t (%v), want %+v", saved, found, err, receipt)
	}
}
