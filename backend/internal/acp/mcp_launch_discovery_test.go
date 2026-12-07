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
	"testing"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/acp"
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
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

type testMCPServerCatalog []mcpconfig.Server

func (s testMCPServerCatalog) ListMCPServers() ([]mcpconfig.Server, error) { return s, nil }

func TestAntigravityPreservesNativeMCPToolIdentityOnStartAndResume(t *testing.T) {
	for name, source := range map[string]string{"regular": "", "bot": storage.SourceBot} {
		t.Run(name, func(t *testing.T) {
			testAntigravityDiscovery(t, source)
		})
	}
}

func testAntigravityDiscovery(t *testing.T, source string) {
	t.Helper()
	root := t.TempDir()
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
	env := map[string]string{
		"JAZ_FAKE_ACP_MCP_HTTP":       "1",
		"JAZ_FAKE_ACP_EXPECT_MCP":     "1",
		"JAZ_FAKE_ACP_PROXY_URL":      proxyURL,
		"JAZ_FAKE_ACP_RESUME":         "1",
		"JAZ_FAKE_ACP_UNIQUE_SESSION": "1",
		"JAZ_FAKE_ACP_REQUEST_LOG":    requests,
		"JAZ_FAKE_ACP_START_LOG":      starts,
	}
	revision := new(catalogRevision)
	manager := newFakeNamedAgentManagerWithOptions(t, store, root, acp.AgentAntigravity, env, "", "", func(config *acp.Config) {
		agent := acp.BuiltinAgents()[acp.AgentAntigravity]
		agent.Env = config.Agents[acp.AgentAntigravity].Env
		config.Agents[acp.AgentAntigravity] = agent
		config.Adapters = fakeAdapterResolver{launch: acp.AdapterLaunch{Command: os.Args[0], Args: []string{"-test.run=TestFakeACPAgentProcess", "--"}}}
		config.MCPServers = staticMCPServers{servers: []mcpconfig.Server{
			jaztools.ServerConfig("http://127.0.0.1:5299/mcp/jaztools"),
			mcpruntime.ProxyServerConfig(proxyURL),
		}}
	})
	manager.SetMCPRevisionSource(revision)
	manager.Events = sessionevents.New()
	manager.TurnFinished = (&server.Server{Store: store, ACP: manager, Locks: sessionlock.New(), Events: manager.Events}).HandleACPTurnFinished
	t.Cleanup(manager.Close)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	thread, err := manager.Spawn(ctx, acp.SpawnRequest{ACPAgent: acp.AgentAntigravity, Slug: "scout", SourceType: source})
	if err != nil {
		t.Fatal(err)
	}
	native := thread.Session.RuntimeRef.SessionID
	if err := manager.SetDeferredMCPTools(ctx, thread.SessionID, true); err == nil {
		t.Fatal("accepted a gateway that hides native permission identities")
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
	var attached []string
	for _, request := range readFakeACPRequests(t, requests) {
		if request.Method != "session/new" && request.Method != "session/resume" {
			continue
		}
		attached = append(attached, request.Method)
		var params struct {
			SessionID  string `json:"sessionId"`
			MCPServers []struct {
				Name    string             `json:"name"`
				URL     string             `json:"url"`
				Headers []mcpconfig.Header `json:"headers"`
			} `json:"mcpServers"`
		}
		if err := json.Unmarshal(request.Params, &params); err != nil {
			t.Fatal(err)
		}
		if request.Method == "session/resume" && params.SessionID != native {
			t.Fatal("resume replaced native history")
		}
		if len(params.MCPServers) != 2 {
			t.Fatalf("%s changed connections: %+v", request.Method, params.MCPServers)
		}
		for _, server := range params.MCPServers {
			endpoint, err := url.Parse(server.URL)
			if err != nil {
				t.Fatal(err)
			}
			if server.Name == "jaz_mcp" {
				assertNativeCatalog(t, ctx, request.Method, server.URL)
			}
			if server.Name == "jaztools" && source == storage.SourceBot && endpoint.Query().Get("jaztools_surface") != "bot" {
				t.Fatal("bot lost its jaztools surface")
			}
			if len(server.Headers) != 1 || server.Headers[0].Name != mcpsession.HeaderName || server.Headers[0].Value != thread.SessionID {
				t.Fatalf("%s lost its session context: %+v", server.Name, server.Headers)
			}
		}
	}
	if len(attached) != 2 || attached[0] != "session/new" || attached[1] != "session/resume" || processStarts(t, starts) != 2 {
		t.Fatalf("unexpected process/session starts: %v", attached)
	}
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
