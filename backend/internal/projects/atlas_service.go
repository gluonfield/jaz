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
)

type AtlasView struct {
	Seq     int64         `json:"seq"`
	Root    string        `json:"root,omitempty"`
	Nodes   []AtlasNode   `json:"nodes"`
	Cursors []AtlasCursor `json:"cursors,omitempty"`
}

type AtlasScope struct {
	ProjectID string
	threadID  string
	cwd       string
}

func (scope AtlasScope) key() string {
	if scope.threadID != "" {
		return "thread:" + scope.threadID
	}
	return scope.ProjectID
}

func (s *Service) ThreadAtlas(ref string) (AtlasScope, error) {
	session, err := s.store.LoadSession(ref)
	if errors.Is(err, storage.ErrSessionNotFound) {
		return AtlasScope{}, fs.ErrNotExist
	}
	if err != nil {
		return AtlasScope{}, err
	}
	return s.atlasScope(session, "")
}

func (s *Service) atlasScope(session storage.Session, selector string) (AtlasScope, error) {
	if cloudSession(session) {
		return AtlasScope{}, fs.ErrNotExist
	}
	id, err := s.ResolveProject(session, selector)
	if err != nil || id != "" {
		return AtlasScope{ProjectID: id}, err
	}
	if !filepath.IsLocal(session.ID) || filepath.Base(session.ID) != session.ID || session.ID == "." {
		return AtlasScope{}, fs.ErrNotExist
	}
	scope := AtlasScope{threadID: session.ID}
	if session.RuntimeRef != nil {
		scope.cwd = session.RuntimeRef.Cwd
	}
	return scope, nil
}

type atlasStore struct {
	mu      sync.Mutex
	dir     string
	root    string
	cursors map[string]*activeCursor
	atlasIndex
}

func (s *Service) atlas(scope AtlasScope) (*atlasStore, error) {
	if scope.threadID == "" && !ValidID(scope.ProjectID) {
		return nil, ErrNotFound
	}
	key := scope.key()
	s.mu.Lock()
	defer s.mu.Unlock()
	if a := s.atlases[key]; a != nil {
		return a, nil
	}
	dir := filepath.Join(s.chats, scope.threadID)
	root := dir
	if scope.threadID == "" {
		var err error
		dir, err = s.Dir(scope.ProjectID)
		if err != nil {
			return nil, err
		}
		root = filepath.Join(dir, FilesSubdir)
	}
	a := &atlasStore{dir: filepath.Join(dir, "atlas"), root: root, cursors: map[string]*activeCursor{}}
	if err := os.MkdirAll(filepath.Join(a.dir, "nodes"), 0o700); err != nil {
		return nil, err
	}
	s.atlases[key] = a
	return a, nil
}

func (s *Service) Atlas(scope AtlasScope, after int64) (AtlasView, error) {
	a, err := s.atlas(scope)
	if err != nil {
		return AtlasView{}, err
	}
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
		view.Root = filepath.ToSlash(cmp.Or(scope.cwd, a.root))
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

func (s *Service) UpdateAtlas(scope AtlasScope, edit AtlasEdit) (int64, error) {
	a, err := s.atlas(scope)
	if err != nil {
		return 0, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	before := a.offset
	if err := a.sync(&edit); err != nil {
		return 0, err
	}
	if a.offset != before {
		s.atlasChanged(scope)
	}
	return a.ops[edit.Op].seq, nil
}

func (s *Service) WatchAtlas(ctx context.Context, scope AtlasScope) <-chan sessionevents.Event {
	return s.events.Watch(ctx, scope.key(), "atlas", sessionevents.TypeProject)
}

func (s *Service) atlasChanged(scope AtlasScope) {
	s.events.Publish(sessionevents.Event{SessionID: scope.key(), Type: "atlas"})
}
