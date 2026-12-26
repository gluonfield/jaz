package modelcatalog

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/provider"
)

func TestServiceReturnsStartupOpenRouterCatalog(t *testing.T) {
	requests := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if r.URL.Path != "/api/v1/models" || r.URL.Query().Get("output_modalities") != "text,image" {
			t.Fatalf("unexpected upstream request %s?%s", r.URL.Path, r.URL.RawQuery)
		}
		_, _ = w.Write([]byte(`{"data":[{
			"id":"anthropic/claude-sonnet-4.6",
			"name":"Anthropic: Claude Sonnet 4.6",
			"description":"Fast agentic model",
			"context_length":200000,
			"architecture":{"input_modalities":["text","image","audio","image"]},
			"pricing":{"prompt":"0.000003","completion":"0.000015"},
			"reasoning":{"supported_efforts":["max","high","medium","low"],"default_effort":"medium"}
		}]}`))
	}))
	defer upstream.Close()

	service := NewService(provider.StaticSource(map[string]provider.ModelProviderConfig{
		provider.ProviderOpenRouter: {BaseURL: upstream.URL + "/api/v1"},
	}))
	if err := service.Warm(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := service.Warm(context.Background()); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		models, err := service.ProviderModels(provider.ProviderOpenRouter)
		if err != nil {
			t.Fatal(err)
		}
		if len(models) != 1 ||
			models[0].Value != "anthropic/claude-sonnet-4.6" ||
			models[0].Label != "Claude Sonnet 4.6" ||
			models[0].Description != "Fast agentic model" ||
			models[0].ContextLength != 200000 ||
			models[0].Pricing.Input != 0.000003 ||
			models[0].Pricing.Output != 0.000015 {
			t.Fatalf("unexpected models %#v", models)
		}
		if strings.Join(models[0].InputModalities, ",") != "text,image" {
			t.Fatalf("input modalities = %#v", models[0].InputModalities)
		}
		if strings.Join(models[0].Reasoning.Efforts, ",") != "low,medium,high,max" {
			t.Fatalf("reasoning efforts = %#v", models[0].Reasoning.Efforts)
		}
	}
	if requests != 1 {
		t.Fatalf("upstream requests = %d, want 1", requests)
	}
}

func TestServiceDoesNotFetchOpenRouterOnProviderModels(t *testing.T) {
	requests := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		_, _ = w.Write([]byte(`{"data":[]}`))
	}))
	defer upstream.Close()

	service := NewService(provider.StaticSource(map[string]provider.ModelProviderConfig{
		provider.ProviderOpenRouter: {BaseURL: upstream.URL + "/api/v1"},
	}))
	if _, err := service.ProviderModels(provider.ProviderOpenRouter); err == nil {
		t.Fatal("expected missing startup catalog to fail")
	}
	if requests != 0 {
		t.Fatalf("upstream requests = %d, want 0", requests)
	}
}

func TestServiceWarmFetchesOpenRouterCatalogOnceUnderConcurrency(t *testing.T) {
	var requests atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		time.Sleep(20 * time.Millisecond)
		_, _ = w.Write([]byte(`{"data":[]}`))
	}))
	defer upstream.Close()

	service := NewService(provider.StaticSource(map[string]provider.ModelProviderConfig{
		provider.ProviderOpenRouter: {BaseURL: upstream.URL + "/api/v1"},
	}))
	var wg sync.WaitGroup
	start := make(chan struct{})
	errs := make(chan error, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			errs <- service.Warm(context.Background())
		}()
	}
	close(start)
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	if got := requests.Load(); got != 1 {
		t.Fatalf("upstream requests = %d, want 1", got)
	}
}

