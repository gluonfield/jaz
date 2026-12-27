package projects

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
)

type AtlasView struct {
	Seq     int64         `json:"seq"`
	Root    string        `json:"root,omitempty"`
	Nodes   []AtlasNode   `json:"nodes"`
	Cursors []AtlasCursor `json:"cursors,omitempty"`
}

type projectAtlas struct {
	mu      sync.Mutex
	dir     string
	cursors map[string]*activeCursor
	atlasIndex
}

func (s *Service) atlas(id string) (*projectAtlas, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if a := s.atlases[id]; a != nil {
		return a, nil
	}
	dir, err := s.Dir(id)
	if err != nil {
		return nil, err
	}
	a := &projectAtlas{dir: filepath.Join(dir, "atlas"), cursors: map[string]*activeCursor{}}
	if err := os.MkdirAll(filepath.Join(a.dir, "nodes"), 0o700); err != nil {
		return nil, err
	}
	s.atlases[id] = a
	return a, nil
}

func (s *Service) Atlas(id string, after int64) (AtlasView, error) {
	a, err := s.atlas(id)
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
		view.Root = filepath.ToSlash(filepath.Join(s.root, id, FilesSubdir))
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

func (s *Service) UpdateAtlas(id string, edit AtlasEdit) (int64, error) {
	a, err := s.atlas(id)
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
		s.atlasChanged(id)
	}
	return a.ops[edit.Op].seq, nil
}

func (s *Service) WatchAtlas(ctx context.Context, id string) <-chan sessionevents.Event {
	return s.events.Watch(ctx, id, "atlas", sessionevents.TypeProject)
}

func (s *Service) atlasChanged(id string) {
	s.events.Publish(sessionevents.Event{SessionID: id, Type: "atlas"})
}
