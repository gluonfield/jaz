// Package atlas owns the persistent visual topics of a local thread.
package atlas

import (
	"cmp"
	"context"
	"io/fs"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"weak"

	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

const EventType = "atlas_topic"

type View struct {
	Topic   string   `json:"topic"`
	Topics  []string `json:"topics"`
	Seq     int64    `json:"seq"`
	Root    string   `json:"root,omitempty"`
	Nodes   []Node   `json:"nodes"`
	Cursors []Cursor `json:"cursors,omitempty"`
}

type Service struct {
	mu     sync.Mutex
	layout runtimefiles.Layout
	events *sessionevents.Bus
	// Open streams and active cursors retain the board. Release large widgets when idle.
	boards map[string]weak.Pointer[Board]
}

func New(layout runtimefiles.Layout, events *sessionevents.Bus) *Service {
	return &Service{layout: layout, events: events, boards: map[string]weak.Pointer[Board]{}}
}

type Board struct {
	mu     sync.Mutex
	key    string
	dir    string
	root   string
	events *sessionevents.Bus
	journal
}

func (s *Service) Board(session storage.Session) (*Board, error) {
	id := session.ID
	if storage.NormalizeWorkspaceID(session.WorkspaceID) != storage.LocalWorkspaceID || !filepath.IsLocal(id) || filepath.Base(id) != id || id == "." {
		return nil, fs.ErrNotExist
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if board := s.boards[id].Value(); board != nil {
		return board, nil
	}
	dir := filepath.Join(s.layout.Atlases, id)
	root := filepath.Join(s.layout.Chats, id)
	if session.RuntimeRef != nil {
		root = cmp.Or(session.RuntimeRef.Cwd, root)
	}
	board := &Board{key: "atlas:" + id, dir: dir, root: filepath.ToSlash(root), events: s.events}
	s.boards[id] = weak.Make(board)
	return board, nil
}

func (a *Board) View(name string, after int64) (View, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.sync(nil); err != nil {
		return View{}, err
	}
	name = a.resolve(name)
	view := View{Topic: name, Topics: slices.Clone(a.names), Nodes: []Node{}}
	topic := a.topics[name]
	if topic == nil {
		if name != "" {
			return View{}, fs.ErrNotExist
		}
		view.Root = a.root
		return view, nil
	}
	view.Seq = int64(len(topic.ops))
	if after < 0 || after > view.Seq {
		after = 0
	}
	if after == 0 {
		view.Root = a.root
	}
	if after < view.Seq {
		for _, n := range topic.nodes {
			if n.Rev > after && !(after == 0 && n.Delete) {
				n.Metric = slices.Clone(n.Metric)
				view.Nodes = append(view.Nodes, n)
			}
		}
		slices.SortFunc(view.Nodes, func(a, b Node) int { return strings.Compare(a.ID, b.ID) })
	}
	for _, c := range topic.cursors {
		if n, ok := topic.nodes[c.Node]; ok && !n.Delete {
			view.Cursors = append(view.Cursors, c.Cursor)
		}
	}
	slices.SortFunc(view.Cursors, func(a, b Cursor) int { return strings.Compare(a.ID, b.ID) })
	return view, nil
}

func (a *Board) Update(edit Edit) (int64, error) {
	return a.update(edit, nil)
}

func (a *Board) update(edit Edit, editor *Cursor) (int64, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	before := a.offset
	write := pendingEdit{Edit: edit}
	if err := a.sync(&write); err != nil {
		return 0, err
	}
	if editor != nil && write.committed != nil {
		a.pointAtEdit(write.committed, *editor, edit.Nodes)
	}
	if a.offset != before {
		a.changed()
	}
	return a.topics[write.Topic].ops[write.Op].seq, nil
}

func (a *Board) Watch(ctx context.Context) <-chan sessionevents.Event {
	return a.events.Watch(ctx, a.key, EventType)
}

func (a *Board) changed() {
	a.events.Publish(sessionevents.Event{SessionID: a.key, Type: EventType})
}
