package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wins/jaz/backend/internal/storage"
	sqlite "github.com/wins/jaz/backend/internal/storage/sqlite"
)

func TestProjectRenameRelabelsSavedFolderOnly(t *testing.T) {
	store, err := sqlite.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	dir := filepath.Join(t.TempDir(), "alpha-repo")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{
		Slug:       "filed",
		RuntimeRef: &storage.RuntimeRef{Type: storage.RuntimeACP, Cwd: dir, ProjectPath: dir},
	})
	if err != nil {
		t.Fatal(err)
	}
	handler := (&Server{Store: store}).Handler()
	send := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		return res
	}
	rename := func(path, name string) *httptest.ResponseRecorder {
		return send(http.MethodPatch, "/v1/projects", fmt.Sprintf(`{"path":%q,"name":%q}`, path, name))
	}
	listed := func(res *httptest.ResponseRecorder) []project {
		t.Helper()
		if res.Code != http.StatusOK {
			t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
		}
		var got struct{ Projects []project }
		if err := json.Unmarshal(res.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		return got.Projects
	}
	created := func() project {
		t.Helper()
		res := send(http.MethodPost, "/v1/projects", fmt.Sprintf(`{"path":%q}`, dir))
		if res.Code != http.StatusOK {
			t.Fatalf("create status = %d, body = %s", res.Code, res.Body.String())
		}
		var got project
		if err := json.Unmarshal(res.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		return got
	}
	want := func(projects []project, name string) {
		t.Helper()
		if len(projects) != 1 || projects[0].Name != name || projects[0].Path != dir {
			t.Fatalf("projects = %#v, want %q at %q", projects, name, dir)
		}
	}

	created()
	if res := rename(filepath.Join(dir, "missing"), "Nope"); res.Code != http.StatusBadRequest {
		t.Fatalf("unsaved rename status = %d, want 400", res.Code)
	}
	want(listed(rename(dir, "  Alpha launch  ")), "Alpha launch")
	want(listed(send(http.MethodGet, "/v1/projects", "")), "Alpha launch")
	if got := created(); got.Name != "Alpha launch" {
		t.Fatalf("re-adding a renamed project returned %q", got.Name)
	}
	if res := send(http.MethodPatch, "/v1/threads/"+session.ID, fmt.Sprintf(`{"space_id":%q}`, dir)); res.Code != http.StatusOK {
		t.Fatalf("filing under the renamed project status = %d, body = %s", res.Code, res.Body.String())
	}
	if filed, err := store.LoadSession(session.ID); err != nil || filed.SpaceID != dir || filed.RuntimeRef.ProjectPath != dir {
		t.Fatalf("filed session = %#v, err = %v, want it kept under %q", filed, err, dir)
	}

	want(listed(rename(dir, "")), "alpha-repo")
	want(listed(rename(dir, "Alpha launch")), "Alpha launch")
	if projects := listed(send(http.MethodDelete, "/v1/projects?path="+url.QueryEscape(dir), "")); len(projects) != 0 {
		t.Fatalf("projects after removal = %#v", projects)
	}
	if got := created(); got.Name != "alpha-repo" {
		t.Fatalf("re-adding a removed project kept the old name %q", got.Name)
	}
}
