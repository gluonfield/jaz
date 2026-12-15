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

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/threads"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/turnengine"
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
	updated, err := s.mutateSessionQueue(session.ID, req)
	switch {
	case errors.Is(err, storage.ErrQueueItemMissing):
		writeError(w, http.StatusNotFound, err)
	case errors.Is(err, storage.ErrQueueChanged):
		writeError(w, http.StatusConflict, err)
	case err != nil:
		writeQueueError(w, err)
	default:
		s.publishQueueUpdated(session.ID)
		s.dispatchSessionQueue(updated)
		s.writeCanonicalQueue(w, updated, http.StatusOK)
	}
}

func (s *Server) steerCanonicalQueue(w http.ResponseWriter, r *http.Request, session storage.Session, id string) {
	defer s.lockPromptAdmission(session.ID)()
	cmd := turnengine.Command{Mode: turnengine.PromoteMode, ID: id, ExpectedID: activeTurnID(session)}
	decision, err := s.decideControl(session, storage.TurnInput{Command: cmd, CanSteer: s.ACP != nil && s.ACP.CanSteer(session.ID)})
	if err != nil {
		writeSubmissionError(w, err)
		return
	}
	switch decision.Action {
	case turnengine.Missing:
		writeError(w, http.StatusNotFound, storage.ErrQueueItemMissing)
		return
	case turnengine.Steer:
	default:
		writeError(w, http.StatusConflict, acp.ErrSteeringUnsupported)
		return
	}
	current := decision.Session
	_, queue := storage.SplitQueuedMessages(current.QueuedMessages)
	index := slices.IndexFunc(queue, func(m storage.QueuedMessage) bool { return m.ID == id })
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
		ExpectedTurnID: activeTurnID(current), Session: current.ID, Message: prompt.Text, Contexts: prompt.Contexts, Attachments: attachments, FromUser: true, QueuedSteer: &prompt,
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
	s.admitCanonicalPrompt(w, r, session, localPrompt{SubmitTurn: req, mode: turnengine.InputMode(req.Mode, false)})
}

type localPrompt struct {
	protocol.SubmitTurn
	mode          turnengine.Mode
	parentVisible bool
}

func (s *Server) admitCanonicalPrompt(w http.ResponseWriter, r *http.Request, session storage.Session, req localPrompt) {
	if req.Mode == "queue" && rejectBotQueue(w, session) {
		return
	}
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

	if req.mode == turnengine.ImmediateMode {
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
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
	if r.Pattern == threadTurnRoute {
		writeJSON(w, response.HTTPStatus(), response)
		return
	}
	var canceled *protocol.Turn
	if turn.Action == turnengine.Replace && turn.Session.Turn != nil {
		prior := queueTurn(turn.Session, storage.QueuedMessage{ID: turn.Session.Turn.ID, SentAt: turn.Session.Turn.StartedAt}, "interrupted")
		canceled = &prior
	}
	writeJSON(w, response.HTTPStatus(), response.InputResult(cmp.Or(req.Mode, "steer"), "dispatched", canceled))
}

func submissionResponse(turn threads.Submission, waiting bool) protocol.TurnSubmission {
	steered := turn.Receipt != nil && turn.Receipt.Steered
	if steered {
		turn.Message.ID = turn.Receipt.TurnID
	}
	outcome := turnengine.Delivery{Steered: steered, Waiting: waiting, Queued: !turn.Message.Submitted}
	return queueTurn(turn.Session, turn.Message, outcome.Status()).Submission(turn.Replayed)
}

func (s *Server) steerCanonicalThread(w http.ResponseWriter, r *http.Request, session storage.Session) {
	var input protocol.AgentInput
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&input); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if r.Pattern == threadInputRoute {
		input.Text = cmp.Or(strings.TrimSpace(input.Message), input.Text)
	}
	if err := input.Normalize(); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	s.admitCanonicalPrompt(w, r, session, localPrompt{SubmitTurn: input.SubmitTurn, mode: turnengine.InputMode(input.Mode, true)})
}

func activeTurnID(session storage.Session) string {
	if session.Turn == nil {
		return ""
	}
	return session.Turn.ID
}

func (s *Server) decideControl(session storage.Session, input storage.TurnInput) (storage.TurnDecision, error) {
	if store, ok := s.Store.(storage.ThreadTurnQueue); ok {
		return store.DecideTurn(session.ID, input)
	}
	current, err := s.Store.LoadSession(session.ID)
	return storage.TurnDecision{Session: current, Action: current.DecideTurn(input)}, err
}

