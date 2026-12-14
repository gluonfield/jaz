package acp

import (
	"context"
	"errors"
	"fmt"
	"strings"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/acp-transport/jsonrpc"
)

var ErrPlanRejected = errors.New("agent rejected Plan mode")

func modeStateFromACP(state *acpschema.SessionModeState) ModeState {
	if state == nil {
		return ModeState{}
	}
	out := ModeState{
		CurrentModeID: string(state.CurrentModeID),
		PlanModeID:    planModeID(state.AvailableModes),
	}
	out.AvailableModes = make([]ModeSnapshot, 0, len(state.AvailableModes))
	for _, mode := range state.AvailableModes {
		out.AvailableModes = append(out.AvailableModes, ModeSnapshot{
			ID:          string(mode.ID),
			Name:        mode.Name,
			Description: mode.Description,
		})
	}
	return out
}

func planModeID(modes []acpschema.SessionMode) string {
	for _, mode := range modes {
		if string(mode.ID) == "plan" {
			return string(mode.ID)
		}
	}
	for _, mode := range modes {
		text := strings.ToLower(string(mode.ID) + " " + mode.Name)
		if strings.Contains(text, "plan") {
			return string(mode.ID)
		}
	}
	return ""
}

func (m *Manager) prepareModeForTurn(ctx context.Context, job *jobState, planRequested bool) error {
	job.mu.RLock()
	modes := job.Modes.Clone()
	job.mu.RUnlock()

	if modes.planConfigID != "" {
		if err := m.ensureTurnMode(ctx, job, baselineModeID(job.ACPAgent, modes)); err != nil {
			return err
		}
		value := "default"
		job.mu.RLock()
		for _, option := range job.agentSession.ConfigOptions {
			if option.ID == modes.planConfigID && option.UserValue != nil {
				value = *option.UserValue
			}
		}
		job.mu.RUnlock()
		if planRequested {
			value = "plan"
		}
		return modeRequestError(m.applyTurnConfig(ctx, job, modes.planConfigID, value), planRequested)
	}
	if planRequested {
		if modes.PlanModeID == "" {
			return fmt.Errorf("%w: acp session %s does not expose plan mode", ErrPlanRejected, job.Slug)
		}
		return modeRequestError(m.applyTurnMode(ctx, job, modes.PlanModeID), true)
	}
	target := baselineModeID(job.ACPAgent, modes)
	if modes.PlanModeID != "" {
		// session/load can report the baseline mode while the provider thread still carries stale Plan settings.
		return m.applyTurnMode(ctx, job, target)
	}
	return m.ensureTurnMode(ctx, job, target)
}

func modeRequestError(err error, plan bool) error {
	if _, rejected := errors.AsType[*jsonrpc.Error](err); plan && rejected {
		return fmt.Errorf("%w: %w", ErrPlanRejected, err)
	}
	return err
}

func (m *Manager) applyTurnConfig(ctx context.Context, job *jobState, configID, value string) error {
	job.mu.RLock()
	acpSessionID := job.ACPSession
	job.mu.RUnlock()

	peer := m.sessionPeer(job)
	if peer == nil {
		return fmt.Errorf("acp peer is not active")
	}
	raw, err := setSessionConfigOption(ctx, peer, acpschema.SessionID(acpSessionID), configID, value)
	if err != nil {
		return fmt.Errorf("set acp session %q config to %q: %w", configID, value, err)
	}
	m.applySessionControls(job, raw)
	return nil
}

func (m *Manager) ensureTurnMode(ctx context.Context, job *jobState, target string) error {
	job.mu.RLock()
	current := job.Modes.CurrentModeID
	job.mu.RUnlock()
	if target == current {
		return nil
	}
	return m.applyTurnMode(ctx, job, target)
}

func (m *Manager) applyTurnMode(ctx context.Context, job *jobState, target string) error {
	if target == "" {
		return nil
	}

	job.mu.RLock()
	acpSessionID := job.ACPSession
	job.mu.RUnlock()

	peer := m.sessionPeer(job)
	if peer == nil {
		return fmt.Errorf("acp peer is not active")
	}
	if err := m.setSessionMode(ctx, peer, acpschema.SessionID(acpSessionID), target); err != nil {
		return err
	}
	job.mu.Lock()
	job.Modes.CurrentModeID = target
	job.mu.Unlock()
	return nil
}

func (m *Manager) setSessionMode(ctx context.Context, peer *jsonrpc.Peer, sessionID acpschema.SessionID, modeID string) error {
	_, err := peer.Call(ctx, acpschema.AgentMethodSessionSetMode, acpschema.SetSessionModeRequest{
		SessionID: sessionID,
		ModeID:    acpschema.SessionModeID(modeID),
	})
	if err != nil {
		return fmt.Errorf("set acp session %q mode: %w", modeID, err)
	}
	return nil
}
