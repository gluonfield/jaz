package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"

	"github.com/wins/jaz/backend/internal/acp"
	"github.com/wins/jaz/backend/internal/modelcatalog"
	"github.com/wins/jaz/backend/internal/provider"
	"github.com/wins/jaz/backend/internal/runtimeenv"
	agentsettings "github.com/wins/jaz/backend/internal/settings"
	"github.com/wins/jaz/backend/internal/storage"
)

type agentSettingsResponse struct {
	Providers  []settingsModelProvider                   `json:"providers"`
	ACP        map[string]agentsettings.ACPAgentDefaults `json:"acp"`
	ACPAuth    map[string]acpAuthStatusResponse          `json:"acp_auth"`
	ACPOptions map[string]agentOptionResponse            `json:"acp_options"`
	Agents     []string                                  `json:"agents"`
}

type agentOptionResponse struct {
	acp.AgentOptions
	ModelProviders []settingsModelProvider `json:"model_providers,omitempty"`
}

type settingsModelProvider struct {
	provider.ModelProvider
	Configured bool `json:"configured"`
	// Custom marks a user-created (DB-backed) provider, editable/deletable in the
	// UI. Built-ins and application.yaml providers are not custom.
	Custom bool `json:"custom,omitempty"`
}

type agentSettingsRequest struct {
	agentsettings.AgentDefaults
	ProviderKeys map[string]string `json:"provider_keys,omitempty"`
	ACPKeys      map[string]string `json:"acp_keys,omitempty"`
}

func (s *Server) handleAgentSettings(w http.ResponseWriter, r *http.Request) {
	store, ok := s.Store.(storage.SettingsStorage)
	if !ok {
		writeError(w, http.StatusInternalServerError, fmt.Errorf("settings store is not configured"))
		return
	}
	switch r.Method {
	case http.MethodGet:
		s.writeCurrentAgentSettings(w, store)
	case http.MethodPut:
		var input agentSettingsRequest
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		if input.ACP == nil && (len(input.ProviderKeys) > 0 || len(input.ACPKeys) > 0) {
			if status, err := s.applyRuntimeKeyUpdates(r, input.ProviderKeys, input.ACPKeys); err != nil {
				writeError(w, status, err)
				return
			}
			s.writeCurrentAgentSettings(w, store)
			return
		}
		normalized, err := agentsettings.NormalizeAgentDefaults(input.AgentDefaults, s.selectableACPAgentCatalog(), acp.ModelCapabilities{Catalog: s.ModelCatalog})
		if err != nil {
			writeError(w, agentSettingsValidationStatus(err), err)
			return
		}
		if status, err := s.applyRuntimeKeyUpdates(r, input.ProviderKeys, input.ACPKeys); err != nil {
			writeError(w, status, err)
			return
		}
		if err := s.validateEnabledACPAgentAuth(normalized); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		saved, err := agentsettings.SaveAgentDefaults(store, normalized)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err)
			return
		}
		if len(input.ProviderKeys) > 0 || len(input.ACPKeys) > 0 {
			s.invalidateAllSlowACPAuthProbes()
		}
		writeJSON(w, http.StatusOK, s.agentSettingsResponse(saved))
	default:
		writeError(w, http.StatusMethodNotAllowed, fmt.Errorf("method not allowed"))
	}
}

func (s *Server) writeCurrentAgentSettings(w http.ResponseWriter, store storage.SettingsStorage) {
	defaults, err := s.loadAgentSettings(store)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, s.agentSettingsResponse(defaults))
}

func agentSettingsValidationStatus(err error) int {
	if errors.Is(err, modelcatalog.ErrCatalogUnavailable) {
		return http.StatusServiceUnavailable
	}
	return http.StatusBadRequest
}

func (s *Server) loadAgentSettings(store storage.SettingsStorage) (agentsettings.AgentDefaults, error) {
	return agentsettings.LoadEffectiveAgentDefaults(store, s.selectableACPAgentCatalog())
}

func (s *Server) agentSettingsResponse(defaults agentsettings.AgentDefaults) agentSettingsResponse {
	return s.agentSettingsResponseWithProbes(defaults, s.probeAllACPAuth(defaults))
}