func (s *Server) admitCanonicalTurn(w http.ResponseWriter, r *http.Request, session storage.Session, message storage.QueuedMessage, req localPrompt) (turn threads.Submission, admitted bool) {
	store, ok := s.Store.(storage.ThreadTurnQueue)
	if !ok {
		writeError(w, http.StatusServiceUnavailable, errors.New("canonical turn storage is unavailable"))
		return turn, false
	}
	id := session.ID
	strict := r.Pattern != threadTurnRoute
	candidate, err := threads.NewSubmission(s.Store.NewSessionID(), message, req.ThreadPrompt)
	if err != nil {
		writeSubmissionError(w, err)
		return turn, false
	}
	unlock := s.lockSession(promptAdmissionKey(id))
	defer func() {
		unlock()
		if s.ACP != nil && !turn.Waiting() {
			s.drainQueueSoon(id)
		}
	}()
	input := storage.TurnInput{
		Command: turnengine.Command{Mode: req.mode, ExpectedID: activeTurnID(session)},
		Receipt: candidate.Receipt, PlanRequested: req.PlanRequested,
		CanSteer: s.ACP != nil && !req.GoalRequested && len(req.Images) == 0 && len(req.AttachmentIDs) == 0 && s.ACP.CanSteer(id),
	}
	turn, err = candidate.Prepare(store, id, input)
	if err != nil {
		writeSubmissionError(w, err)
		return turn, false
	}
	if turn.Replayed {
		return turn, true
	}
	if strict {
		found, err := storage.HasInputMessageReceipt(s.Store, id, storage.InputMessageReceipts(message.ClientRequestID, message.Contexts))
		if err != nil {
			writeSubmissionError(w, err)
			return turn, false
		}
		if found {
			writeJSON(w, http.StatusOK, map[string]bool{"replayed": true})
			return turn, false
		}
	}
	if turn.Action == turnengine.Conflict {
		writeError(w, http.StatusConflict, acp.ErrSteeringUnsupported)
		return turn, false
	}
	staged, err := s.stageCanonicalImages(id, &turn.Message, req.Images)
	defer func() {
		if !admitted {
			removeStagedAttachments(staged)
		}
	}()
	if err != nil {
		writeSubmissionError(w, err)
		return turn, false
	}
	bot := turn.Session.SourceType == storage.SourceBot
	directStart := turn.Action == turnengine.Start && (bot || strict && input.Command.Mode != turnengine.QueueMode)
	if directStart || turn.Action == turnengine.Steer || turn.Action == turnengine.Replace {
		err = s.sendCanonicalInput(r, turn, req.parentVisible)
		if err == nil {
			s.publishMessagesChanged(id)
			return turn, true
		}
		var invalid queueInputError
		if errors.As(err, &invalid) {
			writeQueueError(w, err)
			return turn, false
		}
		if bot || strict || !errors.Is(err, acp.ErrSteeringUnsupported) {
			writeError(w, http.StatusConflict, acpSendError(turn.Session, err))
			return turn, false
		}
		input.CanSteer = false
		turn, err = candidate.Prepare(store, id, input)
		if err != nil {
			writeSubmissionError(w, err)
			return turn, false
		}
		if turn.Replayed {
			return turn, true
		}
	}
	turn.Message.Submitted = input.Command.Mode != turnengine.QueueMode
	defer s.lockSession(id)()
	turn.Session, err = s.appendQueuedMessage(turn.Session, turn.Message, input)
	if err != nil {
		writeSubmissionError(w, err)
		return turn, false
	}
	return turn, true
}

func (s *Server) sendCanonicalInput(r *http.Request, turn threads.Submission, parentVisible bool) error {
	if s.ACP == nil {
		return acp.ErrSteeringUnsupported
	}
	message := turn.Message
	session := turn.Session
	attachments, err := s.ResolveAttachments(session.ID, message.AttachmentIDs)
	if err != nil {
		return queueInputError{err.Error()}
	}
	ctx, cancel := serverACPBootstrapContextFrom(r.Context())
	defer cancel()
	if err := s.ensureManagedWorktree(ctx, session); err != nil {
		return err
	}
	send := s.ACP.Steer
	switch turn.Action {
	case turnengine.Replace:
		send = s.ACP.Interrupt
	case turnengine.Start:
		send = s.ACP.Send
		if session.Title == "" {
			s.TitleThread(session, message.Text)
		}
	}
	_, err = send(ctx, acp.SendRequest{
		Completion: acp.CompletionAsync, Session: session.ID, ExpectedTurnID: activeTurnID(session), Message: message.Text, Contexts: message.Contexts, Attachments: attachments,
		PlanRequested: message.PlanRequested, GoalRequested: message.GoalRequested, FromUser: true, ParentVisible: parentVisible,
		ClientRequestID: message.ClientRequestID, Receipt: turn.Receipt,
	})
	return err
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
