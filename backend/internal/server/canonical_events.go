package server

import (
	"context"
	"errors"
	"net/http"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
)

type canonicalEventStore interface {
	CanonicalEventHead(context.Context, string) (int64, error)
	LoadCanonicalEvents(context.Context, string, int64, int64) ([]sessionevents.Event, int64, error)
	HasCanonicalMessagesInRange(context.Context, string, int64, int64) (bool, error)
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
	var projector protocol.Annotator
	send := func(event sessionevents.Event) bool {
		if visible, ok := storage.DisplayEvent(event); ok {
			writeEventFrame(w, flusher, projector.Annotate(visible), true)
			return true
		}
		return false
	}
	replay := func(head int64) (bool, error) {
		startCursor := cursor
		wrote := false
		for cursor < head {
			batch, end, err := store.LoadCanonicalEvents(ctx, session.ID, cursor, head)
			if err != nil {
				return wrote, err
			}
			for _, event := range batch {
				if send(event) {
					wrote = true
				}
			}
			cursor = end
		}
		if head > startCursor {
			hasMessages, err := store.HasCanonicalMessagesInRange(ctx, session.ID, startCursor, head)
			if err != nil {
				return wrote, err
			}
			if hasMessages && send(sessionevents.Event{SessionID: session.ID, Type: "assistant"}) {
				wrote = true
			}
		}
		return wrote, nil
	}
	if _, err := replay(head); err != nil || once {
		return
	}
	streamWithKeepalive(w, flusher, s.sseKeepalive(), notifications, func(event sessionevents.Event) (bool, bool) {
		if event.Seq == 0 {
			return send(event), true
		}
		head, err := store.CanonicalEventHead(ctx, session.ID)
		if err != nil {
			return false, false
		}
		wrote, err := replay(head)
		return wrote, err == nil
	})
}
