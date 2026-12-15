package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/sessionview"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

func (s *Server) patchCanonicalThread(w http.ResponseWriter, r *http.Request, session storage.Session) {
	var req struct {
		Title   *string `json:"title"`
		SpaceID *string `json:"space_id"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if req.Title != nil {
		*req.Title = strings.TrimSpace(*req.Title)
		if *req.Title == "" {
			writeError(w, http.StatusBadRequest, fmt.Errorf("title cannot be empty"))
			return
		}
	}
	if req.SpaceID != nil {
		*req.SpaceID = strings.TrimSpace(*req.SpaceID)
		if *req.SpaceID != "" {
			if _, err := s.Projects.Get(*req.SpaceID); err != nil {
				writeError(w, http.StatusBadRequest, err)
				return
			}
		}
	}
	if req.Title == nil && req.SpaceID == nil {
		writeError(w, http.StatusBadRequest, fmt.Errorf("title or space_id is required"))
		return
	}
	store, ok := s.Store.(storage.ThreadMutations)
	if !ok {
		writeError(w, http.StatusServiceUnavailable, errThreadMutationsUnavailable)
		return
	}
	updated, err := store.PatchThread(session.ID, req.Title, req.SpaceID)
	if err != nil {
		writeThreadMutationError(w, err)
		return
	}
	s.publishSessionChanged(session.ID)
	writeJSON(w, http.StatusOK, sessionview.Public(updated))
}

var errThreadMutationsUnavailable = errors.New("thread mutation storage is unavailable")

func writeThreadMutationError(w http.ResponseWriter, err error) {
	status := http.StatusInternalServerError
	switch {
	case errors.Is(err, storage.ErrSessionNotFound):
		status = http.StatusNotFound
	case errors.Is(err, storage.ErrMainBot), errors.Is(err, storage.ErrArchivedWorker):
		status = http.StatusConflict
	}
	writeError(w, status, err)
}

func (s *Server) deleteCanonicalThread(w http.ResponseWriter, _ *http.Request, session storage.Session) {
	store, ok := s.Store.(storage.ThreadMutations)
	if !ok {
		writeError(w, http.StatusServiceUnavailable, errThreadMutationsUnavailable)
		return
	}
	defer s.lockSession(promptAdmissionKey(session.ID))()
	defer s.lockSession(session.ID)()
	current, err := s.Store.LoadSession(session.ID)
	if err != nil {
		writeThreadMutationError(w, err)
		return
	}
	if s.sessionRuntimeRunning(current) {
		writeError(w, http.StatusConflict, fmt.Errorf("stop the active turn before deleting this thread"))
		return
	}
	if err := store.DeleteThread(session.ID); err != nil {
		writeThreadMutationError(w, err)
		return
	}
	s.publishSessionChanged(session.ID)
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true, "id": session.ID})
}

func (s *Server) patchCanonicalUserState(w http.ResponseWriter, r *http.Request, session storage.Session) {
	var patch storage.ThreadUserStatePatch
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&patch); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	store, ok := s.Store.(storage.ThreadMutations)
	if !ok {
		writeError(w, http.StatusServiceUnavailable, errThreadMutationsUnavailable)
		return
	}
	state, err := store.PatchThreadUserState(session.ID, patch)
	if err != nil {
		writeThreadMutationError(w, err)
		return
	}
	if patch.Archived != nil && state.Archived {
		s.pruneManagedWorktreesSoon()
	}
	s.publishSessionChanged(session.ID)
	writeJSON(w, http.StatusOK, state)
}
