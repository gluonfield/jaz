package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

func TestACPBackedSessionAllowsJazGoalWithoutNativeCapability(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	session, err := store.CreateSession(storage.CreateSession{
		Slug:    "claude-goal",
		Runtime: storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{
			Type:      storage.RuntimeACP,
			Agent:     acp.AgentClaude,
			SessionID: "acp-session",
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequest(http.MethodPost, "/v1/threads/"+session.ID+"/turns", strings.NewReader(`{"text":"hi","goal_requested":true}`))
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()

	manager := &fakeACPManager{job: acp.Job{State: acp.StateIdle}}
	(&Server{Store: store, ACP: manager}).Handler().ServeHTTP(res, req)

	if res.Code != http.StatusCreated {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
	sent := waitForACPSend(t, manager, "hi")
	if !sent.GoalRequested {
		t.Fatalf("goal request was not sent to acp manager: %#v", sent)
	}
}

func TestACPBackedCodexSessionForwardsJazGoalRequest(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	session, err := store.CreateSession(storage.CreateSession{
		Slug:    "old-codex-goal",
		Runtime: storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{
			Type:      storage.RuntimeACP,
			Agent:     acp.AgentCodex,
			SessionID: "acp-session",
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequest(http.MethodPost, "/v1/threads/"+session.ID+"/turns", strings.NewReader(`{"text":"hi","goal_requested":true}`))
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()

	manager := &fakeACPManager{job: acp.Job{State: acp.StateIdle}}
	(&Server{Store: store, ACP: manager}).Handler().ServeHTTP(res, req)

	if res.Code != http.StatusCreated {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
	sent := waitForACPSend(t, manager, "hi")
	if !sent.GoalRequested {
		t.Fatalf("goal request was not sent to acp manager: %#v", sent)
	}
}
