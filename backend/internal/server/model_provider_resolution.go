package server

import (
	"os"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/provider"
	"github.com/gluonfield/jaz/backend/internal/runtimeenv"
)

type resolvedModelProvider struct {
	provider.ResolvedModelProvider
	Custom bool
}

func (s *Server) resolvedModelProviders() []resolvedModelProvider {
	providers := s.modelProviders()
	custom := s.customProviderIDSet()
	resolved := provider.ResolveModelProviders(providers)
	out := make([]resolvedModelProvider, 0, len(resolved))
	for _, modelProvider := range resolved {
		out = append(out, resolvedModelProvider{ResolvedModelProvider: modelProvider, Custom: custom[modelProvider.ID]})
	}
	return out
}

func (s *Server) resolvedModelProvider(id string) (resolvedModelProvider, bool) {
	resolved := provider.ResolveModelProvider(id, s.modelProviders())
	if !resolved.BuiltIn && !resolved.Configured {
		return resolvedModelProvider{}, false
	}
	return resolvedModelProvider{ResolvedModelProvider: resolved, Custom: s.customProviderIDSet()[resolved.ID]}, true
}

func (s *Server) modelProviderConfigReady(cfg provider.ModelProviderConfig, meta provider.ModelProvider) bool {
	if meta.RequiresAPIKey {
		return s.modelProviderKeyConfigured(cfg, meta)
	}
	if meta.OpenAICompatible || strings.EqualFold(strings.TrimSpace(cfg.Type), "openai-compatible") {
		return strings.TrimSpace(meta.BaseURL) != ""
	}
	return true
}

func (s *Server) modelProviderKeyConfigured(cfg provider.ModelProviderConfig, meta provider.ModelProvider) bool {
	if strings.TrimSpace(cfg.APIKey) != "" {
		return true
	}
	keyEnv := meta.APIKeyEnv
	if keyEnv == "" {
		return false
	}
	if strings.TrimSpace(os.Getenv(keyEnv)) != "" {
		return true
	}
	envPath := s.runtimeKeyEnvPath()
	if _, ok := runtimeenv.Lookup(envPath, keyEnv); ok {
		return true
	}
	builtin, _ := provider.ModelProviderByID(meta.ID)
	if builtin.Implemented && builtin.APIKeyEnv != "" && builtin.APIKeyEnv != keyEnv {
		_, ok := runtimeenv.Lookup(envPath, builtin.APIKeyEnv)
		return ok
	}
	return false
}
