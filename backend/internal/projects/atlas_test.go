package projects_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
)

func TestAtlasCommitsOnceAndRecoversInterruptedProjection(t *testing.T) {
	service, store := newService(t)
	project, err := service.Create(t.Context(), projects.Project{Name: "Library"})
	if err != nil {
		t.Fatal(err)
	}
	scope := projects.AtlasScope{ProjectID: project.ID}
	reopen := func() *projects.Service {
		return projects.New(runtimefiles.New(store.RootDir()), store, sessionevents.New())
	}
	initial := projects.AtlasEdit{Op: "start", Nodes: []projects.AtlasNode{
		{ID: "a", Title: "Alpha"}, {ID: "b", Parent: "a", Title: "Beta"},
	}}
	if seq, err := service.UpdateAtlas(scope, initial); err != nil || seq != 1 {
		t.Fatalf("initial commit: %d %v", seq, err)
	}
	for _, change := range []projects.AtlasEdit{
		{Op: "start", Nodes: []projects.AtlasNode{{ID: "other", Title: "Other"}}},
		{Op: "cycle", Nodes: []projects.AtlasNode{{ID: "a", Rev: 1, Title: "Alpha", Parent: "b"}}},
		{Op: "orphan", Nodes: []projects.AtlasNode{{ID: "a", Rev: 1, Delete: true}}},
		{Op: "absent", Nodes: []projects.AtlasNode{{ID: "b", Rev: 1, Title: "Beta", Parent: "missing"}}},
		{Op: "escape", Nodes: []projects.AtlasNode{{ID: "z", Title: "File", File: "../x"}}},
		{Op: "dates", Nodes: []projects.AtlasNode{{ID: "z", Title: "Series", Metric: []projects.Reading{{Value: 1}, {Value: 2}}}}},
		{Op: "stale", Nodes: []projects.AtlasNode{{ID: "c", Title: "New"}, {ID: "a", Rev: 0, Title: "Old"}}},
	} {
		if _, err := service.UpdateAtlas(scope, change); err == nil {
			t.Fatalf("accepted %s", change.Op)
		}
	}

	results := make(chan error, 2)
	for i, writer := range []*projects.Service{service, reopen()} {
		go func() {
			title := []string{"First", "Second"}[i]
			_, err := writer.UpdateAtlas(scope, projects.AtlasEdit{Op: title, Nodes: []projects.AtlasNode{{ID: "b", Rev: 1, Title: title}}})
			results <- err
		}()
	}
	var conflicts int
	for range 2 {
		if err := <-results; err != nil {
			if !strings.Contains(err.Error(), "revision conflict") {
				t.Fatal(err)
			}
			conflicts++
		}
	}
	if conflicts != 1 {
		t.Fatalf("got %d conflicts", conflicts)
	}
	dir, err := service.Dir(project.ID)
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "atlas", "nodes", "b.json")
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	log, err := os.OpenFile(filepath.Join(dir, "atlas", "events.jsonl"), os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := log.WriteString(`{"seq":3`); err != nil {
		t.Fatal(err)
	}
	log.Close()
	service = reopen()
	view, err := service.Atlas(scope, 0)
	if err != nil || view.Seq != 2 || len(view.Nodes) != 2 || view.Nodes[1].Rev != 2 {
		t.Fatalf("recovery: %+v %v", view, err)
	}
	var node projects.AtlasNode
	data, err := os.ReadFile(file)
	if err != nil || json.Unmarshal(data, &node) != nil || node.Title != view.Nodes[1].Title {
		t.Fatalf("unrepaired projection: %s %v", data, err)
	}
	if seq, err := service.UpdateAtlas(scope, initial); err != nil || seq != 1 {
		t.Fatalf("retry: %d %v", seq, err)
	}
	if _, err := service.UpdateAtlas(scope, projects.AtlasEdit{Op: "remove", Nodes: []projects.AtlasNode{{ID: "a", Rev: 1, Delete: true}}}); err != nil {
		t.Fatal(err)
	}
	delta, err := reopen().Atlas(scope, 2)
	if err != nil || delta.Seq != 3 || len(delta.Nodes) != 1 || !delta.Nodes[0].Delete {
		t.Fatalf("delete delta: %+v %v", delta, err)
	}
}

func TestAtlasRetryRepairsCommittedNodesAndWakesReaders(t *testing.T) {
	service, _ := newService(t)
	project, err := service.Create(t.Context(), projects.Project{Name: "Library"})
	if err != nil {
		t.Fatal(err)
	}
	scope := projects.AtlasScope{ProjectID: project.ID}
	dir, err := service.Dir(project.ID)
	if err != nil {
		t.Fatal(err)
	}
	blocked := filepath.Join(dir, "atlas", "nodes", "b.json")
	if err := os.MkdirAll(blocked, 0o700); err != nil {
		t.Fatal(err)
	}
	changes := service.WatchAtlas(t.Context(), scope)
	edit := projects.AtlasEdit{Op: "start", Nodes: []projects.AtlasNode{
		{ID: "a", Title: "Alpha"}, {ID: "b", Parent: "a", Title: "Beta"},
	}}
	if _, err := service.UpdateAtlas(scope, edit); err == nil {
		t.Fatal("reported success with an incomplete projection")
	}
	select {
	case <-changes:
		t.Fatal("published a partial batch")
	default:
	}
	if err := os.Remove(blocked); err != nil {
		t.Fatal(err)
	}
	if seq, err := service.UpdateAtlas(scope, edit); err != nil || seq != 1 {
		t.Fatalf("retry = %d, %v", seq, err)
	}
	select {
	case <-changes:
	default:
		t.Fatal("retry did not publish the committed batch")
	}
	view, err := service.Atlas(scope, 10)
	if err != nil || view.Root == "" || len(view.Nodes) != 2 || view.Seq != 1 {
		t.Fatalf("resynchronising a stale reader: %+v, %v", view, err)
	}
}
