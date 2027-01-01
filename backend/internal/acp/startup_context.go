package acp

import (
	"context"
	"fmt"

	"github.com/gluonfield/jaz/backend/internal/storage"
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
