package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/wins/jaz/backend/internal/cloudsync"
	"github.com/wins/jaz/backend/internal/projects"
	"github.com/wins/jaz/backend/internal/runtimefiles"
	"github.com/wins/jaz/backend/internal/server"
	"github.com/wins/jaz/backend/internal/sessionevents"
	sqlitestore "github.com/wins/jaz/backend/internal/storage/sqlite"
)

// cloudHandler serves the Cloud routes with the shared project routes, as serve does.
func cloudHandler(store *sqlitestore.Store, cloud *cloudsync.Service) http.Handler {
	routes := append(appendCloudRoutes(nil, cloud, nil), projectRoutes(projects.New(runtimefiles.New(store.RootDir()), store, sessionevents.New()), nil, cloud, nil)...)
	return (&server.Server{Store: store, Cloud: cloud, Routes: routes, AuthKey: "local-key"}).Handler()
}

func TestProjectRoutesServeTheCloudContractForLocalProjects(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	layout := runtimefiles.New(root)
	cloud := cloudsync.New(store, nil)
	service := projects.New(layout, store, sessionevents.New())
	handler := (&server.Server{Store: store, Cloud: cloud, Routes: projectRoutes(service, NewInstructionsStore(layout, store, cloud, service), cloud, nil), AuthKey: "key"}).Handler()
	call := func(method, path, body string, header http.Header, status int) map[string]any {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer key")
		for name, values := range header {
			r.Header[name] = values
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s = %d %s, want %d", method, path, w.Code, w.Body, status)
		}
		out := map[string]any{}
		if strings.HasPrefix(w.Header().Get("Content-Type"), "application/json") {
			if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
				t.Fatal(err)
			}
		} else {
			out["body"] = w.Body.String()
		}
		return out
	}

	created := call("POST", "/v1/spaces", `{"name":" Tenders ","description":"Bids","starred":true}`, nil, 201)
	id, _ := created["id"].(string)
	if created["name"] != "Tenders" || created["can_edit"] != true || !projects.ValidID(id) {
		t.Fatalf("created = %v", created)
	}
	folder := t.TempDir()
	sources := call("PATCH", "/v1/spaces/"+id, `{"repos":[{"repo":"acme/pumps"}],"local_folders":[{"path":"`+folder+`","label":"Pumps"}]}`, nil, 200)
	repos, _ := sources["repos"].([]any)
	folders, _ := sources["local_folders"].([]any)
	if len(repos) != 1 || len(folders) != 1 {
		t.Fatalf("project sources = %v", sources)
	}
	repo, bound := repos[0].(map[string]any), folders[0].(map[string]any)
	if repo["mount_dir"] != "pumps" || bound["path"] != folder || bound["device_id"] != projects.LocalDevice || bound["label"] != "Pumps" || bound["is_default"] != true || bound["worktree_mode"] != projects.WorktreeOff {
		t.Fatalf("project sources = %v", sources)
	}
	if invalid := call("PATCH", "/v1/spaces/"+id, `{"local_folders":[{"path":"`+folder+`/missing"}]}`, nil, 400); invalid["code"] != "invalid" {
		t.Fatalf("missing folder = %v", invalid)
	}
	if patched := call("PATCH", "/v1/spaces/"+id, `{"archived":true}`, nil, 200); patched["starred"] != true || patched["description"] != "Bids" || patched["role"] != "admin" {
		t.Fatalf("patched = %v", patched)
	}
	if active := call("GET", "/v1/spaces", "", nil, 200); len(active["spaces"].([]any)) != 0 {
		t.Fatalf("archived project listed as active: %v", active)
	}
	if archived := call("GET", "/v1/spaces?archived=true", "", nil, 200); len(archived["spaces"].([]any)) != 1 {
		t.Fatalf("archived listing = %v", archived)
	}
	call("GET", "/v1/spaces?archived=maybe", "", nil, 400)
	call("PATCH", "/v1/spaces/"+id, `{"name":"`+strings.Repeat("é", 121)+`"}`, nil, 400)

	saved := call("PUT", "/v1/instructions/space/"+id+"/agents", `{"body_md":"Cite clauses.","expected_version":""}`, nil, 200)
	if got := call("GET", "/v1/instructions/space/"+id+"/agents", "", nil, 200); got["body_md"] != "Cite clauses." || got["version"] != saved["version"] {
		t.Fatalf("instructions = %v", got)
	}
	if stale := call("PUT", "/v1/instructions/space/"+id+"/agents", `{"body_md":"Other","expected_version":""}`, nil, 409); stale["code"] != "stale" {
		t.Fatalf("stale save = %v", stale)
	}
	call("GET", "/v1/instructions/user/me/agents", "", nil, 404)
	call("PUT", "/v1/memory/pages/SHORT_TERM?scope=space&scope_id="+id, `{"content":"Due Friday","expected_version":""}`, nil, 200)
	if memory := call("GET", "/v1/memory/pages/SHORT_TERM?scope=space&scope_id="+id, "", nil, 200); memory["body_md"] != "Due Friday" {
		t.Fatalf("memory = %v", memory)
	}

	call("PUT", "/v1/spaces/"+id+"/files/content?path=docs/brief.txt", "Bid brief", nil, 200)
	if listed := call("GET", "/v1/spaces/"+id+"/files?path=docs", "", nil, 200); len(listed["entries"].([]any)) != 1 {
		t.Fatalf("listing = %v", listed)
	}
	if file := call("GET", "/v1/spaces/"+id+"/files/content?path=docs/brief.txt", "", nil, 200); file["body"] != "Bid brief" {
		t.Fatalf("file = %v", file)
	}
	if escaped := call("PUT", "/v1/spaces/"+id+"/files/content?path=../x", "x", nil, 400); escaped["code"] != "invalid_path" {
		t.Fatalf("escape = %v", escaped)
	}

	call("GET", "/v1/spaces", "", http.Header{cloudsync.WorkspaceHeader: {"ws-other"}}, 409)
	call("DELETE", "/v1/spaces/"+id, "", nil, 200)
	if gone := call("GET", "/v1/spaces/"+id, "", nil, 404); gone["code"] != "not_found" {
		t.Fatalf("deleted = %v", gone)
	}
}
