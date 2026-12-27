package atlas

import (
	"cmp"
	"context"
	"errors"
	"strings"

	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type readInput struct {
	Topic string `json:"topic,omitempty"`
	After int64  `json:"after_seq,omitempty"`
}

type presenceInput struct {
	Topic string `json:"topic,omitempty"`
	Child string `json:"child,omitempty"`
	position
}

type receipt struct {
	Seq int64 `json:"seq"`
}

type Sessions interface {
	LoadSession(string) (storage.Session, error)
}

func (s *Service) AddTo(server *mcp.Server, sessions Sessions) {
	addTool(server, s, sessions, &mcp.Tool{
		Name:        "read_atlas",
		Description: "Read the durable visual summary for this thread, its topics and node revisions. Focus on the few facts, decisions, visuals and dated metrics worth keeping. Specify the exact topic name or omit for the first topic. Use after_seq only within that topic.",
	}, func(board *Board, _ storage.Session, in readInput) (View, error) {
		return board.View(strings.TrimSpace(in.Topic), in.After)
	})
	addTool(server, s, sessions, &mcp.Tool{
		Name:        "edit_atlas",
		Description: "Keep a topic compact and current. Save only important state, decisions, insights, key visuals or dated metrics. Never inventory files or log routine outputs. Read first. Use an exact topic name (a new name creates a topic) or omit for the first topic. Atomically replace affected nodes with a unique op, stable IDs (letters, digits, _ or -), rev 0 for new nodes or current rev for edits. Give each a short title. Omit parent for top level. On leaves use html for a self-contained SVG or HTML widget, image for a visual or file for optional drill-down. Paths are relative to root. Only nest real children. Sparklines require at least two dated readings. Icons include folder, pages, desktop, cloud, harness, mobile, plugins, releases, specs. Delete with id, rev and delete=true, moving or deleting children together. Reread on conflict.",
	}, func(board *Board, _ storage.Session, in Edit) (receipt, error) {
		in.Topic = strings.TrimSpace(in.Topic)
		seq, err := board.Update(in)
		return receipt{seq}, err
	})
	addTool(server, s, sessions, &mcp.Tool{
		Name:        "atlas_presence",
		Description: "Briefly point at the key node under discussion in an Atlas topic. Use its exact topic name and relative x and y from 0 to 1. Refresh only while active. The pointer expires in 3 seconds and saves nothing. A child sharing this thread can supply its child name.",
	}, point)
}

func addTool[In, Out any](server *mcp.Server, service *Service, sessions Sessions, tool *mcp.Tool, call func(*Board, storage.Session, In) (Out, error)) {
	mcp.AddTool(server, tool, func(_ context.Context, req *mcp.CallToolRequest, in In) (*mcp.CallToolResult, Out, error) {
		var zero Out
		session, err := sessions.LoadSession(mcpsession.SessionID(req))
		if err != nil {
			return nil, zero, errors.New("Atlas requires a local thread")
		}
		board, err := service.Board(session)
		if err != nil {
			return nil, zero, err
		}
		out, err := call(board, session, in)
		return nil, out, err
	})
}

func point(board *Board, session storage.Session, in presenceInput) (struct{}, error) {
	cursor := Cursor{ID: session.ID, Name: cmp.Or(session.Title, session.Slug, session.ID), Kind: "thread", position: in.position}
	if child := strings.TrimSpace(in.Child); child != "" {
		cursor.ID += "/" + child
		cursor.Name = child
		cursor.Kind = "child"
	} else if session.SourceType == storage.SourceBot || session.SourceType == storage.SourceBotMember {
		cursor.Kind = "bot"
	} else if session.ParentID != "" || session.SourceType == storage.SourceBotWorker {
		cursor.Kind = "child"
	}
	return struct{}{}, board.point(strings.TrimSpace(in.Topic), cursor)
}
