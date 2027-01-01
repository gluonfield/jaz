package acp

import (
	"encoding/json"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/modelcatalog"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const (
	antigravityListing = "carbon-medium\tCarbon (Medium)\ncarbon-high\tCarbon (High)\ncarbon-low\tCarbon (Low)\n" +
		"neon-high\tNeon (High)\nneon-xhigh\tNeon (Extra High)\nneon-medium\tNeon (Medium)\nneon-low\tNeon (Low)\n" +
		"orchestrator\tOrchestrator\n"
	antigravitySession = `[{"id":"model","name":"Model","category":"model","type":"select","currentValue":"carbon","options":[{"value":"carbon","name":"Carbon"},{"value":"neon","name":"Neon"}]},` +
		`{"id":"thought_level","name":"Thinking","category":"thought_level","type":"select","currentValue":"medium","options":[{"value":"low","name":"Low"},{"value":"medium","name":"Medium"},{"value":"high","name":"High"},{"value":"xhigh","name":"XHigh"}]}]`
)

func antigravityConfig(t *testing.T, model, effort, listing string) AgentConfig {
	t.Helper()
	cfg := AgentConfig{Model: model, ReasoningEffort: effort, Env: map[string]string{
		"JAZ_FAKE_ACP_SESSION_OPTIONS":  antigravitySession,
		"JAZ_FAKE_ACP_MODEL_LEVELS":     "1",
		"JAZ_FAKE_ACP_EXPECT_CONFIG_ID": "thought_level",
	}}
	FakeAntigravity(t, &cfg, listing)
	return cfg
}

func sessionConfigWrites(t *testing.T, requestLog string) []string {
	t.Helper()
	raw, err := os.ReadFile(requestLog)
	if err != nil {
		t.Fatal(err)
	}
	var writes []string
	for line := range strings.Lines(string(raw)) {
		var request struct {
			Method string `json:"method"`
			Params struct {
				ConfigID string `json:"configId"`
				Value    string `json:"value"`
			} `json:"params"`
		}
		if json.Unmarshal([]byte(line), &request) == nil && request.Method == "session/set_config_option" {
			writes = append(writes, request.Params.ConfigID+"="+request.Params.Value)
		}
	}
	return writes
}

func TestCreateThreadRunsAntigravityAtTheLevelAsked(t *testing.T) {
	for _, tt := range []struct {
		name       string
		savedModel string
		unreadable bool
		choice     map[string]any
		writes     []string
		model      string
		effort     string
	}{
		{name: "level in the id", choice: map[string]any{"model": "neon-high"}, writes: []string{"model=neon", "thought_level=high"}, model: "neon", effort: "high"},
		{name: "thinking over the id's level", choice: map[string]any{"model": "neon-high", "thinking": "low"}, writes: []string{"model=neon", "thought_level=low"}, model: "neon", effort: "low"},
		{name: "model and thinking", choice: map[string]any{"model": "neon", "thinking": "xhigh"}, writes: []string{"model=neon", "thought_level=xhigh"}, model: "neon", effort: "xhigh"},
		{name: "label", choice: map[string]any{"model": "Neon", "thinking": "high"}, writes: []string{"model=neon", "thought_level=high"}, model: "neon", effort: "high"},
		{name: "saved effort", choice: map[string]any{"model": "neon"}, writes: []string{"model=neon", "thought_level=medium"}, model: "neon", effort: "medium"},
		{name: "saved model naming its level", savedModel: "neon-xhigh", choice: map[string]any{}, writes: []string{"model=neon", "thought_level=xhigh"}, model: "neon", effort: "xhigh"},
		{name: "provider from a thread snapshot", choice: map[string]any{"model": "neon", "thinking": "high", "modelProvider": AgentAntigravity}, writes: []string{"model=neon", "thought_level=high"}, model: "neon", effort: "high"},
		{name: "unreadable list", unreadable: true, choice: map[string]any{"model": "neon-high"}, writes: []string{"model=neon-high", "thought_level=high"}, model: "neon", effort: "high"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			listing := antigravityListing
			if tt.unreadable {
				listing = ""
			}
			client, _, requestLog := threadTools(t, AgentAntigravity, antigravityConfig(t, tt.savedModel, "medium", listing))
			tt.choice["prompt"], tt.choice["agent"] = "Review the bot design", AgentAntigravity
			created := structuredContent[ThreadSnapshot](t, callThreadTool(t, client, ToolCreateThread, tt.choice))
			done := structuredContent[MCPWaitOutput](t, callThreadTool(t, client, ToolWaitThreads, map[string]any{"targets": []map[string]any{{"threadId": created.ThreadID}}}))
			if len(done.Threads) != 1 || done.Threads[0].State != StateIdle {
				t.Fatalf("thread did not run its prompt: %#v", done)
			}
			if writes := sessionConfigWrites(t, requestLog); !slices.Equal(writes, tt.writes) {
				t.Fatalf("agent was sent %v, want %v", writes, tt.writes)
			}
			if thread := done.Threads[0]; thread.Model != tt.model || thread.Thinking != tt.effort {
				t.Fatalf("thread ran on %s/%s, want %s/%s", thread.Model, thread.Thinking, tt.model, tt.effort)
			}
		})
	}
}

