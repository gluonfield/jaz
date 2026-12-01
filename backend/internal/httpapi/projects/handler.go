// Package projects serves the Jaz Cloud project contract for Local projects.
package projects

import (
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"strings"
	"syscall"

	"github.com/wins/jaz/backend/internal/httpapi"
	"github.com/wins/jaz/backend/internal/instructions"
	"github.com/wins/jaz/backend/internal/projects"
)

const maxJSONBody = 1 << 20

type Handler struct {
	projects     *projects.Service
	instructions instructions.Store
	workspace    func() string
}

func NewHandler(service *projects.Service, inst instructions.Store, workspace func() string) *Handler {
	return &Handler{projects: service, instructions: inst, workspace: workspace}
}

// view adds what only the wire contract carries: this device's user
// administers its Local projects.
type view struct {
	projects.Project
	Role    string `json:"role"`
	CanEdit bool   `json:"can_edit"`
}

func viewOf(p projects.Project) view {
	return view{Project: p, Role: "admin", CanEdit: true}
}

func (h *Handler) List(w http.ResponseWriter, r *http.Request) {
	archived, err := httpapi.QueryBool(r, "archived")
	if err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	list, err := h.projects.List(archived)
	if err != nil {
		writeError(w, err)
		return
	}
	views := make([]view, len(list))
	for i, p := range list {
		views[i] = viewOf(p)
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"spaces": views})
}

func (h *Handler) Create(w http.ResponseWriter, r *http.Request) {
	var body projects.Project
	if !decode(w, r, &body) {
		return
	}
	for _, field := range []*string{&body.Name, &body.Description, &body.DefaultModel} {
		*field = strings.TrimSpace(*field)
	}
	p, err := h.projects.Create(body)
	if err != nil {
		writeError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusCreated, viewOf(p))
}

func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	p, err := h.projects.Get(r.PathValue("id"))
	if err != nil {
		writeError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, viewOf(p))
}

func (h *Handler) Update(w http.ResponseWriter, r *http.Request) {
	var patch projects.Patch
	if !decode(w, r, &patch) {
		return
	}
	for _, field := range []*string{patch.Name, patch.Description, patch.DefaultModel} {
		if field != nil {
			*field = strings.TrimSpace(*field)
		}
	}
	p, err := h.projects.Update(r.PathValue("id"), patch)
	if err != nil {
		writeError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, viewOf(p))
}

func (h *Handler) Delete(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := h.projects.Delete(id); err != nil {
		writeError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"deleted": true, "id": id})
}

// Folders lists and binds the folder on this device each project's chats run
// in, for the active workspace.
func (h *Handler) Folders(w http.ResponseWriter, r *http.Request) {
	workspace := h.workspace()
	if r.Method == http.MethodPut {
		var body struct {
			SpaceID string `json:"space_id"`
			Path    string `json:"path"`
		}
		if !decode(w, r, &body) {
			return
		}
		id := strings.TrimSpace(body.SpaceID)
		if id == "" {
			httpapi.WriteError(w, http.StatusBadRequest, errors.New("space_id is required"))
			return
		}
		if err := h.projects.BindFolder(workspace, id, strings.TrimSpace(body.Path)); err != nil {
			writeError(w, err)
			return
		}
	}
	folders, err := h.projects.Folders(workspace)
	if err != nil {
		writeError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, folders)
}

func decode(w http.ResponseWriter, r *http.Request, out any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxJSONBody)).Decode(out); err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return false
	}
	return true
}

// writeError answers with Jaz Cloud's project error codes.
func writeError(w http.ResponseWriter, err error) {
	status, code := http.StatusInternalServerError, "internal"
	switch {
	case errors.Is(err, fs.ErrNotExist):
		status, code = http.StatusNotFound, "not_found"
	case errors.Is(err, projects.ErrInvalidName):
		status, code = http.StatusBadRequest, "invalid"
	case errors.Is(err, projects.ErrInvalidPath):
		status, code = http.StatusBadRequest, "invalid_path"
	case errors.Is(err, instructions.ErrConflict):
		status, code = http.StatusConflict, "stale"
	case errors.Is(err, fs.ErrExist):
		status, code = http.StatusConflict, "exists"
	case errors.Is(err, syscall.ENOTEMPTY):
		status, code = http.StatusConflict, "not_empty"
	case errors.Is(err, projects.ErrIsDir), errors.Is(err, syscall.EISDIR):
		status, code = http.StatusUnprocessableEntity, "is_dir"
	case errors.Is(err, projects.ErrNotDir), errors.Is(err, syscall.ENOTDIR):
		status, code = http.StatusUnprocessableEntity, "not_dir"
	}
	httpapi.WriteJSON(w, status, map[string]string{"code": code, "error": err.Error()})
}
