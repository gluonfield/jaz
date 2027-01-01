package acp

import (
	"strings"

	"github.com/gluonfield/jaz/backend/internal/provider"
)

// A settings probe may run a CLI. Expose only keys for the selected route.
func PendingAgentKeyEnv(name string, cfg AgentConfig, updates map[string]string, providers map[string]provider.ModelProviderConfig) map[string]string {
	if len(updates) == 0 {
		return nil
	}
	spec, _ := AgentAPIKey(name)
	var providerKey string
	switch name {
	case AgentCodex:
		if meta, ok := codexProvider(cfg.ModelProvider, providers); ok {
			providerKey = meta.APIKeyEnv
		}
	case AgentOpenCode:
		id := openCodeProviderID(cfg.ProviderQualifiedModel())
		providerKey = provider.ResolveModelProvider(id, providers).Meta.APIKeyEnv
	}
	env := map[string]string{}
	for _, key := range []string{spec.SourceEnv, providerKey} {
		if value := updates[key]; value != "" {
			env[key] = value
		}
	}
	return env
}

func modelProviderSecretEnvNames(configs map[string]provider.ModelProviderConfig) map[string]struct{} {
	keys := map[string]struct{}{}
	for _, modelProvider := range provider.ModelProviders() {
		if key := strings.TrimSpace(modelProvider.APIKeyEnv); key != "" {
			keys[key] = struct{}{}
			if alias := apiKeyAlias(key); alias != "" {
				keys[alias] = struct{}{}
			}
		}
	}
	for id, cfg := range configs {
		if key := provider.ConfiguredAPIKeyEnv(id, cfg); key != "" {
			keys[key] = struct{}{}
			if alias := apiKeyAlias(key); alias != "" {
				keys[alias] = struct{}{}
			}
		}
	}
	return keys
}
