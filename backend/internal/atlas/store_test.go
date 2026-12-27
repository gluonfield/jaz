package atlas_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/atlas"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

func TestAtlasCommitsOnceAndRecoversInterruptedProjection(t *testing.T) {
	layout := runtimefiles.New(t.TempDir())
	dir := filepath.Join(layout.Atlases, "thread")
	reopen := func() *atlas.Board {
		t.Helper()
		board, err := atlas.New(layout, sessionevents.New()).Board(storage.Session{ID: "thread"})
		if err != nil {
			t.Fatal(err)
		}
		return board
	}
	board := reopen()
	initial := atlas.Edit{Op: "start", Nodes: []atlas.Node{
		{ID: "a", Title: "Alpha"}, {ID: "b", Parent: "a", Title: "Beta"},
	}}
	if seq, err := board.Update(initial); err != nil || seq != 1 {
		t.Fatalf("initial commit: %d %v", seq, err)
	}
	for _, change := range []atlas.Edit{
		{Op: "start", Nodes: []atlas.Node{{ID: "other", Title: "Other"}}},
		{Op: "cycle", Nodes: []atlas.Node{{ID: "a", Rev: 1, Title: "Alpha", Parent: "b"}}},
		{Op: "orphan", Nodes: []atlas.Node{{ID: "a", Rev: 1, Delete: true}}},
		{Op: "absent", Nodes: []atlas.Node{{ID: "b", Rev: 1, Title: "Beta", Parent: "missing"}}},
		{Op: "escape", Nodes: []atlas.Node{{ID: "z", Title: "File", File: "../x"}}},
		{Op: "widget", Nodes: []atlas.Node{{ID: "a", Rev: 1, Title: "Parent", HTML: "<p>Summary</p>"}}},
		{Op: "ambiguous", Nodes: []atlas.Node{{ID: "z", Title: "Summary", HTML: "<p>Summary</p>", File: "summary.md"}}},
		{Topic: "Other", Op: "blank", Nodes: []atlas.Node{{ID: "z", Title: "Empty", HTML: " "}}},
		{Op: "dates", Nodes: []atlas.Node{{ID: "z", Title: "Series", Metric: []atlas.Reading{{Value: 1}, {Value: 2}}}}},
		{Op: "stale", Nodes: []atlas.Node{{ID: "c", Title: "New"}, {ID: "a", Rev: 0, Title: "Old"}}},
	} {
		if _, err := board.Update(change); err == nil {
			t.Fatalf("accepted %s", change.Op)
		}
	}

	results := make(chan error, 2)
	for i, writer := range []*atlas.Board{board, reopen()} {
		go func() {
			title := []string{"First", "Second"}[i]
			_, err := writer.Update(atlas.Edit{Op: title, Nodes: []atlas.Node{{ID: "b", Rev: 1, Title: title}}})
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
	file := filepath.Join(dir, "topics", "1", "nodes", "b.json")
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	log, err := os.OpenFile(filepath.Join(dir, "events.jsonl"), os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := log.WriteString(`{"seq":3`); err != nil {
		t.Fatal(err)
	}
	log.Close()
	board = reopen()
	view, err := board.View("", 0)
	if err != nil || view.Seq != 2 || len(view.Topics) != 1 || len(view.Nodes) != 2 || view.Nodes[1].Rev != 2 {
		t.Fatalf("recovery: %+v %v", view, err)
	}
	var node atlas.Node
	data, err := os.ReadFile(file)
	if err != nil || json.Unmarshal(data, &node) != nil || node.Title != view.Nodes[1].Title {
		t.Fatalf("unrepaired projection: %s %v", data, err)
	}
	if seq, err := board.Update(initial); err != nil || seq != 1 {
		t.Fatalf("retry: %d %v", seq, err)
	}
	if _, err := board.Update(atlas.Edit{Op: "remove", Nodes: []atlas.Node{{ID: "a", Rev: 1, Title: "Alpha", HTML: "<b>Old</b>", Delete: true}}}); err != nil {
		t.Fatal(err)
	}
	delta, err := reopen().View("", 2)
	if err != nil || delta.Seq != 3 || len(delta.Nodes) != 1 || !delta.Nodes[0].Delete || delta.Nodes[0].Title != "" || delta.Nodes[0].HTML != "" {
		t.Fatalf("delete delta: %+v %v", delta, err)
	}
}

func TestAtlasRetryRepairsCommittedNodesAndWakesReaders(t *testing.T) {
	layout := runtimefiles.New(t.TempDir())
	dir := filepath.Join(layout.Atlases, "thread")
	board, err := atlas.New(layout, sessionevents.New()).Board(storage.Session{ID: "thread"})
	if err != nil {
		t.Fatal(err)
	}
	blocked := filepath.Join(dir, "topics", "1", "nodes", "b.json")
	if err := os.MkdirAll(blocked, 0o700); err != nil {
		t.Fatal(err)
	}
	changes := board.Watch(t.Context())
	edit := atlas.Edit{Op: "start", Nodes: []atlas.Node{
		{ID: "a", Title: "Alpha"}, {ID: "b", Parent: "a", Title: "Beta"},
	}}
	if _, err := board.Update(edit); err == nil {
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
	if seq, err := board.Update(edit); err != nil || seq != 1 {
		t.Fatalf("retry = %d, %v", seq, err)
	}
	select {
	case <-changes:
	default:
		t.Fatal("retry did not publish the committed batch")
	}
	view, err := board.View("", 10)
	if err != nil || view.Root == "" || len(view.Nodes) != 2 || view.Seq != 1 {
		t.Fatalf("resynchronising a stale reader: %+v, %v", view, err)
	}
}
