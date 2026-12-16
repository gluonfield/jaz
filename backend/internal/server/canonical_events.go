package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionview"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
)

type canonicalEventStore interface {
	CanonicalEventHead(context.Context, string) (int64, error)
	LoadCanonicalEvents(context.Context, string, int64, int64) ([]sessionevents.Event, int64, error)
	LoadCanonicalProjectionSeed(context.Context, string, int64) (protocol.Annotator, error)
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
	if swarms, ok := s.Store.(storage.SwarmStore); ok {
		if _, err := swarms.SwarmRoot(ctx, session.ID); err == nil || errors.Is(err, storage.ErrSwarmNotFound) {
			w.Header().Set("X-Jaz-Swarm", strconv.FormatBool(err == nil))
		}
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()

	var projector protocol.Annotator
	seeded := cursor == 0
	send := func(event sessionevents.Event) (bool, error) {
		event, visible := storage.DisplayEvent(event)
		if !visible {
			return false, nil
		}
		if event.Seq == 0 {
			return true, writeEventFrame(w, flusher, protocol.EnsureStatelessProjection(event))
		}
		if !seeded && protocol.NeedsProjection(event) {
			seed, err := store.LoadCanonicalProjectionSeed(ctx, session.ID, event.Seq-1)
			if err != nil {
				return false, err
			}
			projector = seed
			seeded = true
		}
		return true, writeEventFrame(w, flusher, projector.Annotate(event))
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
				sent, err := send(event)
				if err != nil {
					return wrote, err
				}
				wrote = wrote || sent
			}
			cursor = end
		}
		if head > startCursor {
			hasMessages, err := store.HasCanonicalMessagesInRange(ctx, session.ID, startCursor, head)
			if err != nil {
				return wrote, err
			}
			if hasMessages {
				sent, err := send(sessionevents.Event{SessionID: session.ID, Type: "assistant"})
				return wrote || sent, err
			}
		}
		return wrote, nil
	}
	if _, err := replay(head); err != nil || once {
		return
	}
	if _, err := fmt.Fprint(w, ": live\n\n"); err != nil {
		return
	}
	flusher.Flush()
	streamWithKeepalive(w, flusher, s.sseKeepaliveInterval, notifications, func(event sessionevents.Event) (bool, error) {
		if event.Seq == 0 {
			return send(event)
		}
		head, err := store.CanonicalEventHead(ctx, session.ID)
		if err != nil {
			return false, err
		}
		return replay(head)
	})
}

func streamWithKeepalive(
	w http.ResponseWriter,
	flusher http.Flusher,
	interval time.Duration,
	events <-chan sessionevents.Event,
	handle func(sessionevents.Event) (bool, error),
) {
	if interval <= 0 {
		interval = 15 * time.Second
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case event, open := <-events:
			if !open {
				return
			}
			wrote, err := handle(event)
			if err != nil {
				return
			}
			if wrote {
				ticker.Reset(interval)
			}
		case <-ticker.C:
			if _, err := fmt.Fprint(w, ": keepalive\n\n"); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

func writeEventFrame(w http.ResponseWriter, flusher http.Flusher, event sessionevents.Event) error {
	data, err := json.Marshal(sessionview.Event(event))
	if err != nil {
		return err
	}
	if event.Seq > 0 {
		if _, err := fmt.Fprintf(w, "id: %d\n", event.Seq); err != nil {
			return err
		}
	}
	if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event.Type, data); err != nil {
		return err
	}
	flusher.Flush()
	return nil
}

func sessionEventsAfterSeq(r *http.Request) (int64, error) {
	seq, err := parseEventSeq(r.URL.Query().Get("after_seq"))
	if err != nil {
		return 0, fmt.Errorf("after_seq must be a non-negative integer: %w", err)
	}
	last, err := parseEventSeq(r.Header.Get("Last-Event-ID"))
	if err != nil {
		return 0, fmt.Errorf("Last-Event-ID must be a non-negative integer: %w", err)
	}
	return max(seq, last), nil
}

func parseEventSeq(raw string) (int64, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0, nil
	}
	seq, err := strconv.ParseUint(raw, 10, 63)
	return int64(seq), err
}
