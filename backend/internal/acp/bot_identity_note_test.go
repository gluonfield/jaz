package acp_test

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/bots"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionlock"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

// Codex keeps the instructions its thread started with, so turns after a
// bot's identity changes show it the new one until a turn succeeds, whether
// Jaz restarts before that turn or after it, and again after a compact
// rebuilds its context from the prompt its process was launched with. A
// thread starting its conversation starts with the current identity, and
// Claude, which renders the current prompt on every launch, is never shown it.
func TestABotWhoseAgentKeepsItsStartPromptIsShownAChangedIdentityUntilATurnSucceeds(t *testing.T) {
	for _, tc := range []struct {
		agent string
		shown []bool
	}{
		{acp.AgentCodex, []bool{false, false, true, true, false, false, false, true, false}},
		{acp.AgentClaude, []bool{false, false, false, false, false, false, false, false, false}},
	} {
		t.Run(tc.agent, func(t *testing.T) {
			store, err := sqlitestore.New(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = store.Close() })
			root := t.TempDir()
			requestLog := filepath.Join(root, "requests.jsonl")
			start := func() *acp.Manager {
				manager := newFakeNamedAgentManagerWithOptions(t, store, root, tc.agent, map[string]string{
					"JAZ_FAKE_ACP_RESUME": "1", "JAZ_FAKE_ACP_REQUEST_LOG": requestLog,
					"JAZ_FAKE_ACP_EXPECT_PROMPT_TRIGGER": "refused", "JAZ_FAKE_ACP_EXPECT_PROMPT_CONTAINS": "never sent",
				}, "", "", func(cfg *acp.Config) { cfg.TurnNote = bots.TurnNote(store) })
				t.Cleanup(manager.Close)
				manager.TurnFinished = (&server.Server{Store: store, ACP: manager, Locks: sessionlock.New(), Events: sessionevents.New()}).HandleACPTurnFinished
				return manager
			}
			ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
			defer cancel()
			manager := start()
			bot, err := manager.CreateSession(ctx, acp.SpawnRequest{ACPAgent: tc.agent, Slug: "scout", Title: "Scout", SourceType: storage.SourceBot})
			if err != nil {
				t.Fatal(err)
			}
			if err := store.SaveBot(storage.BotRecord{ThreadID: bot.ID, Kind: bots.KindBot}); err != nil {
				t.Fatal(err)
			}
			version := ""
			setPrompt := func(prompt string) {
				t.Helper()
				_, conflict, err := store.SaveLocalInstruction(ctx, storage.LocalInstruction{Scope: "bot", ScopeID: bot.ID, Kind: "bots", BodyMD: prompt, Version: prompt}, version)
				if err != nil || conflict {
					t.Fatalf("save Instructions: conflict=%v, err=%v", conflict, err)
				}
				version = prompt
			}
			setPrompt("Codeword ALPHA.")
			messages := []string{"first", "second", "third, refused", "fourth", "fifth", "sixth", acp.CompactCommand, "seventh", "eighth"}
			sendAndWait(t, ctx, manager, bot.ID, messages[0])
			sendAndWait(t, ctx, manager, bot.ID, messages[1])
			setPrompt("Codeword BRAVO.")
			manager.Close()
			manager = start()
			if _, err := manager.Send(ctx, acp.SendRequest{Session: bot.ID, Message: messages[2], Completion: acp.CompletionInline}); err != nil {
				t.Fatal(err)
			}
			if job, err := manager.Wait(ctx, acp.WaitRequest{Session: bot.ID, Timeout: 10 * time.Second}); err != nil || job.State != acp.StateFailed {
				t.Fatalf("the refused turn = %#v, %v", job, err)
			}
			sendAndWait(t, ctx, manager, bot.ID, messages[3])
			sendAndWait(t, ctx, manager, bot.ID, messages[4])
			manager.Close()
			manager = start()
			sendAndWait(t, ctx, manager, bot.ID, messages[5])
			if _, err := manager.Compact(ctx, acp.CompactRequest{Session: bot.ID}); err != nil {
				t.Fatal(err)
			}
			if job, err := manager.Wait(ctx, acp.WaitRequest{Session: bot.ID, Timeout: 10 * time.Second}); err != nil || job.State != acp.StateIdle {
				t.Fatalf("the compact = %#v, %v", job, err)
			}
			sendAndWait(t, ctx, manager, bot.ID, messages[7])
			sendAndWait(t, ctx, manager, bot.ID, messages[8])

			prompts := agentPrompts(t, requestLog)
			if len(prompts) != len(messages) {
				t.Fatalf("the agent got %d prompts, want %d: %q", len(prompts), len(messages), prompts)
			}
			for i, input := range prompts {
				identity := strings.Contains(input.context, "Codeword BRAVO.")
				if identity != tc.shown[i] || input.text != messages[i] {
					t.Fatalf("turn %q reached the agent as %q, identity shown %v, want %v", messages[i], input.text, identity, tc.shown[i])
				}
			}
		})
	}
}

func agentPrompts(t *testing.T, requestLog string) []struct{ text, context string } {
	t.Helper()
	var prompts []struct{ text, context string }
	for _, request := range readFakeACPRequests(t, requestLog) {
		if request.Method != "session/prompt" {
			continue
		}
		prompts = append(prompts, struct{ text, context string }{acpRequestText(t, request), acpRequestContext(t, request)})
	}
	return prompts
}
