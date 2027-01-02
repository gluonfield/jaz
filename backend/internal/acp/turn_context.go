package acp

import (
	"context"
	"encoding/json"
	"slices"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	"github.com/gluonfield/jaz/backend/internal/skills"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/prompt"
)

func (m *Manager) newTurnContext(ctx context.Context, job *jobState, session storage.Session, output *storage.TurnOutput) (prompt.Sections, string, error) {
	sections, err := m.sessionContext(ctx, session, job.ACPAgent, job.Cwd, job.turnContextExtensions.Text(), output)
	digest := session.PromptDigest
	if err == nil && m.cfg.TurnNote != nil && !restrictedWorkerPolicy(effectiveMCPServerPolicy(session)) {
		notes, shown := m.cfg.TurnNote(session)
		if job.separateTurnContext {
			digest = shown
		}
		sections = append(sections, notes...)
	}
	return sections, digest, err
}

func (m *Manager) scopedSessionContext(ctx context.Context, session storage.Session) context.Context {
	ctx = mcpsession.With(ctx, session.ID)
	ctx = sessioncontext.WithSourceType(ctx, session.SourceType)
	ctx = sessioncontext.WithResponseVerbosity(ctx, session.Verbosity)
	ctx = sessioncontext.WithWorkspaceID(ctx, session.WorkspaceID)
	return sessioncontext.WithSpaceID(ctx, m.projectOf(session))
}

func (m *Manager) sessionContext(ctx context.Context, session storage.Session, agent, cwd, extensions string, output *storage.TurnOutput) (prompt.Sections, error) {
	var sections prompt.Sections
	if restrictedWorkerPolicy(effectiveMCPServerPolicy(session)) {
		sections.Add(prompt.Identity, extensions)
		return sections, nil
	}
	if m.cfg.TurnContext != nil {
		scope := m.scopedSessionContext(ctx, session)
		if agent == AgentJaz {
			scope = skills.WithNativeSkills(scope, skills.NativeSkills{All: true})
		} else if CanonicalAgentName(agent) == AgentClaude && m.cfg.ClaudePlugins != nil {
			cfg, _, err := m.configuredAgent(agent)
			if err != nil {
				return nil, err
			}
			if cfg.ManagedAdapter == AgentClaude {
				plugins, err := m.cfg.ClaudePlugins()
				if err != nil {
					return nil, err
				}
				var owned []skills.Skill
				for _, plugin := range plugins {
					owned = append(owned, plugin.Skills...)
				}
				scope = skills.WithNativeSkills(scope, skills.NativeSkills{Owned: owned})
			}
		}
		var err error
		sections, err = m.cfg.TurnContext(scope, cwd, session.RuntimeRef.ArtifactSurface)
		if err != nil {
			return nil, err
		}
	}
	if m.cfg.RuntimeContext != nil {
		run := ""
		if output != nil {
			run = output.Run
		}
		runtime, err := m.cfg.RuntimeContext(session, run)
		if err != nil {
			return nil, err
		}
		sections = append(sections, runtime...)
	}
	sections.Add(prompt.Identity, extensions)
	return sections, nil
}

func freezeTurnPrompt(req SendRequest, contexts []storage.MessageContext, sections prompt.Sections) *storage.TurnPrompt {
	if req.GoalRequested {
		sections.Add(prompt.Mode, jazGoalPrompt)
	}
	if len(contexts) > 0 {
		sections.Add(prompt.MessageContext, prompt.MessageContextText(contexts))
	}
	input := prompt.Freeze(sections, req.Message)
	return &storage.TurnPrompt{
		Message:     req.Message,
		Attachments: req.Attachments,
		Input:       &input,
	}
}

func (m *Manager) journalPrompt(job *jobState, pending *storage.TurnPrompt) (acpschema.PromptRequest, error) {
	legacy := pending.ProviderContext == nil && pending.Input != nil && len(pending.Input.Context) > 0
	var userContext string
	if pending.ProviderBlocks == nil || legacy {
		if pending.Input == nil {
			input := prompt.Freeze(nil, pending.Message)
			pending.Input = &input
		} else if legacy {
			input := *pending.Input
			input.Text = pending.Message
			pending.Input = &input
		}
		request, err := m.promptRequest(job, pending.Message, pending.Attachments)
		if err != nil {
			return request, err
		}
		pending.ProviderBlocks = make([]json.RawMessage, len(request.Prompt))
		for i, block := range request.Prompt {
			pending.ProviderBlocks[i] = json.RawMessage(block)
		}
		if pending.ProviderContext == nil && len(pending.Input.Context) > 0 {
			application, user := pending.Input.Context.SplitMessageContext()
			userContext = user
			pending.ProviderContext = &protocol.ACPTurnContext{Application: application.Text()}
		}
	}
	if context := pending.ProviderContext; context != nil && context.Untrusted != "" {
		userContext = context.Untrusted
		pending.ProviderContext = &protocol.ACPTurnContext{Application: context.Application}
	}
	if userContext != "" {
		block, err := promptTextBlock(userContext)
		if err != nil {
			return acpschema.PromptRequest{}, err
		}
		pending.ProviderBlocks = append(slices.Clone(pending.ProviderBlocks), json.RawMessage(block))
	}
	blocks := make([]acpschema.ContentBlock, len(pending.ProviderBlocks))
	for i, block := range pending.ProviderBlocks {
		blocks[i] = acpschema.ContentBlock(block)
	}
	request := acpschema.PromptRequest{SessionID: acpschema.SessionID(job.ACPSession), Prompt: blocks}
	if job.separateTurnContext && pending.ProviderContext != nil && pending.ProviderContext.Application != "" {
		request.Meta = map[string]any{protocol.ACPTurnContextMeta: pending.ProviderContext}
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
