package acp

import (
	"cmp"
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
	return m.cancel(ctx, ref, "unknown", cancelTarget{})
}

// Stop records the user's decision to abandon this task, including after
// its question's tool waiter has already been removed.
func (m *Manager) Stop(ctx context.Context, ref string) (Job, error) {
	return m.cancel(ctx, ref, "user_stop", cancelTarget{})
}

func (m *Manager) cancel(ctx context.Context, ref, origin string, target cancelTarget) (Job, error) {
	job, err := m.job(ref)
	if err != nil {
		if target != (cancelTarget{}) {
			return Job{}, nil
		}
		return m.cancelStored(ref, origin)
	}
	running, done, err := m.signalCancel(ctx, job, origin, target)
	if err != nil || !running && target != (cancelTarget{}) {
		return Job{}, err
	}
	if !running || done == nil {
		return job.Snapshot(), nil
	}
	select {
	case <-done:
		m.log.Info("acp turn cancelled", "session", job.ID)
	case <-time.After(5 * time.Second):
		job.sendMu.Lock()
		defer job.sendMu.Unlock()
		if job.turnDone() != done {
			return job.Snapshot(), nil
		}
		m.log.Warn("acp agent ignored cancel, tearing down process", "session", job.ID)
		m.teardown(job.ID)
		job.mu.RLock()
		stillRunning := job.State == StateRunning || job.State == StateStarting
		job.mu.RUnlock()
		if stillRunning {
			reason, _ := job.cancelReason()
			reason = cmp.Or(reason, StopReasonCancelled)
			job.setState(stoppedTurnState(reason), reason, "")
			m.publishACPStatus(job.eventView())
		}
	case <-ctx.Done():
	}
	return job.Snapshot(), nil
}

func (m *Manager) signalCancel(ctx context.Context, job *jobState, origin string, target cancelTarget) (bool, chan struct{}, error) {
	// ACP cancellation targets a session. Keep the next send behind the notification.
	job.sendMu.Lock()
	defer job.sendMu.Unlock()
	reason := StopReasonCancelled
	if origin == "park" {
		reason = StopReasonParked
	}
	running, done := job.requestTurnCancel(reason, target)
	if !running && target != (cancelTarget{}) {
		return false, nil, nil
	}
	var err error
	if origin == "user_stop" {
		err = m.cancelQuestions(job.ID, origin)
	}
	if target.done == nil && m.clearGoalOnCancel(job) {
		if clearErr := m.clearGoal(job.ID, job); clearErr != nil {
			m.log.Error("clear goal failed", "session", job.ID, "error", clearErr)
		}
	}
	event := EventFromJob(job.Snapshot())
	event.Origin = origin
	m.publishOrderedACPEvents(job.eventView(), sessionevents.Event{
		SessionID: job.ID, Type: "acp", ACP: event,
	})
	m.log.Info("acp cancel requested", "session", job.ID, "agent", job.ACPAgent, "running", running)
	// A turn waiting to retry stops locally. The agent has no active prompt.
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
	return running, done, err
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
