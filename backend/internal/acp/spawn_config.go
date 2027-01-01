package acp

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/promptmodule"
	"github.com/gluonfield/jaz/backend/internal/provider"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/visualize"
)

// CheckSpawn fails as Spawn would for req before it creates anything, as for a
// model the agent does not offer.
func (m *Manager) CheckSpawn(req SpawnRequest) error {
	req, err := m.botThread(req)
	if err != nil {
		return err
	}
	_, _, _, err = m.spawnConfig(context.Background(), req)
	return err
}

func (m *Manager) spawnConfig(ctx context.Context, req SpawnRequest) (SpawnRequest, AgentConfig, string, error) {
	req.ACPAgent = CanonicalAgentName(req.ACPAgent)
	req.Directory = strings.TrimSpace(req.Directory)
	if req.ACPAgent == "" {
		agent, err := m.defaultSpawnAgent()
		if err != nil {
			return SpawnRequest{}, AgentConfig{}, "", err
		}
		req.ACPAgent = agent
	}
	req.ArtifactSurface = strings.TrimSpace(req.ArtifactSurface)
	req.MCPServerPolicy = strings.TrimSpace(req.MCPServerPolicy)
	req.TurnContextExtensions = promptmodule.New(req.TurnContextExtensions...)
	if req.MCPServerPolicy == "" {
		req.MCPServerPolicy = mcpServerPolicyForSourceType(req.SourceType)
	}
	if req.MCPServerPolicy == "" && req.ArtifactSurface == string(visualize.SurfaceWidget) {
		req.MCPServerPolicy = MCPServerPolicyWidget
	}
	cfg, err := m.sessionAgentConfig(req.ACPAgent, req.CloudCredentialProfileID)
	if err != nil {
		return SpawnRequest{}, AgentConfig{}, "", err
	}
	if err := validateAgentLaunch(req.ACPAgent, cfg); err != nil {
		return SpawnRequest{}, AgentConfig{}, "", err
	}
	model := strings.TrimSpace(req.Model)
	modelOverridden := model != "" && !(req.StoredModel && provider.RetiredOpenAIModel(model))
	if modelOverridden {
		cfg.Model = model
	}
	providerID := strings.TrimSpace(req.ModelProvider)
	if !cfg.UsesProvider() && strings.EqualFold(providerID, req.ACPAgent) {
		// Threads of an agent without a separate provider store its own name.
		providerID = ""
	}
	if providerID != "" && req.CloudCredentialProfileID == "" {
		if !modelOverridden && providerID != strings.TrimSpace(cfg.ModelProvider) && cfg.UsesProvider() {
			cfg.Model = agentProviderDefaultModel(req.ACPAgent, providerID, m.providers())
		}
		cfg.ModelProvider = providerID
	}
	cfg = cfg.NormalizeProviderModel(cfg.ModelProvider)
	if err := m.validateAgentModelProvider(req.ACPAgent, cfg); err != nil {
		return SpawnRequest{}, AgentConfig{}, "", err
	}
	if strings.EqualFold(strings.TrimSpace(req.ReasoningEffort), "none") && agentPolicyForAgent(req.ACPAgent).effortEncodedInModel(cfg.Model) {
		base, _, _ := cutReasoningEffort(cfg.Model)
		cfg.Model = strings.TrimSpace(base)
	}
	capabilities := ModelCapabilities{Catalog: m.cfg.ModelCatalog}
	if req.ACPAgent == AgentJaz || cfg.Model != "" {
		catalog, err := m.nativeCatalog(ctx, req.ACPAgent, cfg)
		if req.ACPAgent == AgentJaz {
			if err != nil {
				return SpawnRequest{}, AgentConfig{}, "", err
			}
			cfg.Model = firstNonEmpty(cfg.Model, catalog.DefaultModel)
			if err := validateJazModel(req.MCPServerPolicy, providerID, cfg.Model, catalog.Models); err != nil {
				return SpawnRequest{}, AgentConfig{}, "", err
			}
		}
		capabilities.Native = catalog.Models
	}
	var namedEffort string
	cfg.Model, namedEffort = resolveAgentModel(req.ACPAgent, cfg, capabilities)
	effort := configuredAgentReasoningEffort(req.ACPAgent, firstNonEmpty(req.ReasoningEffort, namedEffort, cfg.ReasoningEffort))
	cfg.ModelRequested = modelOverridden && !req.StoredModel
	if _, err := m.startingModel(req.ACPAgent, cfg); err != nil {
		return SpawnRequest{}, AgentConfig{}, "", err
	}
	if capabilities.Native != nil || capabilities.Catalog != nil {
		if err := capabilities.ValidateReasoningEffort(req.ACPAgent, cfg.ModelProvider, cfg.Model, effort); err != nil {
			return SpawnRequest{}, AgentConfig{}, "", err
		}
	}
	cfg.ReasoningEffort = effort
	return req, cfg, effort, nil
}

func (m *Manager) validateAgentModelProvider(agent string, cfg AgentConfig) error {
	capability := strings.TrimSpace(cfg.ModelProviderCapability)
	modelProvider := strings.TrimSpace(cfg.ModelProvider)
	if !cfg.UsesModelProvider() || capability == "" || modelProvider == "" {
		return nil
	}
	if m.agentSupportsModelProvider(agent, cfg, modelProvider) {
		return nil
	}
	return fmt.Errorf("model provider %q does not support %q required by acp agent %q", modelProvider, capability, CanonicalAgentName(agent))
}

