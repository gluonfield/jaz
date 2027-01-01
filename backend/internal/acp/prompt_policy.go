package acp

import (
	"context"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol/prompt"
)

// restrictedWorkerPolicies maps a worker session's source type to its MCP
// server policy. These sessions run with only the jaztools server, on the
// policy-named jaztools surface, and without the full base agent system prompt.
// Adding a worker is a single entry here.
var restrictedWorkerPolicies = map[string]string{
	storage.SourceMemorySearch:      MCPServerPolicyMemorySearchWorker,
	storage.SourceMemorySource:      MCPServerPolicyMemorySourceWorker,
	storage.SourceMemoryDream:       MCPServerPolicyMemorySourceWorker,
	storage.LegacySourceBrowserTask: MCPServerPolicyRetiredWorker,
}

// mcpServerPolicyForSourceType is a worker's restricted policy, the bot
// policy for a bot's own thread, or every server.
func mcpServerPolicyForSourceType(sourceType string) string {
	if sourceType == storage.SourceBot || sourceType == storage.SourceBotMember {
		return MCPServerPolicyBot
	}
	return restrictedWorkerPolicies[sourceType]
}

// watchedSourceType reports whether a person writes a session's next prompt:
// in a user's thread or a bot's chat. Nobody writes to a bot's subtasks or
// group seats, routine runs or memory workers.
func watchedSourceType(sourceType string) bool {
	return sourceType == "" || sourceType == storage.SourceBot
}

// fullMCPPolicy reports whether a policy gives a session every MCP server.
func fullMCPPolicy(policy string) bool {
	return policy == MCPServerPolicyAll || policy == MCPServerPolicyWidget || policy == MCPServerPolicyBot
}

func restrictedWorkerPolicy(policy string) bool {
	for _, workerPolicy := range restrictedWorkerPolicies {
		if workerPolicy == policy {
			return true
		}
	}
	return false
}

func effectiveMCPServerPolicy(session storage.Session) string {
	if session.RuntimeRef != nil && session.RuntimeRef.MCPServerPolicy != "" {
		if session.RuntimeRef.MCPServerPolicy == "browser_worker" {
			return MCPServerPolicyRetiredWorker
		}
		return session.RuntimeRef.MCPServerPolicy
	}
	return mcpServerPolicyForSourceType(session.SourceType)
}

func (m *Manager) systemPrompt(ctx context.Context, agent, artifactSurface, mcpServerPolicy string) string {
	if restrictedWorkerPolicy(mcpServerPolicy) || m.cfg.SystemPrompt == nil {
		return ""
	}
	runtime := prompt.ACP
	if agent == AgentJaz {
		runtime = prompt.Direct
	}
	return m.cfg.SystemPrompt.PrefixForContext(ctx, artifactSurface, runtime)
}
