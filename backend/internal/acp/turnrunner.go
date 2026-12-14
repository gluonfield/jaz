package acp

import (
	"cmp"
	"context"
	"errors"
	"fmt"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/turnrunner"
	"github.com/gluonfield/jaz/turnengine"
)

var _ turnrunner.Runner = (*Manager)(nil)

func (m *Manager) StartTurn(ctx context.Context, req turnrunner.TurnRequest) (turnrunner.TurnResult, error) {
	if req.ThreadID == "" {
		return turnrunner.TurnResult{}, turnrunner.ErrThreadNotFound
	}
	if !storage.HasMessageContent(req.Message, req.Contexts, req.Attachments) {
		return turnrunner.TurnResult{}, turnrunner.ErrEmptyMessage
	}
	job, err := m.Send(ctx, sendRequestFromTurn(req))
	if err != nil {
		return turnrunner.TurnResult{}, mapTurnError(err)
	}
	return turnrunner.TurnResult{
		ThreadID:    job.ID,
		State:       job.State,
		Disposition: turnrunner.DispositionStarted,
	}, nil
}

func (m *Manager) SteerOrQueue(ctx context.Context, req turnrunner.TurnRequest) (turnrunner.TurnResult, error) {
	if req.ThreadID == "" {
		return turnrunner.TurnResult{}, turnrunner.ErrThreadNotFound
	}
	if !storage.HasMessageContent(req.Message, req.Contexts, req.Attachments) {
		return turnrunner.TurnResult{}, turnrunner.ErrEmptyMessage
	}
	behavior := inputSteer
	if req.Interrupt {
		behavior = inputSendNow
	}
	job, disposition, err := m.inputOutcome(ctx, sendRequestFromTurn(req), behavior)
	if err != nil {
		return turnrunner.TurnResult{}, mapTurnError(err)
	}
	return turnrunner.TurnResult{
		ThreadID:    job.ID,
		State:       job.State,
		Disposition: disposition,
	}, nil
}

func (m *Manager) CancelTurn(ctx context.Context, req turnrunner.CancelRequest) (turnrunner.TurnResult, error) {
	if req.ThreadID == "" {
		return turnrunner.TurnResult{}, turnrunner.ErrThreadNotFound
	}
	var done <-chan struct{}
	if req.TurnID != "" {
		job, err := m.job(req.ThreadID)
		if err != nil {
			return turnrunner.TurnResult{}, nil
		}
		job.mu.RLock()
		var state turnengine.State
		if job.turn != nil {
			state.ActiveID, done = job.turn.id, job.turn.done
		}
		job.mu.RUnlock()
		if state.Decide(turnengine.Command{Mode: "cancel", ExpectedID: req.TurnID}) != turnengine.Stop {
			return turnrunner.TurnResult{}, nil
		}
	}
	job, err := m.cancel(ctx, req.ThreadID, cmp.Or(req.Origin, "unknown"), done)
	if err == nil && job.ID == "" {
		return turnrunner.TurnResult{}, nil
	}
	if err != nil {
		return turnrunner.TurnResult{}, mapTurnError(err)
	}
	return turnrunner.TurnResult{
		ThreadID:    job.ID,
		State:       job.State,
		TurnID:      req.TurnID,
		Disposition: turnrunner.DispositionCancelled,
	}, nil
}

func sendRequestFromTurn(req turnrunner.TurnRequest) SendRequest {
	return SendRequest{
		Session:       req.ThreadID,
		Message:       req.Message,
		Contexts:      req.Contexts,
		Attachments:   req.Attachments,
		Completion:    CompletionAsync,
		PlanRequested: req.PlanRequested,
		GoalRequested: req.GoalRequested,
		ParentVisible: req.ParentVisible,
		FromUser:      req.FromUser,
		From:          req.From,
		Commitment:    req.Commitment,
	}
}

func mapTurnError(err error) error {
	var active *turnInProgressError
	if errors.As(err, &active) {
		return fmt.Errorf("%w: %v", turnrunner.ErrTurnInProgress, err)
	}
	if errors.Is(err, storage.ErrSessionNotFound) {
		return fmt.Errorf("%w: %v", turnrunner.ErrThreadNotFound, err)
	}
	return err
}
