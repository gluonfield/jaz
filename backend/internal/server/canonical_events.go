package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/wins/jaz/backend/internal/sessionevents"
	"github.com/wins/jaz/backend/internal/storage"
)

type canonicalEventStore interface {
	CanonicalEventHead(context.Context, string) (int64, error)
	LoadCanonicalEvents(context.Context, string, int64, int64) ([]sessionevents.Event, int64, error)
}

func (s *Server) streamCanonicalEvents(w http.ResponseWriter, r *http.Request, session storage.Session) {
	store, ok := s.Store.(canonicalEventStore)
	if !ok || s.Events == nil {
		writeError(w, http.StatusServiceUnavailable, errors.New("canonical event storage is unavailable"))
		return
	}
	cursor, err := sessionEventsAfterSeq(r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, errors.New("streaming unsupported"))
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	once := r.URL.Query().Get("once") == "1"
	var notifications <-chan sessionevents.Event
	if !once {
		notifications = s.Events.Subscribe(ctx, session.ID)
	}

	head, err := store.CanonicalEventHead(ctx, session.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	startThreadEventStream(w, flusher)
	send := func(event sessionevents.Event) {
		if visible, ok := storage.DisplayEvent(event); ok {
			writeEventFrame(w, flusher, sessionevents.EnsureStatelessProjection(visible), true)
		}
	}
	replay := func(head int64) error {
		for cursor < head {
			batch, end, err := store.LoadCanonicalEvents(ctx, session.ID, cursor, head)
			if err != nil {
				return err
			}
			for _, event := range batch {
				send(event)
			}
			cursor = end
		}
		return nil
	}
	if err := replay(head); err != nil || once {
		return
	}
	keepalive := s.sseKeepalive()
	ticker := time.NewTicker(keepalive)
	defer ticker.Stop()
	for {
		select {
		case event, ok := <-notifications:
			if !ok {
				return
			}
			if event.Seq == 0 {
				send(event)
				ticker.Reset(keepalive)
				continue
			}
			head, err := store.CanonicalEventHead(ctx, session.ID)
			if err != nil || replay(head) != nil {
				return
			}
			ticker.Reset(keepalive)
		case <-ticker.C:
			if _, err := fmt.Fprint(w, ": keepalive\n\n"); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}
