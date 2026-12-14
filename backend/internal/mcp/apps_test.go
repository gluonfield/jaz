package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/charmbracelet/log"
	mcpconfig "github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/tools"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/mcpapp"
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

type appQueryInput struct {
	Query string `json:"query"`
}

func TestManagerServesMCPAppEntrypoints(t *testing.T) {
	remote := mcpsdk.NewServer(&mcpsdk.Implementation{
		Name:    "tasks",
		Version: "1.0.0",
		Icons:   []mcpsdk.Icon{{Source: "data:image/svg+xml;base64,PHN2Zy8+", MIMEType: "image/svg+xml"}},
	}, nil)
	declared := mcpsdk.Meta{"ui": map[string]any{"csp": map[string]any{
		"connectDomains":  []string{"https://api.tasks.example", "https://evil.example; script-src *"},
		"resourceDomains": []string{"https://*.cdn.example:*"},
	}}}
	for uri, meta := range map[string]mcpsdk.Meta{"ui://tasks/app": declared, "ui://tasks/tray": nil, "ui://tasks/viewer": nil} {
		remote.AddResource(&mcpsdk.Resource{URI: uri, Name: uri, MIMEType: mcpapp.MIMEType}, func(_ context.Context, req *mcpsdk.ReadResourceRequest) (*mcpsdk.ReadResourceResult, error) {
			return &mcpsdk.ReadResourceResult{Contents: []*mcpsdk.ResourceContents{{URI: req.Params.URI, MIMEType: mcpapp.MIMEType, Text: "<!DOCTYPE html><div id=" + req.Params.URI + "></div>", Meta: meta}}}, nil
		})
	}
	remote.AddResource(&mcpsdk.Resource{URI: "ui://tasks/classic", Name: "Classic"}, func(_ context.Context, req *mcpsdk.ReadResourceRequest) (*mcpsdk.ReadResourceResult, error) {
		return &mcpsdk.ReadResourceResult{Contents: []*mcpsdk.ResourceContents{{
			URI: req.Params.URI, MIMEType: "text/html; charset=utf-8", Text: "<div>Classic</div>",
			Meta: mcpsdk.Meta{"openai/widgetCSP": map[string]any{"resource_domains": []string{"https://cdn.tasks.example"}}},
		}}}, nil
	})
	answer := func(ctx context.Context, req *mcpsdk.CallToolRequest, input appQueryInput) (*mcpsdk.CallToolResult, any, error) {
		if _, ok := req.Session.InitializeParams().Capabilities.Extensions["io.modelcontextprotocol/ui"]; !ok {
			return nil, nil, errors.New("Jaz did not declare MCP Apps support")
		}
		if req.Params.Name == "preview" && req.Params.Meta["view"] != "detail" {
			return nil, nil, errors.New("app call lost metadata")
		}
		return &mcpsdk.CallToolResult{Content: []mcpsdk.Content{&mcpsdk.TextContent{Text: req.Params.Name + ":" + input.Query}}}, nil, nil
	}
	entry := func(uri string, entrypoints ...map[string]any) mcpsdk.Meta {
		list := make([]any, len(entrypoints))
		for i, e := range entrypoints {
			list[i] = e
		}
		return mcpsdk.Meta{"ui": map[string]any{"resourceUri": uri}, "openai/ui": map[string]any{"entrypoints": list}}
	}
	glyph := "data:image/svg+xml;base64,PHN2ZyBmaWxsPSJjdXJyZW50Q29sb3IiLz4="
	mcpsdk.AddTool(remote, &mcpsdk.Tool{Name: "library", Title: "Library", Icons: []mcpsdk.Icon{{Source: glyph}}, Meta: entry("ui://tasks/app", map[string]any{"type": "global"})}, answer)
	tray := entry("ui://tasks/tray", map[string]any{"type": "thread"})
	tray["ui"] = map[string]any{"resourceUri": "ui://tasks/tray", "visibility": []string{"model"}}
	mcpsdk.AddTool(remote, &mcpsdk.Tool{Name: "tray", Annotations: &mcpsdk.ToolAnnotations{Title: "Tray"}, Meta: tray}, answer)
	mcpsdk.AddTool(remote, &mcpsdk.Tool{Name: "viewer", Meta: entry("ui://tasks/viewer", map[string]any{"type": "file", "extensions": []string{".STL", "step"}}, map[string]any{"type": "sidebar"})}, answer)
	mcpsdk.AddTool(remote, &mcpsdk.Tool{Name: "search", Meta: mcpsdk.Meta{"ui": map[string]any{"resourceUri": "ui://tasks/app"}}}, answer)
	mcpsdk.AddTool(remote, &mcpsdk.Tool{Name: "graphql", Meta: mcpsdk.Meta{"ui": map[string]any{"visibility": []string{"app"}}}}, answer)
	mcpsdk.AddTool(remote, &mcpsdk.Tool{Name: "admin", Meta: mcpsdk.Meta{"ui": map[string]any{"visibility": []string{"model"}}}}, answer)
	mcpsdk.AddTool(remote, &mcpsdk.Tool{Name: "classic", Meta: mcpsdk.Meta{"openai/outputTemplate": "ui://tasks/classic", "openai/widgetAccessible": false}}, answer)
	mcpsdk.AddTool(remote, &mcpsdk.Tool{Name: "preview", Meta: mcpsdk.Meta{"openai/visibility": "private"}}, answer)
	httpServer := httptest.NewServer(mcpsdk.NewStreamableHTTPHandler(func(*http.Request) *mcpsdk.Server {
		return remote
	}, &mcpsdk.StreamableHTTPOptions{JSONResponse: true}))
	defer httpServer.Close()

	store := &testStore{servers: []mcpconfig.Server{{
		ID:        "srv1",
		Name:      "Tasks",
		Transport: mcpconfig.TransportStreamableHTTP,
		URL:       httpServer.URL,
		Enabled:   true,
	}}}
	registry := tools.NewRegistry()
	manager := NewManager(store, nil, registry, log.New(io.Discard))
	defer manager.Close()
	early, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if points, err := manager.Entrypoints(early); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Entrypoints before the first refresh = %#v, %v; want it to wait", points, err)
	}
	manager.Refresh(context.Background())

	var agentTools []string
	for _, def := range registry.Definitions() {
		agentTools = append(agentTools, tools.DefinitionName(def))
	}
	if got := strings.Join(agentTools, ","); strings.Contains(got, "graphql") || strings.Contains(got, "preview") || !strings.Contains(got, "search") || !strings.Contains(got, "admin") {
		t.Fatalf("agent tools = %s, want search and admin without the app-only graphql", got)
	}

	icon := "data:image/svg+xml;base64,PHN2Zy8+"
	want := []Entrypoint{
		{ServerID: "srv1", Tool: "library", Type: "global", Title: "Library", Icon: glyph},
		{ServerID: "srv1", Tool: "tray", Type: "thread", Title: "Tray", Icon: icon},
		{ServerID: "srv1", Tool: "viewer", Type: "file", Title: "viewer", Icon: icon, Extensions: []string{".stl"}},
	}
	points, err := manager.Entrypoints(context.Background())
	if err != nil || !reflect.DeepEqual(points, want) {
		t.Fatalf("entrypoints = %#v, %v\nwant %#v", points, err, want)
	}
	for tool, want := range map[string][]string{
		"library": {"<div id=ui://tasks/app></div>", "connect-src https://api.tasks.example", "https://*.cdn.example:*"},
		"tray":    {"<div id=ui://tasks/tray></div>", "connect-src 'none'"},
		"search":  {"<div id=ui://tasks/app></div>", "connect-src https://api.tasks.example"},
		"classic": {"<div>Classic</div>", "<script data-skybridge>", "https://cdn.tasks.example", "connect-src 'none'"},
	} {
		html, err := manager.ReadApp(t.Context(), "srv1", tool)
		if err != nil || strings.Contains(html, "evil.example") || !strings.Contains(html, "Content-Security-Policy") {
			t.Fatalf("invalid document for %s: %v", tool, err)
		}
		for _, required := range want {
			if !strings.Contains(html, required) {
				t.Errorf("ReadApp(%s) missing %q", tool, required)
			}
		}
	}
	if _, err := manager.CallAppTool(t.Context(), "srv1", "classic", nil, nil); !errors.Is(err, ErrAppToolDenied) {
		t.Fatalf("app calling disabled Skybridge tool: %v", err)
	}
	if result, err := manager.CallAppTool(t.Context(), "srv1", "preview", json.RawMessage(`{"query":"q"}`), mcpsdk.Meta{"view": "detail"}); err != nil || result.IsError {
		t.Fatalf("app calling private tool: %+v %v", result, err)
	}
	if _, err := manager.ReadApp(context.Background(), "srv1", "admin"); err != ErrAppNotFound {
		t.Fatalf("ReadApp(admin) err = %v", err)
	}

	for _, tool := range []string{"graphql", "tray", "library"} {
		result, err := manager.CallAppTool(context.Background(), "srv1", tool, json.RawMessage(`{"query":"q"}`), nil)
		if err != nil || result.Content[0].(*mcpsdk.TextContent).Text != tool+":q" {
			t.Fatalf("app calling %s: %+v %v", tool, result, err)
		}
	}
	if _, err := manager.CallAppTool(context.Background(), "srv1", "admin", nil, nil); !errors.Is(err, ErrAppToolDenied) {
		t.Fatalf("app calling a model-only tool: err = %v", err)
	}

	// A tool the server adds after the catalog loaded, as a new deploy of its
	// app does, is found when the app first calls it.
	mcpsdk.AddTool(remote, &mcpsdk.Tool{Name: "rename"}, answer)
	if result, err := manager.CallAppTool(context.Background(), "srv1", "rename", json.RawMessage(`{"query":"q"}`), nil); err != nil || result.Content[0].(*mcpsdk.TextContent).Text != "rename:q" {
		t.Fatalf("app calling a tool added since the catalog loaded: %+v %v", result, err)
	}

	if _, err := manager.ReadApp(context.Background(), "missing", "library"); err != ErrAppNotFound {
		t.Fatalf("ReadApp(missing) err = %v", err)
	}
}

