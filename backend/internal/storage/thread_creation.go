package storage

import (
	"context"
	"errors"
	"time"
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

type ThreadTurn struct {
	ID              string    `json:"id"`
	ThreadID        string    `json:"thread_id"`
	ActorUserID     string    `json:"actor_user_id"`
	ClientRequestID string    `json:"client_request_id"`
	Status          string    `json:"status"`
	TurnEpoch       int64     `json:"turn_epoch"`
	CreatedAt       time.Time `json:"created_at"`
}

var ErrTurnRequestConflict = errors.New("turn request ID was already used with a different request")

type TurnReceipt struct {
	Fingerprint string
	TurnID      string
	RequestID   string
	CreatedAt   time.Time
}

type QueueUpdate struct {
	Before    []QueuedMessage
	After     []QueuedMessage
	Attention time.Time
	Receipt   *TurnReceipt
}

type ThreadTurnQueue interface {
	SaveSessionQueue(string, QueueUpdate) error
	LoadTurnReceipt(threadID, requestID string) (TurnReceipt, bool, error)
}
