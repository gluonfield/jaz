package acp

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/provider"
)

const agentOptionsProviderModelLimit = 10

type AgentOptionsRequest struct {
	Agent string `json:"agent,omitempty"`
	Name  string `json:"name,omitempty"`
}

type AgentOptionsOutput struct {
	Agents []AgentSpawnOptions `json:"agents"`
}

type AgentSpawnOptions struct {
	Name                   string             `json:"name"`
	DefaultModel           string             `json:"default_model,omitempty"`
	DefaultModelProvider   string             `json:"default_model_provider,omitempty"`
	DefaultReasoningEffort string             `json:"default_reasoning_effort,omitempty"`
	Models                 []AgentModelOption `json:"models,omitempty"`
	ModelsError            string             `json:"models_error,omitempty"`
	ModelSearch            *AgentModelSearch  `json:"model_search,omitempty"`
}

type AgentModelOption struct {
	Model         string                `json:"model"`
	Label         string                `json:"label,omitempty"`
	ModelProvider string                `json:"model_provider,omitempty"`
	ContextLength int                   `json:"context_length,omitempty"`
	Reasoning     ReasoningCapabilities `json:"reasoning"`
}

type AgentModelSearch struct {
	Provider string `json:"provider"`
	Limit    int    `json:"limit"`
	Use      string `json:"use"`
}

func (m *Manager) AgentOptions(ctx context.Context, req AgentOptionsRequest) (AgentOptionsOutput, error) {
	agent := CanonicalAgentName(req.Agent)
	names, err := m.agents.EnabledAgentNames()
	if err != nil {
		return AgentOptionsOutput{}, err
	}
	agents := SelectableAgentNames(names)
	if agent != "" {
		agents = filterAgentNames(agents, agent)
	}
	options, err := m.agentOptions(ctx, agents, req.Name)
	if err != nil {
		return AgentOptionsOutput{}, err
	}
	return AgentOptionsOutput{Agents: options}, nil
}

func (m *Manager) agentOptions(ctx context.Context, agents []string, query string) ([]AgentSpawnOptions, error) {
	out := make([]AgentSpawnOptions, 0, len(agents))
	for _, agent := range agents {
		cfg, ok, err := m.configuredAgent(agent)
		if err != nil {
			return nil, err
		}
		if !ok {
			continue
		}
		option := AgentSpawnOptions{
			Name:                   agent,
			DefaultModel:           strings.TrimSpace(cfg.Model),
			DefaultModelProvider:   strings.TrimSpace(cfg.ModelProvider),
			DefaultReasoningEffort: strings.TrimSpace(cfg.ReasoningEffort),
		}
		if m.cfg.ModelCatalog != nil || agent == AgentJaz {
			catalog, err := m.nativeCatalog(ctx, agent, cfg)
			if err != nil {
				option.ModelsError = err.Error()
				if agent == AgentJaz {
					out = append(out, option)
					continue
				}
			}
			capabilities := ModelCapabilities{Catalog: m.cfg.ModelCatalog, Native: catalog.Models}
			if cfg.Model == "" {
				option.DefaultModel = catalog.DefaultModel
			} else if len(capabilities.Native) > 0 {
				model, effort := resolveAgentModel(agent, cfg, capabilities)
				if selected, ok := findCapabilityModel(capabilities.Native, model); ok && selected.Unavailable == "" {
					option.DefaultModel = model
					option.DefaultReasoningEffort = firstNonEmpty(effort, option.DefaultReasoningEffort)
				} else {
					option.ModelsError = fmt.Sprintf("Saved model %q is unavailable with the current sign-in. Choose a listed model or reconnect.", option.DefaultModel)
					option.DefaultModel, option.DefaultReasoningEffort = "", ""
				}
			}
			models, err := m.agentModelOptions(agent, cfg, capabilities, query)
			if err != nil {
				return nil, err
			}
			option.Models = models
			if m.agentSupportsModelProvider(agent, cfg, provider.ProviderOpenRouter) {
				option.ModelSearch = &AgentModelSearch{
					Provider: provider.ProviderOpenRouter,
					Limit:    agentOptionsProviderModelLimit,
					Use:      `list_agent_options({"agent":"` + agent + `","name":"<model name or provider>"})`,
				}
			}
		}
		out = append(out, option)
	}
	return out, nil
}

