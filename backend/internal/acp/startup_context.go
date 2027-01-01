package acp

import (
	"context"
	"errors"
	"fmt"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/jaz/backend/internal/promptmodule"
	"github.com/gluonfield/jaz/backend/internal/sessioncontext"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/prompt"
)

func (m *Manager) startupContext(ctx context.Context, agent, cwd string, session storage.Session, extensions string) (string, error) {
	switch agent {
	case AgentClaude, AgentAntigravity, AgentGrok, AgentKimi, AgentCopilot, AgentOpenCode:
	default:
		return "", nil
	}
	sections, err := m.sessionContext(ctx, session, agent, cwd, extensions, nil)
	if err != nil {
		return "", fmt.Errorf("build ACP startup context: %w", err)
	}
	var startup prompt.Sections
	for _, section := range sections {
		switch section.Kind {
		case prompt.Instructions, prompt.Skills, prompt.Memory, prompt.Identity, prompt.Project, prompt.Routine:
			startup = append(startup, section)
		}
	}
	return startup.Text(), nil
}

func (m *Manager) sessionMeta(ctx context.Context, agent string, cfg AgentConfig, artifactSurface, mcpServerPolicy, startup string, init acpschema.InitializeResponse) (map[string]any, error) {
	meta, err := m.sessionPromptMeta(ctx, agent, artifactSurface, mcpServerPolicy, startup, init)
	if err != nil {
		return nil, err
	}
	meta = agentPolicyForAgent(agent).mergeSessionMeta(meta, cfg, sessioncontext.SourceType(ctx))
	if CanonicalAgentName(agent) != AgentClaude || cfg.ManagedAdapter != AgentClaude || m.cfg.ClaudePlugins == nil {
		return meta, nil
	}
	selected, err := m.cfg.ClaudePlugins()
	if err != nil || len(selected) == 0 {
		return meta, err
	}
	var native []map[string]any
	for _, plugin := range selected {
		native = append(native, map[string]any{"type": "local", "path": plugin.Path, "skipMcpDiscovery": true})
	}
	if meta == nil {
		meta = map[string]any{}
	}
	nestedMap(nestedMap(meta, "claudeCode"), "options")["plugins"] = native
	return meta, nil
}

func (m *Manager) sessionPromptMeta(ctx context.Context, agent, artifactSurface, mcpServerPolicy, startup string, init acpschema.InitializeResponse) (map[string]any, error) {
	if boolMeta(init.Meta, protocol.ACPTurnContextMeta) {
		startup = ""
	}
	if agentPolicyForAgent(agent).systemPromptAtLaunch {
		if startup != "" {
			return nil, fmt.Errorf("remote ACP agent %q lacks a context field for Jaz startup instructions", agent)
		}
		return nil, nil
	}
	prefix, err := m.systemPrompt(ctx, artifactSurface, mcpServerPolicy)
	if err != nil {
		return nil, err
	}
	prompt := promptmodule.New(prefix, startup).Text()
	if prompt == "" {
		return nil, nil
	}
	switch CanonicalAgentName(agent) {
	case AgentClaude:
		// A bare string would replace Claude Code's preset.
		return map[string]any{"systemPrompt": map[string]any{"append": prompt}}, nil
	case AgentAntigravity:
		// Native append bypasses the shared inline rules budget on new and resumed sessions.
		if !supportsAntigravityPrompt(init.AgentCapabilities) {
			return nil, errors.New("Antigravity does not advertise systemPrompt.append and would drop Jaz startup instructions")
		}
		return map[string]any{AgentAntigravity: map[string]any{"systemPrompt": map[string]any{"append": prompt}}}, nil
	case AgentGrok:
		return map[string]any{"rules": prompt}, nil
	default:
		return map[string]any{"systemPrompt": prompt}, nil
	}
}
