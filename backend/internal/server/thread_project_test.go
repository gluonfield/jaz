package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wins/jaz/backend/internal/storage"
	sqlite "github.com/wins/jaz/backend/internal/storage/sqlite"
)

func TestThreadPatchFilesLocalThreadUnderSavedProject(t *testing.T) {
	store, err := sqlite.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	started := filepath.Join(t.TempDir(), "started")
	project := filepath.Join(t.TempDir(), "project")
	for _, dir := range []string{started, project} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	session, err := store.CreateSession(storage.CreateSession{
		Slug:       "file-me",
		RuntimeRef: &storage.RuntimeRef{Type: storage.RuntimeACP, Cwd: started, ProjectPath: started},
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
	if res := send(http.MethodPost, "/v1/projects", fmt.Sprintf(`{"path":%q}`, project)); res.Code != http.StatusOK {
		t.Fatalf("save project status = %d, body = %s", res.Code, res.Body.String())
	}
	if res := send(http.MethodPatch, "/v1/threads/"+session.ID, `{"title":"x"}`); res.Code != http.StatusBadRequest {
		t.Fatalf("patch without space_id status = %d, want 400", res.Code)
	}
	if res := send(http.MethodPatch, "/v1/threads/"+session.ID, fmt.Sprintf(`{"space_id":%q}`, started)); res.Code != http.StatusBadRequest {
		t.Fatalf("patch to unsaved project status = %d, want 400", res.Code)
	}

	res := send(http.MethodPatch, "/v1/threads/"+session.ID, fmt.Sprintf(`{"space_id":%q}`, project))
	if res.Code != http.StatusOK {
		t.Fatalf("file status = %d, body = %s", res.Code, res.Body.String())
	}
	var filed storage.Session
	if err := json.Unmarshal(res.Body.Bytes(), &filed); err != nil {
		t.Fatal(err)
	}
	if filed.SpaceID != project || filed.RuntimeRef.Cwd != started || filed.RuntimeRef.ProjectPath != started {
		t.Fatalf("filed = space %q cwd %q project %q, want space %q with the started directory kept", filed.SpaceID, filed.RuntimeRef.Cwd, filed.RuntimeRef.ProjectPath, project)
	}

	session.Title = "saved by a running turn"
	if err := store.SaveSession(session); err != nil {
		t.Fatal(err)
	}
	reloaded, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if reloaded.SpaceID != project {
		t.Fatalf("space after a stale save = %q, want %q", reloaded.SpaceID, project)
	}

	if res := send(http.MethodPatch, "/v1/threads/"+session.ID, `{"space_id":""}`); res.Code != http.StatusOK {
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

func (c *patchingCloudBridge) UpdateThread(_ context.Context, id string, body json.RawMessage) (json.RawMessage, int, error) {
	c.id, c.body = id, string(body)
	return json.RawMessage(`{"id":"cloud-1","space_id":"space-ops"}`), http.StatusOK, nil
}

func TestThreadPatchForwardsCloudThreadToCloud(t *testing.T) {
	store, err := sqlite.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	cloud := &patchingCloudBridge{switchableCloudBridge: switchableCloudBridge{active: "ws-cloud"}}
	req := httptest.NewRequest(http.MethodPatch, "/v1/threads/cloud-1", strings.NewReader(`{"space_id":"space-ops"}`))
	res := httptest.NewRecorder()
	(&Server{Store: store, Cloud: cloud}).Handler().ServeHTTP(res, req)
	if res.Code != http.StatusOK || cloud.id != "cloud-1" || cloud.body != `{"space_id":"space-ops"}` || !strings.Contains(res.Body.String(), `"space-ops"`) {
		t.Fatalf("status = %d body = %s, forwarded %q %s", res.Code, res.Body.String(), cloud.id, cloud.body)
	}
}