func (m *Manager) agentModelOptions(agent string, cfg AgentConfig, capabilities ModelCapabilities, query string) ([]AgentModelOption, error) {
	catalogModels := AgentOptionsForConfig(agent, cfg, m.cfg.Root).Models
	if catalogModels == nil {
		var err error
		catalogModels, err = capabilities.AgentModelsForProvider(agent, cfg.ModelProvider)
		if err != nil {
			return nil, err
		}
	}
	models := modelOptionsForCatalogModels(cfg, filterModels(m.startableModels(agent, cfg, catalogModels), query), "")
	if !m.agentSupportsModelProvider(agent, cfg, provider.ProviderOpenRouter) || strings.TrimSpace(query) == "" {
		return models, nil
	}
	providerModels, err := capabilities.ProviderModels(agent, provider.ProviderOpenRouter)
	if err != nil {
		if len(models) == 0 {
			return nil, err
		}
		return models, nil
	}
	seen := map[string]struct{}{}
	for _, model := range models {
		seen[model.Model] = struct{}{}
	}
	for _, model := range filterModels(providerModels, query) {
		if len(models) >= agentOptionsProviderModelLimit {
			break
		}
		if _, ok := seen[model.Value]; ok {
			continue
		}
		models = append(models, modelOptionForCatalogModel(cfg, model, provider.ProviderOpenRouter))
		seen[model.Value] = struct{}{}
	}
	return models, nil
}

func modelOptionsForCatalogModels(cfg AgentConfig, models []AgentModel, sourceProvider string) []AgentModelOption {
	out := make([]AgentModelOption, 0, len(models))
	for _, model := range models {
		if model.Unavailable == "" {
			out = append(out, modelOptionForCatalogModel(cfg, model, sourceProvider))
		}
	}
	return out
}

func modelOptionForCatalogModel(cfg AgentConfig, model AgentModel, sourceProvider string) AgentModelOption {
	option := AgentModelOption{
		Model:         strings.TrimSpace(model.Value),
		Label:         strings.TrimSpace(model.Label),
		ContextLength: model.ContextLength,
		Reasoning:     model.Reasoning,
	}
	if providerID := strings.TrimSpace(sourceProvider); providerID != "" && !strings.EqualFold(providerID, strings.TrimSpace(cfg.ModelProvider)) {
		option.ModelProvider = providerID
	}
	return option
}

func (m *Manager) agentSupportsModelProvider(agent string, cfg AgentConfig, providerID string) bool {
	for _, id := range m.agentModelProviderIDs(agent, cfg) {
		if strings.EqualFold(id, providerID) {
			return true
		}
	}
	return false
}

func (m *Manager) agentModelProviderIDs(agent string, cfg AgentConfig) []string {
	if !cfg.UsesProvider() {
		return nil
	}
	providers := m.effectiveModelProviders()
	if CanonicalAgentName(agent) == AgentCodex && cfg.ModelProviderCapability == provider.CapabilityResponses {
		return codexModelProviderIDs(providers)
	}
	ids := []string{}
	for _, modelProvider := range providers {
		if modelProvider.SupportsCapability(cfg.ModelProviderCapability) {
			ids = append(ids, modelProvider.ID)
		}
	}
	return ids
}

func (m *Manager) effectiveModelProviders() []provider.ModelProvider {
	resolved := provider.ResolveModelProviders(m.providers())
	out := make([]provider.ModelProvider, 0, len(resolved))
	for _, modelProvider := range resolved {
		if modelProvider.BuiltIn || provider.ModelProviderConfigPresent(modelProvider.Config) {
			out = append(out, modelProvider.Meta)
		}
	}
	return out
}

func codexModelProviderIDs(providers []provider.ModelProvider) []string {
	ids := []string{}
	for _, modelProvider := range providers {
		if modelProvider.ID == provider.ProviderOpenAI {
			ids = append(ids, provider.ProviderOpenAI)
			if modelProvider.SupportsCapability(provider.CapabilityResponses) {
				ids = append(ids, CodexProviderOpenAIAPIKey)
			}
			break
		}
	}
	for _, modelProvider := range providers {
		if modelProvider.ID != provider.ProviderOpenAI && modelProvider.SupportsCapability(provider.CapabilityResponses) {
			ids = append(ids, modelProvider.ID)
		}
	}
	return ids
}

func filterAgentNames(agents []string, agent string) []string {
	for _, name := range agents {
		if name == agent {
			return []string{name}
		}
	}
	return nil
}

func filterModels(models []AgentModel, query string) []AgentModel {
	query = strings.ToLower(strings.TrimSpace(query))
	if query == "" {
		return models
	}
	out := []AgentModel{}
	for _, model := range models {
		if modelMatches(model, query) {
			out = append(out, model)
		}
	}
	return out
}

func modelMatches(model AgentModel, query string) bool {
	return strings.Contains(strings.ToLower(model.Group), query) || strings.Contains(strings.ToLower(model.Value), query) ||
		strings.Contains(strings.ToLower(model.Label), query) ||
		strings.Contains(strings.ToLower(model.Description), query) ||
		strings.Contains(strings.ToLower(model.OpenRouterID), query) ||
		slices.ContainsFunc(model.Aliases, func(alias string) bool { return strings.Contains(strings.ToLower(alias), query) })
}
