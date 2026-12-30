package apps_test

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/apps"
	appsapi "github.com/gluonfield/jaz/backend/internal/httpapi/apps"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/protocol/appbundle"
)

func TestWidgetTicketAndOptimisticIncrement(t *testing.T) {
	root := t.TempDir()
	store, err := sqlite.New(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	s := apps.NewService(store, store, nil, nil, root, root)
	h := appsapi.NewHandler(s, "")
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/apps", h.Create)
	mux.HandleFunc("POST /v1/apps/{id}/widget", h.IssueWidget)
	mux.HandleFunc("/app-widget", h.ServeWidget)
	mux.HandleFunc("PUT /v1/apps/{id}/kv/{key}", h.PutKV)
	mux.HandleFunc("DELETE /v1/apps/{id}/kv/{key}", h.DeleteKV)
	call := func(method, path, body, token, match string, want int) []byte {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("X-Jaz-Widget-Ticket", token)
		req.Header.Set("If-Match", match)
		if method == "POST" && path == "/app-widget" {
			req.Header.Set("X-Jaz-Widget-Action", "increment")
			req.Header.Set("X-Jaz-Widget-Field", "minutes")
		}
		r := httptest.NewRecorder()
		mux.ServeHTTP(r, req)
		if r.Code != want {
			t.Fatalf("%s %s = %d, want %d: %s", method, path, r.Code, want, r.Body)
		}
		return r.Body.Bytes()
	}
	widget := `{
		"format":"jaz-widget/2",
		"fields":{"minutes":{"kind":"counter","initial":10,"max":45,"step":5}},
		"small":{"type":"button","text":"Add","field":"minutes","action":"increment"}
	}`
	body, _ := json.Marshal(map[string]any{
		"title": "Reading", "capabilities": []string{"storage:personal"},
		"files": []map[string]string{{"path": "index.html", "content": "<main>Reading</main>"}, {"path": "widget.json", "content": widget}},
	})
	var pub struct{ App struct{ ID string } }
	if err := json.Unmarshal(call("POST", "/v1/apps", string(body), "", "", 201), &pub); err != nil {
		t.Fatal(err)
	}
	id := pub.App.ID
	var issued appbundle.WidgetGrant
	if err := json.Unmarshal(call("POST", "/v1/apps/"+id+"/widget", "", "", "", 200), &issued); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	content, err := s.IssueTicket(ctx, id, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.ParseTicket(issued.Ticket); err == nil {
		t.Fatal("widget ticket unlocked app content")
	}
	const route = "/app-widget"
	call("GET", route, "", content.Ticket, "", 403)
	call("GET", route, "", issued.Ticket+"x", "", 403)
	call("POST", route, "", issued.Ticket, "", 428)
	call("POST", route, "", issued.Ticket, `W/"rev-0"`, 428)
	duplicate := httptest.NewRequest("GET", route, nil)
	duplicate.Header.Add("X-Jaz-Widget-Ticket", issued.Ticket)
	duplicate.Header.Add("X-Jaz-Widget-Ticket", content.Ticket)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, duplicate)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("ambiguous tickets: %d", rec.Code)
	}
	call("POST", route, `{"key":"other","step":999}`, issued.Ticket, `"rev-0"`, 400)
	call("POST", route, "", issued.Ticket, `"rev-0"`, 200)
	call("POST", route, "", issued.Ticket, `"rev-0"`, 412)
	got, err := s.GetKV(ctx, id, "personal", appbundle.WidgetKey)
	if err != nil || got.Value != `{"minutes":15}` || got.Revision != 1 {
		t.Fatalf("counter: %+v %v", got, err)
	}
	key := "/v1/apps/" + id + "/kv/widget.state"
	call("DELETE", key, "", "", "", 403)
	call("PUT", key, `{"value":"invalid"}`, "", "", 400)
	call("PUT", key, `{"value":"{}"}`, "", `"rev-1"`, 200)
	call("POST", route, "", issued.Ticket, `"rev-0"`, 412)

	var wg sync.WaitGroup
	results := make([]error, 8)
	for i := range results {
		wg.Go(func() {
			_, results[i] = s.Widget(ctx, issued.Ticket, &appbundle.WidgetAction{Kind: "increment", Field: "minutes", Revision: 2})
		})
	}
	wg.Wait()
	wins := 0
	for _, result := range results {
		if result == nil {
			wins++
		} else if !errors.Is(result, storage.ErrAppKVConflict) {
			t.Fatal(result)
		}
	}
	var latest appbundle.WidgetSnapshot
	if err := json.Unmarshal(call("GET", route, "", issued.Ticket, "", 200), &latest); err != nil {
		t.Fatal(err)
	}
	if wins != 1 || latest.Revision != 3 || latest.State["minutes"] != 15 {
		t.Fatalf("%d concurrent writes won, snapshot %+v", wins, latest)
	}
	bundle, err := appbundle.PackFiles(appbundle.Manifest{
		Format: appbundle.Format, Entry: "index.html", Title: "Reading", Kind: appbundle.KindArtifact,
		Capabilities: []string{appbundle.CapStoragePersonal},
	}, map[string][]byte{"index.html": []byte("new"), "widget.json": []byte(widget)})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err = s.PublishBundle(ctx, bundle, apps.AppSource{TargetAppID: id}); err != nil {
		t.Fatal(err)
	}
	call("POST", route, "", issued.Ticket, `"rev-3"`, 412)
	ver, err := store.GetAppBundle(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(ver.StorageDir, appbundle.WidgetPath), []byte(widget+" "), 0600); err != nil {
		t.Fatal(err)
	}
	call("GET", route, "", issued.Ticket, "", 404)
	if err = s.DeleteApp(ctx, id); err != nil {
		t.Fatal(err)
	}
	call("GET", route, "", issued.Ticket, "", 404)
}
