package sqlite

import (
	"fmt"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

func TestLoadSessionOverviewIgnoresTranscriptWindowAndIncludesArchivedChildren(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	parent, err := store.CreateSession(storage.CreateSession{Slug: "overview-parent"})
	if err != nil {
		t.Fatal(err)
	}
	child, err := store.CreateSession(storage.CreateSession{Slug: "archived-child", ParentID: parent.ID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.CreateSession(storage.CreateSession{
		Slug: "sourced-child", ParentID: parent.ID, SourceType: storage.SourceLoopRun,
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.SetArchived(child.ID, true); err != nil {
		t.Fatal(err)
	}
	events := []sessionevents.Event{
		providerSubagentEvent("/root/newton", "Newton"),
		providerSubagentEvent("/root/noether", "Noether"),
		{Type: sessionevents.TypeAgentSession, AgentSession: &sessionevents.AgentSession{Auth: &sessionevents.AgentAuthIdentity{Kind: "account", Label: "ChatGPT Pro"}}},
		{Type: "artifact", Artifact: &sessionevents.PresentationEvent{Kind: sessionevents.PresentationPluginView, View: &sessionevents.PluginView{Reference: "example/status", Title: "Old", WidgetCode: "<p>old</p>", File: "status.json"}}},
		{Type: "artifact", Artifact: &sessionevents.PresentationEvent{Kind: sessionevents.PresentationPluginView, View: &sessionevents.PluginView{Reference: "example/status", Title: "Current", WidgetCode: "<p>current</p>", File: "status.json"}}},
		{Type: "artifact", Artifact: &sessionevents.PresentationEvent{Kind: sessionevents.PresentationPluginView, View: &sessionevents.PluginView{Reference: "example/summary", Title: "Summary", WidgetCode: "<p>summary</p>", File: "summary.json"}}},
		{Type: "artifact", Artifact: &sessionevents.PresentationEvent{Kind: sessionevents.PresentationCanvas}},
		{Type: sessionevents.TypeAgentTask, AgentTask: &sessionevents.AgentTask{ID: "background", State: "running", CanStop: true}},
	}
	for i := range 300 {
		events = append(events, sessionevents.Event{Type: "note", Content: fmt.Sprintf("filler-%d", i)})
	}
	if err := store.AppendSessionEvents(parent.ID, events...); err != nil {
		t.Fatal(err)
	}

	view, err := store.LoadSessionOverview(t.Context(), parent.Slug)
	if err != nil {
		t.Fatal(err)
	}
	views := sessionevents.LatestPluginViews(view.PresentationEvents)
	if len(view.PresentationEvents) != 3 || len(views) != 2 || views[0].Reference != "example/summary" || views[1].Title != "Current" {
		t.Fatalf("saved plugin views outside transcript window = %+v", views)
	}
	if len(view.Threads) != 1 || view.Threads[0].ID != child.ID || !view.Threads[0].Archived {
		t.Fatalf("threads = %#v", view.Threads)
	}
	if len(view.SubagentEvents) != 2 {
		t.Fatalf("subagent events = %#v", view.SubagentEvents)
	}
	if len(view.AgentEvents) != 2 || view.AgentEvents[0].AgentSession.Auth.Label != "ChatGPT Pro" || view.AgentEvents[1].AgentTask.ID != "background" {
		t.Fatalf("agent state outside transcript window = %#v", view.AgentEvents)
	}
}

func providerSubagentEvent(id, name string) sessionevents.Event {
	return sessionevents.Event{
		Type: sessionevents.TypeProviderSubagent,
		ProviderSubagent: &sessionevents.ProviderSubagentEvent{
			Provider: "codex", ID: id, Name: name, Status: "completed",
		},
	}
}
