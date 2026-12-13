package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/httpapi/agentsessions"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/threads"
	"github.com/gluonfield/jaz/protocol"
)

func queueTurn(session storage.Session, message storage.QueuedMessage, status string) storage.ThreadTurn {
	at := message.SentAt
	if at.IsZero() {
		at = session.CreatedAt
	}
	return storage.ThreadTurn{
		ID: message.ID, ThreadID: session.ID, ActorUserID: localThreadActor,
		ClientRequestID: message.ClientRequestID, Status: status, CreatedAt: at,
	}
}

func (s *Server) writeCanonicalQueue(w http.ResponseWriter, session storage.Session, status int) {
	if session.SourceType == storage.SourceBot {
		writeJSON(w, status, protocol.QueueState(nil, nil, false, false))
		return
	}
	canSteer := s.ACP != nil && s.ACP.CanSteer(session.ID)
	toItem := func(message storage.QueuedMessage, status string) protocol.QueuedTurn {
		return protocol.QueuedTurn{Turn: queueTurn(session, message, status), Message: protocol.QueuedPrompt{
			ThreadPrompt: protocol.ThreadPrompt{Text: message.Text, Contexts: message.Contexts, AttachmentIDs: message.AttachmentIDs, PlanRequested: message.PlanRequested, GoalRequested: message.GoalRequested},
			Action:       string(message.Action), Quotes: message.Quotes,
		}}
	}
	var queue, pending []protocol.QueuedTurn
	for _, message := range storage.PublicQueuedMessages(session.QueuedMessages) {
		queue = append(queue, toItem(message, "queued"))
	}
	if session.PendingSteer != nil {
		pending = append(pending, toItem(*session.PendingSteer, "steered"))
	}
	writeJSON(w, status, protocol.QueueState(queue, pending, true, canSteer))
}

func rejectBotQueue(w http.ResponseWriter, session storage.Session) bool {
	if session.SourceType != storage.SourceBot {
		return false
	}
	writeError(w, http.StatusConflict, errors.New("bot chats do not support a message queue"))
	return true
}

func (s *Server) mutateCanonicalQueue(w http.ResponseWriter, r *http.Request, session storage.Session) {
	if rejectBotQueue(w, session) {
		return
	}
	var req protocol.QueueMutation
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if err := req.Normalize(); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if req.Op == "steer" {
		s.steerCanonicalQueue(w, r, session, req.ID)
		return
	}
	updated, err := s.updateSessionQueue(session.ID, queueRequest{
		Op: req.Op, ID: req.ID, IDs: req.IDs, Message: storage.QueuedMessage{Text: req.Message.Text},
	})
	switch {
	case errors.Is(err, errQueueItemMissing):
		writeError(w, http.StatusNotFound, err)
	case errors.Is(err, storage.ErrQueueChanged):
		writeError(w, http.StatusConflict, err)
	case err != nil:
		writeQueueError(w, err)
	default:
		s.writeCanonicalQueue(w, updated, http.StatusOK)
	}
}

