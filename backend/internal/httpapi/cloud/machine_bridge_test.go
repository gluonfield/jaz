package cloud_test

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

	"github.com/gluonfield/jaz/backend/internal/app"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	cloudapi "github.com/gluonfield/jaz/backend/internal/httpapi/cloud"
	"github.com/gluonfield/jaz/backend/internal/machinebridge"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

func cloudWorkspace(t *testing.T, store *sqlitestore.Store) *cloudsync.Service {
	t.Helper()
	acc := storage.CloudAccount{ID: "ws", BaseURL: "https://cloud.invalid", OrgID: "org", UserID: "user", Token: "test"}
	if err := store.ApplyCloudWorkspaceChange(t.Context(), storage.CloudWorkspaceChange{ActiveID: acc.ID, SignIn: &acc}); err != nil {
		t.Fatal(err)
	}
	return cloudsync.New(store, nil)
}

func sharingStatus(t *testing.T, bridge *app.MachineBridgeSupervisor, workspace string) machinebridge.BridgeStatus {
	t.Helper()
	status, err := bridge.Status(workspace)
	if err != nil {
		t.Fatal(err)
	}
	return status
}

func TestInlineMachineAccess(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	parent := filepath.Join(base, "default")
	child := filepath.Join(parent, "project")
	other := filepath.Join(base, "default2")
	for _, dir := range []string{child, other} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	cloud := cloudWorkspace(t, store)
	workspace := cloud.ActiveWorkspaceID()
	bridge := app.NewMachineBridgeSupervisor(cloud, store, nil)
	handler := cloudapi.NewHandler(cloud).WithMachineBridge(bridge)
	folder := func(path, wantPath, grant string) {
		t.Helper()
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/v1/cloud/machine-bridge/folder?path="+url.QueryEscape(path), nil)
		req.Header.Set(cloudsync.WorkspaceHeader, workspace)
		handler.MachineFolder(rec, req)
		var got machinebridge.FolderAccess
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &got) != nil || got.Path != wantPath || got.GrantID != grant || (grant != "") != got.Mode.Allows(machinebridge.OpWrite) {
			t.Fatalf("folder %q: %d %s", path, rec.Code, rec.Body)
		}
	}
	patch := func(body string, want int) {
		t.Helper()
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPatch, "/v1/cloud/machine-bridge", strings.NewReader(body))
		req.Header.Set(cloudsync.WorkspaceHeader, workspace)
		handler.UpdateMachineBridge(rec, req)
		if rec.Code != want {
			t.Fatalf("patch %s: %d %s", body, rec.Code, rec.Body)
		}
	}
	folder("", "", "")
	initial := machinebridge.ShareConfig{Enabled: true, Grants: []machinebridge.FolderGrant{{ID: "workspace", Mode: machinebridge.AccessReadWrite, RootPath: parent}}}
	if _, err := bridge.UpdateConfig(t.Context(), workspace, initial); err != nil {
		t.Fatal(err)
	}
	folder("", parent, "workspace")
	folder(child, child, "workspace")
	folder(other, other, "")
	patch(fmt.Sprintf(`{"directory":%q,"allow_exec":true}`, other), http.StatusBadRequest)
	patch(fmt.Sprintf(`{"directory":%q}`, child), http.StatusOK)
	patch(fmt.Sprintf(`{"directory":%q}`, other), http.StatusOK)
	patch(fmt.Sprintf(`{"directory":%q}`, other), http.StatusOK)
	cfg := sharingStatus(t, bridge, workspace).Config
	if cfg.AllowExec || len(cfg.Grants) != 2 || cfg.Grants[1].Mode != machinebridge.AccessReadWrite || cfg.Grants[1].RootPath != other {
		t.Fatalf("adding a folder changed other permissions: %+v", cfg)
	}
	folder("", "", "")
	folder(other, other, cfg.Grants[1].ID)
	patch(`{"allow_exec":true}`, http.StatusOK)
	saved := sharingStatus(t, app.NewMachineBridgeSupervisor(cloud, store, nil), workspace).Config
	cfg.AllowExec = true
	if saved.Hash() != cfg.Hash() {
		t.Fatalf("enabling commands changed folder grants: %+v", saved)
	}
	if err := os.Rename(other, other+"-moved"); err != nil {
		t.Fatal(err)
	}
	status := sharingStatus(t, bridge, workspace)
	status.Connected = true
	if dir, err := status.ExecutionFolder(child, "workspace", child); err != nil || dir != child {
		t.Errorf("unrelated move blocked launch: %q %v", dir, err)
	}
	folder(child, child, "workspace")
	if _, err := cloud.SwitchWorkspace(t.Context(), cloudsync.LocalWorkspaceID); err != nil {
		t.Fatal(err)
	}
	patch(fmt.Sprintf(`{"directory":%q}`, other), http.StatusConflict)
}
