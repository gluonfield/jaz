//go:build !windows

package acp_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/acpcredentials"
	"github.com/gluonfield/jaz/backend/internal/jaztools"
	mcpruntime "github.com/gluonfield/jaz/backend/internal/mcp"
	"github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionlock"
	"github.com/gluonfield/jaz/backend/internal/storage"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
	"github.com/gluonfield/jaz/backend/internal/tools"
	"github.com/gluonfield/jaz/protocol/prompt"
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

type testMCPServerCatalog []mcpconfig.Server

func (s testMCPServerCatalog) ListMCPServers() ([]mcpconfig.Server, error) { return s, nil }

func TestAntigravityPreservesNativeMCPToolIdentityOnStartAndResume(t *testing.T) {
	for _, tc := range []struct {
		name, source, profileID string
	}{
		{name: "regular"},
		{name: "bot", source: storage.SourceBot},
		{name: "workspace-credentials", profileID: "acp:antigravity"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			testAntigravityDiscovery(t, tc.source, tc.profileID)
		})
	}
}

func testAntigravityDiscovery(t *testing.T, source, profileID string) {
	t.Helper()
	root := t.TempDir()
	profile := filepath.Join(root, "gemini")
	appDir := "antigravity-cli"
	if source == "" && profileID == "" {
		appDir = "fixture-app"
	}
	config := filepath.Join(profile, "config")
	if err := os.MkdirAll(config, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(config, "mcp_config.json"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := jsonstore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	upstream := mcpsdk.NewServer(&mcpsdk.Implementation{Name: "fixture"}, nil)
	schema := json.RawMessage(`{"type":"object"}`)
	for i := range 175 {
		upstream.AddTool(&mcpsdk.Tool{
			Name:        fmt.Sprintf("action_%03d", i),
			InputSchema: schema,
			Annotations: &mcpsdk.ToolAnnotations{ReadOnlyHint: i == 0, DestructiveHint: new(i == 174)},
		}, func(context.Context, *mcpsdk.CallToolRequest) (*mcpsdk.CallToolResult, error) {
			return &mcpsdk.CallToolResult{}, nil
		})
	}
	proxy := mcpruntime.NewManager(testMCPServerCatalog{{
		ID: "fixture", Name: "fixture", Enabled: true, Transport: mcpconfig.TransportInProcess, LocalServer: upstream,
	}}, nil, tools.NewRegistry(), log.New(io.Discard))
	t.Cleanup(proxy.Close)
	host := httptest.NewServer(proxy.Handler())
	t.Cleanup(host.Close)
	proxyURL := host.URL + "/mcp/proxy"
	requests := filepath.Join(root, "requests.jsonl")
	starts := filepath.Join(root, "starts")
	policy := "Jaz platform\n" + strings.Repeat("界", 8000)
	standing := "AGENTS.md\n" + strings.Repeat("a", 23000)
	memory := strings.Repeat("b", 15000) + " end of memory"
	skills := "<available_skills>" + strings.Repeat("fixture:review /fixture/skills/review/SKILL.md\n", 200) + "</available_skills>"
	env := map[string]string{
		"JAZ_FAKE_ACP_PROMPT_QUEUEING": "antigravity",
		"JAZ_FAKE_ACP_TURN_CONTEXT":    "0",
		"JAZ_FAKE_ACP_MCP_HTTP":        "1",
		"JAZ_FAKE_ACP_RESUME":          "1",
		"JAZ_FAKE_ACP_UNIQUE_SESSION":  "1",
		"JAZ_FAKE_ACP_REQUEST_LOG":     requests,
		"JAZ_FAKE_ACP_START_LOG":       starts,
	}
	revision := new(catalogRevision)
	manager := newFakeNamedAgentManagerWithOptions(t, store, root, acp.AgentAntigravity, env, "", "", func(config *acp.Config) {
		config.SystemPrompt = staticPrompt(policy)
		config.TurnContext = func(context.Context, string, string) (prompt.Sections, error) {
			return prompt.Sections{
				{Kind: prompt.Instructions, Text: standing},
				{Kind: prompt.Skills, Text: skills},
				{Kind: prompt.Memory, Text: memory},
				{Kind: prompt.Environment, Text: "volatile time"},
			}, nil
		}
		agent := acp.BuiltinAgents()[acp.AgentAntigravity]
		agent.Env = config.Agents[acp.AgentAntigravity].Env
		agent.ManagedAdapterArgs = append(agent.ManagedAdapterArgs, "--gemini-dir", profile)
		if appDir != "antigravity-cli" {
			agent.ManagedAdapterArgs = append(agent.ManagedAdapterArgs, "--app-data-dir", appDir)
		}
		config.Agents[acp.AgentAntigravity] = agent
		config.Adapters = fakeAdapterResolver{launch: acp.AdapterLaunch{Command: os.Args[0], Args: []string{"-test.run=TestFakeACPAgentProcess", "--"}}}
		config.MCPServers = staticMCPServers{servers: []mcpconfig.Server{
			jaztools.ServerConfig("http://127.0.0.1:5299/mcp/jaztools"),
			mcpruntime.ProxyServerConfig(proxyURL),
		}}
		config.ResolveCloudProfile = func(_ context.Context, _, id string, _ int64) (acpcredentials.Profile, error) {
			return acpcredentials.Profile{ID: id, Agent: acp.AgentAntigravity, Kind: acpcredentials.APIKey, Version: 1, APIKey: "fixture-key"}, nil
		}
	})
	manager.MCPCatalog = revision
	manager.Events = sessionevents.New()
	manager.TurnFinished = (&server.Server{Store: store, ACP: manager, Locks: sessionlock.New(), Events: manager.Events}).HandleACPTurnFinished
	t.Cleanup(manager.Close)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	thread, err := manager.Spawn(ctx, acp.SpawnRequest{ACPAgent: acp.AgentAntigravity, Slug: "scout", SourceType: source, CloudCredentialProfileID: profileID})
	if err != nil {
		t.Fatal(err)
	}
	native := thread.Session.RuntimeRef.SessionID
	firstProfile := assertAntigravityNativeProfile(t, ctx, root, thread.SessionID, source)
	scoped := filepath.Dir(filepath.Dir(firstProfile))
	if profileID != "" {
		settings, err := os.ReadFile(filepath.Join(scoped, appDir, "settings.json"))
		if err != nil || string(settings) != `{"modelProvider":"gemini"}` {
			t.Fatalf("workspace credentials lost their native settings: %v", err)
		}
	} else if source == "" {
		shared, err := os.Stat(filepath.Join(profile, appDir, "conversations"))
		if err != nil {
			t.Fatal(err)
		}
		got, err := os.Stat(filepath.Join(scoped, appDir, "conversations"))
		if err != nil || !os.SameFile(shared, got) {
			t.Fatalf("custom app-data directory lost its shared conversations: %v", err)
		}
	}
	if err := manager.SetDeferredMCPTools(ctx, thread.SessionID, true); err == nil {
		t.Fatal("accepted a gateway that hides native permission identities")
	}
	cache := filepath.Join(scoped, appDir, "mcp", "stale.json")
	if err := os.MkdirAll(filepath.Dir(cache), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(cache, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	saved, err := store.LoadSession(thread.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	saved.RuntimeRef.DeferredMCPTools = new(true)
	if err := store.SaveSession(saved); err != nil {
		t.Fatal(err)
	}
	revision.Add(1)
	if err := turn(ctx, manager, thread.SessionID, "Continue the same work."); err != nil {
		t.Fatal(err)
	}
	persisted, err := store.LoadSession(thread.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	if native == "" || persisted.RuntimeRef.SessionID != native {
		t.Fatalf("resume changed native session identity: %+v", persisted.RuntimeRef)
	}
	if resumed := assertAntigravityNativeProfile(t, ctx, root, thread.SessionID, source); resumed != firstProfile {
		t.Fatal("Antigravity includes the profile path in the system prompt, which changed on resume")
	}
	if _, err := os.Stat(cache); !os.IsNotExist(err) {
		t.Fatal("resumed Antigravity reused the old MCP cache")
	}
	var attached []string
	for _, request := range readFakeACPRequests(t, requests) {
		if request.Method != "session/new" && request.Method != "session/resume" {
			continue
		}
		attached = append(attached, request.Method)
		if got := antigravityInstructions(t, request.Params); got != strings.Join([]string{policy, standing, skills, memory}, "\n\n") {
			t.Fatalf("%s sent an incomplete or unstable system prompt (%d bytes)", request.Method, len(got))
		}
		var params struct {
			SessionID  string            `json:"sessionId"`
			MCPServers []json.RawMessage `json:"mcpServers"`
		}
		if err := json.Unmarshal(request.Params, &params); err != nil {
			t.Fatal(err)
		}
		if request.Method == "session/resume" && params.SessionID != native {
			t.Fatal("resume replaced native history")
		}
		if params.MCPServers == nil || len(params.MCPServers) != 0 {
			t.Fatalf("%s must send an empty MCP server list, got %+v", request.Method, params.MCPServers)
		}
	}
	if len(attached) != 2 || attached[0] != "session/new" || attached[1] != "session/resume" || processStarts(t, starts) != 2 {
		t.Fatalf("unexpected process/session starts: %v", attached)
	}
}

func assertAntigravityNativeProfile(t *testing.T, ctx context.Context, root, sessionID, surface string) string {
	t.Helper()
	paths, err := filepath.Glob(filepath.Join(root, "acp", "antigravity-mcp-*", "config", "mcp_config.json"))
	if err != nil || len(paths) != 1 {
		t.Fatalf("native MCP config paths = %v, err = %v", paths, err)
	}
	data, err := os.ReadFile(paths[0])
	if err != nil {
		t.Fatal(err)
	}
	var config struct {
		Servers map[string]struct {
			URL     string            `json:"serverUrl"`
			Headers map[string]string `json:"headers"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal(data, &config); err != nil {
		t.Fatal(err)
	}
	if len(config.Servers) != 2 {
		t.Fatalf("native MCP connections = %v", config.Servers)
	}
	for _, name := range []string{"jaz_mcp", "jaztools"} {
		if config.Servers[name].Headers[mcpsession.HeaderName] != sessionID {
			t.Errorf("%s lost its session context", name)
		}
	}
	toolsURL, err := url.Parse(config.Servers["jaztools"].URL)
	if err != nil || toolsURL.Query().Get("jaztools_surface") != surface {
		t.Fatalf("native Jaztools endpoint did not select the expected surface: %v, err = %v", toolsURL, err)
	}
	assertNativeCatalog(t, ctx, "native config", config.Servers["jaz_mcp"].URL)
	return paths[0]
}

func assertNativeCatalog(t *testing.T, ctx context.Context, method, endpoint string) {
	t.Helper()
	client := mcpsdk.NewClient(&mcpsdk.Implementation{Name: "acp-catalog-client"}, nil)
	session, err := client.Connect(ctx, &mcpsdk.StreamableClientTransport{Endpoint: endpoint}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer session.Close()
	toolsByName := make(map[string]*mcpsdk.ToolAnnotations)
	for tool, err := range session.Tools(ctx, nil) {
		if err != nil {
			t.Fatal(err)
		}
		toolsByName[tool.Name] = tool.Annotations
	}
	read := toolsByName["mcp_fixture_action_000"]
	write := toolsByName["mcp_fixture_action_174"]
	if len(toolsByName) != 175 || read == nil || !read.ReadOnlyHint || write == nil ||
		write.ReadOnlyHint || write.DestructiveHint == nil || !*write.DestructiveHint {
		t.Errorf("%s exposed %d tools; want 175 original names with read/write annotations (read=%+v, write=%+v)", method, len(toolsByName), read, write)
		return
	}
	for i := range 175 {
		if _, ok := toolsByName[fmt.Sprintf("mcp_fixture_action_%03d", i)]; !ok {
			t.Fatalf("%s omitted fixture tool %03d", method, i)
		}
	}
}
