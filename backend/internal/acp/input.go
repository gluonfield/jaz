package acp

import (
	"context"
	"errors"
	"fmt"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/turnrunner"
)

type inputBehavior int

const (
	inputSteer inputBehavior = iota
	inputSendNow
	inputInterrupt
)

func (m *Manager) Input(ctx context.Context, req SteerRequest) (Job, error) {
	job, _, err := m.inputOutcome(ctx, req, inputSteer)
	return job, err
}

func (m *Manager) SendNow(ctx context.Context, req SendRequest) (Job, error) {
	job, _, err := m.inputOutcome(ctx, req, inputSendNow)
	return job, err
}

func (m *Manager) Interrupt(ctx context.Context, req SendRequest) (Job, error) {
	job, _, err := m.inputOutcome(ctx, req, inputInterrupt)
	return job, err
}

func (m *Manager) inputOutcome(ctx context.Context, req SendRequest, behavior inputBehavior) (Job, turnrunner.Disposition, error) {
	req.Completion = CompletionAsync
	if req.Commitment != 0 {
		if err := m.store.LinkCommitmentThread(req.From, req.Session, req.Commitment); err != nil {
			return Job{}, "", err
		}
	}
	session, err := m.store.LoadSession(req.Session)
	if err != nil {
		return Job{}, "", err
	}
	req.Session = session.ID
	// Card answers already hold the request lock through admission.
	if req.questionAnswer == "" {
		defer m.inputLocks.Lock(session.ID)()
	}
	receipt := inputReceipt(req)
	if receipt.Type != "" {
		if voiceKey := storage.VoiceDelegationKey(req.Contexts); voiceKey != "" {
			if queueStore, ok := m.store.(storage.ThreadTurnQueue); ok {
				if _, found, err := queueStore.LoadTurnReceipt(session.ID, voiceKey); err != nil {
					return Job{}, "", err
				} else if found {
					status, statusErr := m.Status(session.ID)
					return status, turnrunner.DispositionStarted, statusErr
				}
			}
		}
		reader, ok := m.store.(storage.MessageRecordReader)
		if !ok {
			return Job{}, "", fmt.Errorf("identified input requires durable message records")
		}
		records, err := reader.LoadMessageRecords(session.ID)
		if err != nil {
			return Job{}, "", err
		}
		for _, record := range records {
			for _, block := range record.Blocks {
				if record.Role == "user" && block.Type == receipt.Type && block.ID == receipt.ID && block.RequestID == receipt.RequestID {
					// Persistence acknowledges admission, even when a crash left
					// provider dispatch uncertain. A retry must not dispatch again.
					status, statusErr := m.Status(session.ID)
					return status, turnrunner.DispositionStarted, statusErr
				}
			}
		}
	}
	if m.ThreadStarted != nil {
		m.ThreadStarted(session, req.Message)
	}
	interrupted := false
	cancelActive := func(done <-chan struct{}) error {
		if done == nil {
			return nil
		}
		if _, err := m.cancel(ctx, req.Session, "user_input", done); err != nil {
			return err
		}
		interrupted = true
		return nil
	}
	for {
		if err := ctx.Err(); err != nil {
			return Job{}, "", err
		}
		job, err := m.Send(ctx, req)
		var active *turnInProgressError
		if !errors.As(err, &active) {
			disposition := turnrunner.DispositionStarted
			if interrupted {
				disposition = turnrunner.DispositionInterrupted
			}
			return job, disposition, err
		}
		if behavior == inputInterrupt {
			if err := cancelActive(active.done); err != nil {
				return Job{}, "", err
			}
			continue
		}
		job, err = m.Steer(ctx, req)
		switch {
		case err == nil:
			return job, turnrunner.DispositionSteered, nil
		case errors.Is(err, errTurnEnded):
		case errors.Is(err, errPromptPending):
			// The message joins the turn once its next prompt reaches the
			// agent, or starts a new one if the turn ends first, even if the
			// caller, such as a voice call, has gone by then.
			ctx = context.WithoutCancel(ctx)
			if err := m.waitPromptSent(ctx, req.Session); err != nil {
				return Job{}, "", err
			}
		case behavior == inputSendNow && (errors.Is(err, ErrSteeringUnsupported) || errors.Is(err, errPlanChange)):
			if err := cancelActive(active.done); err != nil {
				return Job{}, "", err
			}
		default:
			return job, "", err
		}
	}
}

func inputReceipt(req SendRequest) storage.Block {
	if req.questionAnswer != "" {
		return storage.Block{Type: storage.BlockTypeQuestionAnswer, RequestID: req.questionAnswer}
	}
	for _, context := range storage.NormalizeMessageContexts(req.Contexts) {
		if context.Type == storage.ContextTypeVoice && context.ID != "" && context.RequestID != "" {
			return storage.Block{Type: storage.BlockTypeVoiceContext, ID: context.ID, RequestID: context.RequestID}
		}
	}
	return storage.Block{}
}

func (m *Manager) waitPromptSent(ctx context.Context, session string) error {
	job, err := m.job(session)
	if err != nil {
		return err
	}
	return job.waitFirstPromptSent(ctx)
}