type recordedEvents struct {
	mu                  sync.Mutex
	appended, published []sessionevents.Event
	err                 error
}

func (r *recordedEvents) AppendSessionEvents(_ string, events ...sessionevents.Event) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.err != nil {
		return r.err
	}
	for i := range events {
		events[i].Seq = int64(len(r.appended) + i + 1)
	}
	r.appended = append(r.appended, events...)
	return nil
}

func (r *recordedEvents) Publish(event sessionevents.Event) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.published = append(r.published, event)
}

func TestProxyShowsMCPAppsInCallersThread(t *testing.T) {
	remote := mcpsdk.NewServer(&mcpsdk.Implementation{Name: "tasks", Version: "1.0.0"}, nil)
	create := func(_ context.Context, req *mcpsdk.CallToolRequest, input appQueryInput) (*mcpsdk.CallToolResult, map[string]string, error) {
		return &mcpsdk.CallToolResult{
			Meta:    mcpsdk.Meta{"color": "#f2c94c"},
			Content: []mcpsdk.Content{&mcpsdk.TextContent{Text: "issue", Meta: mcpsdk.Meta{"private": "preview"}}},
			IsError: input.Query == "fail",
		}, map[string]string{"identifier": "AUG-" + input.Query}, nil
	}
	mcpsdk.AddTool(remote, &mcpsdk.Tool{Name: "show_issue", Title: "Issue", Meta: mcpsdk.Meta{"ui": map[string]any{"resourceUri": "ui://tasks/issue"}}, Annotations: &mcpsdk.ToolAnnotations{ReadOnlyHint: true}}, create)
	mcpsdk.AddTool(remote, &mcpsdk.Tool{Name: "list_issues"}, create)
	httpServer := httptest.NewServer(mcpsdk.NewStreamableHTTPHandler(func(*http.Request) *mcpsdk.Server {
		return remote
	}, &mcpsdk.StreamableHTTPOptions{JSONResponse: true}))
	defer httpServer.Close()
	events := &recordedEvents{}
	registry := tools.NewRegistry()
	store := &testStore{servers: []mcpconfig.Server{{
		ID: "srv1", Name: "Tasks", Transport: mcpconfig.TransportStreamableHTTP, URL: httpServer.URL, Enabled: true,
	}}}
	manager := NewManager(store, nil, registry, log.New(io.Discard), WithSessionEvents(events, events))
	defer manager.Close()
	manager.Refresh(context.Background())
	tool, ok := registry.Get("mcp_Tasks_show_issue")
	if !ok {
		t.Fatal("missing native tool")
	}
	native, err := tool.Execute(t.Context(), map[string]any{"query": "11"})
	if err != nil || !strings.Contains(native.Content, "AUG-11") || strings.Contains(native.Content, "private") {
		t.Fatalf("native tool exposed private data or lost its output: %v %v", native, err)
	}
	proxy := httptest.NewServer(manager.Handler())
	defer proxy.Close()

	connect := func(headers ...mcpconfig.Header) *mcpsdk.ClientSession {
		t.Helper()
		session, err := mcpsdk.NewClient(&mcpsdk.Implementation{Name: "agent", Version: "1.0.0"}, nil).Connect(context.Background(), &mcpsdk.StreamableClientTransport{
			Endpoint: proxy.URL, HTTPClient: &http.Client{Transport: headerTransport{headers: headers}}, MaxRetries: -1, DisableStandaloneSSE: true,
		}, nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = session.Close() })
		return session
	}
	call := func(session *mcpsdk.ClientSession, tool, query string) string {
		t.Helper()
		result, err := session.CallTool(t.Context(), &mcpsdk.CallToolParams{Name: "mcp_Tasks_" + tool, Arguments: map[string]any{"query": query}})
		if err != nil {
			t.Error(err)
			return ""
		}
		if result.IsError != (query == "fail") || len(result.Content) != 1 || fmt.Sprint(result.StructuredContent) != "map[identifier:AUG-"+query+"]" {
			t.Errorf("proxy changed %s result: %+v", tool, result)
			return ""
		}
		if result.Meta["color"] != nil || len(result.Content[0].(*mcpsdk.TextContent).Meta) != 0 {
			t.Errorf("private widget metadata crossed the provider boundary: %v", result.Meta)
		}
		meta, _ := result.Meta[protocol.MCPInvocationMetaKey].(map[string]any)
		id, _ := meta["invocation_id"].(string)
		if id == "" || meta["tool"] != tool || meta["server_id"] != "srv1" {
			t.Errorf("missing tool identity: %v", meta)
		}
		return id
	}
	agent := connect(mcpconfig.Header{Name: mcpsession.HeaderName, Value: "thread-1"})
	catalog, err := agent.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, spec := range catalog.Tools {
		if spec.Name == "mcp_Tasks_show_issue" && (mcpapp.Describe(spec.Meta).ResourceURI != "ui://tasks/issue" || spec.Title != "Issue" || spec.Annotations == nil || !spec.Annotations.ReadOnlyHint || spec.OutputSchema == nil) {
			t.Fatalf("proxy lost presentation metadata: %+v", spec)
		}
	}
	revision := manager.Revision()
	store.servers[0].PluginName = "Tasks Pro"
	manager.Refresh(t.Context())
	if manager.Revision() != revision {
		t.Fatal("display-only metadata invalidated the provider catalog")
	}
	var ids [2]string
	var calls sync.WaitGroup
	for i := range ids {
		calls.Go(func() {
			ids[i] = call(agent, "show_issue", "12")
		})
	}
	calls.Wait()
	if ids[0] == ids[1] {
		t.Fatal("concurrent identical calls shared an invocation ID")
	}
	call(agent, "list_issues", "13")
	call(agent, "show_issue", "fail")
	call(connect(), "show_issue", "14")
	manager.AppVisible = func(string) bool { return false }
	call(agent, "show_issue", "16")
	manager.AppVisible = nil
	events.err = errors.New("disk full")
	call(agent, "show_issue", "17")

	events.mu.Lock()
	defer events.mu.Unlock()
	if len(events.appended) != len(ids) || len(events.published) != len(ids)+1 || events.published[0].Type != sessionevents.TypeMCPCatalog {
		t.Fatalf("app events = %+v, published = %+v", events.appended, events.published)
	}
	expected := map[string]bool{ids[0]: true, ids[1]: true}
	for _, event := range events.published[1:] {
		if event.Seq < 1 || event.Seq > int64(len(events.appended)) || !reflect.DeepEqual(events.appended[event.Seq-1], event) {
			t.Fatalf("published event differs from its stored snapshot: %+v", event)
		}
		app := event.MCPApp
		if event.SessionID != "thread-1" || event.Type != sessionevents.TypeMCPApp || app.ServerID != "srv1" || app.Tool != "show_issue" || !app.Presented || string(app.Arguments) != `{"query":"12"}` {
			t.Fatalf("event = %+v", event)
		}
		if app.MCP == nil || !expected[app.MCP.InvocationID] || app.MCP.Title != "Issue" || app.MCP.PluginName != "Tasks Pro" {
			t.Fatalf("app and result identities diverged: %+v", app.MCP)
		}
		delete(expected, app.MCP.InvocationID)
		var result mcpsdk.CallToolResult
		if err := json.Unmarshal(app.Result, &result); err != nil {
			t.Fatal(err)
		}
		if len(result.Content) != 1 || result.Content[0].(*mcpsdk.TextContent).Meta["private"] != "preview" || len(result.Meta) != 1 || result.Meta["color"] != "#f2c94c" || fmt.Sprint(result.StructuredContent) != "map[identifier:AUG-12]" {
			t.Fatalf("widget lost its unmodified result: %+v", result)
		}
	}
}
