package cloud_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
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
	"github.com/gluonfield/jaz/backend/internal/server"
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

func saveSharing(t *testing.T, cloud *cloudsync.Service, bridge *app.MachineBridgeSupervisor, cfg machinebridge.ShareConfig) {
	t.Helper()
	body, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodPut, "/v1/cloud/machine-bridge", bytes.NewReader(body))
	r.Header.Set(cloudsync.WorkspaceHeader, cloud.ActiveWorkspaceID())
	rec := httptest.NewRecorder()
	cloudapi.NewHandler(cloud).WithMachineBridge(bridge).UpdateMachineBridge(rec, r)
	if rec.Code != http.StatusOK {
		t.Fatalf("save sharing returned %d", rec.Code)
	}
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
	saveSharing(t, cloud, bridge, initial)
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

func TestCloudMachineBridgeEndpoints(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	cloudSvc := cloudWorkspace(t, store)

	// 1. Nil bridge controller returns 501 Not Implemented.
	disabledHandler := cloudapi.NewHandler(cloudSvc)
	disabledSrv := &server.Server{
		Store: store,
		Cloud: cloudSvc,
		Routes: server.Routes{
			{Pattern: "GET /v1/cloud/machine-bridge", Handler: http.HandlerFunc(disabledHandler.MachineBridgeStatus)},
			{Pattern: "PUT /v1/cloud/machine-bridge", Handler: http.HandlerFunc(disabledHandler.UpdateMachineBridge)},
		},
	}
	for _, method := range []string{http.MethodGet, http.MethodPut} {
		rec := httptest.NewRecorder()
		disabledSrv.Handler().ServeHTTP(rec, httptest.NewRequest(method, "/v1/cloud/machine-bridge", bytes.NewBufferString(`{}`)))
		if rec.Code != http.StatusNotImplemented {
			t.Fatalf("%s with nil bridge status=%d want 501 body=%s", method, rec.Code, rec.Body.String())
		}
	}

	// 2. Live bridge controller serves GET/PUT and validates payloads strictly.
	workspace := t.TempDir()
	sharedDir := filepath.Join(t.TempDir(), "Work Repo")
	if err := os.MkdirAll(sharedDir, 0o755); err != nil {
		t.Fatal(err)
	}
	bridge := app.NewMachineBridgeSupervisor(cloudSvc, store, nil)
	cloudHandler := cloudapi.NewHandler(cloudSvc).WithMachineBridge(bridge)
	srv := &server.Server{
		Store: store,
		Cloud: cloudSvc,
		Routes: server.Routes{
			{Pattern: "GET /v1/cloud/machine-bridge", Handler: http.HandlerFunc(cloudHandler.MachineBridgeStatus)},
			{Pattern: "PUT /v1/cloud/machine-bridge", Handler: http.HandlerFunc(cloudHandler.UpdateMachineBridge)},
		},
	}
	h := srv.Handler()
	request := func(method string, body io.Reader) *http.Request {
		r := httptest.NewRequest(method, "/v1/cloud/machine-bridge", body)
		r.Header.Set(cloudsync.WorkspaceHeader, cloudSvc.ActiveWorkspaceID())
		return r
	}
	for _, workspace := range []string{"", "other", cloudsync.LocalWorkspaceID} {
		for _, method := range []string{http.MethodGet, http.MethodPut} {
			rec := httptest.NewRecorder()
			r := request(method, strings.NewReader(`{"enabled":true,"allow_exec":true}`))
			r.Header.Set(cloudsync.WorkspaceHeader, workspace)
			h.ServeHTTP(rec, r)
			if rec.Code != http.StatusConflict {
				t.Errorf("%s with workspace %q: %d %s", method, workspace, rec.Code, rec.Body)
			}
		}
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, request(http.MethodGet, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET machine-bridge status=%d body=%s", rec.Code, rec.Body.String())
	}
	var initial machinebridge.BridgeStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &initial); err != nil {
		t.Fatal(err)
	}
	if initial.DeviceID == "" || initial.Config.Enabled || initial.Config.AllowExec || len(initial.Config.Grants) != 0 {
		t.Fatalf("unexpected initial GET status: %+v", initial)
	}

	payload, err := json.Marshal(machinebridge.ShareConfig{
		Enabled:     true,
		DisplayName: "Office Mac",
		AllowExec:   true,
		Grants: []machinebridge.FolderGrant{
			{RootPath: sharedDir, Mode: machinebridge.AccessReadWrite},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, request(http.MethodPut, bytes.NewReader(payload)))
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT machine-bridge status=%d body=%s", rec.Code, rec.Body.String())
	}
	var saved machinebridge.BridgeStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	if saved.DeviceID != initial.DeviceID || saved.Config.DisplayName != "Office Mac" || !saved.Config.AllowExec || len(saved.Config.Grants) != 1 || saved.Config.Grants[0].ID != "work-repo" {
		t.Fatalf("unexpected saved PUT status: %+v", saved)
	}

	// A dialog opened before the change cannot silently restore the old settings.
	stale := fmt.Sprintf(`{"expected_revision":%q,"enabled":false}`, initial.Config.Hash())
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, request(http.MethodPut, strings.NewReader(stale)))
	if rec.Code != http.StatusConflict || sharingStatus(t, bridge, cloudSvc.ActiveWorkspaceID()).Config.Hash() != saved.Config.Hash() {
		t.Fatalf("stale access review should leave sharing unchanged: %d %s", rec.Code, rec.Body)
	}

	// Invalid payloads return 400.
	badBodies := []string{
		`null`,
		`{not-json`,
		`{"enabled":true}{"extra":1}`,
		fmt.Sprintf(`{"enabled":true,"grants":[{"id":"x","root_path":%q,"mode":"ro"}]}`, filepath.Join(workspace, "missing")),
		fmt.Sprintf(`{"enabled":true,"grants":[{"id":"x","root_path":%q,"mode":"admin"}]}`, sharedDir),
		fmt.Sprintf(`{"enabled":true,"grants":[{"id":"bad=id","root_path":%q,"mode":"ro"}]}`, sharedDir),
		`{"enabled":true,"display_name":"Bad\nName","grants":[]}`,
	}
	for _, body := range badBodies {
		rec = httptest.NewRecorder()
		h.ServeHTTP(rec, request(http.MethodPut, bytes.NewBufferString(body)))
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("PUT invalid body %s status=%d want 400 resp=%s", body, rec.Code, rec.Body.String())
		}
	}
}

