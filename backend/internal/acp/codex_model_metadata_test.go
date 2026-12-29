package acp

import (
	"encoding/json"
	"errors"
	"reflect"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/modelcatalog"
	"github.com/gluonfield/jaz/backend/internal/provider"
)

type codexMetadataCatalog struct {
	models []modelcatalog.Model
	err    error
	calls  int
	lastID string
}

func (c *codexMetadataCatalog) ProviderModels(id string) ([]modelcatalog.Model, error) {
	c.calls++
	c.lastID = id
	return c.models, c.err
}

func TestResolveCodexCustomProviderModelMetadataUsesCatalog(t *testing.T) {
	catalog := &codexMetadataCatalog{models: []modelcatalog.Model{{
		Value:           "qwen3.8-max-preview",
		Label:           "Qwen3.8 Max Preview",
		ContextLength:   1_000_000,
		InputModalities: []string{"text", "image"},
		Reasoning:       modelcatalog.Reasoning{Status: modelcatalog.ReasoningReady},
	}}}
	manager := NewManager(nil, Config{ModelCatalog: catalog}, nil)
	encoded, err := manager.resolveCodexCustomProviderModelMetadata(AgentCodex, AgentConfig{
		ProviderMode:  AgentProviderModeAgentDefaults,
		ModelProvider: "qwen-cloud",
		Model:         "qwen3.8-max-preview",
	})
	if err != nil {
		t.Fatal(err)
	}
	var metadata codexModelMetadata
	if err := json.Unmarshal([]byte(encoded), &metadata); err != nil {
		t.Fatal(err)
	}
	if catalog.lastID != "qwen-cloud" || metadata.ContextWindow != 1_000_000 || !reflect.DeepEqual(metadata.InputModalities, []string{"text", "image"}) {
		t.Fatalf("provider = %q, metadata = %#v", catalog.lastID, metadata)
	}
}

func TestResolveCodexCustomProviderModelMetadataPreservesNativeCatalog(t *testing.T) {
	for _, providerID := range []string{"", AgentCodex, provider.ProviderOpenAI, CodexProviderOpenAIAPIKey} {
		catalog := &codexMetadataCatalog{err: errors.New("must not be called")}
		manager := NewManager(nil, Config{ModelCatalog: catalog}, nil)
		metadata, err := manager.resolveCodexCustomProviderModelMetadata(AgentCodex, AgentConfig{
			ProviderMode:  AgentProviderModeAgentDefaults,
			ModelProvider: providerID,
			Model:         provider.OpenAIModelGPT62Sol,
		})
		if err != nil || metadata != "" || catalog.calls != 0 {
			t.Fatalf("provider %q: metadata = %q, error = %v, catalog calls = %d", providerID, metadata, err, catalog.calls)
		}
	}
}

func TestResolveCodexCustomProviderModelMetadataRejectsIncompleteCatalog(t *testing.T) {
	manager := NewManager(nil, Config{ModelCatalog: &codexMetadataCatalog{models: []modelcatalog.Model{{Value: "unknown"}}}}, nil)
	metadata, err := manager.resolveCodexCustomProviderModelMetadata(AgentCodex, AgentConfig{
		ProviderMode:  AgentProviderModeAgentDefaults,
		ModelProvider: "custom",
		Model:         "unknown",
	})
	if err == nil || metadata != "" {
		t.Fatalf("metadata = %q, error = %v", metadata, err)
	}
}

func TestResolveCodexCustomProviderModelMetadataPreservesKnownEmptyReasoningEfforts(t *testing.T) {
	manager := NewManager(nil, Config{ModelCatalog: &codexMetadataCatalog{models: []modelcatalog.Model{{
		Value:           "automatic",
		ContextLength:   128_000,
		InputModalities: []string{"text"},
		Reasoning:       modelcatalog.Reasoning{Status: modelcatalog.ReasoningReady},
	}}}}, nil)
	encoded, err := manager.resolveCodexCustomProviderModelMetadata(AgentCodex, AgentConfig{
		ProviderMode:  AgentProviderModeAgentDefaults,
		ModelProvider: "custom",
		Model:         "automatic",
	})
	if err != nil {
		t.Fatal(err)
	}
	var metadata codexModelMetadata
	if err := json.Unmarshal([]byte(encoded), &metadata); err != nil {
		t.Fatal(err)
	}
	if metadata.ReasoningEfforts == nil || len(metadata.ReasoningEfforts) != 0 {
		t.Fatalf("reasoning efforts = %#v", metadata.ReasoningEfforts)
	}
}

