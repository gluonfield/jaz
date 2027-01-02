package jsonstore

import (
	"testing"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol/prompt"
)

func TestSessionKeepsVerbosityWhenSettingsChange(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.SaveSetting("general", "response", []byte(`{"response_verbosity":"unsupported"}`)); err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{})
	if err != nil || session.Verbosity != prompt.Concise {
		t.Fatalf("unsupported preference blocked the default: %q, %v", session.Verbosity, err)
	}
	if err := storage.SaveResponseSettings(store, prompt.ResponseSettings{Verbosity: prompt.Detailed}); err != nil {
		t.Fatal(err)
	}
	next, err := store.CreateSession(storage.CreateSession{})
	if err != nil || next.Verbosity != prompt.Detailed {
		t.Fatalf("new thread has %q, %v", next.Verbosity, err)
	}
	session.Verbosity = next.Verbosity
	if err := store.SaveSession(session); err != nil {
		t.Fatal(err)
	}
	saved, err := store.LoadSession(session.ID)
	if err != nil || saved.Verbosity != prompt.Concise {
		t.Fatalf("save changed pinned verbosity to %q, %v", saved.Verbosity, err)
	}
}
