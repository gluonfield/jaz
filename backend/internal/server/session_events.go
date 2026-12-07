package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionview"
	"github.com/gluonfield/jaz/backend/internal/storage"
)

const defaultSSEKeepaliveInterval = 15 * time.Second

func (s *Server) sseKeepalive() time.Duration {
	if s.sseKeepaliveInterval > 0 {
		return s.sseKeepaliveInterval
	}
	return defaultSSEKeepaliveInterval
}

func (s *Server) streamSessionEvents(w http.ResponseWriter, r *http.Request, sessionID string) {
	if s.Events == nil {
		writeError(w, http.StatusInternalServerError, fmt.Errorf("session events are not configured"))
		return
	}
	afterSeq, err := sessionEventsAfterSeq(r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, fmt.Errorf("streaming unsupported"))
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	events := s.Events.Subscribe(ctx, sessionID)
	stored, err := s.Store.LoadSessionEventsAfter(sessionID, afterSeq)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return
	}
	resumeSeq := afterSeq
	replay := make([]sessionevents.Event, 0, len(stored))
	legacyProjection := false
	for _, event := range stored {
		if event.Seq > afterSeq {
			afterSeq = event.Seq
		}
		var ok bool
		event, ok = storage.DisplayEvent(event)
		if !ok {
			continue
		}
		legacyProjection = legacyProjection || sessionevents.NeedsProjection(event)
		replay = append(replay, event)
	}
	if legacyProjection {
		all := stored
		if resumeSeq > 0 {
			var loadErr error
			all, loadErr = s.Store.LoadSessionEvents(sessionID)
			if loadErr != nil {
				writeError(w, http.StatusInternalServerError, loadErr)
				return
			}
		}
		projector := sessionevents.NewProjector()
		for _, event := range all {
			if display, visible := storage.DisplayEvent(event); visible {
				projector.Apply(display)
			}
		}
		replay = replay[:0]
		for _, event := range projector.Events() {
			if event.Seq > resumeSeq {
				event.ProjectionOp = sessionevents.ProjectionReplace
				replay = append(replay, event)
			}
		}
	}
	startThreadEventStream(w, flusher)
	for _, event := range replay {
		writeEventFrame(w, flusher, event, false)
	}
	streamWithKeepalive(w, flusher, s.sseKeepalive(), events, func(event sessionevents.Event) (bool, bool) {
		if event.Seq > 0 && event.Seq <= afterSeq {
			return false, true
		}
		if event.Seq > afterSeq {
			afterSeq = event.Seq
		}
		visible, ok := storage.DisplayEvent(event)
		if !ok {
			return false, true
		}
		writeEventFrame(w, flusher, sessionevents.EnsureStatelessProjection(visible), false)
		return true, true
	})
}

func streamWithKeepalive(
	w http.ResponseWriter,
	flusher http.Flusher,
	interval time.Duration,
	events <-chan sessionevents.Event,
	handle func(sessionevents.Event) (wrote, ok bool),
) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case event, open := <-events:
			if !open {
				return
			}
			wrote, ok := handle(event)
			if !ok {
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

func sessionEventsAfterSeq(r *http.Request) (int64, error) {
	seq, err := parseEventSeq(r.URL.Query().Get("after_seq"))
	if err != nil {
		return 0, fmt.Errorf("after_seq must be a non-negative integer: %w", err)
	}
	last, err := parseEventSeq(r.Header.Get("Last-Event-ID"))
	if err != nil {
		return 0, fmt.Errorf("Last-Event-ID must be a non-negative integer: %w", err)
	}
	if last > seq {
		return last, nil
	}
	return seq, nil
}

func parseEventSeq(raw string) (int64, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0, nil
	}
	seq, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || seq < 0 {
		if err == nil {
			err = fmt.Errorf("negative")
		}
		return 0, err
	}
	return seq, nil
}

func writeEventFrame(w http.ResponseWriter, flusher http.Flusher, event sessionevents.Event, named bool) {
	if !named && event.Type == sessionevents.TypeQueueUpdated {
		event.Type = "assistant"
	}
	view := sessionview.Event(event)
	var data []byte
	var err error
	if named {
		data, err = json.Marshal(struct {
			sessionview.EventResponse
			Seq int64 `json:"seq"`
		}{view, event.Seq})
	} else {
		data, err = json.Marshal(view)
	}
	if err != nil {
		return
	}
	if event.Seq > 0 {
		_, _ = fmt.Fprintf(w, "id: %d\n", event.Seq)
	}
	if named {
		_, _ = fmt.Fprintf(w, "event: %s\n", event.Type)
	}
	_, _ = fmt.Fprintf(w, "data: %s\n\n", data)
	flusher.Flush()
}

func (s *Server) streamCloudSessionEvents(w http.ResponseWriter, r *http.Request, sessionID string) {
	afterSeq, err := sessionEventsAfterSeq(r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, fmt.Errorf("streaming unsupported"))
		return
	}
	startThreadEventStream(w, flusher)
	_ = s.Cloud.StreamEvents(r.Context(), sessionID, afterSeq, func(event sessionevents.Event) {
		writeEventFrame(w, flusher, event, false)
	})
}

func startThreadEventStream(w http.ResponseWriter, flusher http.Flusher) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()
}
