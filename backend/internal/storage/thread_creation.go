package storage

import (
	"context"
	"errors"
	"time"

	"github.com/gluonfield/jaz/protocol"
)

var ErrThreadCreationConflict = errors.New("thread creation key was already used with a different request")

type ThreadCreation struct {
	Key         string
	ActorID     string
	Fingerprint string
	Opening     *QueuedMessage
}

type PreparedThreadStore interface {
	CreateThread(context.Context, CreateSession, ThreadCreation, func(*Session) error) (ThreadCreationResult, error)
}

type ThreadCreationResult struct {
	Session       Session
	OpeningTurnID string
	Replayed      bool
}

type ThreadTurn = protocol.Turn

var ErrTurnRequestConflict = errors.New("turn request ID was already used with a different request")

type TurnReceipt struct {
	Fingerprint string
	TurnID      string
	Steered     bool
	Discarded   bool
	RequestID   string
	VoiceKey    string
	CreatedAt   time.Time
}

type QueueUpdate struct {
	Before    []QueuedMessage
	After     []QueuedMessage
	Attention time.Time
	Receipt   *TurnReceipt
	DiscardID string
}

type ThreadTurnQueue interface {
	SaveSessionQueue(string, QueueUpdate) error
	LoadTurnReceipt(threadID, requestID string) (TurnReceipt, bool, error)
}
