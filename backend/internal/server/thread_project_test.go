package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlite "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

func TestThreadPatchFilesLocalThreadInProject(t *testing.T) {
	root := t.TempDir()
	store, err := sqlite.New(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	service := projects.New(runtimefiles.New(root), store, sessionevents.New())
	project, err := service.Create(t.Context(), projects.Project{Name: "Launch"})
	if err != nil {
		t.Fatal(err)
	}
	started := t.TempDir()
	session, err := store.CreateSession(storage.CreateSession{
		Slug:       "file-me",
		RuntimeRef: &storage.RuntimeRef{Type: storage.RuntimeACP, Cwd: started, ProjectPath: started},
	})
	if err != nil {
		t.Fatal(err)
	}
	handler := (&Server{Store: store, Projects: service}).Handler()
	send := func(body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPatch, "/v1/threads/"+session.ID, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		return res
	}
	if res := send(`{}`); res.Code != http.StatusBadRequest {
		t.Fatalf("empty patch status = %d, want 400", res.Code)
	}
	if res := send(`{"space_id":"prj_0000000000000000"}`); res.Code != http.StatusBadRequest {
		t.Fatalf("patch to a missing project status = %d, want 400", res.Code)
	}

	res := send(fmt.Sprintf(`{"space_id":%q}`, project.ID))
	if res.Code != http.StatusOK {
		t.Fatalf("file status = %d, body = %s", res.Code, res.Body.String())
	}
	var filed storage.Session
	if err := json.Unmarshal(res.Body.Bytes(), &filed); err != nil {
		t.Fatal(err)
	}
	if filed.SpaceID != project.ID || filed.RuntimeRef.Cwd != started {
		t.Fatalf("filed = space %q cwd %q, want space %q with the started directory kept", filed.SpaceID, filed.RuntimeRef.Cwd, project.ID)
	}

	session.Title = "saved by a running turn"
	if err := store.SaveSession(session); err != nil {
		t.Fatal(err)
	}
	reloaded, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if reloaded.SpaceID != project.ID {
		t.Fatalf("space after a stale save = %q, want %q", reloaded.SpaceID, project.ID)
	}

	if res := send(`{"space_id":""}`); res.Code != http.StatusOK {
		t.Fatalf("remove status = %d, body = %s", res.Code, res.Body.String())
	}
	if reloaded, err = store.LoadSession(session.ID); err != nil || reloaded.SpaceID != "" {
		t.Fatalf("space after removal = %q, err = %v, want empty", reloaded.SpaceID, err)
	}
}

type patchingCloudBridge struct {
	switchableCloudBridge
	id, body string
}

func (c *patchingCloudBridge) UpdateThread(_ context.Context, _, id string, body json.RawMessage) (json.RawMessage, int, error) {
	c.id, c.body = id, string(body)
	return json.RawMessage(`{"id":"cloud-1","space_id":"space-ops"}`), http.StatusOK, nil
}

func TestThreadPatchForwardsCloudThreadToCloud(t *testing.T) {
	store, err := sqlite.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	runner, err := store.CreateSession(storage.CreateSession{Slug: "runner", WorkspaceID: "ws-cloud", SourceType: storage.SourceCloudLocalExec, SourceID: "cloud-1"})
	if err != nil {
		t.Fatal(err)
	}
	cloud := &patchingCloudBridge{switchableCloudBridge: switchableCloudBridge{active: "ws-cloud"}}
	req := httptest.NewRequest(http.MethodPatch, "/v1/threads/cloud-1", strings.NewReader(`{"space_id":"space-ops"}`))
	res := httptest.NewRecorder()
	(&Server{Store: store, Cloud: cloud}).Handler().ServeHTTP(res, req)
	if res.Code != http.StatusOK || cloud.id != "cloud-1" || cloud.body != `{"space_id":"space-ops"}` || !strings.Contains(res.Body.String(), `"space-ops"`) {
		t.Fatalf("status = %d body = %s, forwarded %q %s", res.Code, res.Body.String(), cloud.id, cloud.body)
	}
	if runner, err = store.LoadSession(runner.ID); err != nil || runner.SpaceID != "space-ops" {
		t.Fatalf("this device's agent for the thread is in project %q (%v), want space-ops", runner.SpaceID, err)
	}
}