func TestServiceFetchesOllamaModels(t *testing.T) {
	var (
		shownMu sync.Mutex
		shown   []string
	)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			if r.Method != http.MethodGet || r.URL.RawQuery != "" {
				http.Error(w, "unexpected models request", http.StatusBadRequest)
				return
			}
			_, _ = w.Write([]byte(`{"data":[
				{"id":"qwen3.6:latest","object":"model","created":1783060111,"owned_by":"library"},
				{"id":"gemma3:270m"},
				{"id":""}
			]}`))
		case "/api/show":
			var input struct {
				Model string `json:"model"`
			}
			if r.Method != http.MethodPost || r.Header.Get("Content-Type") != "application/json" || json.NewDecoder(r.Body).Decode(&input) != nil {
				http.Error(w, "unexpected show request", http.StatusBadRequest)
				return
			}
			shownMu.Lock()
			shown = append(shown, input.Model)
			shownMu.Unlock()
			if input.Model == "qwen3.6:latest" {
				_, _ = w.Write([]byte(`{"capabilities":["completion","thinking","tools"]}`))
				return
			}
			_, _ = w.Write([]byte(`{"capabilities":["completion"]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()

	service := NewService(provider.StaticSource(map[string]provider.ModelProviderConfig{
		provider.ProviderOllama: {BaseURL: upstream.URL + "/v1"},
	}))
	models, err := service.ProviderModels(provider.ProviderOllama)
	if err != nil {
		t.Fatal(err)
	}
	if len(models) != 2 || models[0].Value != "qwen3.6:latest" || models[0].Label != "qwen3.6:latest" {
		t.Fatalf("unexpected models %#v", models)
	}
	if models[0].Reasoning.Status != ReasoningReady || !models[0].Reasoning.Automatic || len(models[0].Reasoning.Efforts) != 0 {
		t.Fatalf("reasoning = %#v", models[0].Reasoning)
	}
	if models[1].Reasoning.Status != ReasoningUnavailable {
		t.Fatalf("non-thinking reasoning status = %q", models[1].Reasoning.Status)
	}
	shownMu.Lock()
	shownModels := slices.Clone(shown)
	shownMu.Unlock()
	slices.Sort(shownModels)
	if !slices.Equal(shownModels, []string{"gemma3:270m", "qwen3.6:latest"}) {
		t.Fatalf("shown models = %#v", shownModels)
	}
}

func TestServiceReportsUnavailableOllamaCatalog(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "down", http.StatusServiceUnavailable)
	}))
	defer upstream.Close()

	service := NewService(provider.StaticSource(map[string]provider.ModelProviderConfig{
		provider.ProviderOllama: {BaseURL: upstream.URL + "/v1"},
	}))
	if _, err := service.ProviderModels(provider.ProviderOllama); !errors.Is(err, ErrCatalogUnavailable) {
		t.Fatalf("error = %v, want catalog unavailable", err)
	}
}

func TestServiceFetchesAuthenticatedCustomProviderModels(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/compatible-mode/v1/models" || r.Header.Get("Authorization") != "Bearer qwen-key" {
			http.Error(w, "unexpected models request", http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"qwen3.8-max-preview","context_length":1000000},{"id":"qwen3-coder-plus","name":"Qwen3 Coder Plus"},{"id":"qwen3-max"}]}`))
	}))
	defer upstream.Close()

	service := NewServiceWithAPIKeyLookup(provider.StaticSource(map[string]provider.ModelProviderConfig{
		"qwen-cloud": {
			Type:         "openai-compatible",
			BaseURL:      upstream.URL + "/compatible-mode/v1",
			APIKeyEnv:    "JAZ_PROVIDER_QWEN_CLOUD_API_KEY",
			Capabilities: []string{provider.CapabilityChatCompletions},
		},
	}), func(keyEnv string) string {
		if keyEnv != "JAZ_PROVIDER_QWEN_CLOUD_API_KEY" {
			t.Fatalf("API key env = %q", keyEnv)
		}
		return "qwen-key"
	})
	if _, err := service.ProviderModels(provider.ProviderOpenAI); err != nil {
		t.Fatal(err)
	}
	models, err := service.ProviderModels("qwen-cloud")
	if err != nil {
		t.Fatal(err)
	}
	if len(models) != 3 || models[0].Value != "qwen3.8-max-preview" || models[0].ContextLength != 1_000_000 ||
		!slices.Equal(models[0].InputModalities, []string{"text", "image"}) ||
		models[1].Value != "qwen3-coder-plus" || models[1].Label != "Qwen3 Coder Plus" || models[2].Value != "qwen3-max" {
		t.Fatalf("models = %#v", models)
	}

	fallback := NewServiceWithAPIKeyLookup(provider.StaticSource(map[string]provider.ModelProviderConfig{
		"qwen-cloud": {
			Type:         "openai-compatible",
			BaseURL:      upstream.URL + "/compatible-mode/v1",
			APIKeyEnv:    "JAZ_PROVIDER_QWEN_CLOUD_API_KEY",
			DefaultModel: "qwen3.8-max-preview",
		},
	}), func(string) string { return "wrong-key" })
	models, err = fallback.ProviderModels("qwen-cloud")
	if err != nil || len(models) != 1 || models[0].Value != "qwen3.8-max-preview" || models[0].ContextLength != 0 {
		t.Fatalf("fallback models = %#v, error = %v", models, err)
	}
}

