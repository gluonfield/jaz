package projects

import (
	"cmp"
	"context"
	"strings"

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

type atlasPresence struct {
	Project string `json:"project,omitempty"`
	Child   string `json:"child,omitempty"`
	atlasPosition
}

type atlasReceipt struct {
	Seq int64 `json:"seq"`
}

func (t *MCPTools) AddAtlas(server *mcp.Server) {
	addProjectTool(server, &mcp.Tool{
		Name:        "read_atlas",
		Description: "Read the current project or standalone thread Atlas, revisions and files root. Optionally specify a project ID or name and after_seq for changes.",
	}, t, t.readAtlas)
	addProjectTool(server, &mcp.Tool{
		Name:        "edit_atlas",
		Description: "Atomically replace Atlas nodes. Read first. Use a unique op and stable IDs (letters, digits, _ or -), rev 0 for new nodes or current rev for edits. Omit parent for top level. Include a title, short description, factual label and optional file or illustration image relative to the returned root. Built-in icons: folder, pages, desktop, cloud, harness, mobile, plugins, releases, specs. File nodes are leaves. Only use metric for dated readings. Delete with id, rev and delete=true. Move or delete children in the same edit. On conflict reread and reconcile.",
	}, t, t.editAtlas)
	addProjectTool(server, &mcp.Tool{
		Name:        "atlas_presence",
		Description: "Point at an Atlas node while working. Use relative x and y from 0 to 1. Refresh while active, expires after 3 seconds. A child agent sharing a session can supply its own child name.",
	}, t, t.pointAtlas)
}

func (t *MCPTools) readAtlas(_ context.Context, session storage.Session, in atlasRead) (AtlasView, error) {
	scope, err := t.Projects.atlasScope(session, strings.TrimSpace(in.Project))
	if err != nil {
		return AtlasView{}, err
	}
	return t.Projects.Atlas(scope, in.After)
}

func (t *MCPTools) editAtlas(_ context.Context, session storage.Session, in atlasWrite) (atlasReceipt, error) {
	scope, err := t.Projects.atlasScope(session, strings.TrimSpace(in.Project))
	if err != nil {
		return atlasReceipt{}, err
	}
	seq, err := t.Projects.UpdateAtlas(scope, in.AtlasEdit)
	return atlasReceipt{seq}, err
}

func (t *MCPTools) pointAtlas(_ context.Context, session storage.Session, in atlasPresence) (struct{}, error) {
	scope, err := t.Projects.atlasScope(session, strings.TrimSpace(in.Project))
	if err != nil {
		return struct{}{}, err
	}
	cursor := AtlasCursor{ID: session.ID, Name: cmp.Or(session.Title, session.Slug, session.ID), Kind: "thread", atlasPosition: in.atlasPosition}
	if child := strings.TrimSpace(in.Child); child != "" {
		cursor.ID += "/" + child
		cursor.Name = child
		cursor.Kind = "child"
	} else if session.SourceType == storage.SourceBot || session.SourceType == storage.SourceBotMember {
		cursor.Kind = "bot"
	} else if session.ParentID != "" || session.SourceType == storage.SourceBotWorker {
		cursor.Kind = "child"
	}
	return struct{}{}, t.Projects.pointAtlas(scope, cursor)
}
