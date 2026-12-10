package acp_test

import (
	"context"
	"io"
	"os"
	"testing"
	"time"

	"github.com/charmbracelet/log"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/storage"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
)

func TestManagerRunUtilityPromptUsesACPWithoutPersistingSession(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	manager := acp.NewManager(store, acp.Config{
		Root:      t.TempDir(),
		Workspace: t.TempDir(),
		Agents: map[string]acp.AgentConfig{
			"fake": {
				Command: os.Args[0],
				Args:    []string{"-test.run=TestFakeACPAgentProcess"},
				Env:     map[string]string{"JAZ_FAKE_ACP_AGENT": "1"},
			},
		},
	}, log.New(io.Discard))

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	text, err := manager.RunUtilityPrompt(ctx, acp.UtilityPromptRequest{
		ACPAgent:  "fake",
		Directory: ".",
		Message:   "return a short title",
		Timeout:   10 * time.Second,
	})
	if err != nil {
		t.Fatal(err)
	}
	if text != "hello from fake agent" {
		t.Fatalf("text = %q, want fake agent output", text)
	}
	if jobs := manager.List(); len(jobs) != 0 {
		t.Fatalf("jobs = %#v, want no registered job", jobs)
	}
	sessions, err := store.ListSessions(storage.SessionFilter{IncludeChildren: true, IncludeSourced: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(sessions) != 0 {
		t.Fatalf("sessions = %#v, want no stored thread", sessions)
	}
}

func TestUtilityUsageIsRecordedOnSuccessAndFailure(t *testing.T) {
	for _, failure := range []string{"", "error"} {
		t.Run(failure, func(t *testing.T) {
			store, err := jsonstore.New(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			manager := newFakeAgentManager(t, store, t.TempDir(), map[string]string{
				"JAZ_FAKE_ACP_USAGE":           `{"inputTokens":120,"cachedReadTokens":100,"outputTokens":10,"totalTokens":130}`,
				"JAZ_FAKE_ACP_PROMPT_RESPONSE": failure,
			})
			t.Cleanup(manager.Close)
			session, err := store.CreateSession(storage.CreateSession{Slug: "title-usage"})
			if err != nil {
				t.Fatal(err)
			}
			session.Usage.ContextTokens = 999
			if err := store.SaveSession(session); err != nil {
				t.Fatal(err)
			}
			_, err = manager.RunUtilityPrompt(context.Background(), acp.UtilityPromptRequest{
				SessionID: session.ID,
				ACPAgent:  "fake",
				Directory: ".",
				Message:   "title",
			})
			if (err != nil) != (failure != "") {
				t.Fatalf("error = %v", err)
			}
			loaded, err := store.LoadSession(session.ID)
			if err != nil {
				t.Fatal(err)
			}
			if loaded.Usage.InputTokens != 120 || loaded.Usage.CachedInputTokens != 100 || loaded.Usage.OutputTokens != 10 || loaded.Usage.ContextTokens != 999 {
				t.Fatalf("title usage = %#v", loaded.Usage)
			}
		})
	}
}
