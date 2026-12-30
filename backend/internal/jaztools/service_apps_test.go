package jaztools

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/apps"
	"github.com/gluonfield/jaz/backend/internal/loops"
	"github.com/gluonfield/jaz/backend/internal/mcpdeferred"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestPublishAppSavesDirectlyHoldsElevatedAppsAndIsDiscoverable(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	service := newTestService(t, store)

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
	if saved["note"] != "Saved to the user's Artifacts." {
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

func TestChatArtifactLifecycle(t *testing.T) {
	ctx := t.Context()
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	service := newTestService(t, store)
	service.SetLoops(loops.NewService(store, &fakeExecutor{started: make(chan loops.Run, 1)}, nil))
	appsSvc := apps.NewService(store, store, nil, nil, root, t.TempDir())
	service.SetApps(appsSvc)
	thread, err := store.CreateSession(storage.CreateSession{Title: "Artifact source", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	host := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Set(mcpsession.HeaderName, thread.ID)
		service.Handler().ServeHTTP(w, r)
	}))
	t.Cleanup(host.Close)
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	session, err := client.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: host.URL}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = session.Close() })
	call := func(args map[string]any) map[string]any {
		t.Helper()
		res, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "create_artifact", Arguments: args})
		if err != nil {
			t.Fatal(err)
		}
		return structured[map[string]any](t, res)
	}

	if err := store.StartSessionTurn(thread.ID, storage.Turn{Output: &storage.TurnOutput{User: true}}); err != nil {
		t.Fatal(err)
	}
	initial := call(map[string]any{"title": "Prototype", "key": "prototype", "html": "<p>1</p>"})
	id := initial["app_id"].(string)
	if initial["in_library"] != false {
		t.Fatalf("tool published a chat artifact to the library: %v", initial)
	}
	page, err := store.LoadTranscriptPage(ctx, thread.ID, storage.TranscriptPageRequest{Turns: 14, ChatOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Events) != 1 || page.Events[0].Artifact == nil || page.Events[0].Artifact.App == nil ||
		page.Events[0].Artifact.App.ID != id || !page.Events[0].Artifact.Presented {
		t.Fatalf("bot chat history did not retain the published app card: %+v", page.Events)
	}
	global, err := appsSvc.ListApps(ctx, storage.AppListFilter{Kind: storage.AppKindArtifact})
	if err != nil || len(global) != 0 {
		t.Fatalf("library contains a preview: %v, %v", global, err)
	}
	inThread, err := appsSvc.ListApps(ctx, storage.AppListFilter{SourceThreadID: thread.ID})
	if err != nil || len(inThread) != 1 || inThread[0].ID != id {
		t.Fatalf("thread artifacts = %v, %v", inThread, err)
	}
	if _, _, err := store.PutAppKV(ctx, id, storage.AppKVScopePersonal, storage.AppKVLocalOwnerID, "count", "1", storage.AppKVLocalOwnerID, nil, 1024); err != nil {
		t.Fatal(err)
	}
	revised := call(map[string]any{"title": "Renamed preview", "key": "prototype", "html": "<p>2</p>"})
	if revised["app_id"] != id || revised["in_library"] != false {
		t.Fatalf("revision did not update the original preview: %v", revised)
	}
	entry, err := store.GetAppKV(ctx, id, storage.AppKVScopePersonal, storage.AppKVLocalOwnerID, "count")
	if err != nil || entry.Value != "1" {
		t.Fatalf("revision lost the stored value: %+v, %v", entry, err)
	}
	saved := call(map[string]any{"title": "Renamed preview", "key": "prototype", "html": "<p>2</p>", "save": true})
	if saved["app_id"] != id || saved["in_library"] != true {
		t.Fatalf("identical explicit save did not promote the existing artifact: %v", saved)
	}
	revised = call(map[string]any{"title": "Renamed preview", "key": "prototype", "html": "<p>3</p>"})
	if revised["app_id"] != id || revised["in_library"] != true {
		t.Fatalf("revision lost library membership: %v", revised)
	}

	preview := call(map[string]any{"title": "Disposable", "html": "<p>Preview</p>"})
	previewID := preview["app_id"].(string)
	bundle, err := store.GetAppBundle(ctx, previewID)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.DeleteThread(thread.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := store.GetApp(ctx, previewID); err != storage.ErrAppNotFound {
		t.Fatalf("preview lookup after deletion: %v", err)
	}
	if _, err := os.Stat(bundle.StorageDir); !os.IsNotExist(err) {
		t.Fatalf("preview bundle remains after deletion: %v", err)
	}
	if _, err := store.GetApp(ctx, id); err != nil {
		t.Fatalf("deleting the thread deleted its saved artifact: %v", err)
	}
}
