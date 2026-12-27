package jaztools

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/apps"
	"github.com/gluonfield/jaz/backend/internal/atlas"
	"github.com/gluonfield/jaz/backend/internal/boards"
	"github.com/gluonfield/jaz/backend/internal/canvas"
	"github.com/gluonfield/jaz/backend/internal/connections"
	"github.com/gluonfield/jaz/backend/internal/loops"
	"github.com/gluonfield/jaz/backend/internal/mcpdeferred"
	"github.com/gluonfield/jaz/backend/internal/memoryservice"
	"github.com/gluonfield/jaz/backend/internal/plugins"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/serverconfig"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/visualize"
	"github.com/gluonfield/jazmem/pkg/jazmem"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestPublishAppSavesDirectlyHoldsElevatedAppsAndIsDiscoverable(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	memory, err := jazmem.Open(jazmem.Config{Root: t.TempDir(), DBPath: filepath.Join(t.TempDir(), "memory.sqlite")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = memory.Close() })

	events := sessionevents.New()
	service := New(
		memoryservice.New(memory, store, fakeScheduler{}, "http://127.0.0.1:5299/mcp/jaztools"),
		serverconfig.URLs{JazToolsMCP: "http://127.0.0.1:5299/mcp/jaztools"},
		events,
		store,
		store,
		&boards.SessionPublisher{Service: newTestBoards(store), Sessions: store, Loops: store},
		testCalendarTools(t, store),
		testGmailTools(t, store),
		connections.NewWhatsAppMCPTools(store, fakeWhatsAppProvider{}, fakeWhatsAppProvider{}),
		connections.NewTelegramMCPTools(store, fakeTelegramProvider{}, fakeTelegramProvider{}),
		connections.NewService(connections.NewCatalog(nil), store),
		plugins.New(runtimefiles.New(t.TempDir())),
		visualize.NewService(store, store, events, canvas.NewService(runtimefiles.New(store.RootDir()))),
		atlas.New(runtimefiles.New(store.RootDir()), events),
	)

	service.SetLoops(loops.NewService(store, &fakeExecutor{started: make(chan loops.Run, 1)}, nil))

	// The server slot exists before SetApps, so late wiring must still expose the app tools.
	srv := service.Server()
	appsSvc := apps.NewService(store, store, nil, nil, root, t.TempDir())
	service.SetApps(appsSvc)

	session, closeSession := connectClient(t, srv)
	defer closeSession()

	call := func(tool string, args map[string]any) (map[string]any, bool) {
		t.Helper()
		res, err := session.CallTool(context.Background(), &mcp.CallToolParams{Name: tool, Arguments: args})
		if err != nil || len(res.Content) == 0 {
			t.Fatalf("%s call failed: res=%#v err=%v", tool, res, err)
		}
		var payload map[string]any
		_ = json.Unmarshal([]byte(res.Content[0].(*mcp.TextContent).Text), &payload)
		return payload, res.IsError
	}

	saved, failed := call("create_artifact", map[string]any{"title": "World Clock", "html": "<div><h1>Clock</h1></div>"})
	if saved["note"] != "Saved to the user's Artifacts. Do not repeat it as a widget or ask the user to confirm." {
		t.Fatalf("unexpected save receipt: %v", saved["note"])
	}
	appID, _ := saved["app_id"].(string)
	app, err := appsSvc.GetApp(context.Background(), appID)
	if failed || err != nil || app.Title != "World Clock" || app.Visibility != storage.AppVisibilityPrivate || app.BundleSHA256 == "" {
		t.Fatalf("create_artifact payload = %#v, app = %#v, err = %v", saved, app, err)
	}

	updated, failed := call("create_artifact", map[string]any{"title": "World Clock", "html": "<div>v2</div>", "target_app_id": appID})
	current, err := appsSvc.GetApp(context.Background(), appID)
	if failed || err != nil || updated["app_id"] != appID || current.BundleSHA256 == app.BundleSHA256 {
		t.Fatalf("create_artifact with target_app_id must update the same app: %+v, %v", current, err)
	}

	guide, err := session.CallTool(t.Context(), &mcp.CallToolParams{
		Name: "widget_guide", Arguments: map[string]any{"modules": []string{"widgetkit"}},
	})
	if err != nil || guide.IsError || len(guide.Content) == 0 {
		t.Fatalf("widget guide: %v %v", guide, err)
	}
	fence := strings.Repeat("`", 3)
	_, example, ok := strings.Cut(guide.Content[0].(*mcp.TextContent).Text, fence+"json")
	if !ok {
		t.Fatal("widget guide has no example")
	}
	layout, _, _ := strings.Cut(example, fence)
	updated, failed = call("create_artifact", map[string]any{
		"title": "Focus", "target_app_id": appID, "capabilities": []string{"storage:personal"},
		"files": map[string]string{"index.html": "<main>Focus</main>", "widget.json": layout},
	})
	grant, err := appsSvc.IssueWidget(t.Context(), appID)
	if failed || updated["app_id"] != appID || err != nil || grant.Snapshot.State["minutes"] != 30 {
		t.Fatalf("publishing widget guide example: %v %v", updated, err)
	}

	held, failed := call("create_artifact", map[string]any{"title": "Summariser", "html": "<div>Summarise</div>", "capabilities": []string{"ai:complete"}})
	if failed || held["draft_id"] == "" || held["bundle_sha256"] == "" || held["app_id"] != nil {
		t.Fatalf("an app that spends viewer AI credits must wait for approval: %#v", held)
	}
	all, err := appsSvc.ListApps(context.Background(), storage.AppListFilter{Kind: storage.AppKindArtifact})
	if err != nil || len(all) != 1 {
		t.Fatalf("only the approval-free app is saved, got %d (err %v)", len(all), err)
	}

	host := httptest.NewServer(service.Handler())
	t.Cleanup(host.Close)
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1.0.0"}, nil)
	deferred, err := client.Connect(t.Context(), &mcp.StreamableClientTransport{Endpoint: host.URL + "?" + mcpdeferred.QueryParam + "=1"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = deferred.Close() })
	for query, want := range map[string]string{
		"publish artifact":     "create_artifact",
		"share this as an app": "create_artifact",
		"save the dashboard":   "create_artifact",
		"install app":          "create_artifact",
		"show a chart inline":  "show_widget",
		"interactive widget":   "show_widget",
		"widget design rules":  "widget_guide",
		"make an artifact":     "create_artifact",
	} {
		found, err := deferred.CallTool(t.Context(), &mcp.CallToolParams{Name: "search_tools", Arguments: map[string]any{"query": query, "limit": 1}})
		if err != nil {
			t.Fatal(err)
		}
		data, _ := json.Marshal(found.StructuredContent)
		var page struct {
			Tools []mcp.Tool `json:"tools"`
		}
		if json.Unmarshal(data, &page) != nil || len(page.Tools) != 1 || page.Tools[0].Name != want {
			t.Fatalf("search %q must lead with %s: %s", query, want, data)
		}
	}
}
