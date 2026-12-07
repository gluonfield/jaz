package projectoverview

import (
	"context"
	"reflect"
	"slices"
	"sync"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
)

// changeTypes are the events that can change an overview.
var changeTypes = []string{
	sessionevents.TypeProject,
	sessionevents.TypeSession,
	sessionevents.TypeTurnFinished,
	sessionevents.TypeArtifact,
	sessionevents.TypeProviderSubagent,
	"acp",
	"acp_tool",
}

// Changes gathers what changed since it was last read: the threads that
// worked, and whether the project, its routines or a thread list changed.
type Changes struct {
	ready   chan struct{}
	mu      sync.Mutex
	any     bool
	threads map[string]bool
}

// Watch gathers the changes that can alter project id's overview until ctx
// ends.
func (s *Service) Watch(ctx context.Context, id string) *Changes {
	events := s.Events.Subscribe(ctx, "", changeTypes...)
	c := &Changes{ready: make(chan struct{}, 1), threads: map[string]bool{}}
	go func() {
		defer close(c.ready)
		for event := range events {
			if event.Type == sessionevents.TypeProject && event.SessionID != id {
				continue
			}
			c.mu.Lock()
			if event.Type == sessionevents.TypeProject || event.Type == sessionevents.TypeSession {
				c.any = true
			} else {
				c.threads[event.SessionID] = true
			}
			c.mu.Unlock()
			select {
			case c.ready <- struct{}{}:
			default:
			}
		}
	}()
	return c
}

// Ready signals gathered changes; it closes when watching ends.
func (c *Changes) Ready() <-chan struct{} {
	return c.ready
}

// Take reports whether the gathered changes can alter an overview that shows
// the threads shows names, and forgets them.
func (c *Changes) Take(shows func(threadID string) bool) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	affected := c.any
	for id := range c.threads {
		affected = affected || shows(id)
	}
	c.any = false
	clear(c.threads)
	return affected
}

// Shows reports whether the overview shows a thread, its coordinator's
// included.
func (o Overview) Shows() func(threadID string) bool {
	shown := flatten(o.Threads)
	return func(threadID string) bool {
		_, ok := shown[threadID]
		return ok || o.Coordinator != nil && o.Coordinator.ThreadID == threadID
	}
}

// Diff sends what changed from prev to cur as Jaz Cloud's overview events.
func Diff(prev, cur Overview, send func(kind string, value any) error) error {
	if !reflect.DeepEqual(prev.Project, cur.Project) {
		if err := send("project", map[string]any{"project": cur.Project}); err != nil {
			return err
		}
	}
	if !reflect.DeepEqual(prev.StatusCanvas, cur.StatusCanvas) {
		if err := send("status_canvas", map[string]any{"status_canvas": cur.StatusCanvas}); err != nil {
			return err
		}
	}
	if !reflect.DeepEqual(prev.Coordinator, cur.Coordinator) {
		if err := send("coordinator", map[string]any{"coordinator": cur.Coordinator}); err != nil {
			return err
		}
	}
	before, after := flatten(prev.Threads), flatten(cur.Threads)
	for _, id := range order(cur.Threads) {
		if old, ok := before[id]; !ok || !reflect.DeepEqual(old, after[id]) {
			if err := send("thread_updated", after[id]); err != nil {
				return err
			}
		}
	}
	var removed []string
	for id := range before {
		if _, ok := after[id]; !ok {
			removed = append(removed, id)
		}
	}
	slices.Sort(removed)
	for _, id := range removed {
		if err := send("thread_removed", map[string]string{"thread_id": id}); err != nil {
			return err
		}
	}
	if !reflect.DeepEqual(prev.Routines, cur.Routines) {
		if err := send("routines", map[string]any{"routines": cur.Routines}); err != nil {
			return err
		}
	}
	if !reflect.DeepEqual(prev.Artifacts, cur.Artifacts) {
		if err := send("artifacts", map[string]any{"artifacts": cur.Artifacts}); err != nil {
			return err
		}
	}
	if !reflect.DeepEqual(prev.Files, cur.Files) || prev.Counts.Files != cur.Counts.Files {
		if err := send("files", map[string]any{"files": cur.Files, "total": cur.Counts.Files}); err != nil {
			return err
		}
	}
	if !reflect.DeepEqual(prev.Counts, cur.Counts) {
		return send("counts", cur.Counts)
	}
	return nil
}

// flatten indexes a thread tree by id, each node with its children.
func flatten(roots []Thread) map[string]Thread {
	out := map[string]Thread{}
	var walk func([]Thread)
	walk = func(items []Thread) {
		for _, item := range items {
			if _, seen := out[item.ID]; seen {
				continue
			}
			out[item.ID] = item
			walk(item.Children)
		}
	}
	walk(roots)
	return out
}

// order lists a thread tree's ids depth first.
func order(roots []Thread) []string {
	var out []string
	for _, root := range roots {
		out = append(out, root.ID)
		out = append(out, order(root.Children)...)
	}
	return out
}
