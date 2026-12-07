package projects

import (
	"mime"
	"net/http"
	"path"

	"github.com/gluonfield/jaz/backend/internal/httpapi"
)

func (h *Handler) ListFiles(w http.ResponseWriter, r *http.Request) {
	rel := r.URL.Query().Get("path")
	entries, err := h.projects.ListFiles(r.PathValue("id"), rel)
	if err != nil {
		writeError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"path": rel, "entries": entries})
}

func (h *Handler) GetFile(w http.ResponseWriter, r *http.Request) {
	file, node, err := h.projects.OpenFile(r.PathValue("id"), r.URL.Query().Get("path"))
	if err != nil {
		writeError(w, err)
		return
	}
	defer file.Close()
	w.Header().Set("Content-Type", node.ContentType)
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": path.Base(node.Path)}))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, node.Name, node.UpdatedAt, file)
}

func (h *Handler) PutFile(w http.ResponseWriter, r *http.Request) {
	node, err := h.projects.PutFile(r.PathValue("id"), r.URL.Query().Get("path"), r.Body)
	if err != nil {
		writeError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, node)
}

func (h *Handler) Mkdir(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path    string `json:"path"`
		Parents bool   `json:"parents"`
	}
	if !decode(w, r, &body) {
		return
	}
	node, err := h.projects.Mkdir(r.PathValue("id"), body.Path, body.Parents)
	if err != nil {
		writeError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusCreated, node)
}

func (h *Handler) RenameFile(w http.ResponseWriter, r *http.Request) {
	var body struct {
		OldPath string `json:"old_path"`
		NewPath string `json:"new_path"`
	}
	if !decode(w, r, &body) {
		return
	}
	node, err := h.projects.Rename(r.PathValue("id"), body.OldPath, body.NewPath)
	if err != nil {
		writeError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, node)
}

func (h *Handler) DeleteFile(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	rel := q.Get("path")
	recursive := q.Get("recursive") == "1" || q.Get("recursive") == "true"
	if err := h.projects.DeleteFile(r.PathValue("id"), rel, recursive); err != nil {
		writeError(w, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"deleted": true, "path": rel})
}
