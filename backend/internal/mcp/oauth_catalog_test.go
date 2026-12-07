package mcp

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/mcpdeferred"
	"github.com/gluonfield/jaz/backend/internal/tools"
	integrationoauth "github.com/gluonfield/jaz/backend/pkg/integrations/oauth"
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestOAuthReconnectSwapsLiveCatalog(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	provider := mockAuthServer(t, nil)
	loading, ready := make(chan struct{}), make(chan struct{})
	release := sync.OnceFunc(func() { close(ready) })
	remote := newEchoServer()
	var started atomic.Bool
	remote.AddReceivingMiddleware(func(next mcpsdk.MethodHandler) mcpsdk.MethodHandler {
		return func(ctx context.Context, method string, req mcpsdk.Request) (mcpsdk.Result, error) {
			if method == "tools/list" && req.GetExtra().Header.Get("Authorization") == "Bearer access-token-123" && started.CompareAndSwap(false, true) {
				close(loading)
				select {
				case <-ready:
				case <-ctx.Done():
					return nil, ctx.Err()
				}
				mcpsdk.AddTool(remote, &mcpsdk.Tool{Name: "get_launch_context"}, func(context.Context, *mcpsdk.CallToolRequest, struct{}) (*mcpsdk.CallToolResult, any, error) {
					return &mcpsdk.CallToolResult{Content: []mcpsdk.Content{&mcpsdk.TextContent{Text: "launch context"}}}, nil, nil
				})
			}
			return next(ctx, method, req)
		}
	})
	handler := mcpsdk.NewStreamableHTTPHandler(func(*http.Request) *mcpsdk.Server { return remote }, nil)
	provider.Config.Handler.(*http.ServeMux).HandleFunc("/mcp", func(w http.ResponseWriter, r *http.Request) {
		switch r.Header.Get("Authorization") {
		case "Bearer saved-grant", "Bearer access-token-123":
			handler.ServeHTTP(w, r)
		default:
			http.Error(w, "sign in required", http.StatusUnauthorized)
		}
	})

	server := mcpconfig.Server{ID: "fixture", Name: "fixture", URL: provider.URL + "/mcp", Enabled: true}
	tokens := newMemTokenStore()
	if err := tokens.SaveToken(ctx, server.TokenID(), integrationoauth.Token{AccessToken: "saved-grant"}); err != nil {
		t.Fatal(err)
	}
	registry := tools.NewRegistry()
	manager := NewManager(&testStore{servers: []mcpconfig.Server{server}}, tokens, registry, log.New(io.Discard))
	defer manager.Close()
	manager.Refresh(ctx)
	proxy := httptest.NewServer(manager.Handler())
	defer proxy.Close()
	changed := make(chan struct{}, 1)
	connect := func(deferred bool) *mcpsdk.ClientSession {
		t.Helper()
		endpoint := proxy.URL
		if deferred {
			endpoint += "?" + mcpdeferred.QueryParam + "=1"
		}
		client := mcpsdk.NewClient(&mcpsdk.Implementation{Name: "tool-consumer"}, &mcpsdk.ClientOptions{
			ToolListChangedHandler: func(context.Context, *mcpsdk.ToolListChangedRequest) {
				select {
				case changed <- struct{}{}:
				default:
				}
			},
		})
		session, err := client.Connect(ctx, &mcpsdk.StreamableClientTransport{Endpoint: endpoint, DisableStandaloneSSE: deferred}, nil)
		if err != nil {
			t.Fatal(err)
		}
		return session
	}
	eager := connect(false)
	defer eager.Close()
	deferred := connect(true)
	defer deferred.Close()
	listed, err := eager.ListTools(ctx, nil)
	if err != nil || len(listed.Tools) != 1 {
		t.Fatalf("old catalog = %v, %v", listed, err)
	}

	search := func(want string) {
		t.Helper()
		result, err := deferred.CallTool(ctx, &mcpsdk.CallToolParams{Name: "search_tools", Arguments: map[string]string{"query": "get_launch_context"}})
		if err != nil || result.IsError {
			t.Fatalf("search: %v, %v", result, err)
		}
		var page struct{ Tools []mcpsdk.Tool }
		data, err := json.Marshal(result.StructuredContent)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(data, &page); err != nil {
			t.Fatal(err)
		}
		if want == "" && len(page.Tools) == 0 {
			return
		}
		if len(page.Tools) != 1 || page.Tools[0].Name != want || page.Tools[0].InputSchema == nil {
			t.Fatalf("launch search = %s, want %q", data, want)
		}
	}
	search("")
	start := manager.Authorize(ctx, server, mcpconfig.AuthorizeOptions{RedirectURL: "http://127.0.0.1:5599/callback"})
	if start.AuthURL == "" {
		t.Fatalf("authorization start = %+v", start)
	}
	defer release()
	callback := make(chan error, 1)
	go func() {
		callback <- manager.CompleteAuthorization(ctx, mcpconfig.AuthorizationResponse{State: authorizationStateFromURL(start.AuthURL), Code: "approved-code"})
	}()
	select {
	case <-loading:
	case <-ctx.Done():
		t.Fatal("new grant did not reach MCP discovery")
	}
	result, err := eager.CallTool(ctx, &mcpsdk.CallToolParams{Name: listed.Tools[0].Name, Arguments: map[string]string{"value": "while reconnecting"}})
	if err != nil || result.IsError {
		t.Errorf("reconnect retired the published connection early: %v, %v", result, err)
	}
	release()
	if err := <-callback; err != nil {
		t.Fatal(err)
	}
	select {
	case <-changed:
	case <-ctx.Done():
		t.Fatal("open MCP client did not receive tools/list_changed")
	}
	const launch = "mcp_fixture_get_launch_context"
	listed, err = eager.ListTools(ctx, nil)
	if err != nil || len(listed.Tools) != 2 || listed.Tools[1].Name != launch {
		t.Fatalf("eager catalog after reconnect = %v, %v", listed, err)
	}
	search(launch)
	call := &mcpsdk.CallToolParams{Name: "call_tool", Arguments: map[string]any{"name": launch, "arguments": map[string]any{}}}
	if result, err := deferred.CallTool(ctx, call); err != nil || result.IsError {
		t.Fatalf("open deferred session could not call the new tool: %v, %v", result, err)
	}
	tool, ok := registry.Get(launch)
	if !ok {
		t.Fatal("native registry did not pick up the launch tool")
	}
	if _, err := tool.Execute(ctx, nil); err != nil {
		t.Fatal(err)
	}
}
