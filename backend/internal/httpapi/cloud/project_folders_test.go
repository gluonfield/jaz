package cloud_test

import (
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/app"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	cloudapi "github.com/gluonfield/jaz/backend/internal/httpapi/cloud"
	"github.com/gluonfield/jaz/backend/internal/machinebridge"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

func TestCloudProjectFoldersOnThisDeviceAreCompletedAndShared(t *testing.T) {
	stored := map[string][]storage.ProjectLocalFolder{}
	var patched map[string]json.RawMessage
	pending := make(chan struct{})
	respond := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, isSpace := strings.CutPrefix(r.URL.Path, "/v1/spaces/")
		switch {
		case r.URL.Path == "/.well-known/jaz-server":
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "mode": "cloud", "auth": "oidc"})
		case r.URL.Path == "/v1/auth/me":
			_ = json.NewEncoder(w).Encode(map[string]any{"user_id": "u_owner", "org_id": "org_1", "org_name": "Acme", "role": "admin"})
		case isSpace && r.Method == http.MethodPatch:
			body, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(body, &patched)
			var folders []storage.ProjectLocalFolder
			_ = json.Unmarshal(patched["local_folders"], &folders)
			stored[id] = folders
			if id == "delayed" {
				close(pending)
				<-respond
			}
			if id == "sp_1" && len(folders) > 1 {
				folders = append(folders, storage.ProjectLocalFolder{ID: "extra", DeviceID: folders[1].DeviceID, Path: t.TempDir()})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "org_id": "org_1", "name": "Pumps", "local_folders": folders})
		case isSpace && r.Method == http.MethodGet:
			_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "org_id": "org_1", "name": "Pumps", "local_folders": stored[id]})
		case isSpace && r.Method == http.MethodDelete:
			delete(stored, id)
			_ = json.NewEncoder(w).Encode(map[string]any{"deleted": true})
		default:
			_ = json.NewEncoder(w).Encode(map[string]any{})
		}
	}))
	defer upstream.Close()
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	cloud := cloudsync.New(store, nil)
	workspace := filepath.Clean(t.TempDir())
	bridge := app.NewMachineBridgeSupervisor(cloud, store, nil)
	projectsHandler := cloudapi.NewProjectsHandler(cloud, bridge)
	h := (&server.Server{Store: store, Cloud: cloud, Routes: server.Routes{
		{Pattern: "POST /v1/cloud/connect", Handler: http.HandlerFunc(cloudapi.NewHandler(cloud).WithMachineBridge(bridge).Connect)},
		{Pattern: "PATCH /v1/spaces/{id}", WorkspaceAdapter: true, Handler: http.HandlerFunc(projectsHandler.PatchSpace)},
		{Pattern: "DELETE /v1/spaces/{id}", WorkspaceAdapter: true, Handler: http.HandlerFunc(projectsHandler.DeleteSpace)},
	}}).Handler()
	call := func(method, path, body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)))
		return rec
	}
	if rec := call(http.MethodPost, "/v1/cloud/connect", fmt.Sprintf(`{"url":%q,"token":"tok"}`, upstream.URL)); rec.Code != http.StatusOK {
		t.Fatalf("connect = %d %s", rec.Code, rec.Body)
	}
	account := cloud.ActiveWorkspaceID()
	initial := machinebridge.ShareConfig{Enabled: true, Grants: []machinebridge.FolderGrant{{ID: "workspace", Mode: machinebridge.AccessReadWrite, RootPath: workspace}}}
	saveSharing(t, cloud, bridge, initial)
	grants := func() map[string]string {
		out := map[string]string{}
		for _, g := range sharingStatus(t, bridge, account).Config.Grants {
			if g.Mode != machinebridge.AccessReadWrite {
				t.Fatalf("grant %s is %s", g.ID, g.Mode)
			}
			out[g.ID] = g.RootPath
		}
		return out
	}
	patch := func(id, folders string) {
		t.Helper()
		if rec := call(http.MethodPatch, "/v1/spaces/"+id, `{"name":"Pumps","local_folders":[`+folders+`]}`); rec.Code != http.StatusOK {
			t.Fatalf("patch %s = %d %s", id, rec.Code, rec.Body)
		}
	}

	folder, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	inWorkspace := filepath.Join(workspace, "pumps")
	if err := os.Mkdir(inWorkspace, 0o755); err != nil {
		t.Fatal(err)
	}
	elsewhere := `{"id":"fld_studio","device_id":"jaz-studio","path":"/Users/me/pumps","label":"pumps","is_default":true,"worktree_mode":"always"}`
	patch("sp_1", elsewhere+`,{"path":"`+folder+`"},{"path":"`+inWorkspace+`"}`)
	device := sharingStatus(t, bridge, account).DeviceID
	if string(patched["name"]) != `"Pumps"` || len(stored["sp_1"]) != 3 {
		t.Fatalf("forwarded patch = %s", patched)
	}
	if other := stored["sp_1"][0]; other.ID != "fld_studio" || other.DeviceID != "jaz-studio" || other.WorktreeMode != projects.WorktreeAlways || !other.IsDefault {
		t.Fatalf("other device's folder changed: %+v", other)
	}
	mine := stored["sp_1"][1]
	if mine.DeviceID != device || mine.Path != folder || mine.Label != filepath.Base(folder) || mine.IsDefault || mine.WorktreeMode != projects.WorktreeOff || mine.ID == "" {
		t.Fatalf("this device's folder = %+v", mine)
	}
	if got, want := grants(), map[string]string{"workspace": workspace, "sp_1." + mine.ID: folder}; !maps.Equal(got, want) {
		t.Fatalf("grants = %v, want %v: the user's workspace grant already covers %s", got, want, inWorkspace)
	}
	onDevice, err := bridge.ProjectFolders(t.Context(), cloud.ActiveWorkspaceID(), "sp_1")
	if err != nil || len(onDevice) != 2 || onDevice[0].Path != folder {
		t.Fatalf("folders on this device = %+v %v", onDevice, err)
	}

	patch("sp_2", `{"path":"`+folder+`"}`)
	shared := stored["sp_2"][0].ID
	patch("sp_1", elsewhere)
	if got, want := grants(), map[string]string{"workspace": workspace, "sp_2." + shared: folder}; !maps.Equal(got, want) {
		t.Fatalf("after sp_1 dropped the folder, grants = %v, want %v", got, want)
	}
	if rec := call(http.MethodDelete, "/v1/spaces/sp_2", ""); rec.Code != http.StatusOK {
		t.Fatalf("delete = %d %s", rec.Code, rec.Body)
	}
	if got, want := grants(), map[string]string{"workspace": workspace}; !maps.Equal(got, want) {
		t.Fatalf("after deleting sp_2, grants = %v, want %v", got, want)
	}
	if rec := call(http.MethodPatch, "/v1/spaces/sp_1", `{"local_folders":[{"path":"`+folder+`/missing"}]}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("missing folder = %d %s", rec.Code, rec.Body)
	}

	reply := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		reply <- call(http.MethodPatch, "/v1/spaces/delayed", `{"local_folders":[{"path":"`+inWorkspace+`"}]}`)
	}()
	select {
	case <-pending:
	case rec := <-reply:
		t.Fatalf("patch never reached Cloud: %d", rec.Code)
	}
	func() {
		defer close(respond)
		saveSharing(t, cloud, bridge, machinebridge.ShareConfig{Enabled: true})
	}()
	if rec := <-reply; rec.Code != http.StatusConflict || len(grants()) != 0 {
		t.Fatalf("delayed project response restored revoked access: %d %v", rec.Code, grants())
	}
}
