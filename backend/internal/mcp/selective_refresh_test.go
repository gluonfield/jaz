package mcp

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/tools"
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestSelectiveRefreshPreservesOtherServerSessionAndTools(t *testing.T) {
	var fail atomic.Bool
	echo := newEchoHandler()
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if fail.Load() {
			http.Error(w, "target unavailable", http.StatusServiceUnavailable)
			return
		}
		echo.ServeHTTP(w, r)
	}))
	defer target.Close()
	var otherRequests atomic.Int32
	otherEcho := newEchoHandler()
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		otherRequests.Add(1)
		otherEcho.ServeHTTP(w, r)
	}))
	defer other.Close()
	registry := tools.NewRegistry()
	manager := NewManager(&testStore{servers: []mcpconfig.Server{
		{ID: "target", Name: "Target", URL: target.URL, Enabled: true},
		{ID: "other", Name: "Other", URL: other.URL, Enabled: true},
	}}, nil, registry, log.New(io.Discard))
	defer manager.Close()
	manager.Refresh(t.Context())
	if count := len(registry.Definitions()); count != 2 {
		t.Fatalf("initial tools = %d", count)
	}
	original := manager.sessions["other"].serverConnection
	otherName := tools.DefinitionName(manager.sessions["other"].tools[0].definition)
	before := otherRequests.Load()
	fail.Store(true)
	if status := manager.RefreshServer(t.Context(), "target"); status.Status != "error" {
		t.Fatalf("target failure = %+v", status)
	}
	if manager.sessions["other"].serverConnection != original || otherRequests.Load() != before {
		t.Fatal("selective refresh replaced or contacted another server")
	}
	if count := len(registry.Definitions()); count != 1 {
		t.Fatalf("remaining tools = %d", count)
	}
	tool, ok := registry.Get(otherName)
	if !ok {
		t.Fatal("another server's tool namespace changed")
	}
	if _, err := tool.Execute(t.Context(), map[string]any{"value": "still available"}); err != nil {
		t.Fatalf("another server's live tool was broken: %v", err)
	}
}

func TestServerCheckLandsWhileAnotherServerIsStillChecking(t *testing.T) {
	local, _ := stdioTestServer(t)
	added := local
	added.ID, added.Name = "added", "Added"
	store := &testStore{}
	registry := tools.NewRegistry()
	manager := NewManager(store, nil, registry, log.New(io.Discard))
	t.Cleanup(manager.Close)
	var stall atomic.Bool
	stall.Store(true)
	slow, entered := stallingServer(t, &stall)
	store.servers = []mcpconfig.Server{{ID: "slow", Name: "Slow", URL: slow, Enabled: true}, local}
	refreshed := make(chan struct{})
	go func() {
		manager.Refresh(t.Context())
		close(refreshed)
	}()
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("refresh did not reach the slow server")
	}
	for deadline := time.Now().Add(5 * time.Second); manager.Status(local.ID).Status != "connected"; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("local server waited for the slow server: %#v", manager.Status(local.ID))
		}
	}
	store.servers = append(store.servers, added)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if status := manager.RefreshServer(ctx, added.ID); status.Status != "connected" || status.ToolCount != 1 {
		t.Fatalf("added server waited for another server's refresh: %#v", status)
	}
	select {
	case <-refreshed:
		t.Fatal("the slow server's check finished early")
	default:
	}
	for _, id := range []string{local.ID, added.ID} {
		tool, ok := registry.Get(tools.DefinitionName(manager.session(id).tools[0].definition))
		if !ok {
			t.Fatalf("%s tool is not registered", id)
		}
		if _, err := tool.Execute(t.Context(), map[string]any{}); err != nil {
			t.Fatalf("%s tool failed: %v", id, err)
		}
	}
}

func TestAppToolReloadChecksOnlyItsServer(t *testing.T) {
	answer := func(context.Context, *mcpsdk.CallToolRequest) (*mcpsdk.CallToolResult, error) {
		return &mcpsdk.CallToolResult{}, nil
	}
	app := mcpsdk.NewServer(&mcpsdk.Implementation{Name: "app"}, nil)
	app.AddTool(&mcpsdk.Tool{Name: "view", InputSchema: map[string]any{"type": "object"}, Meta: mcpsdk.Meta{"ui": map[string]any{"resourceUri": "ui://app/view"}}}, answer)
	upstream := httptest.NewServer(mcpsdk.NewStreamableHTTPHandler(func(*http.Request) *mcpsdk.Server { return app }, nil))
	defer upstream.Close()
	store := &testStore{}
	manager := NewManager(store, nil, tools.NewRegistry(), log.New(io.Discard))
	t.Cleanup(manager.Close)
	var stall atomic.Bool
	neighbour, _ := stallingServer(t, &stall)
	store.servers = []mcpconfig.Server{{ID: "app", Name: "App", URL: upstream.URL, Enabled: true}, {ID: "neighbour", Name: "Neighbour", URL: neighbour, Enabled: true}}
	manager.Refresh(t.Context())
	stall.Store(true)
	app.AddTool(&mcpsdk.Tool{Name: "rename", InputSchema: map[string]any{"type": "object"}}, answer)
	called := make(chan error, 1)
	go func() {
		_, err := manager.CallAppTool(t.Context(), "app", "rename", nil, nil)
		called <- err
	}()
	select {
	case err := <-called:
		if err != nil {
			t.Fatalf("new app tool was refused: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the app's tool waited for another server's check")
	}
}

func TestCloseDoesNotWaitForAServerThatNeverEndsItsSession(t *testing.T) {
	echo := newEchoHandler()
	release := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete {
			select {
			case <-release:
			case <-r.Context().Done():
			}
		}
		echo.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	defer close(release)
	manager := NewManager(&testStore{servers: []mcpconfig.Server{{ID: "remote", Name: "Remote", URL: upstream.URL, Enabled: true}}}, nil, tools.NewRegistry(), log.New(io.Discard))
	manager.Refresh(t.Context())
	if status := manager.Status("remote"); status.Status != "connected" {
		t.Fatalf("status = %#v", status)
	}
	closed := make(chan struct{})
	go func() {
		manager.Close()
		close(closed)
	}()
	select {
	case <-closed:
	case <-time.After(5 * time.Second):
		t.Fatal("closing waited for the server to end its session")
	}
}

// stallingServer serves an echo tool whose listing, once stall is set, waits
// until the test ends; entered reports a waiting listing.
func stallingServer(t *testing.T, stall *atomic.Bool) (string, <-chan struct{}) {
	t.Helper()
	entered := make(chan struct{}, 1)
	release := make(chan struct{})
	remote := newEchoServer()
	remote.AddReceivingMiddleware(func(next mcpsdk.MethodHandler) mcpsdk.MethodHandler {
		return func(ctx context.Context, method string, req mcpsdk.Request) (mcpsdk.Result, error) {
			if method == "tools/list" && stall.Load() {
				select {
				case entered <- struct{}{}:
				default:
				}
				select {
				case <-release:
				case <-ctx.Done():
					return nil, ctx.Err()
				}
			}
			return next(ctx, method, req)
		}
	})
	upstream := httptest.NewServer(mcpsdk.NewStreamableHTTPHandler(func(*http.Request) *mcpsdk.Server { return remote }, nil))
	t.Cleanup(func() {
		close(release)
		upstream.Close()
	})
	return upstream.URL, entered
}
