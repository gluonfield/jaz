package sessions

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/plugins"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionoverview"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

type overviewHandlerStore struct {
	view storage.SessionOverview
}

func (s overviewHandlerStore) LoadSessionOverview(context.Context, string) (storage.SessionOverview, error) {
	return s.view, nil
}

func (overviewHandlerStore) ListRunningBotChildren(context.Context, string, string) ([]storage.ChildThreadTitle, error) {
	return nil, nil
}

type overviewHandlerLive map[string]acp.HydrationView

func (live overviewHandlerLive) HydrationJobs([]string) map[string]acp.HydrationView { return live }

func TestOverviewHandlerReturnsFlattenedMetadata(t *testing.T) {
	now := time.Date(2026, 7, 20, 10, 0, 0, 0, time.UTC)
	store := overviewHandlerStore{view: storage.SessionOverview{
		PresentationEvents: []sessionevents.Event{{Type: "artifact", Artifact: &sessionevents.PresentationEvent{Kind: sessionevents.PresentationPluginView, View: &sessionevents.PluginView{Reference: "example/status", Title: "Progress", File: "status.json", WidgetCode: "<p>Progress</p>"}}}},
		Threads: []storage.OverviewThread{{
			ID: "child", Slug: "child", ACPAgent: "codex", Status: storage.StatusIdle,
			Archived: true, UpdatedAt: now,
		}},
		SubagentEvents: []sessionevents.Event{{
			Seq: 42, Type: sessionevents.TypeProviderSubagent, At: now,
			ProviderSubagent: &sessionevents.ProviderSubagentEvent{
				Provider: "codex", ID: "/root/newton", ThreadID: "provider-thread", ParentID: "provider-parent",
				Name: "Newton", Status: "completed", StartedAtMs: 1, CompletedAtMs: 2,
			},
		}},
	}}
	start := now.Add(-time.Minute)
	live := overviewHandlerLive{"child": {ID: "child", State: acp.StateRunning, TurnStartedAt: start}}
	handler := NewOverviewHandler(sessionoverview.NewService(store, live, plugins.New(runtimefiles.New(t.TempDir()))))
	request := httptest.NewRequest(http.MethodGet, "/v1/sessions/parent/overview", nil)
	request.SetPathValue("session", "parent")
	response := httptest.NewRecorder()

	handler.ServeHTTP(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var body overviewResponse
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.PluginViews) != 1 || body.PluginViews[0].Reference != "example/status" || body.PluginViews[0].File != "status.json" {
		t.Fatalf("plugin views = %+v", body.PluginViews)
	}
	if len(body.Threads) != 1 || !body.Threads[0].Archived || !body.Threads[0].TurnStartedAt.Equal(start) {
		t.Fatalf("threads = %#v", body.Threads)
	}
	if len(body.Subagents) != 1 || body.Subagents[0].Name != "Newton" || body.Subagents[0].Key == "" || body.Subagents[0].Seq != 42 {
		t.Fatalf("subagents = %#v", body.Subagents)
	}
	if body.Subagents[0].ProviderSubagentEvent != *store.view.SubagentEvents[0].ProviderSubagent {
		t.Fatalf("overview lost provider lifecycle data: %s", response.Body.String())
	}
}
