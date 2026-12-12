package modelcapabilities

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/modelcatalog"
	"github.com/gluonfield/jaz/backend/internal/provider"
)

func TestProviderModelsReturnsUnavailableWhenCatalogIsNotWarm(t *testing.T) {
	handler := NewHandler(modelcatalog.NewService(provider.StaticSource(map[string]provider.ModelProviderConfig{
		provider.ProviderOpenRouter: {},
	})))
	req := httptest.NewRequest(http.MethodGet, "/v1/model-providers/openrouter/models", nil)
	req.SetPathValue("provider", provider.ProviderOpenRouter)
	res := httptest.NewRecorder()

	handler.ProviderModels(res, req)

	if res.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
}

func TestProviderModelsServesReadyModelsAlongsidePendingMetadata(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/model-providers/{provider}/models", NewHandler(modelcatalog.NewService(nil)).ProviderModels)

	for _, providerID := range []string{" OpenAI ", acp.CodexProviderOpenAIAPIKey} {
		t.Run(providerID, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/v1/model-providers/"+url.PathEscape(providerID)+"/models?agent=%20Codex%20", nil)
			res := httptest.NewRecorder()
			mux.ServeHTTP(res, req)

			if res.Code != http.StatusOK {
				t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
			}
			var body providerModelsResponse
			if err := json.Unmarshal(res.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			reasoning := make(map[string]acp.ReasoningCapabilities, len(body.Models))
			for _, model := range body.Models {
				reasoning[model.Value] = model.Reasoning
			}
			astra := reasoning[provider.OpenAIModelGPT63Astra]
			if astra.Status != modelcatalog.ReasoningPending || len(astra.Efforts) != 0 {
				t.Fatalf("Astra reasoning = %#v, want pending", astra)
			}
			sol := reasoning[provider.OpenAIModelGPT62Sol]
			if sol.Status != modelcatalog.ReasoningReady || !slices.Contains(sol.Efforts, "xhigh") {
				t.Fatalf("Sol reasoning = %#v, want ready with xhigh", sol)
			}
		})
	}
}

type blockingModelSource struct {
	slowStarted chan struct{}
	releaseSlow chan struct{}
	slowCalls   atomic.Int32
}

func (s *blockingModelSource) DiscoverModels(ctx context.Context, agent string) (acp.AgentModelCatalog, error) {
	if agent == acp.AgentAntigravity {
		if s.slowCalls.Add(1) == 1 {
			close(s.slowStarted)
		}
		select {
		case <-s.releaseSlow:
			return acp.AgentModelCatalog{Models: []acp.AgentModel{{Value: "gemini-4-neon", Label: "Gemini 4 Neon"}}}, nil
		case <-ctx.Done():
			return acp.AgentModelCatalog{}, ctx.Err()
		}
	}
	return acp.AgentModelCatalog{Models: []acp.AgentModel{{Value: "gpt-6.1-sol", Label: "GPT-6.1 Sol"}}}, nil
}

func TestAgentModelsHandlerCoalescesSameAgentAndNeverBlocksOtherAgents(t *testing.T) {
	source := &blockingModelSource{
		slowStarted: make(chan struct{}),
		releaseSlow: make(chan struct{}),
	}
	handler := NewAgentModelsHandler(source)

	var wg sync.WaitGroup
	slowResponses := make([]*httptest.ResponseRecorder, 2)
	for i := range slowResponses {
		slowResponses[i] = httptest.NewRecorder()
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			req := httptest.NewRequest(http.MethodGet, "/v1/acp/agents/antigravity/models", nil)
			req.SetPathValue("agent", acp.AgentAntigravity)
			handler.ServeHTTP(slowResponses[idx], req)
		}(i)
	}

	<-source.slowStarted
	// A slow Antigravity discovery must not block Codex model discovery.
	fastReq := httptest.NewRequest(http.MethodGet, "/v1/acp/agents/codex/models", nil)
	fastReq.SetPathValue("agent", acp.AgentCodex)
	fastRes := httptest.NewRecorder()
	fastStart := time.Now()
	handler.ServeHTTP(fastRes, fastReq)
	if fastRes.Code != http.StatusOK || time.Since(fastStart) > 500*time.Millisecond {
		t.Fatalf("fast codex discovery failed or blocked: status=%d elapsed=%v", fastRes.Code, time.Since(fastStart))
	}

	// Give the second antigravity request a moment to attach to the in-flight call.
	time.Sleep(25 * time.Millisecond)
	close(source.releaseSlow)
	wg.Wait()

	if calls := source.slowCalls.Load(); calls != 1 {
		t.Fatalf("concurrent antigravity requests invoked DiscoverModels %d times, want 1", calls)
	}
	for i, res := range slowResponses {
		if res.Code != http.StatusOK {
			t.Fatalf("slow response %d status = %d, body = %s", i, res.Code, res.Body.String())
		}
	}
}
