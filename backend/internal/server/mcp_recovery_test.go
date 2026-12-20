package server

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/charmbracelet/log"
	mcpruntime "github.com/gluonfield/jaz/backend/internal/mcp"
	"github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/modelcatalog"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/tools"
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestSavedMCPRetryRecoversLiveToolsWithoutCheckingOtherServers(t *testing.T) {
	remote := mcpsdk.NewServer(&mcpsdk.Implementation{Name: "remote"}, nil)
	remote.AddTool(&mcpsdk.Tool{Name: "echo", InputSchema: map[string]any{"type": "object"}}, func(context.Context, *mcpsdk.CallToolRequest) (*mcpsdk.CallToolResult, error) {
		return &mcpsdk.CallToolResult{Content: []mcpsdk.Content{&mcpsdk.TextContent{Text: "recovered"}}}, nil
	})
	var available atomic.Bool
	mcpHandler := mcpsdk.NewStreamableHTTPHandler(func(*http.Request) *mcpsdk.Server { return remote }, nil)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !available.Load() {
			http.Error(w, "unavailable", http.StatusServiceUnavailable)
			return
		}
		mcpHandler.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	var unrelatedRequests atomic.Int32
	unrelated := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		unrelatedRequests.Add(1)
		http.Error(w, "unavailable", http.StatusServiceUnavailable)
	}))
	defer unrelated.Close()
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	server, err := store.CreateMCPServer(mcpconfig.ServerInput{Name: "remote", URL: upstream.URL, Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	other, err := store.CreateMCPServer(mcpconfig.ServerInput{Name: "unrelated", URL: unrelated.URL, Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	registry := tools.NewRegistry()
	manager := mcpruntime.NewManager(store, nil, registry, log.New(io.Discard))
	defer manager.Close()
	manager.Refresh(t.Context())
	if status := manager.Status(server.ID); status.Status != "error" {
		t.Fatalf("initial status = %#v", status)
	}
	before := unrelatedRequests.Load()
	otherStatus := manager.Status(other.ID)
	available.Store(true)
	handler := (&Server{ModelCatalog: modelcatalog.NewService(nil), Store: store, MCP: manager}).Handler()
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/v1/mcp/servers/"+server.ID+"/test", nil))
	var status mcpconfig.ServerStatus
	if err := json.Unmarshal(response.Body.Bytes(), &status); err != nil || response.Code != http.StatusOK || status.Status != "connected" {
		t.Fatalf("retry = %d %s, %v", response.Code, response.Body.String(), err)
	}
	if status := manager.Status(server.ID); status.Status != "connected" || status.ToolCount != 1 {
		t.Fatalf("retry left stale live status = %#v", status)
	}
	if unrelatedRequests.Load() != before {
		t.Fatal("retry contacted an unrelated server")
	}
	if status := manager.Status(other.ID); status.Status != otherStatus.Status || status.Error != otherStatus.Error || !status.CheckedAt.Equal(otherStatus.CheckedAt) {
		t.Fatalf("retry changed unrelated status = %#v", status)
	}
	response = httptest.NewRecorder()
	draft := strings.NewReader(`{"name":"draft","url":"` + unrelated.URL + `"}`)
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/v1/mcp/servers/"+server.ID+"/test", draft))
	if err := json.Unmarshal(response.Body.Bytes(), &status); err != nil || response.Code != http.StatusOK || status.Status != "error" {
		t.Fatalf("draft probe = %d %s, %v", response.Code, response.Body.String(), err)
	}
	if status := manager.Status(server.ID); status.Status != "connected" {
		t.Fatalf("draft probe changed the saved connection = %#v", status)
	}
	for _, body := range []string{`{`, `{"name":"invalid","url":"bad-url"}`} {
		response = httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/v1/mcp/servers/"+server.ID+"/test", strings.NewReader(body)))
		if response.Code != http.StatusBadRequest {
			t.Fatalf("invalid draft probed saved settings: %d %s", response.Code, response.Body.String())
		}
	}
	definitions := registry.Definitions()
	if len(definitions) != 1 {
		t.Fatalf("live tools = %d, want 1", len(definitions))
	}
	tool, ok := registry.Get(tools.DefinitionName(definitions[0]))
	if !ok {
		t.Fatal("recovered tool is unavailable")
	}
	if _, err := tool.Execute(t.Context(), nil); err != nil {
		t.Fatalf("recovered live tool failed: %v", err)
	}
}

func TestAddingMCPServerChecksOnlyTheNewServer(t *testing.T) {
	tool := &mcpsdk.Tool{Name: "echo", InputSchema: map[string]any{"type": "object"}}
	echo := func(context.Context, *mcpsdk.CallToolRequest) (*mcpsdk.CallToolResult, error) {
		return &mcpsdk.CallToolResult{}, nil
	}
	remote := mcpsdk.NewServer(&mcpsdk.Implementation{Name: "remote"}, nil)
	remote.AddTool(tool, echo)
	mcpHandler := mcpsdk.NewStreamableHTTPHandler(func(*http.Request) *mcpsdk.Server { return remote }, nil)
	var existingRequests atomic.Int32
	existing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		existingRequests.Add(1)
		mcpHandler.ServeHTTP(w, r)
	}))
	defer existing.Close()
	stalled, release := context.WithCancel(context.Background())
	addedRemote := mcpsdk.NewServer(&mcpsdk.Implementation{Name: "added"}, nil)
	addedRemote.AddTool(tool, echo)
	addedRemote.AddReceivingMiddleware(func(next mcpsdk.MethodHandler) mcpsdk.MethodHandler {
		return func(ctx context.Context, method string, req mcpsdk.Request) (mcpsdk.Result, error) {
			if method == "tools/list" {
				<-stalled.Done()
			}
			return next(ctx, method, req)
		}
	})
	added := httptest.NewServer(mcpsdk.NewStreamableHTTPHandler(func(*http.Request) *mcpsdk.Server { return addedRemote }, nil))
	defer added.Close()
	defer release()
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if _, err := store.CreateMCPServer(mcpconfig.ServerInput{Name: "existing", URL: existing.URL, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	manager := mcpruntime.NewManager(store, nil, tools.NewRegistry(), log.New(io.Discard))
	defer manager.Close()
	manager.Refresh(t.Context())
	before := existingRequests.Load()
	handler := (&Server{ModelCatalog: modelcatalog.NewService(nil), Store: store, MCP: manager}).Handler()
	responses := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/v1/mcp/servers", strings.NewReader(`{"name":"added","url":"`+added.URL+`"}`)))
		responses <- response
	}()
	var response *httptest.ResponseRecorder
	select {
	case response = <-responses:
	case <-time.After(5 * time.Second):
		t.Fatal("saving the server waited for its check")
	}
	var created struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &created); err != nil || response.Code != http.StatusOK {
		t.Fatalf("create = %d %s, %v", response.Code, response.Body.String(), err)
	}
	release()
	for deadline := time.Now().Add(5 * time.Second); manager.Status(created.ID).Status != "connected"; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("added server status = %#v", manager.Status(created.ID))
		}
	}
	if existingRequests.Load() != before {
		t.Fatal("adding a server checked an existing server")
	}
}
