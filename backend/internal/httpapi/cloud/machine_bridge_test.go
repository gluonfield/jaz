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
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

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
	cloud := cloudsync.New(store, nil)
	bridge := app.NewMachineBridgeSupervisor(cloud, store, parent, nil)
	handler := cloudapi.NewHandler(cloud).WithMachineBridge(bridge)
	folder := func(path, wantPath, grant string) {
		t.Helper()
		rec := httptest.NewRecorder()
		handler.MachineFolder(rec, httptest.NewRequest(http.MethodGet, "/v1/cloud/machine-bridge/folder?path="+url.QueryEscape(path), nil))
		var got machinebridge.FolderAccess
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &got) != nil || got.Path != wantPath || got.GrantID != grant || (grant != "") != got.Mode.Allows(machinebridge.OpWrite) {
			t.Fatalf("folder %q: %d %s", path, rec.Code, rec.Body)
		}
	}
	patch := func(body string, want int) {
		t.Helper()
		rec := httptest.NewRecorder()
		handler.UpdateMachineBridge(rec, httptest.NewRequest(http.MethodPatch, "/v1/cloud/machine-bridge", strings.NewReader(body)))
		if rec.Code != want {
			t.Fatalf("patch %s: %d %s", body, rec.Code, rec.Body)
		}
	}
	folder("", parent, "workspace")
	folder(child, child, "workspace")
	folder(other, other, "")
	patch(fmt.Sprintf(`{"directory":%q,"allow_exec":true}`, other), http.StatusBadRequest)
	patch(fmt.Sprintf(`{"directory":%q}`, child), http.StatusOK)
	patch(fmt.Sprintf(`{"directory":%q}`, other), http.StatusOK)
	patch(fmt.Sprintf(`{"directory":%q}`, other), http.StatusOK)
	cfg := bridge.Status().Config
	if cfg.AllowExec || len(cfg.Grants) != 2 || cfg.Grants[1].Mode != machinebridge.AccessReadWrite || cfg.Grants[1].RootPath != other {
		t.Fatalf("adding a folder changed other permissions: %+v", cfg)
	}
	folder("", "", "")
	folder(other, other, cfg.Grants[1].ID)
	patch(`{"allow_exec":true}`, http.StatusOK)
	saved := app.NewMachineBridgeSupervisor(cloud, store, parent, nil).Status().Config
	cfg.AllowExec = true
	if saved.Hash() != cfg.Hash() {
		t.Fatalf("enabling commands changed folder grants: %+v", saved)
	}
	if err := os.Rename(other, other+"-moved"); err != nil {
		t.Fatal(err)
	}
	status := bridge.Status()
	status.Connected = true
	if dir, err := status.ExecutionFolder(child, "workspace", child); err != nil || dir != child {
		t.Errorf("unrelated move blocked launch: %q %v", dir, err)
	}
	folder(child, child, "workspace")
}
