package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

func TestACPBackedSessionAllowsContextWithoutText(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	session, err := store.CreateSession(storage.CreateSession{
		Slug:    "codex-context-only",
		Runtime: storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{
			Type:      storage.RuntimeACP,
			Agent:     "codex",
			SessionID: "acp-session",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	manager := &fakeACPManager{job: acp.Job{
		ID:    session.ID,
		Slug:  session.Slug,
		State: acp.StateIdle,
	}}

	req := httptest.NewRequest(
		http.MethodPost,
		"/v1/threads/"+session.ID+"/turns",
		strings.NewReader(`{"contexts":[{"type":"selection","text":"selected text"}]}`),
	)
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()

	(&Server{Store: store, ACP: manager}).Handler().ServeHTTP(res, req)

	if res.Code != http.StatusCreated {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
	waitFor(t, 5*time.Second, func() bool { return sentACPRequest(manager).Session == session.ID })
	sent := sentACPRequest(manager)
	if sent.Message != "" || len(sent.Contexts) != 1 || sent.Contexts[0].Text != "selected text" {
		t.Fatalf("send request = %#v", sent)
	}
}
