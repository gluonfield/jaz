package acp

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

// SwitchAgent moves an idle ACP thread to another agent with that agent's
// default model and effort. The old agent's process is retired and the next
// turn starts a new native session, which keeps no memory of the earlier
// conversation while the Jaz transcript stays. An agent_switch event records
// the move, so resuming knows a fresh native session is intended.
func (m *Manager) SwitchAgent(ctx context.Context, sessionID, agent string) error {
	return m.switchAgent(ctx, sessionID, SpawnRequest{ACPAgent: agent})
}

func (m *Manager) switchAgent(ctx context.Context, sessionID string, choice SpawnRequest) error {
	defer m.resumeLocks.Lock(sessionID)()
	session, err := m.store.LoadSession(sessionID)
	if err != nil {
		return err
	}
	if session.Runtime != storage.RuntimeACP || session.RuntimeRef == nil {
		return fmt.Errorf("session %s is not acp-backed", sessionID)
	}
	agent := CanonicalAgentName(choice.ACPAgent)
	if agent == CanonicalAgentName(session.RuntimeRef.Agent) && choice.Model == "" {
		return nil
	}
	selection, err := m.agentSelection(ctx, session, choice)
	if err != nil {
		return err
	}
	choiceStore, ok := m.store.(storage.AgentSwitchStore)
	if !ok {
		return errors.New("agent switching requires transactional thread storage")
	}
	job := m.jobByID(sessionID)
	if job != nil && !job.retire() {
		return errors.New("wait for the agent to become idle before switching")
	}
	event, err := choiceStore.SwitchSessionAgent(sessioncontext.WithWorkspaceID(ctx, session.WorkspaceID), sessionID, selection)
	if err != nil {
		if job != nil {
			job.mu.Lock()
			job.retired = false
			job.mu.Unlock()
		}
		return err
	}
	m.teardown(sessionID)
	if m.Events != nil {
		m.Events.Publish(event)
	}
	m.publishSessionChanged(sessionID)
	m.log.Info("switched agent", "session", sessionID, "agent", selection.Agent)
	return nil
}

func (m *Manager) agentSelection(ctx context.Context, session storage.Session, choice SpawnRequest) (storage.AgentSelection, error) {
	choice.ACPAgent = CanonicalAgentName(choice.ACPAgent)
	choice.CloudCredentialProfileID = ""
	if session.RuntimeRef.CloudCredentialProfileID != "" {
		choice.CloudCredentialProfileID = "acp:" + choice.ACPAgent
	}
	choice.SourceType = session.SourceType
	choice.ArtifactSurface = session.RuntimeRef.ArtifactSurface
	choice.MCPServerPolicy = session.RuntimeRef.MCPServerPolicy
	req, cfg, effort, err := m.spawnConfig(ctx, choice)
	if err != nil {
		return storage.AgentSelection{}, err
	}
	ctx = sessioncontext.WithWorkspaceID(ctx, session.WorkspaceID)
	if _, err := m.cloudLaunchAuth(ctx, choice.CloudCredentialProfileID, 0); err != nil {
		return storage.AgentSelection{}, err
	}
	return storage.AgentSelection{
		Agent: req.ACPAgent, CredentialProfileID: choice.CloudCredentialProfileID,
		ModelProvider: sessionModelProvider(req.ACPAgent, cfg), Model: strings.TrimSpace(cfg.Model), ReasoningEffort: effort,
	}, nil
}

// SetModel keeps the native session. If it needs resuming, the new pick
// must take precedence even when the old model is no longer available.
func (m *Manager) SetModel(ctx context.Context, sessionID, model, effort string) error {
	job, cfg, err := m.prepareModelChange(ctx, sessionID, model, effort)
	if err != nil || job == nil {
		return err
	}
	job, err = m.acquireSessionProcess(ctx, job, &cfg)
	if err != nil {
		return err
	}
	defer job.release()
	policy := agentPolicyForAgent(job.ACPAgent)
	if err := m.setConfigCategory(ctx, job, "model", policy.sessionConfigModel(cfg)); err != nil {
		return err
	}
	if !policy.effortEncodedInModel(cfg.Model) {
		if err := m.setConfigCategory(ctx, job, "thought_level", policy.sessionConfigEffort(cfg.ReasoningEffort)); err != nil {
			return err
		}
	}
	return m.saveModel(job.ID, cfg)
}

func (m *Manager) prepareModelChange(ctx context.Context, id, model, effort string) (*jobState, AgentConfig, error) {
	defer m.resumeLocks.Lock(id)()
	session, err := m.store.LoadSession(id)
	if err != nil {
		return nil, AgentConfig{}, err
	}
	ref := session.RuntimeRef
	if session.Runtime != storage.RuntimeACP || ref == nil {
		return nil, AgentConfig{}, fmt.Errorf("session %s is not acp-backed", id)
	}
	_, cfg, _, err := m.spawnConfig(ctx, SpawnRequest{
		ACPAgent: ref.Agent, ModelProvider: session.ModelProvider, CloudCredentialProfileID: ref.CloudCredentialProfileID,
		Model: model, ReasoningEffort: effort,
	})
	if err != nil {
		return nil, AgentConfig{}, err
	}
	if job := m.jobByID(id); job != nil {
		return job, cfg, nil
	}
	if ref.SessionID == "" {
		return nil, cfg, m.saveModel(id, cfg)
	}
	job, err := m.resumeLocked(ctx, id, nil, &cfg)
	return job, cfg, err
}

func (m *Manager) saveModel(id string, cfg AgentConfig) error {
	if err := m.store.UpdateSessionModel(id, cfg.Model, cfg.ReasoningEffort); err != nil {
		return err
	}
	m.publishSessionChanged(id)
	return nil
}

// setConfigCategory sets the agent's live option of one category, such as its
// model, which the agent advertises under an id of its own.
func (m *Manager) setConfigCategory(ctx context.Context, job *jobState, category, value string) error {
	if value == "" {
		return nil
	}
	option, ok := job.configOption(func(o sessionevents.AgentConfigOption) bool { return o.Category == category })
	if !ok {
		return fmt.Errorf("agent %q offers no %s option", CanonicalAgentName(job.ACPAgent), category)
	}
	if option.CurrentValue == value {
		return nil
	}
	return m.setSessionConfig(ctx, job, option.ID, value)
}
