package sessionevents

import (
	"context"
	"slices"
	"sync"
	"time"
)

type Bus struct {
	mu   sync.Mutex
	subs map[string]map[chan Event]subscriber
}

type subscriber struct {
	types    []string
	coalesce bool
}

const subscriberBuffer = 64

func New() *Bus {
	return &Bus{subs: map[string]map[chan Event]subscriber{}}
}

// An empty sessionID watches all threads. Types, when supplied, filter before
// buffering so high-volume transcript traffic cannot displace state changes.
func (b *Bus) Subscribe(ctx context.Context, sessionID string, types ...string) <-chan Event {
	return b.subscribe(ctx, sessionID, subscriberBuffer, subscriber{types: types})
}

// Watch coalesces signals for callers that reread current state after each wake.
func (b *Bus) Watch(ctx context.Context, sessionID string, types ...string) <-chan Event {
	return b.subscribe(ctx, sessionID, 1, subscriber{types: types, coalesce: true})
}

func (b *Bus) subscribe(ctx context.Context, sessionID string, capacity int, sub subscriber) <-chan Event {
	ch := make(chan Event, capacity)
	b.mu.Lock()
	if b.subs[sessionID] == nil {
		b.subs[sessionID] = map[chan Event]subscriber{}
	}
	b.subs[sessionID][ch] = sub
	b.mu.Unlock()
	context.AfterFunc(ctx, func() {
		b.mu.Lock()
		if subs := b.subs[sessionID]; subs != nil {
			if _, ok := subs[ch]; ok {
				delete(subs, ch)
				close(ch)
			}
			if len(subs) == 0 {
				delete(b.subs, sessionID)
			}
		}
		b.mu.Unlock()
	})
	return ch
}

func (b *Bus) Publish(event Event) {
	if event.At.IsZero() {
		event.At = time.Now().UTC()
	}
	b.mu.Lock()
	ids := []string{""}
	if event.SessionID != "" {
		ids = append(ids, event.SessionID)
	}
	for _, id := range ids {
		subs := b.subs[id]
		for ch, sub := range subs {
			if len(sub.types) > 0 && !slices.Contains(sub.types, event.Type) {
				continue
			}
			select {
			case ch <- event:
			default:
				if !sub.coalesce {
					delete(subs, ch)
					close(ch)
				}
			}
		}
		if len(subs) == 0 {
			delete(b.subs, id)
		}
	}
	b.mu.Unlock()
}
