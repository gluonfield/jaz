package server

import (
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/httpapi"
	"github.com/gluonfield/jaz/backend/internal/provider"
	"github.com/gluonfield/jaz/backend/internal/runtimeenv"
	agentsettings "github.com/gluonfield/jaz/backend/internal/settings"
)

// modelProviders returns a snapshot of the current effective provider set
// (catalog + application.yaml + DB customs).
func (s *Server) modelProviders() map[string]provider.ModelProviderConfig {
	if s.Providers == nil {
		return map[string]provider.ModelProviderConfig{}
	}
	return s.Providers.Providers()
}

func (s *Server) reloadProviders() error {
	if s.Providers != nil {
		return s.Providers.Reload()
	}
	return nil
}

func (s *Server) providerKeyUpdates(keys map[string]string) (map[string]string, error) {
	if len(keys) == 0 {
		return map[string]string{}, nil
	}
	providers := s.modelProviders()
	updates := map[string]string{}
	for id, key := range keys {
		id = strings.TrimSpace(id)
		resolved := provider.ResolveModelProvider(id, providers)
		if !resolved.BuiltIn && !provider.ModelProviderConfigPresent(resolved.Config) {
			return nil, fmt.Errorf("unknown model provider %q", id)
		}
		keyEnv := strings.TrimSpace(resolved.Meta.APIKeyEnv)
		if keyEnv == "" {
			return nil, fmt.Errorf("model provider %q has no API key env var", id)
		}
		if strings.TrimSpace(key) != "" {
			updates[keyEnv] = key
		}
	}
	return updates, nil
}

func (s *Server) acpKeyUpdates(keys map[string]string) (map[string]string, error) {
	if len(keys) == 0 {
		return map[string]string{}, nil
	}
	agents := s.allACPAgentNames()
	updates := map[string]string{}
	for name, key := range keys {
		name = acp.CanonicalAgentName(name)
		spec, ok := acp.AgentAPIKey(name)
		if !ok || !slices.Contains(agents, name) {
			return nil, fmt.Errorf("unknown acp agent %q", name)
		}
		if strings.TrimSpace(key) != "" {
			updates[spec.SourceEnv] = key
		}
	}
	return updates, nil
}

func (s *Server) applyRuntimeKeyUpdates(r *http.Request, providerKeys, acpKeys map[string]string, defaults *agentsettings.AgentDefaults) (int, error) {
	keyUpdates, err := s.providerKeyUpdates(providerKeys)
	if err != nil {
		return http.StatusBadRequest, err
	}
	acpKeyUpdates, err := s.acpKeyUpdates(acpKeys)
	if err != nil {
		return http.StatusBadRequest, err
	}
	for key, value := range acpKeyUpdates {
		keyUpdates[key] = value
	}
	if len(keyUpdates) > 0 && !s.providerKeySetupAllowed(r) {
		return http.StatusForbidden, fmt.Errorf("key setup is only available from the backend host")
	}
	if defaults != nil {
		if err := s.validateEnabledACPAgentAuth(*defaults, keyUpdates); err != nil {
			return http.StatusBadRequest, err
		}
	}
	if err := s.saveRuntimeKeyUpdates(keyUpdates); err != nil {
		return http.StatusBadRequest, err
	}
	return 0, nil
}

func (s *Server) saveRuntimeKeyUpdates(updates map[string]string) error {
	if len(updates) == 0 {
		return nil
	}
	return runtimeenv.Save(s.runtimeKeyEnvPath(), updates)
}

func (s *Server) providerKeySetupAllowed(r *http.Request) bool {
	return strings.TrimSpace(s.AuthKey) != "" || httpapi.LoopbackRequest(r)
}

func (s *Server) runtimeKeyEnvPath() string {
	return runtimeenv.Path(s.runtimeRoot())
}

func (s *Server) runtimeRoot() string {
	if strings.TrimSpace(s.Root) != "" {
		return s.Root
	}
	if rooter, ok := s.Store.(interface{ RootDir() string }); ok {
		return rooter.RootDir()
	}
	return "."
}
