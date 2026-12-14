package cloud

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/machinebridge"
)

var errMachineBridgeUnavailable = errors.New("machine bridge is unavailable")

func (h *Handler) MachineBridgeStatus(w http.ResponseWriter, r *http.Request) {
	if h.machineBridge == nil {
		httpapi.WriteError(w, http.StatusNotImplemented, errMachineBridgeUnavailable)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, h.machineBridge.Status())
}

func (h *Handler) MachineFolder(w http.ResponseWriter, r *http.Request) {
	if h.machineBridge == nil {
		httpapi.WriteError(w, http.StatusNotImplemented, errMachineBridgeUnavailable)
		return
	}
	folder, err := h.machineBridge.Status().Folder(r.URL.Query().Get("path"))
	if err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, folder)
}

func (h *Handler) UpdateMachineBridge(w http.ResponseWriter, r *http.Request) {
	if h.machineBridge == nil {
		httpapi.WriteError(w, http.StatusNotImplemented, errMachineBridgeUnavailable)
		return
	}
	body, err := ReadLimitedBody(w, r)
	if err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	var status machinebridge.BridgeStatus
	if r.Method == http.MethodPatch {
		var patch struct {
			Directory string `json:"directory"`
			AllowExec bool   `json:"allow_exec"`
		}
		if err := json.Unmarshal(body, &patch); err != nil || (patch.Directory != "") == patch.AllowExec {
			httpapi.WriteError(w, http.StatusBadRequest, errors.New("specify a directory or enable commands"))
			return
		}
		status, err = h.machineBridge.EditConfig(r.Context(), func(cfg *machinebridge.ShareConfig) error {
			if patch.AllowExec {
				cfg.AllowExec = true
				return nil
			}
			return cfg.AllowFolder(patch.Directory)
		})
	} else {
		var cfg *machinebridge.ShareConfig
		if err := json.Unmarshal(body, &cfg); err != nil || cfg == nil {
			httpapi.WriteError(w, http.StatusBadRequest, errors.New("expected a machine sharing configuration"))
			return
		}
		status, err = h.machineBridge.UpdateConfig(r.Context(), *cfg)
	}
	if err != nil {
		if errors.Is(err, machinebridge.ErrInvalidRequest) || errors.Is(err, machinebridge.ErrSymlinkEscape) || errors.Is(err, machinebridge.ErrPathOutsideGrant) {
			httpapi.WriteError(w, http.StatusBadRequest, err)
			return
		}
		httpapi.WriteError(w, http.StatusInternalServerError, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, status)
}
