package cloud

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/wins/jaz/backend/internal/cloudsync"
	"github.com/wins/jaz/backend/internal/httpapi"
	"github.com/wins/jaz/backend/internal/machinebridge"
	"github.com/wins/jaz/backend/internal/storage"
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
	var err error
	if body.LocalFolders, err = h.completeFolders(r.Context(), body.LocalFolders); err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	created, err := h.service.CreateSpace(r.Context(), body)
	if err != nil {
		WriteError(w, err)
		return
	}
	if err := h.shareFolders(r.Context(), created.ID, created.LocalFolders); err != nil {
		httpapi.WriteError(w, http.StatusInternalServerError, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusCreated, created)
}

func (h *ProjectsHandler) PatchSpace(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	body, err := ReadLimitedBody(w, r)
	setsFolders := false
	if err == nil {
		body, setsFolders, err = h.completePatch(r.Context(), body)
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
	if setsFolders {
		var space storage.CloudSpace
		if err := json.Unmarshal(raw, &space); err != nil {
			WriteError(w, err)
			return
		}
		if err := h.shareFolders(r.Context(), id, space.LocalFolders); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, err)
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
	if err := h.shareFolders(r.Context(), id, nil); err != nil {
		httpapi.WriteError(w, http.StatusInternalServerError, err)
		return
	}
	WriteRawJSON(w, status, raw)
}

func (h *ProjectsHandler) ProxyFileContent(w http.ResponseWriter, r *http.Request) {
	if !h.service.ProxyProjectFileContent(w, r) {
		WriteError(w, cloudsync.ErrNotConnected)
	}
}

func (h *ProjectsHandler) DeleteThread(w http.ResponseWriter, r *http.Request) {
	raw, status, err := h.service.DeleteThread(r.Context(), r.PathValue("id"))
	if err != nil {
		WriteError(w, err)
		return
	}
	WriteRawJSON(w, status, raw)
}

func (h *ProjectsHandler) UpdateThreadUserState(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Pinned                 *bool  `json:"pinned"`
		Archived               *bool  `json:"archived"`
		PersonalSourcesEnabled *bool  `json:"personal_sources_enabled"`
		Unread                 *bool  `json:"unread"`
		LastReadSeq            *int64 `json:"last_read_seq"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxCloudJSONBodyBytes)).Decode(&body); err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	unread := body.Unread
	if unread == nil && body.LastReadSeq != nil && *body.LastReadSeq > 0 {
		v := false
		unread = &v
	}
	_, raw, err := h.service.UpdateUserState(r.Context(), r.PathValue("id"), storage.CloudThreadUserStatePatch{
		Pinned:                 body.Pinned,
		Archived:               body.Archived,
		PersonalSourcesEnabled: body.PersonalSourcesEnabled,
		Unread:                 unread,
	})
	if err != nil {
		WriteError(w, err)
		return
	}
	WriteRawJSON(w, http.StatusOK, raw)
}
