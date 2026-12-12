package server

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/cloudlocal"
	sessionsapi "github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type canonicalQueuedTurn struct {
	storage.ThreadTurn
	Message storage.QueuedMessage `json:"message"`
}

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

func (s *Server) writeCanonicalQueue(w http.ResponseWriter, session storage.Session) {
	canSteer := s.ACP != nil && s.ACP.CanSteer(session.ID)
	if session.SourceType == storage.SourceCloudLocalExec {
		session.ID = session.SourceID
	}
	queue := make([]canonicalQueuedTurn, 0, len(session.QueuedMessages))
	for _, message := range storage.PublicQueuedMessages(session.QueuedMessages) {
		queue = append(queue, canonicalQueuedTurn{queueTurn(session, message, "queued"), message})
	}
	writeJSON(w, http.StatusOK, map[string]any{"queue": queue, "can_steer": canSteer})
}

func (s *Server) mutateCanonicalQueue(w http.ResponseWriter, r *http.Request, session storage.Session) {
	var req queueRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	switch req.Op {
	case "steer":
		s.steerCanonicalQueue(w, r, session, strings.TrimSpace(req.ID))
		return
	case "edit", "delete":
		if strings.TrimSpace(req.ID) == "" || (req.Op == "edit" && strings.TrimSpace(req.Message.Text) == "") {
			writeError(w, http.StatusBadRequest, fmt.Errorf("queue ID and edit text are required"))
			return
		}
	case "reorder":
		if req.IDs == nil {
			writeError(w, http.StatusBadRequest, fmt.Errorf("queue IDs are required"))
			return
		}
	default:
		writeError(w, http.StatusBadRequest, fmt.Errorf("unknown queue operation %q", req.Op))
		return
	}
	updated, err := s.updateSessionQueue(session.ID, req)
	switch {
	case errors.Is(err, errQueueItemMissing):
		writeError(w, http.StatusNotFound, err)
	case errors.Is(err, storage.ErrQueueChanged):
		writeError(w, http.StatusConflict, err)
	case err != nil:
		writeQueueError(w, err)
	default:
		s.writeCanonicalQueue(w, updated)
	}
}

func (s *Server) steerCanonicalQueue(w http.ResponseWriter, r *http.Request, session storage.Session, id string) {
	if id == "" {
		writeError(w, http.StatusBadRequest, fmt.Errorf("queue ID is required"))
		return
	}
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
		s.writeCanonicalQueue(w, current)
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
	if prompt.CloudLocal != nil {
		input.InputEvent = cloudlocal.InputEvent(cloudLocalRequest(prompt))
	}
	_, err = s.ACP.Steer(r.Context(), input)
	switch {
	case err == nil:
		s.publishQueueUpdated(current.ID)
		w.WriteHeader(http.StatusAccepted)
	case errors.Is(err, acp.ErrSteeringUnsupported), errors.Is(err, storage.ErrQueueChanged):
		fresh, loadErr := s.Store.LoadSession(current.ID)
		if loadErr != nil {
			writeError(w, http.StatusInternalServerError, loadErr)
			return
		}
		s.writeCanonicalQueue(w, fresh)
	default:
		writeError(w, http.StatusConflict, err)
	}
}

type canonicalTurnRequest struct {
	sessionsapi.ThreadPrompt
	ClientRequestID string `json:"client_request_id,omitempty"`
	ExecutorTarget  string `json:"executor_target,omitempty"`
	MachineID       string `json:"machine_id,omitempty"`
	Uploads         []struct {
		Path string `json:"path"`
	} `json:"uploads,omitempty"`
}

func (s *Server) submitCanonicalTurn(w http.ResponseWriter, r *http.Request, session storage.Session) {
	var req canonicalTurnRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 24<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	s.admitCanonicalPrompt(w, session, req)
}

func (s *Server) admitCanonicalPrompt(w http.ResponseWriter, session storage.Session, req canonicalTurnRequest) {
	if req.ExecutorTarget != "" || req.MachineID != "" || len(req.Uploads) > 0 {
		writeError(w, http.StatusBadRequest, fmt.Errorf("Cloud turn options require a Cloud thread"))
		return
	}
	message, err := queuedCanonicalPrompt(req.ThreadPrompt)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	store, ok := s.Store.(storage.ThreadTurnQueue)
	if !ok {
		writeError(w, http.StatusServiceUnavailable, errors.New("canonical turn storage is unavailable"))
		return
	}
	message.ClientRequestID = strings.TrimSpace(req.ClientRequestID)
	accepted, err := s.admitCanonicalTurn(store, session.ID, message, req.ThreadPrompt, req.Images, false)
	if errors.Is(err, storage.ErrTurnRequestConflict) || errors.Is(err, storage.ErrQueueChanged) {
		writeError(w, http.StatusConflict, err)
		return
	}
	if err != nil {
		writeQueueError(w, err)
		return
	}

	status := http.StatusAccepted
	state := "queued"
	queued := slices.ContainsFunc(accepted.session.QueuedMessages, func(message storage.QueuedMessage) bool {
		return message.ID == accepted.message.ID
	})
	if accepted.replayed {
		status = http.StatusOK
		if queued && s.canStartQueuedTurn(accepted.session) {
			queued = s.drainQueueSoon(session.ID) != accepted.message.ID
		}
	} else if s.announceQueueMutation(accepted.session) == accepted.message.ID {
		status = http.StatusCreated
		queued = false
	}
	if !queued {
		state = "submitted"
		if status == http.StatusCreated {
			state = "running"
		}
	}
	writeJSON(w, status, struct {
		Turn     storage.ThreadTurn `json:"turn"`
		Replayed bool               `json:"replayed"`
		Queued   bool               `json:"queued"`
	}{Turn: queueTurn(accepted.session, accepted.message, state), Replayed: accepted.replayed, Queued: queued})
}

