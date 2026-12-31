package cloud

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/machinebridge"
)

var errMachineBridgeUnavailable = errors.New("machine bridge is unavailable")

func (h *Handler) machineWorkspace(w http.ResponseWriter, r *http.Request) string {
	if h.machineBridge == nil {
		httpapi.WriteError(w, http.StatusNotImplemented, errMachineBridgeUnavailable)
		return ""
	}
	workspace := r.Header.Get(WorkspaceHeader)
	if workspace == "" || workspace != h.service.ActiveWorkspaceID() {
		WriteError(w, cloudsync.ErrWorkspaceChanged)
		return ""
	}
	return workspace
}

func (h *Handler) readMachine(w http.ResponseWriter, r *http.Request) (machinebridge.BridgeStatus, bool) {
	workspace := h.machineWorkspace(w, r)
	if workspace == "" {
		return machinebridge.BridgeStatus{}, false
	}
	status, err := h.machineBridge.Status(workspace)
	if err != nil {
		WriteError(w, err)
		return machinebridge.BridgeStatus{}, false
	}
	return status, true
}

func (h *Handler) MachineBridgeStatus(w http.ResponseWriter, r *http.Request) {
	if status, ok := h.readMachine(w, r); ok {
		writeMachineStatus(w, status)
	}
}

func writeMachineStatus(w http.ResponseWriter, status machinebridge.BridgeStatus) {
	httpapi.WriteJSON(w, http.StatusOK, struct {
		machinebridge.BridgeStatus
		Revision string `json:"revision"`
	}{status, status.Config.Hash()})
}

func (h *Handler) MachineFolder(w http.ResponseWriter, r *http.Request) {
	status, ok := h.readMachine(w, r)
	if !ok {
		return
	}
	folder, err := status.Folder(r.URL.Query().Get("path"))
	if err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, folder)
}

func (h *Handler) UpdateMachineBridge(w http.ResponseWriter, r *http.Request) {
	workspace := h.machineWorkspace(w, r)
	if workspace == "" {
		return
	}
	ctx, release, err := h.service.WorkspaceRequestContext(r.Context(), workspace)
	if err != nil {
		WriteError(w, err)
		return
	}
	defer release()
	before, err := h.machineBridge.Status(workspace)
	if err != nil {
		WriteError(w, err)
		return
	}
	body, err := ReadLimitedBody(w, r)
	if err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	var replacement *struct {
		machinebridge.ShareConfig
		ExpectedRevision string `json:"expected_revision"`
	}
	var patch struct {
		Directory string `json:"directory"`
		AllowExec bool   `json:"allow_exec"`
	}
	if r.Method == http.MethodPatch {
		if err := json.Unmarshal(body, &patch); err != nil || (patch.Directory != "") == patch.AllowExec {
			httpapi.WriteError(w, http.StatusBadRequest, errors.New("specify a directory or enable commands"))
			return
		}
	} else if err := json.Unmarshal(body, &replacement); err != nil || replacement == nil {
		httpapi.WriteError(w, http.StatusBadRequest, errors.New("expected a machine sharing configuration"))
		return
	}
	expected := before.Config.Hash()
	if replacement != nil && replacement.ExpectedRevision != "" {
		expected = replacement.ExpectedRevision
	}
	status, err := h.machineBridge.EditConfig(ctx, workspace, func(cfg *machinebridge.ShareConfig) error {
		if cfg.Hash() != expected {
			return fmt.Errorf("%w: machine sharing changed; reopen to review the current permissions", machinebridge.ErrConflict)
		}
		switch {
		case replacement != nil:
			*cfg = replacement.ShareConfig
		case patch.AllowExec:
			cfg.AllowExec = true
		default:
			return cfg.AllowFolder(patch.Directory)
		}
		return nil
	})
	if err != nil {
		if errors.Is(err, machinebridge.ErrInvalidRequest) || errors.Is(err, machinebridge.ErrSymlinkEscape) || errors.Is(err, machinebridge.ErrPathOutsideGrant) {
			httpapi.WriteError(w, http.StatusBadRequest, err)
			return
		}
		WriteError(w, err)
		return
	}
	writeMachineStatus(w, status)
}