// botThread makes a thread work like the bot it serves: a thread the bot
// starts becomes its subtask, the thread it takes a group's turns in names it
// as source, and a routine run's thread has it as parent. They inherit the
// bot's agent and model unless asked otherwise. A nested worker still serves
// the same bot but runs and reports as any child thread does.
func (m *Manager) botThread(req SpawnRequest) (SpawnRequest, error) {
	botID := req.SourceID
	switch {
	case req.SourceType == storage.SourceBotMember:
	case req.ParentID != "" && (req.SourceType == "" || req.SourceType == storage.SourceLoopRun):
		botID = req.ParentID
	default:
		return req, nil
	}
	bot, err := m.store.LoadSession(botID)
	if errors.Is(err, storage.ErrSessionNotFound) {
		return req, nil
	}
	if err != nil {
		return req, err
	}
	nested := false
	// The parent works for a bot rather than being one.
	if owner := bot.Owner(); req.SourceType == "" && owner != "" && owner != bot.ID {
		if req.Commitment != 0 {
			return req, errors.New("only a bot's own chat starts threads for its tasks; leave task out")
		}
		req.SourceType, req.SourceID = storage.SourceBotWorker, owner
		nested = true
		bot, err = m.store.LoadSession(owner)
		if err != nil {
			return req, err
		}
	}
	if bot.SourceType != storage.SourceBot || bot.RuntimeRef == nil {
		return req, nil
	}
	if req.SourceType == "" {
		if req.Commitment == 0 {
			return req, errors.New("a thread you start serves one of your tasks: create one with bot_task_create, then pass its id as task")
		}
		req.SourceType, req.SourceID = storage.SourceBotWorker, bot.ID
	}
	if nested {
		return req, nil
	}
	if req.ACPAgent != "" && CanonicalAgentName(req.ACPAgent) != bot.RuntimeRef.Agent {
		return req, nil
	}
	req.ACPAgent = bot.RuntimeRef.Agent
	if req.Model == "" && (req.ModelProvider == "" || req.ModelProvider == req.ACPAgent) {
		req.ModelProvider, req.Model = bot.ModelProvider, bot.Model
		req.StoredModel = true
		if req.ReasoningEffort == "" {
			req.ReasoningEffort = bot.ReasoningEffort
		}
	}
	return req, nil
}

var errNoSelectableAgent = errors.New("no selectable acp agent is configured")

func (m *Manager) defaultSpawnAgent() (string, error) {
	names, err := m.agents.EnabledAgentNames()
	if err != nil {
		return "", err
	}
	names = SelectableAgentNames(names)
	if len(names) > 0 {
		return names[0], nil
	}
	return "", errNoSelectableAgent
}

func agentProviderDefaultModel(agent, id string, providers map[string]provider.ModelProviderConfig) string {
	if CanonicalAgentName(agent) == AgentCodex && codexProviderKeyID(id) == provider.ProviderOpenAI {
		return provider.DefaultOpenAIModel
	}
	return strings.TrimSpace(provider.ResolveModelProvider(id, providers).Meta.DefaultModel)
}

func (m *Manager) spawnWorkspace(req SpawnRequest) string {
	workspaceID := strings.TrimSpace(req.WorkspaceID)
	if workspaceID == "" && req.ParentID != "" {
		if parent, err := m.store.LoadSession(req.ParentID); err == nil {
			workspaceID = parent.WorkspaceID
		}
	}
	if workspaceID == "" && req.SourceID != "" {
		if source, err := m.store.LoadSession(req.SourceID); err == nil {
			workspaceID = source.WorkspaceID
		}
	}
	return storage.NormalizeWorkspaceID(workspaceID)
}

func (m *Manager) storedSessionInput(req SpawnRequest, cfg AgentConfig, effort string) storage.CreateSession {
	return storage.CreateSession{
		Slug:            req.Slug,
		Title:           req.Title,
		Description:     req.Description,
		TitleLocked:     req.TitleLocked,
		ParentID:        req.ParentID,
		Runtime:         storage.RuntimeACP,
		ModelProvider:   sessionModelProvider(req.ACPAgent, cfg),
		Model:           strings.TrimSpace(cfg.Model),
		ReasoningEffort: effort,
		SourceType:      req.SourceType,
		SourceID:        req.SourceID,
		WorkspaceID:     req.WorkspaceID,
		SpaceID:         req.SpaceID,
		Commitment:      req.Commitment,
		RuntimeRef: &storage.RuntimeRef{
			Type:                     storage.RuntimeACP,
			Agent:                    req.ACPAgent,
			ArtifactSurface:          req.ArtifactSurface,
			MCPServerPolicy:          req.MCPServerPolicy,
			CloudCredentialProfileID: req.CloudCredentialProfileID,
		},
	}
}

func sessionModelProvider(agent string, cfg AgentConfig) string {
	if cfg.UsesProvider() {
		return strings.TrimSpace(cfg.ModelProvider)
	}
	return agent
}
