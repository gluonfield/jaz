package threads

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"slices"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/turnengine"
)

type SubmissionStore interface {
	storage.ThreadTurnQueue
	NewSessionID() string
	LoadSession(string) (storage.Session, error)
}

type Submission struct {
	Session  storage.Session
	Message  storage.QueuedMessage
	Replayed bool
	Receipt  *storage.TurnReceipt
}

func (turn Submission) Waiting() bool {
	return slices.ContainsFunc(turn.Session.QueuedMessages, func(message storage.QueuedMessage) bool {
		return message.ID == turn.Message.ID
	})
}

func NewSubmission(id string, message storage.QueuedMessage, prompt protocol.ThreadPrompt) (Submission, error) {
	voiceKey := storage.VoiceDelegationKey(message.Contexts)
	message.ClientRequestID = cmp.Or(message.ClientRequestID, voiceKey)
	turn := Submission{Message: message}
	turn.Message.ID = "turn-" + id
	turn.Message.SentAt = time.Now().UTC().Truncate(time.Millisecond)
	if message.ClientRequestID != "" {
		fingerprint, err := submissionFingerprint(message, prompt)
		if err != nil {
			return Submission{}, err
		}
		turn.Receipt = &storage.TurnReceipt{
			RequestID: message.ClientRequestID, VoiceKey: voiceKey, Fingerprint: fingerprint,
			TurnID: turn.Message.ID, CreatedAt: turn.Message.SentAt,
		}
	}
	return turn, nil
}

func PrepareSubmission(store SubmissionStore, id string, message storage.QueuedMessage, prompt protocol.ThreadPrompt) (Submission, error) {
	session, err := store.LoadSession(id)
	if err != nil {
		return Submission{}, err
	}
	turn, err := NewSubmission(store.NewSessionID(), message, prompt)
	if err != nil {
		return Submission{}, err
	}
	turn.Session = session
	request := turn.Receipt
	if request == nil {
		return turn, nil
	}
	var receipts []turnengine.Receipt[storage.TurnReceipt]
	for _, key := range storage.TurnRequestKeys(request.RequestID, request.VoiceKey) {
		r, found, err := store.LoadTurnReceipt(session.ID, key)
		if err != nil {
			return Submission{}, err
		}
		if found {
			receipts = append(receipts, turnengine.Receipt[storage.TurnReceipt]{Key: r, Fingerprint: r.Fingerprint, Steered: r.Steered, Discarded: r.Discarded})
		}
	}
	prior, decision := turnengine.Resolve(receipts, request.Fingerprint)
	switch decision {
	case turnengine.Conflict:
		return Submission{}, storage.ErrTurnRequestConflict
	case turnengine.Replay:
		return turn.Replay(prior.Key), nil
	}
	if queued, waiting := storage.QueuedVoiceInput(session.QueuedMessages, request.VoiceKey); waiting {
		if queued.Text != message.Text || queued.PlanRequested != message.PlanRequested {
			return Submission{}, storage.ErrTurnRequestConflict
		}
		return Submission{Session: session, Message: queued, Replayed: true}, nil
	}
	return turn, nil
}

func (turn Submission) Replay(prior storage.TurnReceipt) Submission {
	turn.Replayed = true
	turn.Receipt = &prior
	turn.Message.ID = prior.TurnID
	turn.Message.ClientRequestID = prior.RequestID
	turn.Message.SentAt = prior.CreatedAt
	for _, waiting := range turn.Session.QueuedMessages {
		if waiting.ID == prior.TurnID {
			turn.Message = waiting
			break
		}
	}
	return turn
}

func submissionFingerprint(message storage.QueuedMessage, prompt protocol.ThreadPrompt) (string, error) {
	var payload any = prompt
	if message.CloudLocal != nil {
		message.ClientRequestID = ""
		message.Submitted = false
		payload = message
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	hash := sha256.Sum256(raw)
	return hex.EncodeToString(hash[:]), nil
}
