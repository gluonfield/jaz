package projects

import (
	"cmp"
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/visualize"
)

type AtlasView struct {
	Seq     int64         `json:"seq"`
	Root    string        `json:"root,omitempty"`
	Nodes   []AtlasNode   `json:"nodes"`
	Cursors []AtlasCursor `json:"cursors,omitempty"`
}

type Atlas struct {
	mu      sync.Mutex
	key     string
	dir     string
	root    string
	events  *sessionevents.Bus
	cursors map[string]*activeCursor
	atlasIndex
}

func (s *Service) ProjectAtlas(id string) (*Atlas, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	dir, err := s.Dir(id)
	if err != nil {
		return nil, err
	}
	return s.openAtlas(id, dir, filepath.Join(dir, FilesSubdir))
}

func (s *Service) ThreadAtlas(ref string) (*Atlas, error) {
	session, err := s.store.LoadSession(ref)
	if errors.Is(err, storage.ErrSessionNotFound) {
		return nil, fs.ErrNotExist
	}
	if err != nil {
		return nil, err
	}
	return s.sessionAtlas(session, "")
}

func (s *Service) sessionAtlas(session storage.Session, selector string) (*Atlas, error) {
	if cloudSession(session) {
		return nil, fs.ErrNotExist
	}
	// Atlas saves its project at creation. Later changes to a parent's or
	// coordinator's project must not redirect a standalone board.
	id := session.SpaceID
	if selector != "" || session.RuntimeRef == nil || session.RuntimeRef.ArtifactSurface != string(visualize.SurfaceAtlas) {
		var err error
		id, err = s.ResolveProject(session, selector)
		if err != nil {
			return nil, err
		}
	}
	if id != "" {
		return s.ProjectAtlas(id)
	}
	if !filepath.IsLocal(session.ID) || filepath.Base(session.ID) != session.ID || session.ID == "." {
		return nil, fs.ErrNotExist
	}
	dir := filepath.Join(s.chats, session.ID)
	root := dir
	if session.RuntimeRef != nil {
		root = cmp.Or(session.RuntimeRef.Cwd, dir)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.openAtlas("thread:"+session.ID, dir, root)
}

// The caller holds s.mu, including while checking that a project still exists.
func (s *Service) openAtlas(key, dir, root string) (*Atlas, error) {
	if a := s.atlases[key]; a != nil {
		return a, nil
	}
	a := &Atlas{
		key: key, dir: filepath.Join(dir, "atlas"), root: filepath.ToSlash(root),
		events: s.events, cursors: map[string]*activeCursor{},
	}
	if err := os.MkdirAll(filepath.Join(a.dir, "nodes"), 0o700); err != nil {
		return nil, err
	}
	s.atlases[key] = a
	return a, nil
}

func (a *Atlas) View(after int64) (AtlasView, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.sync(nil); err != nil {
		return AtlasView{}, err
	}
	view := AtlasView{Seq: int64(len(a.ops)), Nodes: []AtlasNode{}}
	if after < 0 || after > view.Seq {
		after = 0
	}
	if after == 0 {
		view.Root = a.root
	}
	if after < view.Seq {
		for _, n := range a.nodes {
			if n.Rev > after && !(after == 0 && n.Delete) {
				n.Metric = slices.Clone(n.Metric)
				view.Nodes = append(view.Nodes, n)
			}
		}
		slices.SortFunc(view.Nodes, func(a, b AtlasNode) int { return strings.Compare(a.ID, b.ID) })
	}
	for _, c := range a.cursors {
		if n, ok := a.nodes[c.Node]; ok && !n.Delete {
			view.Cursors = append(view.Cursors, c.AtlasCursor)
		}
	}
	slices.SortFunc(view.Cursors, func(a, b AtlasCursor) int { return strings.Compare(a.ID, b.ID) })
	return view, nil
}

func (a *Atlas) Update(edit AtlasEdit) (int64, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	before := a.offset
	if err := a.sync(&edit); err != nil {
		return 0, err
	}
	if a.offset != before {
		a.changed()
	}
	return a.ops[edit.Op].seq, nil
}

func (a *Atlas) Watch(ctx context.Context) <-chan sessionevents.Event {
	return a.events.Watch(ctx, a.key, "atlas", sessionevents.TypeProject)
}

func (a *Atlas) changed() {
	a.events.Publish(sessionevents.Event{SessionID: a.key, Type: "atlas"})
}