func TestServiceKeepsOllamaModelsWhenShowIsUnavailable(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			_, _ = w.Write([]byte(`{"data":[{"id":"local-model"}]}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer upstream.Close()

	models, err := NewService(provider.StaticSource(map[string]provider.ModelProviderConfig{
		provider.ProviderOllama: {BaseURL: upstream.URL + "/v1"},
	})).ProviderModels(provider.ProviderOllama)
	if err != nil || len(models) != 1 || models[0].Reasoning.Status != ReasoningUnavailable {
		t.Fatalf("models = %#v, err = %v", models, err)
	}
}

func TestServiceReturnsOpenAIBackendCatalog(t *testing.T) {
	models, err := NewService(nil).ProviderModels(codexOpenAIAPIKeyProvider)
	if err != nil {
		t.Fatal(err)
	}
	if len(models) == 0 || models[0].Value != provider.OpenAIModelGPT63Astra || models[0].Label != "GPT-6.3 Astra" {
		t.Fatalf("unexpected models %#v", models)
	}
	values := map[string]Model{}
	for _, model := range models {
		values[model.Value] = model
	}
	for _, value := range []string{provider.OpenAIModelGPT63Astra, provider.OpenAIModelGPT6Astra, provider.OpenAIModelGPT62Sol, provider.OpenAIModelGPT62Astra, provider.OpenAIModelGPT61Sol, provider.OpenAIModelGPT61Terra, provider.OpenAIModelGPT6Sol, provider.DefaultOpenAIModel} {
		if _, ok := values[value]; !ok {
			t.Fatalf("OpenAI catalog missing %s: %#v", value, models)
		}
	}
	if values[provider.OpenAIModelGPT6Sol].OpenRouterID != "openai/gpt-6-sol" || values[provider.OpenAIModelGPT61Sol].OpenRouterID != "openai/gpt-6.1-sol" {
		t.Fatalf("unexpected GPT-6 metadata %#v", values)
	}
	for value, model := range values {
		if model.ContextLength != 0 {
			t.Fatalf("static OpenAI model %q context length = %d", value, model.ContextLength)
		}
	}
	if models[0].Reasoning.Status != ReasoningPending {
		t.Fatalf("reasoning status = %q", models[0].Reasoning.Status)
	}

	warmed := warmOpenRouterTestService(t, `{"data":[{
		"id":"openai/gpt-6.3-astra",
		"name":"OpenAI: GPT-6.3 Astra",
		"reasoning":{"supported_efforts":["max","xhigh","high","medium","low"],"default_effort":"medium"}
	}]}`)
	models, err = warmed.ProviderModels(codexOpenAIAPIKeyProvider)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(models[0].Reasoning.Efforts, ",") != "low,medium,high,xhigh,max" {
		t.Fatalf("reasoning efforts = %#v", models[0].Reasoning.Efforts)
	}
}

func TestServiceRejectsOpenAIAPIKeyAliasWithoutResponsesCapability(t *testing.T) {
	service := NewService(provider.StaticSource(map[string]provider.ModelProviderConfig{
		provider.ProviderOpenAI: {Capabilities: []string{provider.CapabilityChatCompletions}},
	}))
	if _, err := service.ProviderModels(codexOpenAIAPIKeyProvider); err == nil {
		t.Fatal("Chat-only OpenAI override yielded the Codex API-key catalog")
	}
	if models, err := service.ProviderModels(provider.ProviderOpenAI); err != nil || len(models) == 0 {
		t.Fatalf("native OpenAI catalog = %#v, %v", models, err)
	}
}

func TestServiceDoesNotInventReasoningBeforeCatalogLoads(t *testing.T) {
	service := NewService(nil)
	models, err := service.ProviderModels(provider.ProviderOpenAI)
	if err != nil {
		t.Fatal(err)
	}
	if models[0].Reasoning.Status != ReasoningPending {
		t.Fatalf("reasoning status = %q", models[0].Reasoning.Status)
	}
}

func TestServiceAgentModelsUseRawOpenRouterReasoning(t *testing.T) {
	service := warmOpenRouterTestService(t, `{"data":[
		{"id":"anthropic/claude-fable-5.2","name":"Anthropic: Claude Fable 5.2","context_length":1000000,"reasoning":{"mandatory":true,"supported_efforts":["max","xhigh","high","medium","low"],"default_effort":"high"}},
		{"id":"anthropic/claude-sonnet-5.6","name":"Anthropic: Claude Sonnet 5.6","reasoning":{"mandatory":true,"supported_efforts":["max","xhigh","high","medium","low"],"default_effort":"medium"}},
		{"id":"anthropic/claude-opus-5","name":"Anthropic: Claude Opus 5","reasoning":{"mandatory":true,"supported_efforts":["max","xhigh","high","medium","low"],"default_effort":"medium"}},
		{"id":"anthropic/claude-haiku-5.5","name":"Anthropic: Claude Haiku 5.5","reasoning":{"supported_efforts":["max","xhigh","high","medium","low","none"],"default_effort":"medium"}}
	]}`)

	models := service.AgentModels("claude")
	efforts := map[string]Model{}
	for _, model := range models {
		efforts[model.Value] = model
	}
	fable := efforts["fable[1m]"]
	if fable.Label != "Fable 5.2" || fable.OpenRouterID != "anthropic/claude-fable-5.2" || fable.ContextLength != 0 {
		t.Fatalf("fable model = %#v", fable)
	}
	if strings.Join(fable.Reasoning.Efforts, ",") != "low,medium,high,xhigh,max" ||
		fable.Reasoning.DefaultEffort != "high" || !fable.Reasoning.Mandatory {
		t.Fatalf("fable reasoning = %#v", fable.Reasoning)
	}
	sonnet := efforts["sonnet"]
	if sonnet.Label != "Sonnet 5.6" || sonnet.OpenRouterID != "anthropic/claude-sonnet-5.6" ||
		strings.Join(sonnet.Reasoning.Efforts, ",") != "low,medium,high,xhigh,max" {
		t.Fatalf("sonnet model = %#v", sonnet)
	}
	if efforts["opus[1m]"].Label != "Opus 5.6" || efforts["opus[1m]"].OpenRouterID != "" ||
		efforts["opus[1m]"].Reasoning.Status != ReasoningUnavailable {
		t.Fatalf("opus model = %#v", efforts["opus[1m]"])
	}
	haiku := efforts["haiku"]
	if haiku.Label != "Haiku 5.5" || haiku.OpenRouterID != "anthropic/claude-haiku-5.5" ||
		strings.Join(haiku.Reasoning.Efforts, ",") != "none,low,medium,high,xhigh,max" || haiku.Reasoning.DefaultEffort != "medium" {
		t.Fatalf("haiku model = %#v", haiku)
	}
}

func TestServiceAgentModelsDoNotMirrorProviderContext(t *testing.T) {
	service := NewService(nil)
	for agent := range agentModels {
		for _, model := range service.AgentModels(agent) {
			if model.ContextLength != 0 {
				t.Fatalf("agent %q model %q mirrors context %d", agent, model.Value, model.ContextLength)
			}
		}
	}
}

func warmOpenRouterTestService(t *testing.T, body string) *Service {
	t.Helper()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(upstream.Close)
	service := NewService(provider.StaticSource(map[string]provider.ModelProviderConfig{
		provider.ProviderOpenRouter: {BaseURL: upstream.URL + "/api/v1"},
	}))
	if err := service.Warm(context.Background()); err != nil {
		t.Fatal(err)
	}
	return service
}
