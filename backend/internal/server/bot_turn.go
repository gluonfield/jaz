package server

import (
	"errors"
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/httpapi/agentsessions"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
)

func rejectBotQueue(w http.ResponseWriter, session storage.Session) bool {
	if session.SourceType != storage.SourceBot {
		return false
	}
	writeError(w, http.StatusConflict, errors.New("bot chats do not support a message queue"))
	return true
}

func (s *Server) submitBotTurn(w http.ResponseWriter, r *http.Request, session storage.Session, store storage.ThreadTurnQueue, message storage.QueuedMessage, prompt protocol.ThreadPrompt) {
	if s.ACP == nil {
		writeError(w, http.StatusServiceUnavailable, errors.New("acp manager is not configured"))
		return
	}
	defer s.lockPromptAdmission(session.ID)()
	prepared, err := s.prepareCanonicalTurn(store, session, message, prompt)
	if errors.Is(err, storage.ErrTurnRequestConflict) {
		writeError(w, http.StatusConflict, err)
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	message = prepared.message
	if prepared.replayed {
		writeJSON(w, http.StatusOK, protocol.TurnSubmission{Turn: queueTurn(session, message, "submitted"), Replayed: true})
		return
	}
	staged, err := s.stageCanonicalImages(session.ID, &message, prompt.Images)
	if err != nil {
		removeStagedAttachments(staged)
		writeQueueError(w, err)
		return
	}
	attachments, err := s.ResolveAttachments(session.ID, message.AttachmentIDs)
	if err != nil {
		removeStagedAttachments(staged)
		writeError(w, http.StatusBadRequest, err)
		return
	}
	ctx, cancel := serverACPBootstrapContextFrom(r.Context())
	defer cancel()
	if err = s.ensureManagedWorktree(ctx, session); err == nil {
		_, err = s.ACP.SendNow(ctx, acp.SendRequest{
			Session: session.ID, Message: message.Text, Contexts: message.Contexts, Attachments: attachments,
			PlanRequested: message.PlanRequested, GoalRequested: message.GoalRequested, FromUser: true,
			ClientRequestID: message.ClientRequestID, Receipt: prepared.receipt,
		})
	}
	if err != nil {
		removeStagedAttachments(staged)
		agentsessions.WriteInputError(w, acpSendError(session, err))
		return
	}
	s.publishMessagesChanged(session.ID)
	writeJSON(w, http.StatusCreated, protocol.TurnSubmission{Turn: queueTurn(session, message, "running")})
}
