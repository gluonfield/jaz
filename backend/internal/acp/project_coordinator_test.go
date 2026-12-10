package acp_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/app"
	"github.com/gluonfield/jaz/backend/internal/bots"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/coordinator"
	"github.com/gluonfield/jaz/backend/internal/plugins"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

// A bot that coordinates a project starts its turns knowing the project, as
// Jaz Cloud's coordinator does; other bots do not.
func TestACoordinatorBotStartsInItsProject(t *testing.T) {
	for _, coordinates := range []bool{true, false} {
		root := t.TempDir()
		store, err := sqlitestore.New(root)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = store.Close() })
		capture := filepath.Join(root, "launch-prompt")
		requestLog := filepath.Join(root, "requests.jsonl")
		layout := runtimefiles.New(root)
		projectService := projects.New(layout, store, sessionevents.New())
		inst := app.NewInstructionsStore(layout, store, cloudsync.New(store, nil), projectService)
		wiring, err := app.NewACPConfig(app.Config{}, store, inst, "", coordinator.NewBuilder(root, "", "", nil).WithInstructions(inst), nil, nil, nil, nil, nil, nil, nil, plugins.New(layout), nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		manager := newFakeNamedAgentManagerWithOptions(t, store, root, acp.AgentCodex, map[string]string{"JAZ_FAKE_ACP_CODEX_PROMPT_CAPTURE": capture, "JAZ_FAKE_ACP_REQUEST_LOG": requestLog}, "", "", func(cfg *acp.Config) {
			cfg.SystemPrompt = wiring.SystemPrompt
			cfg.TurnContext = wiring.TurnContext
		})
		t.Cleanup(manager.Close)
		manager.Projects = projectService
		session, err := manager.CreateSession(t.Context(), acp.SpawnRequest{ACPAgent: acp.AgentCodex, Slug: "foreman", SourceType: storage.SourceBot})
		if err != nil {
			t.Fatal(err)
		}
		if err := store.SaveBot(storage.BotRecord{ThreadID: session.ID, Kind: bots.KindBot}); err != nil {
			t.Fatal(err)
		}
		project := projects.Project{Name: "Pumps"}
		if coordinates {
			project.CoordinatorBotID = session.ID
		}
		if _, err := projectService.Create(t.Context(), project); err != nil {
			t.Fatal(err)
		}
		sendAndWait(t, t.Context(), manager, session.ID, "How are the pump quotes going?")
		launch, err := os.ReadFile(capture)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(launch), "update_project_status_canvas") {
			t.Fatal("project context entered launch instructions")
		}
		prompts := agentPrompts(t, requestLog)
		if len(prompts) != 1 || strings.Contains(prompts[0].context, "update_project_status_canvas") != coordinates {
			t.Fatalf("coordinating=%v bot turn context: %v", coordinates, prompts)
		}
	}
}

func TestDelegatedProjectThreadUsesProjectFoldersAndRendersManagedFiles(t *testing.T) {
	root := t.TempDir()
	work := t.TempDir()
	defaultFolder := t.TempDir()
	secondFolder := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	requestLog := filepath.Join(root, "requests.jsonl")
	layout := runtimefiles.New(root)
	projectsService := projects.New(layout, store, sessionevents.New())
	inst := app.NewInstructionsStore(layout, store, cloudsync.New(store, nil), projectsService)
	wiring, err := app.NewACPConfig(app.Config{}, store, inst, "", coordinator.NewBuilder(root, "", "", nil).WithInstructions(inst), nil, nil, nil, nil, nil, nil, nil, plugins.New(layout), nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	manager := newFakeNamedAgentManagerWithOptions(t, store, root, acp.AgentCodex,
		map[string]string{"JAZ_FAKE_ACP_REQUEST_LOG": requestLog}, "", "", func(cfg *acp.Config) {
			cfg.SystemPrompt = wiring.SystemPrompt
			cfg.TurnContext = wiring.TurnContext
		})
	t.Cleanup(manager.Close)
	manager.Projects = projectsService

	project, err := projectsService.Create(t.Context(), projects.Project{
		Name: "Bids",
		LocalFolders: []storage.ProjectLocalFolder{
			{Path: secondFolder, WorktreeMode: projects.WorktreeOff},
			{Path: defaultFolder, IsDefault: true, WorktreeMode: projects.WorktreeOff},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	create := func(parent, projectID, directory string) storage.Session {
		t.Helper()
		session, err := manager.CreateSession(t.Context(), acp.SpawnRequest{
			ACPAgent: acp.AgentCodex, ParentID: parent, SpaceID: projectID, Directory: directory,
		})
		if err != nil {
			t.Fatal(err)
		}
		return session
	}
	parent := create("", project.ID, work)
	child := create(parent.ID, "", "")
	if ref := child.RuntimeRef; ref.Cwd != defaultFolder || len(ref.AdditionalDirectories) != 1 || ref.AdditionalDirectories[0].Cwd != secondFolder {
		t.Fatalf("delegated thread placement = %+v", ref)
	}
	grandchild := create(child.ID, "", work)
	if grandchild.RuntimeRef.Cwd != work {
		t.Fatalf("explicit directory = %q", grandchild.RuntimeRef.Cwd)
	}
	sendAndWait(t, t.Context(), manager, grandchild.ID, "Check bids.")
	files, err := projectsService.FilesDir(project.ID)
	if err != nil {
		t.Fatal(err)
	}
	prompts := agentPrompts(t, requestLog)
	if len(prompts) != 1 || !strings.Contains(prompts[0].context, "Managed project files: `"+files+"`") ||
		!strings.Contains(prompts[0].context, "Current working directory: "+work) {
		t.Fatalf("delegated thread prompt = %v", prompts)
	}
}
