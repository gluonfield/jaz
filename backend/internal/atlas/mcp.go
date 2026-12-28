package atlas

import (
	"cmp"
	"context"
	"errors"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type readInput struct {
	Topic string `json:"topic,omitempty"`
	After int64  `json:"after_seq,omitempty"`
}

type editInput struct {
	Edit
	Child string `json:"child,omitempty"`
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
		Description: "Persist only key decisions, insights, visuals or dated metrics in this thread. Never inventory files or routine outputs. Read first. A new topic name creates a topic. Omit for the first. Replace whole nodes atomically with a unique op, stable IDs (letters, digits, _ or -), short titles and current rev (0 for new IDs). Reread on conflict. Use parent only for real children. On leaves attach html (SVG or HTML widget), image or optional file relative to root. Sparklines require two or more dated readings. Delete with id, rev and delete=true, moving or deleting children together. A subagent sharing this thread should set child to its own name for the live pointer.",
	}, func(board *Board, session storage.Session, in editInput) (receipt, error) {
		in.Topic = strings.TrimSpace(in.Topic)
		var editor *Cursor
		if session.Status == storage.StatusRunning {
			editor = actor(session, in.Child)
		}
		seq, err := board.update(in.Edit, editor)
		return receipt{seq}, err
	})
	addTool(server, s, sessions, &mcp.Tool{
		Name:        "atlas_presence",
		Description: "Briefly point at the key node under discussion in an Atlas topic. Use its exact topic name and relative x and y from 0 to 1. The pointer is temporary and saves nothing. A subagent sharing this thread should set child to its own name.",
	}, func(board *Board, session storage.Session, in presenceInput) (struct{}, error) {
		cursor := actor(session, in.Child)
		cursor.position = in.position
		ttl := 3 * time.Second
		if session.Status == storage.StatusRunning {
			ttl = activePointerTTL
		}
		return struct{}{}, board.point(strings.TrimSpace(in.Topic), *cursor, ttl)
	})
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

func actor(session storage.Session, child string) *Cursor {
	cursor := &Cursor{ID: session.ID, Name: cmp.Or(session.Title, session.Slug, "Agent"), Kind: "thread"}
	if child = strings.TrimSpace(child); child != "" {
		cursor.ID += "/" + child
		cursor.Name = child
		cursor.Kind = "child"
	} else if session.SourceType == storage.SourceBot || session.SourceType == storage.SourceBotMember {
		cursor.Kind = "bot"
	} else if session.ParentID != "" || session.SourceType == storage.SourceBotWorker {
		cursor.Kind = "child"
	}
	return cursor
}
