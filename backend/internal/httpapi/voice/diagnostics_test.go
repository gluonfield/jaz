package voice

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/voice/live"
)

func TestDiagnosticsPreserveSeparateClientAndProviderClocksOutOfSessionEvents(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	session, err := store.CreateSession(storage.CreateSession{Slug: "voice-diagnostics"})
	if err != nil {
		t.Fatal(err)
	}
	handler := NewHandler(nil, live.NewTranscript(store, sessionevents.New()))
	record := live.Diagnostic{
		ID: "receipt", CallID: "call", Stage: "append_ack", RequestID: "delegation",
		EventID: "frame", SourceSeq: 7, At: time.Now().UTC().Add(-time.Second).Truncate(time.Millisecond),
		ElapsedMS: 321, Detail: "first",
	}
	start, end := 1234.0, 2345.0
	record.ProviderStartMS, record.ProviderEndMS = &start, &end
	post := func(records []live.Diagnostic, want int) {
		t.Helper()
		data, err := json.Marshal(records)
		if err != nil {
			t.Fatal(err)
		}
		request := httptest.NewRequest(http.MethodPost, "/diagnostics", bytes.NewReader(data))
		request.SetPathValue("session", session.ID)
		response := httptest.NewRecorder()
		handler.Diagnostics(response, request)
		if response.Code != want {
			t.Fatalf("diagnostic HTTP %d, want %d: %s", response.Code, want, response.Body.String())
		}
	}
	post([]live.Diagnostic{record}, http.StatusNoContent)
	invalid := record
	invalid.CallID = ""
	post([]live.Diagnostic{invalid}, http.StatusBadRequest)
	// Upserting the same (call_id, id) updates in place rather than duplicating.
	record.Detail = "updated"
	post([]live.Diagnostic{record}, http.StatusNoContent)

	events, err := store.LoadSessionEvents(session.ID)
	if err != nil || len(events) != 0 {
		t.Fatalf("diagnostics polluted session_events: %#v, %v", events, err)
	}
	stored, err := store.LoadVoiceDiagnostics(session.ID)
	if err != nil || len(stored) != 1 {
		t.Fatalf("stored diagnostics = %#v, %v", stored, err)
	}
	got := stored[0]
	if got.ID != record.ID || got.CallID != record.CallID || got.RequestID != record.RequestID || got.EventID != record.EventID || got.SourceSeq != record.SourceSeq || !got.At.Equal(record.At) || !got.RecordedAt.After(record.At) || got.ElapsedMS != 321 || got.Detail != "updated" || got.ProviderStartMS == nil || *got.ProviderStartMS != start || got.ProviderEndMS == nil || *got.ProviderEndMS != end {
		t.Fatalf("diagnostic clocks/identity changed: %#v", got)
	}
}
