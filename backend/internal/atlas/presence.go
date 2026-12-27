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
}

type activeCursor struct {
	Cursor
	topic string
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
	if prev, ok := a.cursors[c.ID]; ok {
		prev.timer.Stop()
	}
	active := &activeCursor{Cursor: c, topic: name}
	active.timer = time.AfterFunc(3*time.Second, func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		if a.cursors[c.ID] == active {
			delete(a.cursors, c.ID)
			a.changed()
		}
	})
	a.cursors[c.ID] = active
	a.changed()
	return nil
}
