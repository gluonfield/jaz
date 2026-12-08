package acp

import (
	"context"
	"encoding/json"
	"strings"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	"github.com/gluonfield/jaz/backend/internal/skills"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol/prompt"
)

func (m *Manager) newTurnContext(ctx context.Context, job *jobState, session storage.Session, output *storage.TurnOutput) (prompt.Sections, string, error) {
	var sections prompt.Sections
	if restrictedWorkerPolicy(effectiveMCPServerPolicy(session)) {
		sections.Add(prompt.Identity, job.turnContextExtensions.Text())
		return sections, session.PromptDigest, nil
	}
	if m.cfg.TurnContext != nil {
		scope := mcpsession.With(ctx, session.ID)
		scope = sessioncontext.WithSourceType(scope, session.SourceType)
		scope = sessioncontext.WithWorkspaceID(scope, session.WorkspaceID)
		scope = sessioncontext.WithSpaceID(scope, m.projectOf(session))
		if CanonicalAgentName(job.ACPAgent) == AgentClaude && m.cfg.ClaudePlugins != nil {
			cfg, _, err := m.configuredAgent(job.ACPAgent)
			if err != nil {
				return nil, "", err
			}
			if cfg.ManagedAdapter == AgentClaude {
				plugins, err := m.cfg.ClaudePlugins()
				if err != nil {
					return nil, "", err
				}
				var owned []skills.Skill
				for _, plugin := range plugins {
					owned = append(owned, plugin.Skills...)
				}
				scope = skills.WithNativeSkills(scope, owned)
			}
		}
		var err error
		sections, err = m.cfg.TurnContext(scope, job.Cwd, session.RuntimeRef.ArtifactSurface)
		if err != nil {
			return nil, "", err
		}
	}
	if m.cfg.RuntimeContext != nil {
		run := ""
		if output != nil {
			run = output.Run
		}
		runtime, err := m.cfg.RuntimeContext(session, run)
		if err != nil {
			return nil, "", err
		}
		sections = append(sections, runtime...)
	}
	sections.Add(prompt.Identity, job.turnContextExtensions.Text())
	digest := session.PromptDigest
	if m.cfg.TurnNote != nil {
		var notes prompt.Sections
		notes, digest = m.cfg.TurnNote(session)
		sections = append(sections, notes...)
	}
	return sections, digest, nil
}

func freezeTurnPrompt(req SendRequest, contexts []storage.MessageContext, sections prompt.Sections) *storage.TurnPrompt {
	message := req.Message
	if req.GoalRequested {
		sections.Add(prompt.Mode, jazGoalPrompt)
	}
	if len(contexts) > 0 {
		sections.Add(prompt.MessageContext, messageContextSection(contexts))
		if strings.TrimSpace(message) != "" {
			message = taggedBlock("user_request", message)
		}
	}
	input := prompt.Freeze(sections, message)
	return &storage.TurnPrompt{
		Message:     req.Message,
		Attachments: req.Attachments,
		Input:       &input,
	}
}

func (m *Manager) journalPrompt(job *jobState, pending *storage.TurnPrompt) (acpschema.PromptRequest, error) {
	if pending.ProviderBlocks != nil {
		blocks := make([]acpschema.ContentBlock, len(pending.ProviderBlocks))
		for i, block := range pending.ProviderBlocks {
			blocks[i] = acpschema.ContentBlock(block)
		}
		return acpschema.PromptRequest{SessionID: acpschema.SessionID(job.ACPSession), Prompt: blocks}, nil
	}
	if pending.Input == nil {
		input := prompt.Freeze(nil, pending.Message)
		pending.Input = &input
	}
	request, err := m.promptRequest(job, pending.Input.Text, pending.Attachments)
	if err != nil {
		return request, err
	}
	pending.ProviderBlocks = make([]json.RawMessage, len(request.Prompt))
	for i, block := range request.Prompt {
		pending.ProviderBlocks[i] = json.RawMessage(block)
	}
	return request, nil
}

func (m *Manager) startJournaledSteers(job *jobState, done chan struct{}, steers []acpschema.PromptRequest) {
	if len(steers) == 0 {
		return
	}
	job.mu.Lock()
	defer job.mu.Unlock()
	turn := job.turn
	if turn == nil || turn.done != done {
		return
	}
	var after <-chan struct{} = turn.firstPromptSent
	for _, steer := range steers {
		slot := steerSlot{done: done, after: after, sent: make(chan struct{})}
		turn.steerSent = slot.sent
		after = slot.sent
		go m.runSteerCallAfterHandoff(context.Background(), job, slot, nil, steerPromptQueueing, steer)
	}
}
