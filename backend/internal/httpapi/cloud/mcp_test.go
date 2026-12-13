package cloud

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/protocol"
)

func TestNativeMCPSearchAndCallStayWithSessionWorkspace(t *testing.T) {
	ctx := t.Context()
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	const canonicalID = "canonical-cloud-thread"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer session-workspace-token" {
			t.Error("MCP request used a different workspace's token")
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1/mcp":
			var req struct {
				ID     int
				Method string
				Params struct {
					Name      string
					Arguments struct{ Name string }
				}
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				t.Error(err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			var result string
			switch req.Method {
			case "tools/list":
				result = `{"tools":[{"name":"search_tools"},{"name":"call_tool"}]}`
			case "tools/call":
				if req.Params.Name == "plugins_search" {
					if r.Header.Get("X-Jaz-Thread-ID") != "" {
						t.Error("plugin discovery provisioned a Cloud thread")
					}
					result = `{"content":[{"type":"text","text":"workspace_plugins"}]}`
					break
				}
				if r.Header.Get("X-Jaz-Thread-ID") != canonicalID {
					t.Error("tool call missing its authorized Cloud thread")
					w.WriteHeader(http.StatusForbidden)
					return
				}
				switch {
				case req.Params.Name == "search_tools":
					result = `{"content":[{"type":"text","text":"workspace_custom_lookup"}]}`
				case req.Params.Name == "call_tool" && req.Params.Arguments.Name == "workspace_custom_lookup":
					result = `{"content":[{"type":"text","text":"lookup succeeded"}],"structuredContent":{"id":9007199254740993},"_meta":{
						"jaz/invocation":{"server_id":"srv","tool":"lookup","invocation_id":"i1"},
						"jaz/app":{"server_id":"srv","tool":"lookup","presented":true,"mcp":{"server_id":"srv","tool":"lookup","invocation_id":"i1"},"result":{"_meta":{"private":"widget-only"}}}
					}}`
				default:
					t.Errorf("tool request changed at transport boundary: %+v", req)
				}
			}
			_, _ = fmt.Fprintf(w, `{"jsonrpc":"2.0","id":%d,"result":%s}`, req.ID, result)
		default:
			t.Errorf("unexpected Cloud request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()

	for _, account := range []storage.CloudAccount{
		{ID: "session-workspace", BaseURL: upstream.URL, Token: "session-workspace-token", OrgID: "org", UserID: "owner"},
		{ID: "other-workspace", BaseURL: upstream.URL, Token: "other-workspace-token", OrgID: "other-org", UserID: "other"},
	} {
		if err := store.SaveCloudAccount(ctx, account); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.ApplyCloudWorkspaceChange(ctx, storage.CloudWorkspaceChange{ActiveID: "other-workspace"}); err != nil {
		t.Fatal(err)
	}
	native, err := store.CreateSession(storage.CreateSession{Title: "Private native runner", WorkspaceID: "session-workspace", SourceType: storage.SourceCloudLocalExec, SourceID: canonicalID})
	if err != nil {
		t.Fatal(err)
	}
	local, err := store.CreateSession(storage.CreateSession{WorkspaceID: storage.LocalWorkspaceID})
	if err != nil {
		t.Fatal(err)
	}
	handler := NewMCPHandler(cloudsync.New(store, nil), store)
	post := func(sessionID, body string, status int, want string) {
		t.Helper()
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/mcp/cloud", strings.NewReader(body))
		req.Header.Set(mcpsession.HeaderName, sessionID)
		req.Header.Set("X-Jaz-Thread-ID", "other-users-thread")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if strings.Contains(rec.Body.String(), "widget-only") || strings.Contains(rec.Body.String(), "jaz/app") {
			t.Fatal("private widget payload escaped into agent response")
		}
		if strings.Contains(rec.Body.String(), "jaz/invocation") && (!strings.Contains(rec.Body.String(), "9007199254740993") || !strings.Contains(rec.Body.String(), "lookup succeeded")) {
			t.Fatal("MCP content or structuredContent changed in transit")
		}
		if rec.Code != status || !strings.Contains(rec.Body.String(), want) {
			t.Fatalf("MCP reply = %d %s, want %d with %q", rec.Code, rec.Body.String(), status, want)
		}
	}
	post(local.ID, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`, http.StatusForbidden, "native Cloud-workspace")
	post(native.ID, `{"jsonrpc":"2.0","method":"notifications/initialized"}`, http.StatusAccepted, "")
	post(native.ID, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`, http.StatusOK, "search_tools")
	post(native.ID, `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"plugins_search","arguments":{"query":"lookup"}}}`, http.StatusOK, "workspace_plugins")
	var searches sync.WaitGroup
	for range 2 {
		searches.Go(func() {
			post(native.ID, `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search_tools","arguments":{"query":"lookup"}}}`, http.StatusOK, "workspace_custom_lookup")
		})
	}
	searches.Wait()
	handler = NewMCPHandler(cloudsync.New(store, nil), store)
	var received *protocol.MCPAppEvent
	handler.PresentApp = func(id string, app *protocol.MCPAppEvent) {
		if id != native.ID {
			t.Fatal("MCP app sent to another thread")
		}
		received = app
	}
	post(native.ID, `{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"call_tool","arguments":{"name":"workspace_custom_lookup","arguments":{}}}}`, http.StatusOK, `"jaz/invocation":{"server_id":"srv","tool":"lookup","invocation_id":"i1"}`)
	if received == nil || received.MCP == nil || received.MCP.InvocationID != "i1" || !strings.Contains(string(received.Result), "widget-only") {
		t.Fatalf("missing correlated widget: %+v", received)
	}
}
