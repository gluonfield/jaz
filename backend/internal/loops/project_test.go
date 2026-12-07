package loops_test

import (
	"context"
	"errors"
	"io"
	"testing"

	"github.com/charmbracelet/log"
	"github.com/gluonfield/jaz/backend/internal/loops"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

// A paused or archived project holds its routines, and deleting it deletes
// them, as in Jaz Cloud.
func TestProjectRoutinesWaitWhileItIsHeldAndGoWithIt(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	projectService := projects.New(runtimefiles.New(root), store, sessionevents.New())
	runs := make(dispatched, 8)
	var changed []string
	service := loops.NewService(store, runs, log.New(io.Discard), loops.WithProjects(projectService))
	service.Changed = func(spaceID string) { changed = append(changed, spaceID) }
	project, err := projectService.Create(t.Context(), projects.Project{Name: "Pumps"})
	if err != nil {
		t.Fatal(err)
	}
	pause := func(paused bool) {
		if _, err := projectService.Update(t.Context(), project.ID, projects.Patch{Paused: &paused}); err != nil {
			t.Fatal(err)
		}
	}
	hourly := loops.Schedule{Kind: loops.ScheduleCron, Expr: "0 * * * *", Timezone: "UTC"}
	routine := loops.CreateLoop{Name: "Quotes", Prompt: "chase the pump quotes", ACPAgent: "codex", Schedule: hourly, SpaceID: project.ID}

	pause(true)
	if _, err := service.Create(routine); !errors.Is(err, loops.ErrProjectHeld) {
		t.Fatalf("create in a paused project = %v", err)
	}
	pause(false)
	loop, err := service.Create(routine)
	if err != nil || loop.SpaceID != project.ID {
		t.Fatalf("create = %+v, %v", loop, err)
	}
	if len(changed) != 1 || changed[0] != project.ID {
		t.Fatalf("changed projects = %v", changed)
	}
	pause(true)
	if _, err := service.RunNow(context.Background(), loop.ID); !errors.Is(err, loops.ErrProjectHeld) {
		t.Fatalf("run in a paused project = %v", err)
	}
	runs.none(t, "while its project is paused")
	waitBlocked(t, service, "Waiting until this project is resumed.")
	pause(false)
	if _, err := service.RunNow(context.Background(), loop.ID); err != nil {
		t.Fatal(err)
	}
	if run := runs.next(t); run.LoopID != loop.ID {
		t.Fatalf("started %s, want %s", run.LoopID, loop.ID)
	}

	if err := projectService.Delete(project.ID); err != nil {
		t.Fatal(err)
	}
	deleted, err := store.LoadLoop(loop.ID)
	if err != nil || deleted.Status != loops.StatusDeleted {
		t.Fatalf("routine after its project = %+v, %v", deleted, err)
	}
	if err := store.SaveLoop(loop); err != nil {
		t.Fatal(err)
	}
	if kept, err := store.LoadLoop(loop.ID); err != nil || kept.Status != loops.StatusDeleted {
		t.Fatalf("a late save revived the routine: %+v, %v", kept, err)
	}
	if _, err := service.Create(routine); err == nil {
		t.Fatal("created a routine in a deleted project")
	}
}
