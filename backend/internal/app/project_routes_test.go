package app

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

func TestDesktopProxiesCloudMemoryRoutesAndArchives(t *testing.T) {
	paths := []string{
		"GET /v1/memory/pages", "GET /v1/memory/pages/daily/note", "PUT /v1/memory/pages/daily/note",
		"GET /v1/memory/revisions/daily/note", "POST /v1/memory/rollback/page",
		"GET /v1/memory/search", "GET /v1/memory/grep",
		"GET /v1/memory/export.tar.zst", "POST /v1/memory/import.tar.zst",
		"GET /v1/memory/dream-runs", "POST /v1/memory/dream-runs",
		"POST /v1/memory/dream-runs/run-1/rollback", "GET /v1/memory/stats",
	}
	archive := strings.Repeat("a", (16<<20)+1)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer cloud-key" || r.URL.Query().Get("scope") != "user" {
			t.Errorf("missing credentials or query for %s", r.URL.Path)
		}
		if r.URL.Path == "/v1/memory/import.tar.zst" {
			n, err := io.Copy(io.Discard, r.Body)
			if err != nil || n != int64(len(archive)) || r.Header.Get("Content-Type") != "application/zstd" {
				t.Errorf("import = %d bytes, %s (%v)", n, r.Header.Get("Content-Type"), err)
			}
		}
		if r.URL.Path == "/v1/memory/export.tar.zst" {
			w.Header().Set("Content-Type", "application/zstd")
			w.Header().Set("Content-Disposition", `attachment; filename="memory.tar.zst"`)
			_, _ = io.WriteString(w, archive)
			return
		}
		_, _ = io.WriteString(w, r.Method+" "+r.URL.Path)
	}))
	defer upstream.Close()
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	const workspace = "fixture"
	err = store.SaveCloudAccount(t.Context(), storage.CloudAccount{ID: workspace, BaseURL: upstream.URL, Token: "cloud-key"})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.ApplyCloudWorkspaceChange(t.Context(), storage.CloudWorkspaceChange{ActiveID: workspace}); err != nil {
		t.Fatal(err)
	}
	handler := cloudHandler(store, cloudsync.New(store, nil))
	for _, route := range paths {
		method, path, _ := strings.Cut(route, " ")
		body := ""
		if path == "/v1/memory/import.tar.zst" {
			body = archive
		}
		request := httptest.NewRequest(method, path+"?scope=user", strings.NewReader(body))
		request.Header.Set("Authorization", "Bearer local-key")
		request.Header.Set(cloudsync.WorkspaceHeader, workspace)
		request.Header.Set("Content-Type", "application/zstd")
		if path == "/v1/memory/export.tar.zst" {
			request.Header.Set("Accept-Encoding", "gzip")
		}
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		want := route
		if path == "/v1/memory/export.tar.zst" {
			want = archive
			if response.Header().Get("Content-Disposition") == "" {
				t.Fatal("archive name was lost")
			}
		}
		if response.Code != http.StatusOK || response.Body.String() != want {
			t.Fatalf("%s = %d (%d bytes), want 200 (%d bytes)", route, response.Code, response.Body.Len(), len(want))
		}
	}
}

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

func TestLocalProjectStartFolderFollowsAvailableFolders(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	service := projects.New(runtimefiles.New(root), store, sessionevents.New())
	plain, repo := t.TempDir(), t.TempDir()
	if out, err := exec.CommandContext(t.Context(), "git", "init", "-q", repo).CombinedOutput(); err != nil {
		t.Fatalf("git init: %v\n%s", err, out)
	}
	nested := filepath.Join(repo, "nested")
	if err := os.Mkdir(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	project, err := service.Create(t.Context(), projects.Project{Name: "Pumps", LocalFolders: []storage.ProjectLocalFolder{
		{Path: nested, WorktreeMode: projects.WorktreeOff}, {Path: plain, IsDefault: true},
	}})
	if err != nil {
		t.Fatal(err)
	}
	handler := (&server.Server{Store: store, Routes: projectRoutes(service, nil, nil, nil)}).Handler()
	startFolder := func() projects.StartFolder {
		t.Helper()
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/v1/spaces/"+project.ID+"/start-folder", nil))
		var folder projects.StartFolder
		if err := json.Unmarshal(res.Body.Bytes(), &folder); err != nil || res.Code != http.StatusOK {
			t.Fatalf("starting folder = %d %s (%v)", res.Code, res.Body, err)
		}
		return folder
	}
	if folder := startFolder(); folder.Path != plain || folder.DefaultWorktree != nil {
		t.Fatalf("starting folder = %+v, want plain default", folder)
	}
	if err := os.Remove(plain); err != nil {
		t.Fatal(err)
	}
	if folder := startFolder(); folder.Path != nested || folder.DefaultWorktree == nil || *folder.DefaultWorktree {
		t.Fatalf("starting folder = %+v, want Git fallback with worktree off", folder)
	}
}