func (s *Server) steerCanonicalQueue(w http.ResponseWriter, r *http.Request, session storage.Session, id string) {
	unlock := s.lockSession(promptAdmissionKey(session.ID))
	defer func() {
		unlock()
		if s.ACP != nil && session.SourceType != storage.SourceCloudLocalExec {
			s.drainQueueSoon(session.ID)
		}
	}()
	current, err := s.Store.LoadSession(session.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	_, queue := splitQueuedMessages(current.QueuedMessages)
	index, err := queuedPromptIndex(queue, id)
	if err != nil || s.ACP == nil || !s.ACP.CanSteer(current.ID) {
		s.writeCanonicalQueue(w, current, http.StatusOK)
		return
	}
	prompt := queue[index]
	if prompt.IsAction() || prompt.CloudLocal.HasMedia() || prompt.PlanRequested || prompt.GoalRequested {
		writeError(w, http.StatusConflict, fmt.Errorf("this queued turn cannot steer the active turn"))
		return
	}
	attachments, err := s.ResolveAttachments(current.ID, prompt.AttachmentIDs)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	input := acp.SteerRequest{
		Session: current.ID, Message: prompt.Text, Contexts: prompt.Contexts, Attachments: attachments, FromUser: true, QueuedSteer: &prompt,
		ClientRequestID: prompt.ClientRequestID,
	}
	_, err = s.ACP.Steer(r.Context(), input)
	status := http.StatusOK
	switch {
	case err == nil:
		status = http.StatusAccepted
		s.publishQueueUpdated(current.ID)
		fallthrough
	case errors.Is(err, acp.ErrSteeringUnsupported), errors.Is(err, storage.ErrQueueChanged):
		fresh, loadErr := s.Store.LoadSession(current.ID)
		if loadErr != nil {
			writeError(w, http.StatusInternalServerError, loadErr)
			return
		}
		s.writeCanonicalQueue(w, fresh, status)
	default:
		writeError(w, http.StatusConflict, err)
	}
}

func (s *Server) submitCanonicalTurn(w http.ResponseWriter, r *http.Request, session storage.Session) {
	var req protocol.SubmitTurn
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 24<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if err := req.NormalizeMode(); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if req.Mode == "queue" && rejectBotQueue(w, session) {
		return
	}
	s.admitCanonicalPrompt(w, r, session, req)
}

func (s *Server) admitCanonicalPrompt(w http.ResponseWriter, r *http.Request, session storage.Session, req protocol.SubmitTurn) {
	if req.ExecutorTarget != "" || req.MachineID != "" || req.ModelProfileID != "" || req.DeviceCwd != "" || req.DeviceGrantID != "" || req.ExecutionMode != "" {
		writeError(w, http.StatusBadRequest, fmt.Errorf("Cloud turn options require a Cloud thread"))
		return
	}
	message, err := queuedCanonicalPrompt(req.ThreadPrompt)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	message.ClientRequestID = strings.TrimSpace(req.ClientRequestID)
	message.Submitted = req.Mode != "queue"
	turn, ok := s.admitCanonicalTurn(w, r, session, message, req)
	if !ok {
		return
	}

	queued := turn.Queued()
	if queued && !turn.Replayed && !turn.Message.Submitted {
		queued = s.announceQueueMutation(turn.Session) != turn.Message.ID
	} else if queued {
		if !turn.Replayed {
			s.publishMessagesChanged(session.ID)
		}
		if s.canStartQueuedTurn(turn.Session) {
			queued = s.drainQueueSoon(session.ID) != turn.Message.ID
		}
	}
	response, status := submissionResponse(turn, queued)
	writeJSON(w, status, response)
}

func submissionResponse(turn threads.Submission, queued bool) (protocol.TurnSubmission, int) {
	state, status := "running", http.StatusCreated
	if queued {
		state, status = "queued", http.StatusAccepted
		if turn.Message.Submitted {
			state, queued = "submitted", false
		}
	} else if turn.Replayed {
		state = "submitted"
	}
	if turn.Replayed {
		status = http.StatusOK
	}
	return protocol.TurnSubmission{Turn: queueTurn(turn.Session, turn.Message, state), Replayed: turn.Replayed, Queued: queued}, status
}

func (s *Server) admitCanonicalTurn(w http.ResponseWriter, r *http.Request, session storage.Session, message storage.QueuedMessage, req protocol.SubmitTurn) (turn threads.Submission, admitted bool) {
	bot := session.SourceType == storage.SourceBot
	direct := bot || canSteerPrompt(s.ACP, session, req)
	if direct {
		if s.ACP == nil {
			writeError(w, http.StatusServiceUnavailable, errors.New("acp manager is not configured"))
			return threads.Submission{}, false
		}
		unlock := s.lockSession(promptAdmissionKey(session.ID))
		defer func() {
			unlock()
			// A queued response claims its prompt when announcing the mutation.
			if !turn.Queued() {
				s.drainQueueSoon(session.ID)
			}
		}()
	} else {
		defer s.lockSession(session.ID)()
	}
	turn, ok := prepareSubmission(w, s.Store, session.ID, message, req.ThreadPrompt)
	if !ok || turn.Replayed {
		return turn, ok
	}
	staged, err := s.stageCanonicalImages(session.ID, &turn.Message, req.Images)
	defer func() {
		if !admitted {
			removeStagedAttachments(staged)
		}
	}()
	if err != nil {
		writeSubmissionError(w, err)
		return threads.Submission{}, false
	}
	if !direct {
		turn.Session, err = s.saveQueueMutation(turn.Session, queueRequest{Op: "append", Message: turn.Message}, turn.Receipt)
		if err != nil {
			writeSubmissionError(w, err)
			return threads.Submission{}, false
		}
		return turn, true
	}
	message = turn.Message
	attachments, err := s.ResolveAttachments(session.ID, message.AttachmentIDs)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return threads.Submission{}, false
	}
	ctx, cancel := serverACPBootstrapContextFrom(r.Context())
	defer cancel()
	if err = s.ensureManagedWorktree(ctx, turn.Session); err == nil {
		send := s.ACP.Input
		if bot {
			send = s.ACP.SendNow
		}
		_, err = send(ctx, acp.SendRequest{
			Session: session.ID, Message: message.Text, Contexts: message.Contexts, Attachments: attachments,
			PlanRequested: message.PlanRequested, GoalRequested: message.GoalRequested, FromUser: true,
			ClientRequestID: message.ClientRequestID, Receipt: turn.Receipt,
		})
	}
	if !bot && errors.Is(err, acp.ErrSteeringUnsupported) {
		turn.Session, err = s.mutateSessionQueue(session.ID, queueRequest{Op: "append", Message: turn.Message}, turn.Receipt)
		if err != nil {
			writeSubmissionError(w, err)
			return threads.Submission{}, false
		}
		return turn, true
	}
	if err != nil {
		agentsessions.WriteInputError(w, acpSendError(turn.Session, err))
		return threads.Submission{}, false
	}
	s.publishMessagesChanged(session.ID)
	return turn, true
}

