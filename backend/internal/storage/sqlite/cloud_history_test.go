package sqlite

import (
	"testing"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/cloudmirror"
)

func TestCloudHistoryPageReachesByteCheckpoint(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	ctx := t.Context()
	account := storage.CloudAccount{ID: "account", BaseURL: "https://cloud.example.test", Token: "fixture"}
	if err := store.SaveCloudAccount(ctx, account); err != nil {
		t.Fatal(err)
	}

	const maxBytes = 10
	q := cloudmirror.New(store.db)
	for _, page := range []struct {
		after  int64
		cursor int64
		body   string
	}{
		{after: -1, cursor: 1, body: `{"p":1}`},
		{after: 1, cursor: 2, body: `{"p":2}`},
		{after: 2, cursor: 3, body: `{"p":3}`},
	} {
		err := q.SaveCloudHistoryPage(ctx, cloudmirror.SaveCloudHistoryPageParams{
			AccountID: account.ID, ThreadID: "thread", AfterSeq: page.after,
			ReplayCursor: page.cursor, HistoryRevision: 1, Body: []byte(page.body),
			MaxPages: 16, MaxBytes: maxBytes,
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	pages, err := store.ListCloudHistoryPages(ctx, account.ID, "thread")
	if err != nil {
		t.Fatal(err)
	}
	if len(pages) != 2 || pages[1].ReplayCursor != 2 {
		t.Fatalf("cached pages = %+v, want the baseline and the first delta to reach the checkpoint", pages)
	}
}
