package acp

import (
	"context"
	"fmt"
	"time"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/jaz/backend/internal/goal"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

// Cancel asks the agent to stop the current turn and tears down an agent that
// ignores the protocol cancellation deadline.
func (m *Manager) Cancel(ctx context.Context, ref string) (Job, error) {
	return m.cancel(ctx, ref, "unknown", nil)
}

// Stop records the user's decision to abandon this task, including after
// its question's tool waiter has already been removed.
func (m *Manager) Stop(ctx context.Context, ref string) (Job, error) {
	return m.cancel(ctx, ref, "user_stop", nil)
}

func (m *Manager) cancel(ctx context.Context, ref, origin string, replacing <-chan struct{}) (Job, error) {
	job, err := m.job(ref)
	if err != nil {
		if replacing != nil {
			return Job{}, nil
		}
		return m.cancelStored(ref, origin)
	}
	if origin == "user_stop" {
		if err := m.cancelQuestions(job.ID, origin); err != nil {
			return Job{}, err
		}
	}
	if replacing == nil && m.clearGoalOnCancel(job) {
		m.publishGoalClear(job)
	}
	reason := StopReasonCancelled
	if origin == "park" {
		reason = StopReasonParked
	}
	running, done := job.requestTurnCancel(reason, replacing)
	if replacing != nil && !running {
		return job.Snapshot(), nil
	}
	event := EventFromJob(job.Snapshot())
	event.Origin = origin
	m.publishOrderedACPEvents(job.eventView(), sessionevents.Event{
		SessionID: job.ID, Type: "acp", ACP: event,
	})
	m.log.Info("acp cancel requested", "session", job.ID, "agent", job.ACPAgent, "running", running)
	// A local agent's turn, or a turn waiting to retry a failed prompt, stops
	// through its own cancel; no prompt of it is with the agent.
	if cancel := job.turnCancel(); cancel != nil {
		cancel()
	} else if peer := m.peer(job.ID); peer != nil {
		// An agent drops a cancel that arrives before the prompt it stops.
		_ = job.waitFirstPromptSent(ctx)
		if err := peer.Notify(ctx, acpschema.AgentMethodSessionCancel, acpschema.CancelNotification{
			SessionID: acpschema.SessionID(job.ACPSession),
		}); err != nil {
			m.log.Warn("acp cancel notify failed", "session", job.ID, "error", err)
		}
	}
	if !running || done == nil {
		return job.Snapshot(), nil
	}
	select {
	case <-done:
		m.log.Info("acp turn cancelled", "session", job.ID)
	case <-time.After(5 * time.Second):
		m.log.Warn("acp agent ignored cancel, tearing down process", "session", job.ID)
		m.teardown(job.ID)
		job.mu.RLock()
		stillRunning := job.State == StateRunning || job.State == StateStarting
		job.mu.RUnlock()
		if stillRunning {
			if requested, ok := job.cancelReason(); ok {
				reason = requested
			}
			job.setState(stoppedTurnState(reason), reason, "")
			m.publishACPStatus(job.eventView())
		}
	case <-ctx.Done():
	}
	return job.Snapshot(), nil
}

func stoppedTurnState(reason string) string {
	if reason == StopReasonParked {
		return StateIdle
	}
	return StateCancelled
}

func (m *Manager) clearGoalOnCancel(job *jobState) bool {
	job.mu.RLock()
	turnRequested := job.turn != nil && job.turn.goalRequested
	job.mu.RUnlock()
	if turnRequested {
		return true
	}
	session, err := m.store.LoadSession(job.ID)
	return err == nil && goal.Active(session.Goal)
}

func (m *Manager) cancelStored(ref, origin string) (Job, error) {
	session, err := m.store.LoadSession(ref)
	if err != nil {
		return Job{}, fmt.Errorf("session not found: %s", ref)
	}
	if origin == "user_stop" {
		if err := m.cancelQuestions(session.ID, origin); err != nil {
			return Job{}, err
		}
	}
	m.log.Info("cancel for inactive session", "session", session.ID)
	now := time.Now().UTC()
	session.Status = storage.StatusIdle
	session.Error = ""
	session.UpdatedAt = now
	if err := m.store.SaveSession(session); err != nil {
		return Job{}, err
	}
	agentName, acpSessionID, cwd := "", "", ""
	if session.RuntimeRef != nil {
		agentName = session.RuntimeRef.Agent
		acpSessionID = session.RuntimeRef.SessionID
		cwd = session.RuntimeRef.Cwd
	}
	cancelled := Job{
		ID: session.ID, Slug: session.Slug, Title: session.Title, ParentID: session.ParentID,
		ACPAgent: agentName, ACPSession: acpSessionID, Cwd: cwd,
		ModelProvider: session.ModelProvider, Model: session.Model, ReasoningEffort: session.ReasoningEffort,
		State: StateCancelled, StopReason: StopReasonCancelled,
		CreatedAt: session.CreatedAt, UpdatedAt: now, LastEventAt: now,
	}
	event := EventFromJob(cancelled)
	event.Origin = origin
	events := []sessionevents.Event{{
		SessionID: session.ID,
		Type:      "acp",
		ACP:       event,
	}}
	if goal.Active(session.Goal) {
		events = append(events, sessionevents.Event{
			SessionID: session.ID,
			Type:      sessionevents.TypeGoalClear,
			At:        now,
		})
	}
	m.publishOrderedACPEvents(eventViewFromJob(cancelled), events...)
	return cancelled, nil
}
