package sessions

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func TestPageRequest(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/messages?before_seq=40&history_revision=7&limit=24", nil)
	got, err := canonicalPageRequest(req)
	if err != nil {
		t.Fatal(err)
	}
	want := storage.TranscriptPageRequest{BeforeSeq: 40, HistoryRevision: 7, Limit: 24}
	if got != want {
		t.Fatalf("request = %#v, want %#v", got, want)
	}
}

func TestPageRequestRejectsInvalidCursors(t *testing.T) {
	for _, query := range []string{
		"before_seq=-1", "before_seq=0", "before_message_seq=1", "before_event_seq=90", "limit=0", "limit=1001", "after_seq=1",
	} {
		req := httptest.NewRequest(http.MethodGet, "/messages?"+query, nil)
		if _, err := canonicalPageRequest(req); err == nil {
			t.Fatalf("accepted %q", query)
		}
	}
}
