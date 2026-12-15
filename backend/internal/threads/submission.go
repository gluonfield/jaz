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
)

type Submission struct {
	storage.TurnDecision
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
		fingerprint, err := submissionFingerprint(prompt)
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

func (turn Submission) Prepare(store storage.ThreadTurnQueue, id string, input storage.TurnInput) (Submission, error) {
	decision, err := store.DecideTurn(id, input)
	if err != nil {
		return Submission{}, err
	}
	turn.TurnDecision = decision
	if decision.Prior != nil {
		return turn.Replay(*decision.Prior), nil
	}
	if turn.Receipt != nil {
		if queued, waiting := storage.QueuedVoiceInput(turn.Session.QueuedMessages, turn.Receipt.VoiceKey); waiting {
			if queued.Text != turn.Message.Text || queued.PlanRequested != turn.Message.PlanRequested {
				return Submission{}, storage.ErrTurnRequestConflict
			}
			turn.Message = queued
			turn.Replayed = true
		}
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

func submissionFingerprint(prompt protocol.ThreadPrompt) (string, error) {
	raw, err := json.Marshal(prompt)
	if err != nil {
		return "", err
	}
	hash := sha256.Sum256(raw)
	return hex.EncodeToString(hash[:]), nil
}