func TestResolveCodexCustomProviderModelMetadataAllowsUnknownReasoningDefault(t *testing.T) {
	manager := NewManager(nil, Config{ModelCatalog: &codexMetadataCatalog{models: []modelcatalog.Model{{
		Value:           "custom",
		ContextLength:   128_000,
		InputModalities: []string{"text"},
		Reasoning: modelcatalog.Reasoning{
			Status:  modelcatalog.ReasoningReady,
			Efforts: []string{"low", "high"},
		},
	}}}}, nil)
	encoded, err := manager.resolveCodexCustomProviderModelMetadata(AgentCodex, AgentConfig{
		ProviderMode:  AgentProviderModeAgentDefaults,
		ModelProvider: "custom",
		Model:         "custom",
	})
	if err != nil {
		t.Fatal(err)
	}
	var metadata map[string]any
	if err := json.Unmarshal([]byte(encoded), &metadata); err != nil {
		t.Fatal(err)
	}
	if _, ok := metadata["default_reasoning_effort"]; ok {
		t.Fatalf("metadata = %#v", metadata)
	}
	if !reflect.DeepEqual(metadata["reasoning_efforts"], []any{"low", "high"}) {
		t.Fatalf("metadata = %#v", metadata)
	}
}

func (*codexMetadataCatalog) AgentModels(string) []modelcatalog.Model {
	return nil
}

func TestResolveCodexCustomProviderModelMetadataUsesCanonicalCapabilities(t *testing.T) {
	catalog := &codexMetadataCatalog{models: []modelcatalog.Model{{
		Value:           "moonshotai/kimi-k3",
		Label:           "Kimi K3",
		Description:     "Agentic reasoning model",
		ContextLength:   1_048_576,
		InputModalities: []string{"text", "image"},
		Reasoning: modelcatalog.Reasoning{
			Status:        modelcatalog.ReasoningReady,
			Efforts:       []string{"low", "high", "max"},
			DefaultEffort: "max",
		},
	}}}
	manager := NewManager(nil, Config{ModelCatalog: catalog}, nil)
	cfg := AgentConfig{
		ProviderMode:  AgentProviderModeAgentDefaults,
		ModelProvider: provider.ProviderOpenRouter,
		Model:         "moonshotai/kimi-k3",
	}
	encoded, err := manager.resolveCodexCustomProviderModelMetadata(AgentCodex, cfg)
	if err != nil {
		t.Fatal(err)
	}

	var metadata codexModelMetadata
	if err := json.Unmarshal([]byte(encoded), &metadata); err != nil {
		t.Fatal(err)
	}
	if metadata.ID != "moonshotai/kimi-k3" || metadata.ContextWindow != 1_048_576 ||
		metadata.DefaultReasoningEffort != "max" ||
		!reflect.DeepEqual(metadata.InputModalities, []string{"text", "image"}) ||
		!reflect.DeepEqual(metadata.ReasoningEfforts, []string{"low", "high", "max"}) {
		t.Fatalf("metadata = %#v", metadata)
	}
	if catalog.calls != 1 {
		t.Fatalf("provider catalog calls = %d, want 1", catalog.calls)
	}
	catalog.err = modelcatalog.ErrCatalogUnavailable
	if metadata, err := manager.resolveCodexCustomProviderModelMetadata(AgentCodex, cfg); err == nil || metadata != "" {
		t.Fatalf("metadata = %q, catalog error = %v", metadata, err)
	}
}

func TestProcessEnvOnlySerializesProcessConfiguration(t *testing.T) {
	t.Setenv(codexModelMetadataEnv, `{"id":"stale"}`)
	catalog := &codexMetadataCatalog{err: errors.New("must not be called")}
	manager := NewManager(nil, Config{ModelCatalog: catalog}, nil)
	env := manager.processEnv(AgentCodex, AgentConfig{
		ProviderMode:  AgentProviderModeAgentDefaults,
		ModelProvider: provider.ProviderOpenRouter,
		Model:         "moonshotai/kimi-k3",
	})
	if got := env[codexModelMetadataEnv]; got != "" {
		t.Fatalf("Codex inherited model metadata %q", got)
	}
	if catalog.calls != 0 {
		t.Fatalf("process environment performed %d catalog calls", catalog.calls)
	}
}
