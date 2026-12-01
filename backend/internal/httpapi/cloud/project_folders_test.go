package cloud_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/wins/jaz/backend/internal/app"
	"github.com/wins/jaz/backend/internal/cloudsync"
	cloudapi "github.com/wins/jaz/backend/internal/httpapi/cloud"
	"github.com/wins/jaz/backend/internal/machinebridge"
	"github.com/wins/jaz/backend/internal/projects"
	"github.com/wins/jaz/backend/internal/server"
	"github.com/wins/jaz/backend/internal/storage"
	sqlitestore "github.com/wins/jaz/backend/internal/storage/sqlite"
)

func TestCloudProjectFoldersOnThisDeviceAreCompletedAndShared(t *testing.T) {
	var cloudFolders []storage.ProjectLocalFolder
	var patched map[string]json.RawMessage
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/.well-known/jaz-server":
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "mode": "cloud", "auth": "oidc"})
		case r.URL.Path == "/v1/auth/me":
			_ = json.NewEncoder(w).Encode(map[string]any{"user_id": "u_owner", "org_id": "org_1", "org_name": "Acme", "role": "admin"})
		case r.URL.Path == "/v1/spaces/sp_1" && r.Method == http.MethodPatch:
			body, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(body, &patched)
			_ = json.Unmarshal(patched["local_folders"], &cloudFolders)
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "sp_1", "org_id": "org_1", "name": "Pumps", "local_folders": cloudFolders})
		case r.URL.Path == "/v1/spaces/sp_1" && r.Method == http.MethodGet:
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "sp_1", "org_id": "org_1", "name": "Pumps", "local_folders": cloudFolders})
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
	bridge := app.NewMachineBridgeSupervisor(cloud, store, t.TempDir(), nil)
	handler := cloudapi.NewHandler(cloud).WithMachineBridge(bridge)
	h := (&server.Server{Store: store, Cloud: cloud, Routes: server.Routes{
		{Pattern: "POST /v1/cloud/connect", Handler: http.HandlerFunc(handler.Connect)},
		{Pattern: "PATCH /v1/spaces/{id}", Handler: http.HandlerFunc(handler.PatchSpace)},
	}}).Handler()
	call := func(method, path, body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)))
		return rec
	}
	if rec := call(http.MethodPost, "/v1/cloud/connect", fmt.Sprintf(`{"url":%q,"token":"tok"}`, upstream.URL)); rec.Code != http.StatusOK {
		t.Fatalf("connect = %d %s", rec.Code, rec.Body)
	}

	folder := t.TempDir()
	elsewhere := `{"id":"fld_studio","device_id":"jaz-studio","path":"/Users/me/pumps","label":"pumps","is_default":true,"worktree_mode":"always"}`
	if rec := call(http.MethodPatch, "/v1/spaces/sp_1", `{"name":"Pumps","local_folders":[`+elsewhere+`,{"path":"`+folder+`"}]}`); rec.Code != http.StatusOK {
		t.Fatalf("patch = %d %s", rec.Code, rec.Body)
	}
	device := bridge.Status().DeviceID
	if string(patched["name"]) != `"Pumps"` || len(cloudFolders) != 2 {
		t.Fatalf("forwarded patch = %s", patched)
	}
	if other := cloudFolders[0]; other.ID != "fld_studio" || other.DeviceID != "jaz-studio" || other.WorktreeMode != projects.WorktreeAlways || !other.IsDefault {
		t.Fatalf("other device's folder changed: %+v", other)
	}
	if mine := cloudFolders[1]; mine.DeviceID != device || mine.Path != folder || mine.Label != filepath.Base(folder) || mine.IsDefault || mine.WorktreeMode != projects.WorktreeOff || mine.ID == "" {
		t.Fatalf("this device's folder = %+v", mine)
	}
	shared := slices.ContainsFunc(bridge.Status().Config.Grants, func(g machinebridge.FolderGrant) bool {
		return g.RootPath == folder && g.Mode == machinebridge.AccessReadWrite
	})
	if !shared {
		t.Fatalf("folder not shared through the bridge: %+v", bridge.Status().Config.Grants)
	}

	onDevice, err := bridge.ProjectFolders(t.Context(), cloud.ActiveWorkspaceID(), "sp_1")
	if err != nil || len(onDevice) != 1 || onDevice[0].Path != folder {
		t.Fatalf("folders on this device = %+v %v", onDevice, err)
	}
	if rec := call(http.MethodPatch, "/v1/spaces/sp_1", `{"local_folders":[{"path":"`+folder+`/missing"}]}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("missing folder = %d %s", rec.Code, rec.Body)
	}
}
