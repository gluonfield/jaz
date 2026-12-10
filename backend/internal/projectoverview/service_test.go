package projectoverview_test

import (
	"context"
	"io"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/bots"
	"github.com/gluonfield/jaz/backend/internal/loops"
	"github.com/gluonfield/jaz/backend/internal/projectoverview"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

// live is what the ACP manager knows of running agents.
type live struct{ waiting map[string]bool }

func (l live) Thinking(id string) bool     { return !l.waiting[id] }
func (l live) AwaitsAnswer(id string) bool { return l.waiting[id] }

type botList map[string]bots.Bot

func (b botList) Load(id string) (bots.Bot, error) {
	bot, ok := b[id]
	if !ok {
		return bots.Bot{}, storage.ErrBotNotFound
	}
	return bot, nil
}

type appList []storage.App

func (a appList) ListApps(context.Context, storage.AppListFilter) ([]storage.App, error) {
	return a, nil
}

type noRuns struct{}

func (noRuns) StartLoopRun(context.Context, loops.Execution) {}

type fixture struct {
	store    *sqlitestore.Store
	projects *projects.Service
	overview *projectoverview.Service
	project  projects.Project
	threads  map[string]string
}

// newFixture files a coordinated project's work the way Jaz does: a lead
// thread in the project working a tool, its subagent, the coordinator's
// worker waiting on the user, and a chat outside the project.
func newFixture(t *testing.T) fixture {
	t.Helper()
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	bus := sessionevents.New()
	projectService := projects.New(runtimefiles.New(root), store, bus)
	routines := loops.NewService(store, noRuns{}, log.New(io.Discard), loops.WithProjects(projectService))
	thread := func(in storage.CreateSession) string {
		in.Runtime, in.WorkspaceID = storage.RuntimeACP, storage.LocalWorkspaceID
		session, err := store.CreateSession(in)
		if err != nil {
			t.Fatal(err)
		}
		return session.ID
	}
	ids := map[string]string{"coordinator": thread(storage.CreateSession{Title: "Foreman"})}
	if err := store.SaveBot(storage.BotRecord{ThreadID: ids["coordinator"], WorkspaceID: storage.LocalWorkspaceID, Kind: "bot"}); err != nil {
		t.Fatal(err)
	}
	project, err := projectService.Create(t.Context(), projects.Project{Name: "Pumps", CoordinatorBotID: ids["coordinator"]})
	if err != nil {
		t.Fatal(err)
	}
	ids["lead"] = thread(storage.CreateSession{Title: "Quote pumps"})
	if err := store.SetThreadSpace(ids["lead"], project.ID); err != nil {
		t.Fatal(err)
	}
	ids["subagent"] = thread(storage.CreateSession{Title: "Read the spec", ParentID: ids["lead"]})
	ids["worker"] = thread(storage.CreateSession{Title: "Ask about flow", SourceType: storage.SourceBotWorker, SourceID: ids["coordinator"]})
	ids["outside"] = thread(storage.CreateSession{Title: "Holiday"})
	for _, id := range []string{ids["lead"], ids["worker"]} {
		if err := store.UpdateSessionStatus(id, acp.StateRunning, "", time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	err = store.AppendSessionEvents(ids["lead"], sessionevents.Event{Type: "acp_tool", ACP: &sessionevents.ACPEvent{
		ID:        ids["lead"],
		ToolCalls: []sessionevents.ACPToolCall{{ID: "call-1", ToolName: "bash", Title: "Run pump sizing", Status: "in_progress"}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	err = store.AppendSessionEvents(ids["subagent"], sessionevents.Event{Type: sessionevents.TypeArtifact, Artifact: &sessionevents.PresentationEvent{
		Kind:      sessionevents.PresentationArtifact,
		Presented: true,
		Artifact:  &sessionevents.ArtifactEvent{Title: "Pump curve", ArtifactType: "html", WidgetCode: "<svg/>"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := routines.Create(loops.CreateLoop{Name: "Chase quotes", Prompt: "chase the pump quotes", ACPAgent: "codex", SpaceID: project.ID, Schedule: loops.Schedule{Kind: loops.ScheduleCron, Expr: "0 * * * *", Timezone: "UTC"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := projectService.PutFile(project.ID, "specs/pump.md", strings.NewReader("P-40")); err != nil {
		t.Fatal(err)
	}
	other := "elsewhere"
	return fixture{
		store:    store,
		projects: projectService,
		project:  project,
		threads:  ids,
		overview: &projectoverview.Service{
			Projects: projectService,
			Store:    store,
			Bots:     botList{ids["coordinator"]: {ID: ids["coordinator"], Kind: "bot", Name: "Foreman", Status: acp.StateRunning}},
			Routines: routines,
			Apps: appList{
				{ID: "tracker", Title: "Quote tracker", Kind: "artifact", SpaceID: &project.ID},
				{ID: "board", Title: "Pump board", Kind: "board", SpaceID: &project.ID},
				{ID: "other", Title: "Holiday plan", Kind: "artifact", SpaceID: &other},
			},
			Live:   live{waiting: map[string]bool{ids["worker"]: true}},
			Events: bus,
		},
	}
}

func find(threads []projectoverview.Thread, id string) *projectoverview.Thread {
	for i := range threads {
		if threads[i].ID == id {
			return &threads[i]
		}
		if found := find(threads[i].Children, id); found != nil {
			return found
		}
	}
	return nil
}

func TestOverviewShowsTheProjectsWorkInJazCloudsShape(t *testing.T) {
	f := newFixture(t)
	paused := true
	if _, err := f.projects.Update(t.Context(), f.project.ID, projects.Patch{Paused: &paused}); err != nil {
		t.Fatal(err)
	}
	overview, err := f.overview.Get(context.Background(), f.project.ID)
	if err != nil {
		t.Fatal(err)
	}

	if len(overview.Threads) != 2 || find(overview.Threads, f.threads["outside"]) != nil || find(overview.Threads, f.threads["coordinator"]) != nil {
		t.Fatalf("roots = %+v", overview.Threads)
	}
	lead := find(overview.Threads, f.threads["lead"])
	if lead == nil || lead.OverviewState != projectoverview.StateWorking || len(lead.Children) != 1 || lead.Children[0].ID != f.threads["subagent"] || lead.ChildTally == nil || *lead.ChildTally != (projectoverview.ChildTally{Done: 1, Total: 1}) {
		t.Fatalf("lead = %+v", lead)
	}
	if lead.Worker == nil || lead.Worker.Executor != "device" || !lead.Worker.Thinking || lead.Worker.ActiveTool == nil || lead.Worker.ActiveTool.Tool != "bash" || lead.Worker.ActiveTool.Title != "Run pump sizing" {
		t.Fatalf("lead worker = %+v", lead.Worker)
	}
	if worker := find(overview.Threads, f.threads["worker"]); worker == nil || worker.OverviewState != projectoverview.StateNeedsAttention || worker.Worker.Thinking {
		t.Fatalf("coordinator's worker = %+v", worker)
	}
	if c := overview.Coordinator; c == nil || c.ThreadID != f.threads["coordinator"] || c.Name != "Foreman" || c.Status != "running" {
		t.Fatalf("coordinator = %+v", c)
	}
	if len(overview.Routines) != 1 || overview.Routines[0].Status != loops.StatusActive || overview.Routines[0].EffectiveStatus != loops.StatusPaused {
		t.Fatalf("routines = %+v", overview.Routines)
	}
	titles := []string{}
	for _, artifact := range overview.Artifacts {
		titles = append(titles, artifact.Kind+":"+artifact.Title)
	}
	slices.Sort(titles)
	if !slices.Equal(titles, []string{"app:Quote tracker", "inline_artifact:Pump curve"}) {
		t.Fatalf("artifacts = %v", titles)
	}
	if len(overview.Files) != 1 || overview.Files[0].Path != "specs/pump.md" {
		t.Fatalf("files = %+v", overview.Files)
	}
	want := projectoverview.Counts{TotalThreads: 3, WorkingThreads: 1, NeedsAttention: 1, IdleThreads: 1, Routines: 1, Files: 1, Artifacts: 2}
	if overview.Counts != want || !overview.Project.Paused || overview.Project.Role != "admin" {
		t.Fatalf("counts = %+v, project = %+v", overview.Counts, overview.Project)
	}
}

func TestOverviewInheritsProjectThroughNestedDelegation(t *testing.T) {
	f := newFixture(t)
	nested, err := f.store.CreateSession(storage.CreateSession{
		Title: "Check tolerances", ParentID: f.threads["subagent"], Runtime: storage.RuntimeACP,
	})
	if err != nil {
		t.Fatal(err)
	}
	overview, err := f.overview.Get(t.Context(), f.project.ID)
	if err != nil {
		t.Fatal(err)
	}
	parent := find(overview.Threads, f.threads["subagent"])
	if parent == nil || len(parent.Children) != 1 || parent.Children[0].ID != nested.ID {
		t.Fatalf("nested project thread missing under its parent: %+v", parent)
	}
}

type sent struct {
	kind  string
	value any
}

func TestOverviewChangesReachOnlyItsWatchers(t *testing.T) {
	f := newFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	changes := f.overview.Watch(ctx, f.project.ID)
	previous, err := f.overview.Get(ctx, f.project.ID)
	if err != nil {
		t.Fatal(err)
	}
	affects := func(event sessionevents.Event) bool {
		t.Helper()
		f.overview.Events.Publish(event)
		select {
		case <-changes.Ready():
		case <-time.After(5 * time.Second):
			t.Fatal("no change gathered")
		}
		return changes.Take(previous.Shows())
	}
	if affects(sessionevents.Event{SessionID: f.threads["outside"], Type: "acp"}) {
		t.Fatal("a chat outside the project changed its overview")
	}
	f.overview.Events.Publish(sessionevents.Event{SessionID: "another-project", Type: sessionevents.TypeProject})
	if affects(sessionevents.Event{SessionID: f.threads["outside"], Type: sessionevents.TypeTurnFinished}) {
		t.Fatal("another project changed this overview")
	}
	if !affects(sessionevents.Event{SessionID: f.threads["subagent"], Type: "acp_tool"}) {
		t.Fatal("the subagent's work did not change the overview")
	}
	if !affects(sessionevents.Event{SessionID: f.threads["coordinator"], Type: "acp"}) {
		t.Fatal("the coordinator's work did not change the overview")
	}

	if err := f.store.UpdateSessionStatus(f.threads["lead"], acp.StateIdle, "", time.Now()); err != nil {
		t.Fatal(err)
	}
	current, err := f.overview.Get(ctx, f.project.ID)
	if err != nil {
		t.Fatal(err)
	}
	var got []sent
	record := func(kind string, value any) error {
		got = append(got, sent{kind, value})
		return nil
	}
	if err := projectoverview.Diff(previous, current, record); err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].kind != "thread_updated" || got[0].value.(projectoverview.Thread).ID != f.threads["lead"] || got[1].kind != "counts" {
		t.Fatalf("idle lead sent %+v", got)
	}

	if err := f.store.SetThreadSpace(f.threads["lead"], ""); err != nil {
		t.Fatal(err)
	}
	gone, err := f.overview.Get(ctx, f.project.ID)
	if err != nil {
		t.Fatal(err)
	}
	got = nil
	if err := projectoverview.Diff(current, gone, record); err != nil {
		t.Fatal(err)
	}
	var removed []string
	for _, item := range got {
		if item.kind == "thread_removed" {
			removed = append(removed, item.value.(map[string]string)["thread_id"])
		}
	}
	slices.Sort(removed)
	want := []string{f.threads["lead"], f.threads["subagent"]}
	slices.Sort(want)
	if !slices.Equal(removed, want) {
		t.Fatalf("leaving the project removed %v, want %v; sent %+v", removed, want, got)
	}
}
