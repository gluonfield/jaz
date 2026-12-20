package acp_test

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/modelcatalog"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
)

func TestRestartPreservesEffortOwnership(t *testing.T) {
	for _, config := range []struct {
		agent    string
		explicit string
	}{{acp.AgentClaude, ""}, {acp.AgentClaude, "high"}, {acp.AgentCodex, ""}, {acp.AgentCodex, "high"}} {
		agent, explicit := config.agent, config.explicit
		t.Run(agent+"/explicit="+explicit, func(t *testing.T) {
			store, err := jsonstore.New(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			requestLog := filepath.Join(t.TempDir(), "requests")
			options := `[{"id":"effort","name":"Effort","category":"thought_level","type":"select","currentValue":"high","options":[{"value":"high","name":"High"},{"value":"medium","name":"Medium"}]}]`
			env := map[string]string{
				"JAZ_FAKE_ACP_SESSION_OPTIONS":  options,
				"JAZ_FAKE_ACP_SET_CONFIG":       "1",
				"JAZ_FAKE_ACP_EXPECT_CONFIG_ID": "effort",
				"JAZ_FAKE_ACP_REQUEST_LOG":      requestLog,
			}
			manager := newFakeNamedAgentManagerWithOptions(t, store, t.TempDir(), agent, env, "", explicit)
			t.Cleanup(manager.Close)
			spawned, err := manager.Spawn(t.Context(), acp.SpawnRequest{ACPAgent: agent, Slug: "effort-ownership"})
			if err != nil {
				t.Fatal(err)
			}
			env["JAZ_FAKE_ACP_SESSION_OPTIONS"] = strings.Replace(options, `"currentValue":"high"`, `"currentValue":"medium"`, 1)
			for range 2 {
				manager = restartNamedProcessTestManager(t, manager, store, agent, env)
				if err := os.WriteFile(requestLog, nil, 0600); err != nil {
					t.Fatal(err)
				}
				if _, err := manager.Send(context.Background(), acp.SendRequest{Session: spawned.SessionID, Message: "continue", Completion: acp.CompletionInline}); err != nil {
					t.Fatal(err)
				}
				if job, err := manager.Wait(t.Context(), acp.WaitRequest{Session: spawned.SessionID, Timeout: 10 * time.Second}); err != nil || job.State != acp.StateIdle {
					t.Fatalf("resumed turn = %#v, %v", job, err)
				}
				requests, err := os.ReadFile(requestLog)
				if err != nil {
					t.Fatal(err)
				}
				wantCalls := 0
				if explicit != "" {
					wantCalls = 1
				}
				if calls := strings.Count(string(requests), `"configId":"effort"`); calls != wantCalls {
					t.Fatalf("effort writes after restart = %d, want %d; requests=%s", calls, wantCalls, requests)
				}
				saved, err := store.LoadSession(spawned.SessionID)
				if err != nil {
					t.Fatal(err)
				}
				want := "medium"
				if explicit != "" {
					want = explicit
				}
				if saved.ReasoningEffort != want {
					t.Fatalf("reported effort = %s, want %s", saved.ReasoningEffort, want)
				}
			}
		})
	}
}

func TestRestartKeepsTheLevelAnAntigravityModelWasPickedWith(t *testing.T) {
	for _, pick := range []struct {
		name         string
		defaultModel string
		listing      string
		request      acp.SpawnRequest
	}{
		{name: "model and level from the picker", listing: "neon-xhigh\tNeon (Extra High)\n", request: acp.SpawnRequest{Model: "neon", ReasoningEffort: "xhigh"}},
		{name: "saved catalogue id naming both", listing: "neon-xhigh\tNeon (Extra High)\n", defaultModel: "neon-xhigh"},
		{name: "saved catalogue id while the list is unreadable", defaultModel: "neon-xhigh"},
	} {
		t.Run(pick.name, func(t *testing.T) {
			store, err := jsonstore.New(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			env := map[string]string{
				"JAZ_FAKE_ACP_SESSION_OPTIONS":  `[{"id":"model","name":"Model","category":"model","type":"select","currentValue":"carbon","options":[{"value":"carbon","name":"Carbon"},{"value":"neon","name":"Neon"}]},{"id":"thought_level","name":"Thinking","category":"thought_level","type":"select","currentValue":"medium","options":[{"value":"medium","name":"Medium"},{"value":"xhigh","name":"XHigh"}]}]`,
				"JAZ_FAKE_ACP_SET_CONFIG":       "1",
				"JAZ_FAKE_ACP_MODEL_LEVELS":     "1",
				"JAZ_FAKE_ACP_EXPECT_CONFIG_ID": "thought_level",
			}
			manager := startAntigravity(t, store, t.TempDir(), env, pick.defaultModel, "medium", pick.listing)
			pick.request.ACPAgent, pick.request.Slug = acp.AgentAntigravity, "antigravity-level"
			spawned, err := manager.Spawn(t.Context(), pick.request)
			if err != nil {
				t.Fatal(err)
			}
			for range 2 {
				manager = restartNamedProcessTestManager(t, manager, store, acp.AgentAntigravity, env)
				if _, err := manager.Send(context.Background(), acp.SendRequest{Session: spawned.SessionID, Message: "continue", Completion: acp.CompletionInline}); err != nil {
					t.Fatal(err)
				}
				if job, err := manager.Wait(t.Context(), acp.WaitRequest{Session: spawned.SessionID, Timeout: 10 * time.Second}); err != nil || job.State != acp.StateIdle {
					t.Fatalf("resumed turn = %#v, %v", job, err)
				}
				saved, err := store.LoadSession(spawned.SessionID)
				if err != nil {
					t.Fatal(err)
				}
				if saved.Model != "neon" || saved.ReasoningEffort != "xhigh" {
					t.Fatalf("resumed on %s/%s, want neon/xhigh", saved.Model, saved.ReasoningEffort)
				}
			}
		})
	}
}

func TestReplaceWithdrawnAntigravityModelOnResume(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	env := map[string]string{
		"JAZ_FAKE_ACP_SESSION_OPTIONS":  `[{"id":"model","name":"Model","category":"model","type":"select","currentValue":"neon","options":[{"value":"neon","name":"Neon"}]},{"id":"thought_level","name":"Thinking","category":"thought_level","type":"select","currentValue":"high","options":[{"value":"high","name":"High"},{"value":"xhigh","name":"Extra High"}]}]`,
		"JAZ_FAKE_ACP_SET_CONFIG":       "1",
		"JAZ_FAKE_ACP_EXPECT_CONFIG_ID": "thought_level",
	}
	root := t.TempDir()
	start := func(listing string) *acp.Manager {
		return startAntigravity(t, store, root, env, "neon", "high", listing)
	}
	m := start("neon-high\tNeon (High)\n")
	job, err := m.Spawn(t.Context(), acp.SpawnRequest{ACPAgent: acp.AgentAntigravity, Slug: "change-plan"})
	if err != nil {
		t.Fatal(err)
	}
	sendAndWait(t, t.Context(), m, job.SessionID, "first")
	m.Close()
	before, err := store.LoadSession(job.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	env["JAZ_FAKE_ACP_SESSION_OPTIONS"] = strings.NewReplacer("neon", "helium", "Neon", "Helium").Replace(env["JAZ_FAKE_ACP_SESSION_OPTIONS"])
	env["JAZ_FAKE_ACP_EXPECT_MODEL_CONFIG"] = "helium"
	const available = "helium-high\tHelium (High)\nhelium-xhigh\tHelium (Extra High)\n"
	m = start(available)
	if err := m.SetModel(t.Context(), job.SessionID, "withdrawn", "high"); err == nil {
		t.Fatal("the agent rejected the replacement but the change succeeded")
	}
	if saved, err := store.LoadSession(job.SessionID); err != nil || saved.Model != before.Model || saved.ReasoningEffort != before.ReasoningEffort {
		t.Fatalf("rejected replacement changed %s/%s: %v", saved.Model, saved.ReasoningEffort, err)
	}
	if err := m.SetModel(t.Context(), job.SessionID, "helium", "xhigh"); err != nil {
		t.Fatal(err)
	}
	m.Close()
	m = start(available)
	sendAndWait(t, t.Context(), m, job.SessionID, "continue")
	saved, err := store.LoadSession(job.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	if saved.Model != "helium" || saved.ReasoningEffort != "xhigh" || saved.RuntimeRef.SessionID != before.RuntimeRef.SessionID {
		t.Fatalf("resumed %s on %s/%s", saved.RuntimeRef.SessionID, saved.Model, saved.ReasoningEffort)
	}
}

func startAntigravity(t *testing.T, store acp.Store, root string, env map[string]string, model, effort, listing string) *acp.Manager {
	t.Helper()
	manager := newFakeNamedAgentManagerWithOptions(t, store, root, acp.AgentAntigravity, env, model, effort, func(cfg *acp.Config) {
		cfg.ModelCatalog = modelcatalog.NewService(nil)
		agent := cfg.Agents[acp.AgentAntigravity]
		acp.FakeAntigravity(t, &agent, listing)
		cfg.Agents[acp.AgentAntigravity] = agent
	})
	t.Cleanup(manager.Close)
	return manager
}