func prepareSubmission(w http.ResponseWriter, store storage.Store, id string, message storage.QueuedMessage, prompt protocol.ThreadPrompt) (threads.Submission, bool) {
	queue, ok := store.(threads.SubmissionStore)
	if !ok {
		writeError(w, http.StatusServiceUnavailable, errors.New("canonical turn storage is unavailable"))
		return threads.Submission{}, false
	}
	turn, err := threads.PrepareSubmission(queue, id, message, prompt)
	if err != nil {
		writeSubmissionError(w, err)
		return threads.Submission{}, false
	}
	return turn, true
}

func canSteerPrompt(manager ACPManager, session storage.Session, req protocol.SubmitTurn) bool {
	if req.PlanRequested && (session.Turn == nil || !session.Turn.PlanRequested) {
		return false
	}
	return req.Mode == "steer" && manager != nil && manager.CanSteer(session.ID)
}

func writeSubmissionError(w http.ResponseWriter, err error) {
	if errors.Is(err, storage.ErrTurnRequestConflict) || errors.Is(err, storage.ErrQueueChanged) {
		writeError(w, http.StatusConflict, err)
		return
	}
	writeQueueError(w, err)
}

func (s *Server) publishQueueUpdated(id string) {
	event := []sessionevents.Event{{SessionID: id, Type: sessionevents.TypeQueueUpdated}}
	if err := s.Store.AppendSessionEvents(id, event...); err != nil {
		s.logger().Warn("could not record queue update", "session", id, "error", err)
	}
	if s.Events != nil {
		s.Events.Publish(event[0])
	}
}
