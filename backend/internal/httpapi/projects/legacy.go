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

// LegacyList lists the Local projects with a folder on this device at its
// default folder.
func (h *Handler) LegacyList(w http.ResponseWriter, r *http.Request) {
	list, err := h.projects.List(false)
	if err != nil {
		writeError(w, err)
		return
	}
	out := []legacyProject{}
	for _, p := range list {
		folders, err := h.projects.Folders(r.Context(), storage.LocalWorkspaceID, p.ID)
		if err != nil {
			writeError(w, err)
			return
		}
		if len(folders) > 0 {
			out = append(out, legacyProject{Name: p.Name, Path: folders[0].Path, Git: pathsafe.IsGitRepo(folders[0].Path)})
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
	p, err := h.projects.AdoptFolder(r.Context(), strings.TrimSpace(body.Path))
	if err != nil {
		writeError(w, err)
		return
	}
	folders, err := h.projects.Folders(r.Context(), storage.LocalWorkspaceID, p.ID)
	if err != nil {
		writeError(w, err)
		return
	}
	path := folders[0].Path
	httpapi.WriteJSON(w, http.StatusOK, legacyProject{Name: p.Name, Path: path, Git: pathsafe.IsGitRepo(path)})
}
