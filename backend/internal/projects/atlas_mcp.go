package projects

import (
	"cmp"
	"context"
	"errors"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type atlasRead struct {
	Project string `json:"project,omitempty"`
	After   int64  `json:"after_seq,omitempty"`
}

type atlasWrite struct {
	Project string `json:"project,omitempty"`
	AtlasEdit
}

type atlasPosition struct {
	Node string  `json:"node"`
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
}

type atlasPresence struct {
	Project string `json:"project,omitempty"`
	Child   string `json:"child,omitempty"`
	atlasPosition
}

type AtlasCursor struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Kind string `json:"kind"`
	atlasPosition
	timer *time.Timer
}

type atlasReceipt struct {
	Seq int64 `json:"seq"`
}

func (t *MCPTools) AddAtlas(server *mcp.Server) {
	addProjectTool(server, &mcp.Tool{
		Name:        "read_atlas",
		Description: "Read the project's Atlas tree, revisions and project files root. Optionally supply a project ID or name, and after_seq for changes since a prior read.",
	}, t, t.readAtlas)
	addProjectTool(server, &mcp.Tool{
		Name:        "edit_atlas",
		Description: "Atomically replace project Atlas nodes. Read first. Use a unique op and stable IDs (letters, digits, _ or -), rev 0 for new nodes or current rev for edits. Omit parent for top level. Include a title, short description, factual label and optional project-relative file or illustration image. Built-in icons: folder, pages, desktop, cloud, harness, mobile, plugins, releases, specs. File nodes are leaves. Only use metric for dated readings. Delete with id, rev and delete=true. Move or delete children in the same edit. On conflict reread and reconcile.",
	}, t, t.editAtlas)
	addProjectTool(server, &mcp.Tool{
		Name:        "atlas_presence",
		Description: "Point at an Atlas node while working. Use relative x and y from 0 to 1. Refresh while active, expires after 3 seconds. A child agent sharing a session can supply its own child name.",
	}, t, t.pointAtlas)
}

func (t *MCPTools) readAtlas(_ context.Context, session storage.Session, in atlasRead) (AtlasView, error) {
	id, err := t.project(session, strings.TrimSpace(in.Project))
	if err != nil {
		return AtlasView{}, err
	}
	return t.Projects.Atlas(id, in.After)
}

func (t *MCPTools) editAtlas(_ context.Context, session storage.Session, in atlasWrite) (atlasReceipt, error) {
	id, err := t.project(session, strings.TrimSpace(in.Project))
	if err != nil {
		return atlasReceipt{}, err
	}
	seq, err := t.Projects.UpdateAtlas(id, in.AtlasEdit)
	return atlasReceipt{seq}, err
}

func (t *MCPTools) pointAtlas(_ context.Context, session storage.Session, in atlasPresence) (struct{}, error) {
	id, err := t.project(session, strings.TrimSpace(in.Project))
	if err != nil {
		return struct{}{}, err
	}
	cursor := AtlasCursor{ID: session.ID, Name: cmp.Or(session.Title, session.Slug, session.ID), Kind: "thread", atlasPosition: in.atlasPosition}
	if child := strings.TrimSpace(in.Child); child != "" {
		cursor.ID += "/" + child
		cursor.Name = child
		cursor.Kind = "child"
	} else if session.SourceType == storage.SourceBot {
		cursor.Kind = "bot"
	} else if session.ParentID != "" || session.SourceType == storage.SourceBotWorker {
		cursor.Kind = "child"
	}
	return struct{}{}, t.Projects.pointAtlas(id, cursor)
}

func (s *Service) pointAtlas(id string, c AtlasCursor) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	a, err := s.atlasIndex(id, nil)
	if err != nil {
		return err
	}
	if n, ok := a.nodes[c.Node]; !ok || n.Delete || !(c.X >= 0 && c.X <= 1 && c.Y >= 0 && c.Y <= 1) {
		return errors.New("expected a live Atlas node and relative coordinates from 0 to 1")
	}
	if prev, ok := a.cursors[c.ID]; ok {
		prev.timer.Stop()
	}
	c.timer = time.AfterFunc(3*time.Second, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if a.cursors[c.ID].timer == c.timer {
			delete(a.cursors, c.ID)
			s.atlasChanged(id)
		}
	})
	a.cursors[c.ID] = c
	s.atlasChanged(id)
	return nil
}
