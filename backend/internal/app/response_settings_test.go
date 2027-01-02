package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/protocol/prompt"
)

func TestResponseVerbosityPersistsForNewThreadsOnly(t *testing.T) {
	root := t.TempDir()
	open := func() (*sqlite.Store, http.Handler) {
		t.Helper()
		store, err := sqlite.New(root)
		if err != nil {
			t.Fatal(err)
		}
		routes := NewRoutes(routeDeps{Store: store, Preview: testPreviewHandler(t)})
		return store, (&server.Server{Store: store, Routes: routes, AuthKey: "secret"}).Handler()
	}
	store, handler := open()
	request := func(method, body string, status int, want prompt.Verbosity) {
		t.Helper()
		req := httptest.NewRequest(method, "/v1/settings/response", strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer secret")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s got %d: %s", method, w.Code, w.Body)
		}
		var settings prompt.ResponseSettings
		if status == http.StatusOK && (json.Unmarshal(w.Body.Bytes(), &settings) != nil || settings.Verbosity != want) {
			t.Fatalf("want %s, got %s", want, w.Body)
		}
	}
	request("GET", "", 200, prompt.Concise)
	request("PUT", `{"response_verbosity":"balanced"}`, 200, prompt.Balanced)
	old, err := store.CreateSession(storage.CreateSession{})
	if err != nil {
		t.Fatal(err)
	}
	request("PUT", `{"response_verbosity":"detailed"}`, 200, prompt.Detailed)
	request("PUT", `{"response_verbosity":"custom instructions"}`, 400, "")
	old.Verbosity = prompt.Concise
	if err := store.SaveSession(old); err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}

	store, handler = open()
	defer store.Close()
	request("GET", "", 200, prompt.Detailed)
	reloaded, err := store.LoadSession(old.ID)
	if err != nil || reloaded.Verbosity != prompt.Balanced {
		t.Fatalf("existing thread has %q, %v", reloaded.Verbosity, err)
	}
	next, err := store.CreateSession(storage.CreateSession{})
	if err != nil || next.Verbosity != prompt.Detailed {
		t.Fatalf("new thread has %q, %v", next.Verbosity, err)
	}
}