func (s *Server) agentSettingsResponseWithProbes(defaults agentsettings.AgentDefaults, probes []acpAgentProbeSnapshot) agentSettingsResponse {
	agentNames := s.allACPAgentNames()
	providers := s.settingsModelProviders()
	return agentSettingsResponse{
		Providers:  providers,
		ACP:        acpDefaultsForAgents(defaults.ACP, agentNames),
		ACPAuth:    s.acpAgentAuthStatusesFromProbes(probes),
		ACPOptions: s.acpOptions(s.selectableACPAgentCatalog(), agentNames, providers, defaults),
		Agents:     agentNames,
	}
}

func acpDefaultsForAgents(defaults map[string]agentsettings.ACPAgentDefaults, agents []string) map[string]agentsettings.ACPAgentDefaults {
	out := make(map[string]agentsettings.ACPAgentDefaults, len(agents))
	for _, agent := range agents {
		if current, ok := defaults[agent]; ok {
			out[agent] = current
		}
	}
	return out
}

func (s *Server) settingsModelProviders() []settingsModelProvider {
	resolved := s.resolvedModelProviders()
	out := make([]settingsModelProvider, 0, len(resolved))
	for _, modelProvider := range resolved {
		out = append(out, settingsModelProvider{
			ModelProvider: modelProvider.Meta,
			Configured:    s.modelProviderConfigReady(modelProvider.ID, modelProvider.Config, modelProvider.Meta),
			Custom:        modelProvider.Custom,
		})
	}
	return out
}

func (s *Server) modelProviderKeyConfigured(id string, cfg provider.ModelProviderConfig, meta provider.ModelProvider) bool {
	if s.providerKeyConfigured(id) {
		return true
	}
	if strings.TrimSpace(cfg.APIKey) != "" {
		return true
	}
	keyEnv := firstNonEmpty(cfg.APIKeyEnv, meta.APIKeyEnv)
	if keyEnv == "" {
		return false
	}
	if strings.TrimSpace(os.Getenv(keyEnv)) != "" {
		return true
	}
	_, ok := runtimeenv.Lookup(s.runtimeKeyEnvPath(), keyEnv)
	return ok
}

func (s *Server) modelProviderConfigured(id string) bool {
	id = strings.TrimSpace(id)
	if id == "" {
		return false
	}
	for _, provider := range s.settingsModelProviders() {
		if provider.ID == id {
			return provider.Implemented && provider.Configured
		}
	}
	return false
}

func (s *Server) acpAgentAuthStatusesFromProbes(probes []acpAgentProbeSnapshot) map[string]acpAuthStatusResponse {
	out := make(map[string]acpAuthStatusResponse, len(probes))
	for _, probe := range probes {
		if probe.err != nil {
			out[probe.name] = acpAuthStatusResponse{Reason: probe.err.Error()}
			continue
		}
		status := s.acpAuthStatus(probe.cfg, probe.auth, probe.readiness)
		status.Checking = probe.checking
		out[probe.name] = status
	}
	return out
}

func (s *Server) acpAuthStatus(cfg acp.AgentConfig, auth acp.AgentAuthStatus, readiness acp.Readiness) acpAuthStatusResponse {
	status := newACPAuthStatusResponse(auth, readiness)
	status.ManagedAdapter = s.managedAdapterStatus(cfg)
	status.ManagedTool = s.managedToolStatus(cfg.ManagedTool, cfg.Env)
	return status
}

func (s *Server) acpOptions(catalog acp.AgentCatalog, agentNames []string, providers []settingsModelProvider, defaults agentsettings.AgentDefaults) map[string]agentOptionResponse {
	options := make(map[string]agentOptionResponse, len(agentNames))
	for _, name := range agentNames {
		cfg, _ := catalog.Agent(name)
		cfg.Auth = defaults.ACP[name].Auth
		option := acp.AgentOptionsForConfig(name, cfg, s.runtimeRoot())
		option.Models = (acp.ModelCapabilities{Catalog: s.ModelCatalog}).AgentModels(name)
		if cfg.UsesModelProvider() {
			modelProviders := compatibleModelProviders(name, cfg.ModelProviderCapability, providers)
			option.ModelProviderIDs = modelProviderIDs(modelProviders)
			options[name] = agentOptionResponse{AgentOptions: option, ModelProviders: modelProviders}
			continue
		}
		options[name] = agentOptionResponse{AgentOptions: option}
	}
	return options
}

