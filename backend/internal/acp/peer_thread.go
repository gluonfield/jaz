package acp

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
)

func (m *Manager) LiveThreadState(id string) string {
	if job := m.jobByID(id); job != nil {
		job.mu.RLock()
		defer job.mu.RUnlock()
		return job.State
	}
	return StateNotRunning
}

func (m *Manager) PrepareThreadPark(id string) func() {
	job := m.jobByID(id)
	if job == nil {
		return nil
	}
	turn := job.turnDone()
	if turn == nil {
		return nil
	}
	return func() {
		go func() {
			ctx, finish, err := m.beginLaunch(context.Background())
			if err != nil {
				return
			}
			defer finish()
			ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
			defer cancel()
			_, _ = m.cancel(ctx, id, "park", cancelTarget{done: turn})
		}()
	}
}

func (m *Manager) UnloadThread(ctx context.Context, id string) error {
	defer m.resumeLocks.Lock(id)()
	if _, err := m.Cancel(ctx, id); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	m.teardown(id)
	m.publishSessionChanged(id)
	return nil
}

func (m *Manager) SetIdleThreadModel(ctx context.Context, id string, choice SpawnRequest) error {
	session, err := m.store.LoadSession(id)
	if err != nil {
		return err
	}
	if session.RuntimeRef == nil {
		return errors.New("agent thread is unavailable")
	}
	if len(session.QueuedMessages) > 0 || session.Turn != nil {
		return errors.New("wait for the active or queued turn before changing models")
	}
	choice.ACPAgent = CanonicalAgentName(choice.ACPAgent)
	current := CanonicalAgentName(session.RuntimeRef.Agent)
	if choice.ACPAgent == "" {
		choice.ACPAgent = current
	}
	choice.Model = strings.TrimSpace(choice.Model)
	choice.ModelProvider = strings.TrimSpace(choice.ModelProvider)
	choice.ReasoningEffort = strings.TrimSpace(choice.ReasoningEffort)
	if choice.ACPAgent != current || (choice.ModelProvider != "" && choice.ModelProvider != session.ModelProvider) || agentPolicyForAgent(current).modelMetaKey != "" {
		if choice.ACPAgent == current && choice.ModelProvider == "" {
			choice.ModelProvider = requestedModelProvider(current, session.ModelProvider)
		}
		return m.switchAgent(ctx, id, choice)
	}
	return m.SetModel(ctx, id, choice.Model, choice.ReasoningEffort)
}

func (m *Manager) ResolveNextThreadModel(ctx context.Context, session storage.Session, choice SpawnRequest) (storage.AgentSelection, error) {
	current := CanonicalAgentName(session.RuntimeRef.Agent)
	choice.ACPAgent = CanonicalAgentName(choice.ACPAgent)
	if choice.ACPAgent == "" {
		choice.ACPAgent = current
	}
	if choice.ACPAgent == current && strings.TrimSpace(choice.ModelProvider) == "" {
		choice.ModelProvider = requestedModelProvider(current, session.ModelProvider)
	}
	return m.agentSelection(ctx, session, choice)
}

// RetireFinishedAgent clears the previous native session after turn completion
// commits a queued agent selection and before any successor is admitted.
func (m *Manager) RetireFinishedAgent(id string) {
	m.teardown(id)
}
