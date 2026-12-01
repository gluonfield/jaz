package projects

import (
	"net/http"
	"strings"

	"github.com/wins/jaz/backend/internal/httpapi"
	"github.com/wins/jaz/backend/internal/pathsafe"
	"github.com/wins/jaz/backend/internal/storage"
)

// legacyProject is the folder shape iOS clients still read from /v1/projects.
type legacyProject struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Git  bool   `json:"git"`
}

// LegacyList lists the Local projects bound to a folder on this device.
func (h *Handler) LegacyList(w http.ResponseWriter, r *http.Request) {
	list, err := h.projects.List()
	if err != nil {
		writeError(w, err)
		return
	}
	folders, err := h.projects.Folders(storage.LocalWorkspaceID)
	if err != nil {
		writeError(w, err)
		return
	}
	out := []legacyProject{}
	for _, p := range list {
		if path := folders[p.ID]; path != "" && !p.Archived {
			out = append(out, legacyProject{Name: p.Name, Path: path, Git: pathsafe.IsGitRepo(path)})
		}
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"projects": out})
}

// LegacyCreate adopts a folder as a Local project.
func (h *Handler) LegacyCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path string `json:"path"`
	}
	if !decode(w, r, &body) {
		return
	}
	p, err := h.projects.AdoptFolder(strings.TrimSpace(body.Path))
	if err != nil {
		writeError(w, err)
		return
	}
	path, err := h.projects.Workdir(storage.LocalWorkspaceID, p.ID)
	if err != nil {
		writeError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, legacyProject{Name: p.Name, Path: path, Git: pathsafe.IsGitRepo(path)})
}
