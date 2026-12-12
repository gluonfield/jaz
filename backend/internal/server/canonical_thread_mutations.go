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
	sessionsapi "github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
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
	var req struct {
		canonicalTurnRequest
		Mode string `json:"mode"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	mode, err := agentsessions.ParseTurnMode(req.Mode)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	req.Mode = mode
	req.Text = strings.TrimSpace(req.Text)
	if req.Text == "" {
		writeError(w, http.StatusBadRequest, fmt.Errorf("text is required"))
		return
	}
	explicitReqID := strings.TrimSpace(req.ClientRequestID)
	voiceKey := storage.VoiceDelegationKey(req.Contexts)
	reqID := cmp.Or(explicitReqID, voiceKey)
	if req.Mode == "queue" || !s.sessionRuntimeRunning(session) {
		if replayed, err := s.replayLocalVoiceReceipt(w, session, true, explicitReqID, reqID, voiceKey, req.Contexts); err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		} else if replayed {
			return
		}
		req.ClientRequestID = reqID
		s.admitCanonicalPrompt(w, session, req.canonicalTurnRequest)
		return
	}
	if s.ACP == nil {
		writeError(w, http.StatusConflict, acp.ErrSteeringUnsupported)
		return
	}
	unlock := s.lockSession(promptAdmissionKey(session.ID))
	defer func() {
		unlock()
		s.drainQueueSoon(session.ID)
	}()
	current, err := s.Store.LoadSession(session.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	if replayed, err := s.replayLocalVoiceReceipt(w, current, false, explicitReqID, reqID, voiceKey, req.Contexts); err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	} else if replayed {
		return
	}
	input := acp.SteerRequest{
		Session:         current.ID,
		Message:         req.Text,
		Contexts:        req.Contexts,
		ClientRequestID: explicitReqID,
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
	voiceKey := storage.VoiceDelegationKey(req.Contexts)
	reqID := cmp.Or(req.ClientRequestID, voiceKey)
	if replayed, err := s.replayLocalVoiceReceipt(w, session, req.Mode == "queue", req.ClientRequestID, reqID, voiceKey, req.Contexts); err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	} else if replayed {
		return
	}
	if req.Mode == "queue" {
		s.admitCanonicalPrompt(w, session, canonicalTurnRequest{
			ThreadPrompt: sessionsapi.ThreadPrompt{
				Text:          req.Text,
				Contexts:      req.Contexts,
				PlanRequested: req.PlanRequested,
			},
			ClientRequestID: reqID,
		})
		return
	}
	if err := agentsessions.DispatchInput(r.Context(), s.ACP, session.ID, req); err != nil {
		agentsessions.WriteInputError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, struct{}{})
}

func findQueuedByVoiceKey(messages []storage.QueuedMessage, voiceKey string) (storage.QueuedMessage, bool) {
	if voiceKey == "" {
		return storage.QueuedMessage{}, false
	}
	for _, item := range messages {
		if storage.VoiceDelegationKey(item.Contexts) == voiceKey {
			return item, true
		}
	}
	return storage.QueuedMessage{}, false
}

func (s *Server) replayLocalVoiceReceipt(
	w http.ResponseWriter,
	session storage.Session,
	skipQueueReceipts bool,
	explicitReqID, reqID, voiceKey string,
	contexts []storage.MessageContext,
) (bool, error) {
	receipts := storage.InputMessageReceipts(explicitReqID, contexts)
	if hasMsg, err := storage.HasInputMessageReceipt(s.Store, session.ID, receipts); err != nil || hasMsg {
		if err != nil {
			return false, err
		}
		writeJSON(w, http.StatusOK, map[string]any{"replayed": true})
		return true, nil
	}
	if !skipQueueReceipts {
		if item, ok := findQueuedByVoiceKey(session.QueuedMessages, voiceKey); ok {
			writeJSON(w, http.StatusOK, map[string]any{
				"turn":     queueTurn(session, item, "queued"),
				"replayed": true,
				"queued":   true,
			})
			return true, nil
		}
	}
	if !skipQueueReceipts && reqID != "" {
		if queueStore, ok := s.Store.(storage.ThreadTurnQueue); ok {
			prior, found, err := queueStore.LoadTurnReceipt(session.ID, reqID)
			if err != nil {
				return false, err
			}
			if !found && voiceKey != "" && voiceKey != reqID {
				prior, found, err = queueStore.LoadTurnReceipt(session.ID, voiceKey)
				if err != nil {
					return false, err
				}
			}
			if found {
				waiting := slices.ContainsFunc(session.QueuedMessages, func(item storage.QueuedMessage) bool {
					return item.ID == prior.TurnID
				})
				state := "submitted"
				if waiting {
					state = "queued"
				}
				writeJSON(w, http.StatusOK, map[string]any{
					"turn":     queueTurn(session, storage.QueuedMessage{ID: prior.TurnID, SentAt: prior.CreatedAt}, state),
					"replayed": true,
					"queued":   waiting,
				})
				return true, nil
			}
		}
	}
	return false, nil
}