type acceptedTurn struct {
	session  storage.Session
	message  storage.QueuedMessage
	replayed bool
}

func fingerprintJSON(payload any) (string, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	hash := sha256.Sum256(raw)
	return hex.EncodeToString(hash[:]), nil
}

func matchesFingerprint(stored, primary string, compat []string) bool {
	return stored == primary || slices.Contains(compat, stored)
}

func (s *Server) admitCanonicalTurn(store storage.ThreadTurnQueue, id string, message storage.QueuedMessage, payload any, images []sessionsapi.InlineImage, first bool, compatPayloads ...any) (acceptedTurn, error) {
	unlock := s.lockSession(id)
	defer unlock()

	session, err := s.Store.LoadSession(id)
	if err != nil {
		return acceptedTurn{}, err
	}
	message.SentAt = time.Now().UTC().Truncate(time.Millisecond)
	message.ID = "turn-" + s.Store.NewSessionID()
	voiceKey := storage.VoiceDelegationKey(message.Contexts)
	var (
		fingerprint        string
		compatFingerprints []string
	)
	if message.ClientRequestID != "" || voiceKey != "" {
		fingerprint, err = fingerprintJSON(payload)
		if err != nil {
			return acceptedTurn{}, err
		}
		for _, compat := range compatPayloads {
			if compat == nil {
				continue
			}
			fp, err := fingerprintJSON(compat)
			if err != nil {
				return acceptedTurn{}, err
			}
			if fp != fingerprint {
				compatFingerprints = append(compatFingerprints, fp)
			}
		}
	}
	if priorQueued, ok := findQueuedByVoiceKey(session.QueuedMessages, voiceKey); ok {
		priorReceiptKey := cmp.Or(priorQueued.ClientRequestID, voiceKey)
		if priorReceiptKey != "" {
			priorReceipt, found, err := store.LoadTurnReceipt(id, priorReceiptKey)
			if err != nil {
				return acceptedTurn{}, err
			}
			if found {
				if !matchesFingerprint(priorReceipt.Fingerprint, fingerprint, compatFingerprints) {
					return acceptedTurn{}, storage.ErrTurnRequestConflict
				}
				return acceptedTurn{session: session, message: priorQueued, replayed: true}, nil
			}
		}
		if priorQueued.Text != message.Text || priorQueued.PlanRequested != message.PlanRequested {
			return acceptedTurn{}, storage.ErrTurnRequestConflict
		}
		return acceptedTurn{session: session, message: priorQueued, replayed: true}, nil
	}
	var receipt *storage.TurnReceipt
	if receiptKey := cmp.Or(message.ClientRequestID, voiceKey); receiptKey != "" {
		prior, found, err := store.LoadTurnReceipt(id, receiptKey)
		if err != nil {
			return acceptedTurn{}, err
		}
		if !found && voiceKey != "" && voiceKey != receiptKey {
			prior, found, err = store.LoadTurnReceipt(id, voiceKey)
			if err != nil {
				return acceptedTurn{}, err
			}
		}
		if found {
			if !matchesFingerprint(prior.Fingerprint, fingerprint, compatFingerprints) {
				return acceptedTurn{}, storage.ErrTurnRequestConflict
			}
			message.ID = prior.TurnID
			message.SentAt = prior.CreatedAt
			return acceptedTurn{session: session, message: message, replayed: true}, nil
		}
		receipt = &storage.TurnReceipt{
			TurnID: message.ID, RequestID: receiptKey, Fingerprint: fingerprint, CreatedAt: message.SentAt,
		}
	}
	if message.CloudLocal != nil && cloudLocalQueueFull(session.QueuedMessages, message.CloudLocal) {
		return acceptedTurn{}, errCloudLocalQueueFull
	}
	staged, err := s.stageCanonicalImages(id, &message, images)
	if err == nil {
		var updated storage.Session
		updated, err = s.saveQueueMutation(session, queueRequest{Op: "append", Message: message, first: first}, receipt)
		if err == nil {
			return acceptedTurn{session: updated, message: message}, nil
		}
	}
	removeStagedAttachments(staged)
	return acceptedTurn{}, err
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
