package acp

import (
	"context"
	"errors"
	"fmt"

	"github.com/gluonfield/jaz-harness/schema"
	"github.com/gluonfield/jaz/backend/internal/modelcatalog"
	"github.com/gluonfield/jaz/backend/internal/provider"
)

type jazRoute struct {
	agent, group, provider string
}

var jazRoutes = []jazRoute{
	{AgentCodex, "OpenAI", "openai"},
	{AgentClaude, "Claude", "anthropic"},
	{AgentAntigravity, "Antigravity / Gemini", "gemini"},
	{AgentGrok, "Grok", "grok"},
}

func (m *Manager) jazSource(route jazRoute) (AgentConfig, []AgentModel, error) {
	cfg, ok, err := m.metadataConfig(route.agent)
	if err != nil || !ok {
		return AgentConfig{}, nil, err
	}
	if route.agent == AgentCodex {
		cfg.ModelProvider = provider.ProviderOpenAI
		cfg.Auth = resolveCodexAuth(cfg.Auth, cfg, m.cfg.Root, m.cfg.Env, nil).Config
		if models, _ := codexCachedModels(cfg.Auth.Path); len(models) > 0 {
			for i, model := range models {
				spec := schema.LookupModel(route.provider, model.Value)
				r := &models[i].Reasoning
				r.Efforts = intersectReasoningEfforts(r.Efforts, spec.ReasoningEfforts)
				if !containsString(r.Efforts, r.DefaultEffort) {
					r.DefaultEffort = ""
				}
			}
			return cfg, models, nil
		}
	}
	var models []AgentModel
	for _, spec := range schema.BuiltinModels() {
		if spec.Provider != route.provider || provider.RetiredOpenAIModel(spec.ID) {
			continue
		}
		models = append(models, AgentModel{
			Value: spec.ID, Label: spec.ID, ContextLength: int(spec.ContextWindow),
			Reasoning: ReasoningCapabilities{
				Status: modelcatalog.ReasoningReady, Scope: ReasoningScopeAgent,
				Efforts: spec.ReasoningEfforts, DefaultEffort: spec.DefaultReasoningEffort, Mandatory: spec.RequiresThinking,
			},
		})
	}
	return cfg, models, nil
}

func (m *Manager) jazModels(ctx context.Context, cfg AgentConfig) (AgentModelCatalog, error) {
	catalog := AgentModelCatalog{Models: []AgentModel{}}
	for _, route := range jazRoutes {
		native, models, err := m.jazSource(route)
		if err != nil {
			return AgentModelCatalog{}, err
		}
		if len(models) == 0 {
			continue
		}
		_, authErr := m.jazProfile(ctx, route, native)
		for _, model := range models {
			model.Group = route.group
			if authErr != nil {
				model.Unavailable = authErr.Error()
			} else if catalog.DefaultModel == "" || model.Value == cfg.Model {
				catalog.DefaultModel = model.Value
			}
			catalog.Models = append(catalog.Models, model)
		}
	}
	return catalog, nil
}

func validateJazModel(policy, providerID, id string, models []AgentModel) error {
	if restrictedWorkerPolicy(policy) {
		return errors.New("Jaz requires a workspace session")
	}
	if providerID != "" {
		return errors.New("Jaz chooses the provider from the model")
	}
	if id == "" {
		return errors.New("connect a provider to use Jaz")
	}
	choice, ok := findCapabilityModel(models, id)
	if !ok || choice.Value != id {
		return fmt.Errorf("model %q is unavailable for Jaz", id)
	}
	if choice.Unavailable != "" {
		return fmt.Errorf("%s: %s", choice.Group, choice.Unavailable)
	}
	return nil
}
