package server

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/httpapi/agentsessions"
	"github.com/gluonfield/jaz/backend/internal/sessionview"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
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
	unlock := s.lockSession(promptAdmissionKey(session.ID), session.ID)
	defer unlock()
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

func (s *Server) steerCanonicalThread(w http.ResponseWriter, r *http.Request, session storage.Session) {
	var req protocol.SteerTurn
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if err := req.Normalize(); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if req.Mode == "queue" || !s.sessionRuntimeRunning(session) {
		if turn, ok := voiceSubmission(w, s.Store, session, req); ok {
			s.admitCanonicalPrompt(w, r, session, turn)
		}
		return
	}
	if s.ACP == nil {
		writeError(w, http.StatusConflict, acp.ErrSteeringUnsupported)
		return
	}
	defer s.lockPromptAdmission(session.ID)()
	current, err := s.Store.LoadSession(session.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	if s.replayLocalVoiceReceipt(w, current, req) {
		return
	}
	input := acp.SteerRequest{
		Session:         current.ID,
		Message:         req.Text,
		Contexts:        req.Contexts,
		ClientRequestID: req.ClientRequestID,
		PlanRequested:   req.PlanRequested,
		FromUser:        true,
	}
	action := "steered"
	apply := s.ACP.Steer
	if req.Mode == "interrupt" {
		apply = s.ACP.Interrupt
		action = "interrupted"
	}
	if _, err := apply(r.Context(), input); err != nil {
		writeError(w, http.StatusConflict, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"action": action, "queued": false})
}

func (s *Server) voiceAgentInput(w http.ResponseWriter, r *http.Request, session storage.Session) {
	req, err := agentsessions.DecodeInput(w, r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if req.Mode == "queue" {
		if turn, ok := voiceSubmission(w, s.Store, session, req); ok {
			s.admitCanonicalPrompt(w, r, session, turn)
		}
		return
	}
	if s.replayLocalVoiceReceipt(w, session, req) {
		return
	}
	if err := agentsessions.DispatchInput(r.Context(), s.ACP, session.ID, req); err != nil {
		agentsessions.WriteInputError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, struct{}{})
}

func voiceSubmission(w http.ResponseWriter, store storage.Store, session storage.Session, req protocol.SteerTurn) (protocol.SubmitTurn, bool) {
	if req.Mode == "queue" && rejectBotQueue(w, session) {
		return protocol.SubmitTurn{}, false
	}
	if replayInputMessage(w, store, session.ID, req) {
		return protocol.SubmitTurn{}, false
	}
	req.ClientRequestID = cmp.Or(req.ClientRequestID, storage.VoiceDelegationKey(req.Contexts))
	return req.SubmitTurn, true
}

func replayInputMessage(w http.ResponseWriter, store storage.Store, id string, req protocol.SteerTurn) bool {
	receipts := storage.InputMessageReceipts(req.ClientRequestID, req.Contexts)
	found, err := storage.HasInputMessageReceipt(store, id, receipts)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return true
	}
	if found {
		writeJSON(w, http.StatusOK, map[string]bool{"replayed": true})
	}
	return found
}

func (s *Server) replayLocalVoiceReceipt(w http.ResponseWriter, session storage.Session, req protocol.SteerTurn) bool {
	if replayInputMessage(w, s.Store, session.ID, req) {
		return true
	}
	voiceKey := storage.VoiceDelegationKey(req.Contexts)
	if item, ok := storage.QueuedVoiceInput(session.QueuedMessages, voiceKey); ok {
		writeJSON(w, http.StatusOK, protocol.TurnSubmission{Turn: queueTurn(session, item, "queued"), Replayed: true, Queued: true})
		return true
	}
	store, ok := s.Store.(storage.ThreadTurnQueue)
	if !ok {
		return false
	}
	prior, found, err := storage.FindTurnReceipt(store, session.ID, req.ClientRequestID, voiceKey)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return true
	}
	if !found {
		return false
	}
	waiting := slices.ContainsFunc(session.QueuedMessages, func(item storage.QueuedMessage) bool { return item.ID == prior.TurnID })
	status := "submitted"
	if waiting {
		status = "queued"
	}
	message := storage.QueuedMessage{ID: prior.TurnID, ClientRequestID: prior.RequestID, SentAt: prior.CreatedAt}
	writeJSON(w, http.StatusOK, protocol.TurnSubmission{Turn: queueTurn(session, message, status), Replayed: true, Queued: waiting})
	return true
}
