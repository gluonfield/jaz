package acp_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/coordinator"
)

func TestAntigravityRestoresFullStartupPrompt(t *testing.T) {
	store, root := newTestStore(t)
	workspace := t.TempDir()
	standing := strings.Repeat("界", 8000)
	long := strings.Repeat("b", 23000)
	short := strings.Repeat("c", 15000)
	for path, body := range map[string]string{
		"AGENTS.md":                         standing,
		"LONG_TERM.md":                      long,
		"SHORT_TERM.md":                     short,
		"skills/local/SKILL.md":             "---\nname: local\ndescription: Local skill\n---\n",
		"plugins/pack/plugin.json":          `{"name":"pack"}`,
		"plugins/pack/skills/demo/SKILL.md": "---\nname: demo\ndescription: Plugin skill\n---\n",
	} {
		file := filepath.Join(root, path)
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	requests := filepath.Join(root, "requests.jsonl")
	builder := coordinator.NewBuilder(root, workspace, root, func() bool { return true })
	newManager := func() *acp.Manager {
		return newFakeNamedAgentManagerWithOptions(t, store, root, acp.AgentAntigravity, map[string]string{
			"JAZ_FAKE_ACP_PROMPT_QUEUEING": "antigravity",
			"JAZ_FAKE_ACP_TURN_CONTEXT":    "0",
			"JAZ_FAKE_ACP_RESUME":          "1",
			"JAZ_FAKE_ACP_REQUEST_LOG":     requests,
		}, "", "", func(cfg *acp.Config) {
			cfg.Workspace = workspace
			cfg.SystemPrompt = builder
			cfg.TurnContext = builder.TurnContext
		})
	}
	first := newManager()
	t.Cleanup(first.Close)
	session, err := first.Spawn(t.Context(), acp.SpawnRequest{ACPAgent: acp.AgentAntigravity, Slug: "startup"})
	if err != nil {
		t.Fatal(err)
	}
	sendAndWait(t, t.Context(), first, session.SessionID, "first")
	first.Close()
	second := newManager()
	t.Cleanup(second.Close)
	sendAndWait(t, t.Context(), second, session.SessionID, "restored")

	var startup, restored string
	for _, request := range readFakeACPRequests(t, requests) {
		switch request.Method {
		case "session/new":
			startup = antigravityInstructions(t, request.Params)
		case "session/resume":
			restored = antigravityInstructions(t, request.Params)
		}
	}
	for _, marker := range []string{"## Jaz platform", standing, long, short, "<name>local</name>", "<name>pack:demo</name>", "<name>pptx</name>"} {
		if strings.Count(startup, marker) != 1 {
			t.Errorf("expected one copy of %.32s in Antigravity startup", marker)
		}
	}
	if startup != restored {
		t.Fatalf("system prompt changed on resume (%d to %d bytes)", len(startup), len(restored))
	}
}