func TestCreateThreadRefusesALevelTheAntigravityModelLacks(t *testing.T) {
	client, store, requestLog := threadTools(t, AgentAntigravity, antigravityConfig(t, "", "medium", antigravityListing))
	res := callThreadTool(t, client, ToolCreateThread, map[string]any{"prompt": "Review the bot design", "agent": AgentAntigravity, "model": "carbon", "thinking": "xhigh"})
	if !res.IsError || !strings.Contains(res.Content[0].(*mcp.TextContent).Text, "valid values are low, medium, high") {
		t.Fatalf("refusal does not name the levels carbon has: %#v", res.Content)
	}
	if all := append(storedSessions(t, store, false), storedSessions(t, store, true)...); len(all) != 0 || agentRequests(t, requestLog, "initialize") != 0 {
		t.Fatalf("refused request left threads or started the agent: %#v", all)
	}
}

func TestAgentOptionsListTheAntigravityAccountsModels(t *testing.T) {
	client, _, _ := threadTools(t, AgentAntigravity, antigravityConfig(t, "neon-high", "medium", antigravityListing))
	list := func(name string) AgentSpawnOptions {
		t.Helper()
		out := structuredContent[AgentOptionsOutput](t, callThreadTool(t, client, ToolListAgentOptions, map[string]any{"agent": AgentAntigravity, "name": name}))
		if len(out.Agents) != 1 {
			t.Fatalf("agents = %#v", out.Agents)
		}
		return out.Agents[0]
	}
	options := list("")
	if options.DefaultModel != "neon" || options.DefaultReasoningEffort != "high" {
		t.Fatalf("defaults = %s/%s, want what a thread runs on", options.DefaultModel, options.DefaultReasoningEffort)
	}
	if len(options.Models) != 3 {
		t.Fatalf("models = %#v", options.Models)
	}
	for i, want := range []struct {
		model   string
		efforts []string
	}{
		{"carbon", []string{"low", "medium", "high"}},
		{"neon", []string{"low", "medium", "high", "xhigh"}},
		{"orchestrator", nil},
	} {
		if got := options.Models[i]; got.Model != want.model || !slices.Equal(got.Reasoning.Efforts, want.efforts) {
			t.Fatalf("model %d = %#v, want %s with %v", i, got, want.model, want.efforts)
		}
	}
	if found := list("neon-high").Models; len(found) != 1 || found[0].Model != "neon" {
		t.Fatalf("search for a catalogue id = %#v", found)
	}
}

func TestAgentOptionsKeepOtherAgentsWhenAntigravityCannotListModels(t *testing.T) {
	manager := &Manager{
		cfg:    Config{ModelCatalog: modelcatalog.NewService(nil)},
		agents: AgentCatalog{AgentAntigravity: antigravityConfig(t, "neon-high", "high", ""), AgentClaude: {}},
	}
	out, err := manager.AgentOptions(t.Context(), AgentOptionsRequest{})
	if err != nil {
		t.Fatal(err)
	}
	for _, options := range out.Agents {
		if options.Name == AgentAntigravity && (len(options.Models) != 0 || options.DefaultModel != "" || options.DefaultReasoningEffort != "" || options.ModelsError != errAntigravityProbeUnavailable.Error()) {
			t.Fatalf("antigravity does not say why it lists no models: %#v", options)
		}
		if options.Name == AgentClaude && (len(options.Models) == 0 || options.ModelsError != "") {
			t.Fatalf("claude lost its models: %#v", options)
		}
	}
	if len(out.Agents) != 2 {
		t.Fatalf("agents = %#v", out.Agents)
	}
}

func TestAgentOptionsReportWithdrawnAntigravityDefault(t *testing.T) {
	client, _, _ := threadTools(t, AgentAntigravity, antigravityConfig(t, "neon-high", "medium", "helium-high\tHelium (High)\n"))
	out := structuredContent[AgentOptionsOutput](t, callThreadTool(t, client, ToolListAgentOptions, map[string]any{"agent": AgentAntigravity}))
	got := out.Agents[0]
	if got.DefaultModel != "" || got.DefaultReasoningEffort != "" || !strings.Contains(got.ModelsError, "neon-high") || strings.Contains(got.ModelsError, "sign-in") || len(got.Models) != 1 || got.Models[0].Model != "helium" {
		t.Fatalf("unavailable default hid the available choice or looked usable: %+v", got)
	}
}