func TestSharingWriteBoundToOriginalSelection(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	cloud := cloudWorkspace(t, store)
	bridge := app.NewMachineBridgeSupervisor(cloud, store, nil)
	workspace := cloud.ActiveWorkspaceID()
	h := cloudapi.NewHandler(cloud).WithMachineBridge(bridge)
	for _, test := range []string{"changed workspace", "revoked permission"} {
		t.Run(test, func(t *testing.T) {
			if test == "revoked permission" {
				saveSharing(t, cloud, bridge, machinebridge.ShareConfig{Enabled: true})
			}
			reader, writer := io.Pipe()
			defer reader.Close()
			defer writer.Close()
			r := httptest.NewRequest(http.MethodPut, "/v1/cloud/machine-bridge", reader)
			r.Header.Set(cloudsync.WorkspaceHeader, workspace)
			rec := httptest.NewRecorder()
			done := make(chan struct{})
			go func() {
				defer close(done)
				h.UpdateMachineBridge(rec, r)
			}()
			if _, err := io.WriteString(writer, `{"enabled":`); err != nil {
				t.Fatal(err)
			}
			if test == "revoked permission" {
				saveSharing(t, cloud, bridge, machinebridge.ShareConfig{})
			} else {
				for _, id := range []string{cloudsync.LocalWorkspaceID, workspace} {
					if _, err := cloud.SwitchWorkspace(t.Context(), id); err != nil {
						t.Fatal(err)
					}
				}
			}
			if _, err := io.WriteString(writer, `true}`); err != nil {
				t.Fatal(err)
			}
			writer.Close()
			<-done
			if rec.Code != http.StatusConflict || sharingStatus(t, bridge, workspace).Config.Enabled {
				t.Fatalf("stale sharing request returned %d", rec.Code)
			}
		})
	}
}
