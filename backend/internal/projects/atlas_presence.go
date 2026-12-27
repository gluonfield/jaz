package projects

import (
	"errors"
	"time"
)

type atlasPosition struct {
	Node string  `json:"node"`
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
}

type AtlasCursor struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Kind string `json:"kind"`
	atlasPosition
}

type activeCursor struct {
	AtlasCursor
	timer *time.Timer
}

func (s *Service) pointAtlas(scope AtlasScope, c AtlasCursor) error {
	a, err := s.atlas(scope)
	if err != nil {
		return err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.sync(nil); err != nil {
		return err
	}
	if n, ok := a.nodes[c.Node]; !ok || n.Delete || !(c.X >= 0 && c.X <= 1 && c.Y >= 0 && c.Y <= 1) {
		return errors.New("expected a live Atlas node and relative coordinates from 0 to 1")
	}
	if prev, ok := a.cursors[c.ID]; ok {
		prev.timer.Stop()
	}
	active := &activeCursor{AtlasCursor: c}
	active.timer = time.AfterFunc(3*time.Second, func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		if a.cursors[c.ID] == active {
			delete(a.cursors, c.ID)
			s.atlasChanged(scope)
		}
	})
	a.cursors[c.ID] = active
	s.atlasChanged(scope)
	return nil
}
