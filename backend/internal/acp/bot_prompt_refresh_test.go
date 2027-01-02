package acp_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/coordinator"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/protocol/prompt"
)

func TestRestoredClaudeRetainsItsStaticPrompt(t *testing.T) {
	for _, source := range []string{storage.SourceBot, storage.SourceBotMember, storage.SourceBotWorker, ""} {
		t.Run(source, func(t *testing.T) {
			if prompt := restoredClaudeSystemPrompt(t, source); prompt["snapshot"] != nil {
				t.Fatalf("resume forced a fresh native prompt: %#v", prompt)
			}
		})
	}
}

// restoredClaudeSystemPrompt starts a Claude thread from source, restarts Jaz,
// and returns the _meta.systemPrompt the thread's resume sent.
func restoredClaudeSystemPrompt(t *testing.T, source string) map[string]any {
	t.Helper()
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "AGENTS.md"), []byte("Shared personal instruction."), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "BOTS.md"), []byte("Bots must delegate engineering."), 0o600); err != nil {
		t.Fatal(err)
	}
	requestLog := filepath.Join(root, "requests.jsonl")
	newManager := func(revision string) *acp.Manager {
		return newFakeNamedAgentManagerWithOptions(t, store, root, acp.AgentClaude, map[string]string{
			"JAZ_FAKE_ACP_RESUME": "1", "JAZ_FAKE_ACP_REQUEST_LOG": requestLog,
		}, "", "", func(cfg *acp.Config) {
			builder := coordinator.NewBuilder(root, "", "", nil)
			cfg.SystemPrompt = builder
			cfg.TurnContext = builder.TurnContext
			cfg.RuntimeContext = func(storage.Session, string) (prompt.Sections, error) {
				return prompt.Sections{
					{Kind: prompt.Routine, Text: revision + " routine metadata"},
					{Kind: prompt.Board, Text: revision + " board feedback"},
					{Kind: prompt.Tasks, Text: revision + " task state"},
				}, nil
			}
		})
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	if err := storage.SaveResponseSettings(store, prompt.ResponseSettings{Verbosity: prompt.Detailed}); err != nil {
		t.Fatal(err)
	}
	first := newManager("initial")
	spawned, err := first.Spawn(ctx, acp.SpawnRequest{ACPAgent: acp.AgentClaude, Slug: "claude-" + source, SourceType: source, SourceID: "test-bot-owner"})
	if err != nil {
		t.Fatal(err)
	}
	sendAndWait(t, ctx, first, spawned.SessionID, "first")
	first.Close()
	if err := storage.SaveResponseSettings(store, prompt.ResponseSettings{Verbosity: prompt.Balanced}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "AGENTS.md"), []byte("Updated personal instruction."), 0o600); err != nil {
		t.Fatal(err)
	}
	second := newManager("updated")
	t.Cleanup(second.Close)
	sendAndWait(t, ctx, second, spawned.SessionID, "after restart")
	var restored map[string]any
	var prefix string
	var updated bool
	for _, request := range readFakeACPRequests(t, requestLog) {
		if request.Method == "session/prompt" {
			input := acpRequestContext(t, request)
			if strings.Contains(input, "## Response style") {
				t.Fatal("response style entered user input")
			}
			if strings.Contains(input, "Updated personal instruction.") {
				updated = true
				for _, want := range []string{"updated routine metadata", "updated board feedback", "updated task state"} {
					if !strings.Contains(input, want) {
						t.Fatalf("resumed input omitted %q", want)
					}
				}
			}
		}
		if request.Method != "session/new" && request.Method != "session/resume" {
			continue
		}
		var params struct {
			Meta struct {
				SystemPrompt map[string]any `json:"systemPrompt"`
			} `json:"_meta"`
		}
		if err := json.Unmarshal(request.Params, &params); err != nil {
			t.Fatal(err)
		}
		appended, _ := params.Meta.SystemPrompt["append"].(string)
		assertActionConsent(t, appended)
		assertRolePrefix(t, appended, source, prompt.Detailed)
		if strings.Contains(appended, "personal instruction.") || strings.Contains(appended, "Bots must delegate engineering.") {
			t.Fatalf("source %q: %s included mutable instructions in the static prefix", source, request.Method)
		}
		if prefix != "" && prefix != appended {
			t.Fatal("Claude prefix changed after standing instructions changed")
		}
		prefix = appended
		if request.Method == "session/resume" {
			restored = params.Meta.SystemPrompt
		}
	}
	if restored != nil && updated {
		return restored
	}
	t.Fatalf("source %q: missing resume metadata or updated input", source)
	return nil
}
