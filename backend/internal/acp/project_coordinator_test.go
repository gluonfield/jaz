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
		layout := runtimefiles.New(root)
		projectService := projects.New(layout, store, sessionevents.New())
		inst := app.NewInstructionsStore(layout, store, cloudsync.New(store, nil), projectService)
		wiring, err := app.NewACPConfig(app.Config{}, store, inst, "", coordinator.NewBuilder(root, "", "", nil).WithInstructions(inst), nil, nil, nil, nil, nil, nil, nil, plugins.New(layout), nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		manager := newFakeNamedAgentManagerWithOptions(t, store, root, acp.AgentCodex, map[string]string{"JAZ_FAKE_ACP_CODEX_PROMPT_CAPTURE": capture}, "", "", func(cfg *acp.Config) {
			cfg.SystemPrompt = wiring.SystemPrompt
		})
		t.Cleanup(manager.Close)
		manager.ProjectOf = projectService.ProjectOf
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
		if got := strings.Contains(string(launch), "update_project_status_canvas"); got != coordinates {
			t.Fatalf("coordinating=%v bot prompt carries the project section: %v", coordinates, got)
		}
	}
}
