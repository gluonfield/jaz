package bots

import (
	"errors"
	"github.com/gluonfield/jaz/protocol"
	"net/http"

	botcore "github.com/gluonfield/jaz/backend/internal/bots"
	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/protocol/botdoc"
)

type filesResponse struct {
	Files []botcore.File `json:"files"`
}

func (h *Handler) Files(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("bot")
	files, err := h.bots.Files(r.Context(), id)
	if err != nil {
		httpapi.WriteError(w, errorStatus(err), err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, filesResponse{Files: files})
}

// SaveFile answers a save over a stale version with 409 and the file as it
// now is.
func (h *Handler) SaveFile(w http.ResponseWriter, r *http.Request) {
	var input botdoc.Edit
	if !decode(w, r, &input) {
		return
	}
	id := r.PathValue("bot")
	file, err := h.bots.SaveFile(r.Context(), id, r.PathValue("name"), input)
	switch {
	case errors.Is(err, botcore.ErrFileChanged):
		httpapi.WriteJSON(w, http.StatusConflict, file)
	case err != nil:
		httpapi.WriteError(w, errorStatus(err), err)
	default:
		httpapi.WriteJSON(w, http.StatusOK, file)
	}
}

func (h *Handler) Activity(w http.ResponseWriter, r *http.Request) {
	view, err := h.bots.Activity(r.Context(), r.PathValue("bot"))
	if r.Context().Err() != nil {
		return
	}
	if err != nil {
		httpapi.WriteError(w, errorStatus(err), err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, view)
}

func (h *Handler) Threads(w http.ResponseWriter, r *http.Request) {
	limit, err := protocol.BotHistoryLimit(r.URL.Query().Get("limit"))
	if err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	page, err := h.bots.Threads(r.Context(), r.PathValue("bot"), limit)
	if err != nil {
		httpapi.WriteError(w, errorStatus(err), err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, page)
}

func (h *Handler) Artifacts(w http.ResponseWriter, r *http.Request) {
	before, err := protocol.ParseArtifactCursor(r.URL.Query().Get("before"))
	if err != nil {
		httpapi.WriteError(w, http.StatusBadRequest, err)
		return
	}
	page, err := h.bots.Artifacts(r.Context(), r.PathValue("bot"), before)
	if err != nil {
		httpapi.WriteError(w, errorStatus(err), err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, page)
}
