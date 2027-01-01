package acp_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/storage"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
	"github.com/gluonfield/jaz/protocol/prompt"
)

type fakeStartupConfig struct {
	Args               []string
	CopilotDirectories string
	ClaudeConnectors   string
	RunDir             string
	GoCache            string
}

func captureStartup(t *testing.T, path string) {
	t.Helper()
	startup, err := json.Marshal(fakeStartupConfig{
		Args:               os.Args,
		RunDir:             os.Getenv("JAZ_RUN_DIR"),
		GoCache:            os.Getenv("GOCACHE"),
		CopilotDirectories: os.Getenv("COPILOT_CUSTOM_INSTRUCTIONS_DIRS"),
		ClaudeConnectors:   os.Getenv("ENABLE_CLAUDEAI_MCP_SERVERS"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, startup, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestTurnOneUsesNativeStartupContextAcrossACPAgents(t *testing.T) {
	for _, agent := range []string{acp.AgentClaude, acp.AgentAntigravity, acp.AgentGrok, acp.AgentKimi, acp.AgentCopilot, acp.AgentOpenCode} {
		t.Run(agent, func(t *testing.T) {
			root := t.TempDir()
			store, err := jsonstore.New(root)
			if err != nil {
				t.Fatal(err)
			}
			requests := filepath.Join(root, "requests.jsonl")
			capture := filepath.Join(root, "startup.json")
			config := filepath.Join(root, "opencode.json")
			manager := newFakeNamedAgentManagerWithOptions(t, store, root, agent, map[string]string{
				"HOME": root, "JAZ_FAKE_ACP_TURN_CONTEXT": "0", "JAZ_FAKE_ACP_REQUEST_LOG": requests,
				"JAZ_FAKE_ACP_STARTUP_CAPTURE": capture, "JAZ_FAKE_ACP_OPENCODE_CONFIG_CAPTURE": config,
			}, "", "", func(cfg *acp.Config) {
				switch agent {
				case acp.AgentAntigravity, acp.AgentClaude, acp.AgentCopilot:
					builtin := acp.MergeAgents(acp.BuiltinAgents(), acp.AgentCatalog{
						acp.AgentCopilot: {ManagedAdapterArgs: []string{"--acp", "--stdio", "--no-auto-update"}},
					})[agent]
					launch := cfg.Agents[agent]
					adapter := acp.AdapterLaunch{Command: launch.Command, Args: append(launch.Args, "--")}
					if agent == acp.AgentAntigravity {
						launch.Env["JAZ_FAKE_ACP_PROMPT_QUEUEING"] = "antigravity"
					}
					if agent == acp.AgentClaude {
						adapter.Env = map[string]string{"ENABLE_CLAUDEAI_MCP_SERVERS": "true"}
					}
					cfg.Adapters = fakeAdapterResolver{launch: adapter}
					cfg.Agents[agent] = acp.AgentConfig{
						ManagedAdapter:     builtin.ManagedAdapter,
						ManagedAdapterArgs: builtin.ManagedAdapterArgs,
						Env:                launch.Env,
					}
				}
				cfg.SystemPrompt = staticPrompt("Base startup policy")
				cfg.TurnContext = func(context.Context, string, string) (prompt.Sections, error) {
					return prompt.Sections{
						{Kind: prompt.Instructions, Text: "Standing rules fixture"},
						{Kind: prompt.Skills, Text: "Skill catalogue fixture"},
						{Kind: prompt.Memory, Text: "Memory fixture"},
						{Kind: prompt.Project, Text: "Project fixture"},
						{Kind: prompt.Environment, Text: "Volatile clock fixture"},
					}, nil
				}
				cfg.RuntimeContext = func(storage.Session, string) (prompt.Sections, error) {
					return prompt.Sections{{Kind: prompt.Identity, Text: "Bot identity fixture"}}, nil
				}
			})
			t.Cleanup(manager.Close)
			session, err := manager.CreateSession(t.Context(), acp.SpawnRequest{ACPAgent: agent, Slug: "startup-context"})
			if err != nil {
				t.Fatal(err)
			}
			sendAndWait(t, t.Context(), manager, session.ID, "hi")
			var startup string
			var userTurns int
			for _, request := range readFakeACPRequests(t, requests) {
				switch request.Method {
				case "session/new":
					startup = string(request.Params)
				case "session/prompt":
					userTurns++
					if acpRequestText(t, request) != "hi" || acpRequestContext(t, request) != "" {
						t.Fatalf("first user prompt was modified: %s", request.Params)
					}
				}
			}
			if userTurns != 1 {
				t.Fatalf("got %d provider prompts", userTurns)
			}
			startup = readStartupInstructions(t, agent, capture, config, startup, session.ID)
			if strings.Contains(startup, "Volatile clock fixture") {
				t.Fatal("volatile environment leaked into startup instructions")
			}
			for _, marker := range []string{"Base startup policy", "Standing rules fixture", "Skill catalogue fixture", "Memory fixture", "Project fixture", "Bot identity fixture"} {
				if !strings.Contains(startup, marker) {
					t.Fatalf("startup instructions omit %q", marker)
				}
			}
		})
	}
}

func readStartupInstructions(t *testing.T, agent, capture, config, session, id string) string {
	t.Helper()
	var startup fakeStartupConfig
	data, err := os.ReadFile(capture)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &startup); err != nil {
		t.Fatal(err)
	}
	if filepath.Base(startup.RunDir) != id || filepath.Base(startup.GoCache) != "go" {
		t.Fatalf("agent storage paths = %q and %q", startup.RunDir, startup.GoCache)
	}
	var path string
	switch agent {
	case acp.AgentClaude:
		if startup.ClaudeConnectors != "false" {
			t.Fatalf("Claude account connectors at launch = %q", startup.ClaudeConnectors)
		}
		return session
	case acp.AgentAntigravity:
		return antigravityInstructions(t, []byte(session))
	case acp.AgentCopilot:
		if !slices.Contains(startup.Args, "--disable-builtin-mcps") || !slices.Contains(startup.Args, "--no-auto-update") {
			t.Fatalf("Copilot lost isolation or configured flags: %v", startup.Args)
		}
		path = filepath.Join(startup.CopilotDirectories, "jaz.instructions.md")
	case acp.AgentOpenCode:
		data, err := os.ReadFile(config)
		if err != nil {
			t.Fatal(err)
		}
		var config struct{ Instructions []string }
		if err := json.Unmarshal(data, &config); err != nil || len(config.Instructions) != 1 {
			t.Fatalf("OpenCode startup instructions not configured: %s, %v", data, err)
		}
		path = config.Instructions[0]
	default:
		return session
	}
	data, err = os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func antigravityInstructions(t *testing.T, raw json.RawMessage) string {
	t.Helper()
	var params struct {
		Meta struct {
			Antigravity struct {
				SystemPrompt struct{ Append string }
			}
		} `json:"_meta"`
	}
	if err := json.Unmarshal(raw, &params); err != nil {
		t.Fatal(err)
	}
	return params.Meta.Antigravity.SystemPrompt.Append
}

func TestAntigravityRequiresAppendOnlyForNonemptyPrompt(t *testing.T) {
	for _, policy := range []string{"", "Required policy"} {
		store, root := newTestStore(t)
		manager := newFakeNamedAgentManagerWithOptions(t, store, root, acp.AgentAntigravity, map[string]string{
			"JAZ_FAKE_ACP_TURN_CONTEXT": "0",
		}, "", "", func(cfg *acp.Config) {
			cfg.SystemPrompt = staticPrompt(policy)
		})
		t.Cleanup(manager.Close)
		_, err := manager.Spawn(t.Context(), acp.SpawnRequest{ACPAgent: acp.AgentAntigravity, Slug: "missing-append"})
		if policy == "" && err != nil {
			t.Fatal(err)
		}
		if policy != "" && (err == nil || !strings.Contains(err.Error(), "systemPrompt.append")) {
			t.Fatalf("expected unsupported system prompt error, got %v", err)
		}
	}
}
