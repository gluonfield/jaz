package cloud

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/machinebridge"
)

// ProjectsHandler serves Cloud projects. With this computer's bridge it
// completes the projects' folders here and shares them with their chats.
type ProjectsHandler struct {
	service *cloudsync.Service
	bridge  machinebridge.Controller
}

func NewProjectsHandler(service *cloudsync.Service, bridge machinebridge.Controller) *ProjectsHandler {
	return &ProjectsHandler{service: service, bridge: bridge}
}

func (h *ProjectsHandler) CreateSpace(w http.ResponseWriter, r *http.Request) {
	var body cloudsync.CreateSpaceRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxCloudJSONBodyBytes)).Decode(&body); err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	body.Name = strings.TrimSpace(body.Name)
	if body.Name == "" {
		httpapi.WriteError(w, http.StatusBadRequest, errors.New("project name is required"))
		return
	}
	change, err := h.completeFolders(r.Context(), body.LocalFolders)
	if err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	body.LocalFolders = change.entries
	created, err := h.service.CreateSpace(r.Context(), body)
	if err != nil {
		WriteError(w, err)
		return
	}
	if err := h.shareFolders(r.Context(), created.ID, change); err != nil {
		WriteError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusCreated, created)
}

func (h *ProjectsHandler) PatchSpace(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	body, err := ReadLimitedBody(w, r)
	var change projectFolders
	if err == nil {
		body, change, err = h.completePatch(r.Context(), body)
	}
	if err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	raw, status, err := h.service.PatchSpace(r.Context(), id, body)
	if err != nil {
		WriteError(w, err)
		return
	}
	if change.entries != nil {
		if err := h.shareFolders(r.Context(), id, change); err != nil {
			WriteError(w, err)
			return
		}
	}
	WriteRawJSON(w, status, raw)
}

func (h *ProjectsHandler) GetSpace(w http.ResponseWriter, r *http.Request) {
	raw, status, err := h.service.GetSpace(r.Context(), r.PathValue("id"))
	if err != nil {
		WriteError(w, err)
		return
	}
	WriteRawJSON(w, status, raw)
}

func (h *ProjectsHandler) DeleteSpace(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	raw, status, err := h.service.DeleteSpace(r.Context(), id)
	if err != nil {
		WriteError(w, err)
		return
	}
	if err := h.shareFolders(r.Context(), id, projectFolders{}); err != nil {
		WriteError(w, err)
		return
	}
	WriteRawJSON(w, status, raw)
}

func (h *ProjectsHandler) ProxyFileContent(w http.ResponseWriter, r *http.Request) {
	if !h.service.ProxyProjectFileContent(w, r) {
		WriteError(w, cloudsync.ErrNotConnected)
	}
}
