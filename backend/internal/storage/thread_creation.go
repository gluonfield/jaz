package storage

import (
	"context"
	"errors"
	"time"

	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/turnengine"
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
	Mutation  *protocol.QueueMutation
	Input     *TurnInput
	Before    []QueuedMessage
	After     []QueuedMessage
	Attention time.Time
	Receipt   *TurnReceipt
	DiscardID string
}

type TurnControls interface {
	DecideTurn(string, TurnInput) (TurnDecision, error)
	SaveSessionQueue(string, QueueUpdate) error
}

type ThreadTurnQueue interface {
	TurnControls
	LoadTurnReceipt(threadID, requestID string) (TurnReceipt, bool, error)
}

type TurnInput struct {
	Command       turnengine.Command
	Receipt       *TurnReceipt
	CanSteer      bool
	PlanRequested bool
}

type TurnDecision struct {
	Session Session
	Action  turnengine.Action
	Prior   *TurnReceipt
}

func (session Session) ActiveTurnID() string {
	if session.Status != StatusRunning || session.Turn == nil {
		return ""
	}
	return session.Turn.ID
}

func (session Session) DecideTurn(input TurnInput) turnengine.Action {
	cmd := input.Command
	_, waiting := NextQueuedPrompt(session.QueuedMessages)
	state := turnengine.State{ActiveID: session.ActiveTurnID(), Waiting: waiting || session.Status == StatusRunning}
	if state.ActiveID != "" {
		state.CanSteer = input.CanSteer && (!input.PlanRequested || session.Turn.PlanRequested)
	}
	if cmd.Mode == turnengine.PromoteMode {
		_, public := SplitQueuedMessages(session.QueuedMessages)
		state.Queue = queueIDs(public)
	}
	if session.SourceType == SourceBot && cmd.Mode == turnengine.SendMode {
		cmd.Mode = turnengine.ImmediateMode
		cmd.ExpectedID = state.ActiveID
	}
	return state.Decide(cmd)
}
