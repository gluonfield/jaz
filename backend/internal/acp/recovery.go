package acp

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

// interruptedTurnContinuation goes on with a turn whose prompt the agent
// already holds, after a restart or a provider failure stopped it.
const interruptedTurnContinuation = "Continue from where you left off."

func (m *Manager) ResumeInterruptedTurn(ctx context.Context, sessionID string) error {
	if err := m.store.CheckTaskAdmission(sessionID); err != nil {
		return err
	}
	session, err := m.store.LoadSession(sessionID)
	if err != nil {
		return err
	}
	unsent := session.Turn != nil && session.Turn.Prompt != nil && session.Turn.Prompt.State == ""
	if session.Turn != nil && session.Turn.ActiveOperation != ActiveOperationCompact &&
		session.Turn.Prompt != nil && session.Turn.Prompt.State == storage.PromptSending {
		return storage.ErrPromptUnconfirmed
	}
	if session.RuntimeRef == nil || (session.RuntimeRef.SessionID == "" && !unsent && !m.configuredLocal(session.RuntimeRef.Agent)) {
		return fmt.Errorf("cannot resume interrupted turn: provider session id is missing")
	}
	req := SendRequest{Session: sessionID, Message: interruptedTurnContinuation, Completion: CompletionAsync}
	opts := sendOptions{transcript: sendTranscriptHidden, continuing: !unsent}
	if session.Turn != nil {
		compacting := session.Turn.ActiveOperation == ActiveOperationCompact
		// A compaction is redone unless messages steered into it wait. Those
		// are sent alone instead: the agent compacts by itself when it must.
		if compacting && len(session.Turn.Steers) == 0 {
			_, err := m.Compact(ctx, CompactRequest{Session: sessionID})
			return err
		}
		req.PlanRequested = session.Turn.PlanRequested
		req.GoalRequested = session.Turn.GoalRequested
		req.ParentVisible = session.Turn.ParentVisible
		if req.ParentVisible && !session.Turn.NotifyParent {
			req.Completion = CompletionInline
		}
		opts.allowSilence = session.Turn.AllowSilence
		opts.output = session.Turn.Output
		opts.owes = session.Turn.Owes
		req.ParentOutput = session.Turn.ParentOutput
		opts.retries = session.Turn.Retries
		if !compacting {
			opts.continuationOf = session.Turn.ContinuationOf
			if opts.continuationOf.IsZero() && session.Turn.Prompt != nil && session.Turn.Prompt.State == storage.PromptConfirmed {
				opts.continuationOf = session.Turn.StartedAt
			}
		}
		queued := session.Turn.Steers
		journaled := func(input storage.TurnPrompt) bool {
			return input.Input != nil || input.ProviderBlocks != nil
		}
		journaledSteers := slices.ContainsFunc(queued, journaled)
		if unsent && (journaled(*session.Turn.Prompt) || journaledSteers) {
			opts.frozenPrompt = session.Turn.Prompt
		}
		if opts.frozenPrompt != nil || journaledSteers {
			if compacting {
				opts.frozenPrompt = &queued[0]
				queued = queued[1:]
			}
			opts.frozenSteers = queued
			opts.continuing = true
		}
		if opts.frozenPrompt != nil {
			req.Message = opts.frozenPrompt.Message
			req.Attachments = opts.frozenPrompt.Attachments
		} else if len(opts.frozenSteers) == 0 {
			// Turns stored before the input journal used one continuation for
			// the original displayed text and any untaken steers.
			var parts []string
			switch {
			case compacting:
			case unsent:
				parts = []string{session.Turn.Prompt.Message}
				req.Attachments = session.Turn.Prompt.Attachments
			default:
				parts = []string{interruptedTurnContinuation}
			}
			for _, steer := range queued {
				parts = append(parts, steer.Message)
				req.Attachments = append(req.Attachments, steer.Attachments...)
			}
			req.Message = strings.Join(parts, "\n\n")
		}
	}
	_, err = m.send(ctx, req, opts)
	return err
}
