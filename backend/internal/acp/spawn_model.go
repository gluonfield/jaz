package acp

import (
	"slices"
	"strings"
	"unicode"

	"github.com/gluonfield/jaz/backend/internal/provider"
)

// resolveAgentModel returns the id an agent takes for the model cfg names, and
// the effort that name carries itself, as "gemini-4-neon-high" does.
func resolveAgentModel(agent string, cfg AgentConfig, capabilities ModelCapabilities) (model, effort string) {
	model = strings.TrimSpace(cfg.Model)
	if agentPolicyForAgent(agent).modelIDCarriesEffort {
		effort = antigravityThoughtLevel(strings.ToLower(model))
	}
	if model == "" || capabilities.Catalog == nil {
		return model, effort
	}
	key := modelAliasKey(model)
	openRouterNative := cfg.UsesProvider() && strings.EqualFold(strings.TrimSpace(cfg.ModelProvider), provider.ProviderOpenRouter)
	candidates := capabilities.AgentModels(agent)
	if cfg.UsesProvider() {
		var err error
		candidates, err = capabilities.AgentModelsForProvider(agent, cfg.ModelProvider)
		if err != nil {
			return model, effort
		}
	}
	for _, candidate := range candidates {
		if key == modelAliasKey(candidate.Value) ||
			key == modelAliasKey(candidate.Label) ||
			key == modelAliasKey(candidate.OpenRouterID) {
			if openRouterNative && candidate.OpenRouterID != "" {
				return candidate.OpenRouterID, ""
			}
			return candidate.Value, ""
		}
		if effort != "" && slices.ContainsFunc(candidate.Aliases, func(alias string) bool { return key == modelAliasKey(alias) }) {
			return candidate.Value, effort
		}
	}
	return model, effort
}

func modelAliasKey(value string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(value)) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}
