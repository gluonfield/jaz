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
	"github.com/gluonfield/jaz/turnengine"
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
	_, visible := storage.SplitQueuedMessages(session.QueuedMessages)
	for _, message := range visible {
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
	if req.Op != "append" {
		if err := req.Normalize(); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
	}
	if req.Op == "steer" {
		s.steerCanonicalQueue(w, r, session, req.ID)
		return
	}
	updated, err := s.updateSessionQueue(session.ID, queueRequest{
		Op: req.Op, ID: req.ID, IDs: req.IDs, Message: storage.QueuedMessage{
			Text: req.Message.Text, Contexts: req.Message.Contexts, Quotes: req.Message.Quotes, AttachmentIDs: req.Message.AttachmentIDs,
			Action: storage.QueuedAction(req.Message.Action), GoalRequested: req.Message.GoalRequested, PlanRequested: req.Message.PlanRequested,
		},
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
	_, queue := storage.SplitQueuedMessages(current.QueuedMessages)
	index, err := queuedPromptIndex(queue, id)
	if err != nil {
		writeError(w, http.StatusNotFound, err)
		return
	}
	if s.ACP == nil || !s.ACP.CanSteer(current.ID) {
		writeError(w, http.StatusConflict, acp.ErrSteeringUnsupported)
		return
	}
	prompt := queue[index]
	if prompt.IsAction() || prompt.PlanRequested || prompt.GoalRequested {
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
	if err != nil {
		writeError(w, http.StatusConflict, err)
		return
	}
	s.publishQueueUpdated(current.ID)
	fresh, err := s.Store.LoadSession(current.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	s.writeCanonicalQueue(w, fresh, http.StatusAccepted)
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
	message, err := normalizeCanonicalPrompt(&req.ThreadPrompt)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	message.ClientRequestID = strings.TrimSpace(req.ClientRequestID)
	if message.ClientRequestID == "" && storage.VoiceDelegationKey(message.Contexts) == "" {
		message.ClientRequestID = s.Store.NewSessionID()
	}
	turn, ok := s.admitCanonicalTurn(w, r, session, message, req)
	if !ok {
		return
	}

	waiting := turn.Waiting()
	if waiting && !turn.Replayed {
		if turn.Message.Submitted {
			s.publishMessagesChanged(session.ID)
		} else {
			s.publishQueueUpdated(session.ID)
		}
	}
	if waiting {
		waiting = s.dispatchSessionQueue(turn.Session) != turn.Message.ID
	}
	response := submissionResponse(turn, waiting)
	writeJSON(w, response.HTTPStatus(), response)
}

func submissionResponse(turn threads.Submission, waiting bool) protocol.TurnSubmission {
	steered := turn.Receipt != nil && turn.Receipt.Steered
	if steered {
		turn.Message.ID = turn.Receipt.TurnID
	}
	outcome := turnengine.Delivery{Steered: steered, Waiting: waiting, Queued: !turn.Message.Submitted}
	return queueTurn(turn.Session, turn.Message, outcome.Status()).Submission(turn.Replayed)
}

func (s *Server) admitCanonicalTurn(w http.ResponseWriter, r *http.Request, session storage.Session, message storage.QueuedMessage, req protocol.SubmitTurn) (turn threads.Submission, admitted bool) {
	bot := session.SourceType == storage.SourceBot
	decision := decidePrompt(s.ACP, session, req)
	message.Submitted = decision != turnengine.Enqueue
	direct := bot || decision == turnengine.Steer
	if direct {
		if s.ACP == nil {
			writeError(w, http.StatusServiceUnavailable, errors.New("acp manager is not configured"))
			return threads.Submission{}, false
		}
		unlock := s.lockSession(promptAdmissionKey(session.ID))
		defer func() {
			unlock()
			// Waiting submissions dispatch after admission releases this lock.
			if !turn.Waiting() {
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

func decidePrompt(manager ACPManager, session storage.Session, req protocol.SubmitTurn) turnengine.Action {
	// SQLite durably queues every non-steer before the dispatcher claims it.
	state := turnengine.State{Waiting: true}
	if session.Turn != nil {
		state.ActiveID = session.Turn.ID
		state.CanSteer = manager != nil && manager.CanSteer(session.ID) && (!req.PlanRequested || session.Turn.PlanRequested) &&
			!req.GoalRequested && len(req.Images) == 0 && len(req.AttachmentIDs) == 0
	}
	return state.Decide(turnengine.Command{Mode: req.Mode})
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