func compatibleModelProviders(agent, capability string, providers []settingsModelProvider) []settingsModelProvider {
	if acp.CanonicalAgentName(agent) == acp.AgentCodex && capability == provider.CapabilityResponses {
		return codexModelProviders(providers)
	}
	out := []settingsModelProvider{}
	for _, modelProvider := range providers {
		if modelProvider.SupportsCapability(capability) {
			out = append(out, modelProvider)
		}
	}
	return out
}

func codexModelProviders(providers []settingsModelProvider) []settingsModelProvider {
	out := []settingsModelProvider{}
	openAI, hasOpenAI := modelProviderByID(providers, provider.ProviderOpenAI)
	if hasOpenAI {
		native := openAI
		native.Label = "OpenAI Account"
		native.DefaultModel = acp.CodexOpenAIDefaultModel
		out = append(out, native)

		if openAI.SupportsCapability(provider.CapabilityResponses) {
			apiKey := openAI
			apiKey.ID = acp.CodexProviderOpenAIAPIKey
			apiKey.Label = "OpenAI API key"
			apiKey.DefaultModel = acp.CodexOpenAIDefaultModel
			out = append(out, apiKey)
		}
	}
	for _, modelProvider := range providers {
		if modelProvider.ID == provider.ProviderOpenAI {
			continue
		}
		if modelProvider.SupportsCapability(provider.CapabilityResponses) {
			out = append(out, modelProvider)
		}
	}
	return out
}

func modelProviderByID(providers []settingsModelProvider, id string) (settingsModelProvider, bool) {
	for _, modelProvider := range providers {
		if modelProvider.ID == id {
			return modelProvider, true
		}
	}
	return settingsModelProvider{}, false
}

func modelProviderIDs(providers []settingsModelProvider) []string {
	ids := make([]string, 0, len(providers))
	for _, modelProvider := range providers {
		ids = append(ids, modelProvider.ID)
	}
	return ids
}

func (s *Server) validateEnabledACPAgentAuth(defaults agentsettings.AgentDefaults) error {
	for _, name := range s.allACPAgentNames() {
		name = acp.CanonicalAgentName(name)
		current, ok := defaults.ACP[name]
		if !ok || !current.Enabled {
			continue
		}
		cfg, _, err := s.acpProbeConfig(name, defaults)
		if err != nil {
			return err
		}
		if !enabledACPAgentRequiresAuth(name, cfg) {
			continue
		}
		auth := acp.ProbeAgentAuthWithProviders(name, cfg, s.runtimeRoot(), nil, s.modelProviders())
		if !auth.Authenticated {
			reason := firstMessage(auth.Reason, "connect the agent or add an API key")
			return fmt.Errorf("acp agent %q cannot be enabled without authentication: %s", name, reason)
		}
		readiness := acp.ProbeReadinessWithProviders(name, cfg, s.runtimeRoot(), nil, s.modelProviders())
		if !readiness.Available {
			return fmt.Errorf("acp agent %q is not ready: %s", name, readiness.Reason)
		}
	}
	return nil
}

func enabledACPAgentRequiresAuth(name string, cfg acp.AgentConfig) bool {
	if cfg.Local || strings.TrimSpace(cfg.URL) != "" {
		return false
	}
	switch acp.CanonicalAgentName(name) {
	case acp.AgentCodex, acp.AgentClaude, acp.AgentKimi, acp.AgentGrok, acp.AgentOpenCode, acp.AgentCopilot, acp.AgentMicrosoftCopilot:
		return true
	default:
		return false
	}
}

func (s *Server) agentSettingsSeed() agentsettings.AgentDefaults {
	return agentsettings.AgentDefaultsFromCatalog(s.selectableACPAgentCatalog())
}

func (s *Server) allACPAgentNames() []string {
	return acp.SelectableAgentNames(s.acpAgentCatalog().Names())
}

func (s *Server) selectableACPAgentCatalog() acp.AgentCatalog {
	return acp.SelectableAgentCatalog(s.acpAgentCatalog())
}

func (s *Server) acpAgentCatalog() acp.AgentCatalog {
	if len(s.AgentCatalog) > 0 {
		return s.AgentCatalog
	}
	return acp.BuiltinAgents()
}
