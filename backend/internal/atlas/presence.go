package atlas

import (
	"errors"
	"time"
)

type position struct {
	Node string  `json:"node"`
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
}

type Cursor struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Kind string `json:"kind"`
	position
	running bool
}

type activeCursor struct {
	Cursor
	timer *time.Timer
}

func (a *Board) point(name string, c Cursor) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.sync(nil); err != nil {
		return err
	}
	name = a.resolve(name)
	t := a.topics[name]
	if t == nil {
		return errors.New("unknown Atlas topic")
	}
	if n, ok := t.nodes[c.Node]; !ok || n.Delete || !(c.X >= 0 && c.X <= 1 && c.Y >= 0 && c.Y <= 1) {
		return errors.New("expected a live Atlas node and relative coordinates from 0 to 1")
	}
	a.setCursor(t, c)
	a.changed()
	return nil
}

func (a *Board) setCursor(t *topic, c Cursor) {
	if prev, ok := t.cursors[c.ID]; ok {
		prev.timer.Stop()
	}
	active := &activeCursor{Cursor: c}
	ttl := 3 * time.Second
	if c.running {
		ttl = 15 * time.Second
	}
	active.timer = time.AfterFunc(ttl, func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		if t.cursors[c.ID] == active {
			delete(t.cursors, c.ID)
			a.changed()
		}
	})
	t.cursors[c.ID] = active
}

func (s *Service) TurnEnded(id string) {
	s.mu.Lock()
	board := s.boards[id].Value()
	s.mu.Unlock()
	if board == nil {
		return
	}
	board.mu.Lock()
	defer board.mu.Unlock()
	for _, topic := range board.topics {
		for _, c := range topic.cursors {
			c.timer.Stop()
		}
		clear(topic.cursors)
	}
	board.changed()
}
