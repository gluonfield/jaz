package app

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/connections"
	pluginsapi "github.com/gluonfield/jaz/backend/internal/httpapi/plugins"
	mcpruntime "github.com/gluonfield/jaz/backend/internal/mcp"
	"github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/plugins"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/testgit"
	"github.com/gluonfield/jaz/backend/internal/tools"
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

// A marketplace plugin belongs to Jaz only once its sign-in is finished: a
// person who closes the browser, refuses, or meets an error has no plugin left
// half connected.
func TestMarketplacePluginIsInstalledByItsFinishedSignIn(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	provider := signInProvider(t)
	t.Setenv("SERVER_URL", "")
	repo := marketplaceRepository(t, provider.URL+"/mcp")
	layout := runtimefiles.New(t.TempDir())
	store, err := sqlitestore.New(layout.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	catalog := connections.NewCatalog(nil)
	installed := plugins.NewStore(layout, store, catalog)
	manager := mcpruntime.NewManager(connectionMCPServerReader{store: store, catalog: catalog, plugins: installed}, store, tools.NewRegistry(), log.New(io.Discard))
	defer manager.Close()
	connect := connections.NewConnectService(catalog, nil, nil, NewConnectionMCPConnector(store, manager))
	service := plugins.NewService(installed, store, connections.NewService(catalog, store), connect, nil, nil)
	handler := pluginsapi.NewHandler(service, store, manager, "https://jaz.example.com")
	if _, err := service.AddSource(ctx, plugins.RepositoryInput{Repository: repo}); err != nil {
		t.Fatal(err)
	}

	listing, err := service.Get(ctx, "higgsfield", false)
	if err != nil || len(listing.ConfigVariables) != 1 || listing.ConfigVariables[0].Name != "SERVER_URL" || listing.ConfigVariables[0].Required {
		t.Fatalf("missing optional URL before connecting: %+v, %v", listing, err)
	}
	configured, err := service.SaveConfig(ctx, listing.ID, map[string]string{"SERVER_URL": provider.URL})
	if err != nil || !configured.ConfigSet["SERVER_URL"] || configured.Installed {
		t.Fatalf("configuring a marketplace listing: %+v, %v", configured, err)
	}

	signIn := func(id string) mcpconfig.AuthorizationResponse {
		t.Helper()
		request := httptest.NewRequest(http.MethodPost, "/v1/plugins/"+id+"/connect", nil)
		request.SetPathValue("plugin", id)
		response := httptest.NewRecorder()
		handler.Connect(response, request)
		var start connections.ConnectStart
		if err := json.Unmarshal(response.Body.Bytes(), &start); err != nil || response.Code != http.StatusOK {
			t.Fatalf("connect %s: %d %s", id, response.Code, response.Body)
		}
		page, err := url.Parse(start.AuthURL)
		if err != nil {
			t.Fatal(err)
		}
		return mcpconfig.AuthorizationResponse{State: page.Query().Get("state"), Code: "approved"}
	}
	offered := func(id, when string) {
		t.Helper()
		plugin, err := service.Get(ctx, id, false)
		if err != nil || plugin.Installed || plugin.Origin != "marketplace" || plugin.Auth == nil || plugin.Auth.Connected {
			t.Fatalf("%s: %s = %+v, %v; want it still offered by its marketplace", when, id, plugin, err)
		}
		if servers, err := manager.ListMCPServers(); err != nil || len(servers) != 0 {
			t.Fatalf("%s: agents see servers %+v, %v", when, servers, err)
		}
		if _, saved, err := store.LoadToken(ctx, mcpconfig.OAuthConnectionID(plugins.MCPServerID(id, "main"))); err != nil || saved {
			t.Fatalf("%s: token saved = %t, %v", when, saved, err)
		}
	}

	for _, id := range []string{"higgsfield", "tenders"} {
		response := signIn(id)
		offered(id, "browser open")
		if err := manager.CompleteAuthorization(ctx, mcpconfig.AuthorizationResponse{State: response.State, Error: "access_denied"}); err == nil {
			t.Fatalf("%s: a refused sign-in succeeded", id)
		}
		offered(id, "refused")
	}

	moved := repo + "-moved"
	response := signIn("higgsfield")
	if err := os.Rename(repo, moved); err != nil {
		t.Fatal(err)
	}
	if err := manager.CompleteAuthorization(ctx, response); err == nil {
		t.Fatal("a plugin that could not be installed was connected")
	}
	if err := os.Rename(moved, repo); err != nil {
		t.Fatal(err)
	}
	offered("higgsfield", "repository unavailable")

	if err := manager.CompleteAuthorization(ctx, signIn("higgsfield")); err != nil {
		t.Fatal(err)
	}
	plugin, err := service.Get(ctx, "higgsfield", false)
	if err != nil || !plugin.Installed || !plugin.Enabled || !plugin.Auth.Connected || len(plugin.Auth.Accounts) != 1 {
		t.Fatalf("after signing in: %+v, %v", plugin, err)
	}
	if len(plugin.MCPServers) != 1 || plugin.MCPServers[0].URL != provider.URL+"/mcp" {
		t.Fatalf("connected server did not keep the chosen endpoint: %+v", plugin.MCPServers)
	}
	if status := manager.Status(plugins.MCPServerID("higgsfield", "main")); status.Status != "connected" {
		t.Fatalf("after signing in: server status %+v", status)
	}
}

// marketplaceRepository lists a plugin that is only a remote sign-in, as
// Higgsfield is, and one that also brings a skill.
func marketplaceRepository(t *testing.T, endpoint string) string {
	t.Helper()
	repo := filepath.Join(t.TempDir(), "marketplace")
	server := fmt.Sprintf(`"mcpServers":{"main":{"type":"http","url":%q}}`, endpoint)
	for path, body := range map[string]string{
		".jaz-plugin/marketplace.json":        `{"plugins":[{"name":"higgsfield","source":"./plugins/higgsfield"},{"name":"tenders","source":"./plugins/tenders"}]}`,
		"plugins/higgsfield/plugin.json":      `{"name":"higgsfield","displayName":"Higgsfield","category":"ai"}`,
		"plugins/higgsfield/mcp.json":         `{"mcpServers":{"main":{"type":"http","url":"${SERVER_URL:-http://127.0.0.1:1}/mcp","variables":[{"name":"SERVER_URL"}]}}}`,
		"plugins/tenders/plugin.json":         `{"name":"tenders","displayName":"Tenders",` + server + `}`,
		"plugins/tenders/skills/bid/SKILL.md": "---\nname: bid\ndescription: Write a bid\n---\n",
	} {
		path = filepath.Join(repo, filepath.FromSlash(path))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for _, args := range [][]string{{"init", "--quiet"}, {"add", "--all"}} {
		command := exec.Command("git", args...)
		command.Dir = repo
		if output, err := command.CombinedOutput(); err != nil {
			t.Fatalf("git %s: %v %s", args[0], err, output)
		}
	}
	testgit.Snapshot(t, repo)
	return repo
}

// signInProvider is an MCP server behind its own OAuth sign-in.
func signInProvider(t *testing.T) *httptest.Server {
	t.Helper()
	remote := mcpsdk.NewServer(&mcpsdk.Implementation{Name: "higgsfield", Version: "1"}, nil)
	mcp := mcpsdk.NewStreamableHTTPHandler(func(*http.Request) *mcpsdk.Server { return remote }, nil)
	mux := http.NewServeMux()
	provider := httptest.NewServer(mux)
	t.Cleanup(provider.Close)
	answer := func(path, body string) {
		mux.HandleFunc(path, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, strings.ReplaceAll(body, "BASE", provider.URL))
		})
	}
	answer("/.well-known/oauth-protected-resource/mcp", `{"resource":"BASE/mcp","authorization_servers":["BASE"]}`)
	answer("/.well-known/oauth-authorization-server", `{"issuer":"BASE","authorization_endpoint":"BASE/authorize","token_endpoint":"BASE/token","registration_endpoint":"BASE/register","response_types_supported":["code"],"code_challenge_methods_supported":["S256"]}`)
	answer("/register", `{"client_id":"jaz","token_endpoint_auth_method":"none"}`)
	answer("/token", `{"access_token":"granted","token_type":"Bearer","expires_in":3600}`)
	mux.HandleFunc("/mcp", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer granted" {
			http.Error(w, "sign in required", http.StatusUnauthorized)
			return
		}
		mcp.ServeHTTP(w, r)
	})
	return provider
}
