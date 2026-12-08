package jaztools

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/mcpdeferred"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type flushGate struct {
	http.ResponseWriter
	entered chan struct{}
	allow   chan struct{}
	fail    bool
}

func (w flushGate) FlushError() error {
	close(w.entered)
	<-w.allow
	if w.fail {
		return io.ErrClosedPipe
	}
	return http.NewResponseController(w.ResponseWriter).Flush()
}

func TestToolResponseHooksWaitForSuccessfulMCPDelivery(t *testing.T) {
	for _, tc := range []struct {
		name, path string
		fail       bool
	}{
		{"direct", "", false},
		{"deferred", "?" + mcpdeferred.QueryParam + "=1", false},
		{"flush failed", "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := mcp.NewServer(&mcp.Implementation{Name: "test"}, nil)
			responses := new(toolResponses)
			parked := make(chan struct{})
			entered := make(chan struct{})
			allow := make(chan struct{})
			finished := make(chan struct{})
			mcp.AddTool(server, &mcp.Tool{Name: "swarm"}, func(_ context.Context, req *mcp.CallToolRequest, _ struct{}) (*mcp.CallToolResult, map[string]bool, error) {
				if !responses.after(req, func() { close(parked) }) {
					return nil, nil, errors.New("missing tool response hook")
				}
				return nil, map[string]bool{"waiting": true}, nil
			})
			handler := responses.wrap(mcpdeferred.Wrap(mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server {
				return server
			}, &mcp.StreamableHTTPOptions{JSONResponse: true})))
			host := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				gated := false
				if r.Method == http.MethodPost && r.Header.Get("Mcp-Session-Id") != "" {
					w = flushGate{w, entered, allow, tc.fail}
					gated = true
				}
				handler.ServeHTTP(w, r)
				if gated {
					select {
					case <-entered:
						close(finished)
					default:
					}
				}
			}))
			defer host.Close()
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			client, err := mcp.NewClient(&mcp.Implementation{Name: "client"}, nil).Connect(ctx, &mcp.StreamableClientTransport{
				Endpoint: host.URL + tc.path, DisableStandaloneSSE: true,
			}, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer client.Close()
			params := &mcp.CallToolParams{Name: "swarm", Arguments: struct{}{}}
			if tc.path != "" {
				params = &mcp.CallToolParams{Name: "call_tool", Arguments: map[string]any{"name": "swarm", "arguments": struct{}{}}}
			}
			called := make(chan error, 1)
			go func() {
				result, err := client.CallTool(ctx, params)
				if err == nil {
					wait, _ := result.StructuredContent.(map[string]any)
					if result.IsError || wait["waiting"] != true {
						err = errors.New("MCP client did not receive waiting: true")
					}
				}
				called <- err
			}()
			select {
			case <-entered:
			case err := <-called:
				t.Fatalf("call completed before flush: %v", err)
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			select {
			case <-parked:
				close(allow)
				t.Fatal("park ran before the wait response flushed")
			default:
				close(allow)
			}
			select {
			case <-finished:
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			select {
			case <-parked:
				if tc.fail {
					t.Fatal("park ran after a failed flush")
				}
			default:
				if !tc.fail {
					t.Fatal("park did not run after a successful flush")
				}
			}
			if err := <-called; err != nil && !tc.fail {
				t.Fatal(err)
			}
		})
	}
}
