package server

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/goal"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/voice/live"
)

func newEventThread(t *testing.T) (*sqlitestore.Store, string) {
	t.Helper()
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	session, err := store.CreateSession(storage.CreateSession{Runtime: storage.RuntimeACP})
	if err != nil {
		t.Fatal(err)
	}
	return store, session.ID
}

func openThreadEvents(t *testing.T, srv *Server, id, platform string) *bufio.Scanner {
	t.Helper()
	server := httptest.NewServer(srv.Handler())
	t.Cleanup(server.Close)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	t.Cleanup(cancel)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, server.URL+"/v1/threads/"+id+"/events?format=session", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set(clientPlatformHeader, platform)
	res, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = res.Body.Close() })
	if res.StatusCode != http.StatusOK || res.Header.Get("Content-Type") != "text/event-stream" {
		t.Fatalf("stream response = %s, %s", res.Status, res.Header.Get("Content-Type"))
	}
	return bufio.NewScanner(res.Body)
}

func nextThreadEvent(t *testing.T, stream *bufio.Scanner) sessionevents.Event {
	t.Helper()
	var id, name string
	for stream.Scan() {
		key, value, _ := strings.Cut(stream.Text(), ": ")
		switch key {
		case "id":
			id = value
		case "event":
			name = value
		case "data":
			var event sessionevents.Event
			if err := json.Unmarshal([]byte(value), &event); err != nil {
				t.Fatal(err)
			}
			expected := ""
			if event.Seq > 0 {
				expected = fmt.Sprint(event.Seq)
			}
			if name == "" || name != event.Type || id != expected {
				t.Fatalf("invalid SSE id=%q event=%q for %s", id, name, value)
			}
			return event
		}
	}
	t.Fatalf("missing event: %v", stream.Err())
	return sessionevents.Event{}
}

func TestCanonicalEventsKeepVoiceDiagnosticsPrivate(t *testing.T) {
	store, id := newEventThread(t)
	bus := sessionevents.New()
	voice := live.NewTranscript(store, bus)
	publish := func(text string) {
		t.Helper()
		if err := voice.Record(id, []live.Diagnostic{{ID: text, CallID: "call", Stage: "append_ack", At: time.Now().UTC()}}); err != nil {
			t.Fatal(err)
		}
		if err := voice.Append(id, []sessionevents.VoiceMessage{{ID: text, CallID: "call", Role: "assistant", Text: text}}); err != nil {
			t.Fatal(err)
		}
	}
	publish("replay")
	stream := openThreadEvents(t, &Server{Store: store, Events: bus}, id, "mobile")
	first := nextThreadEvent(t, stream)
	if first.Voice == nil || first.Voice.Text != "replay" || first.Seq == 0 {
		t.Fatalf("unexpected replay: %+v", first)
	}
	if !stream.Scan() || stream.Text() != "" || !stream.Scan() || stream.Text() != ": live" {
		t.Fatalf("missing boundary after replay: %q (%v)", stream.Text(), stream.Err())
	}
	publish("live")
	second := nextThreadEvent(t, stream)
	if second.Voice == nil || second.Voice.Text != "live" || second.Seq <= first.Seq {
		t.Fatalf("unexpected live event: %+v", second)
	}
}

func TestCanonicalEventsResumeAtNewerCursorAndClearRequestedGoals(t *testing.T) {
	store, id := newEventThread(t)
	if err := store.AppendMessageRecords(id, storage.Message{Role: "user", Content: "first"}); err != nil {
		t.Fatal(err)
	}
	if err := store.AppendSessionEvents(id, sessionevents.Event{Type: sessionevents.TypeSession}); err != nil {
		t.Fatal(err)
	}
	cursor, err := store.CanonicalEventHead(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.AppendSessionEvents(id, sessionevents.Event{
		Type: sessionevents.TypeGoalUpdate,
		Goal: &sessionevents.GoalEvent{Identity: goal.Identity{Objective: "raw user prompt text", Status: goal.StatusRequested}},
	}); err != nil {
		t.Fatal(err)
	}
	handler := (&Server{Store: store, Events: sessionevents.New()}).Handler()
	for _, pair := range [][2]int64{{cursor, 1}, {1, cursor}} {
		req := httptest.NewRequest("GET", fmt.Sprintf("/v1/threads/%s/events?once=1&after_seq=%d", id, pair[0]), nil)
		req.Header.Set("Last-Event-ID", fmt.Sprint(pair[1]))
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		body := res.Body.String()
		if res.Code != http.StatusOK || strings.Count(body, "data: ") != 1 || !strings.Contains(body, "event: goal_clear\n") ||
			strings.Contains(body, "raw user prompt text") || strings.Contains(body, `"goal":`) {
			t.Fatalf("resumed goal = %d %s", res.Code, body)
		}
	}
}

func TestCanonicalEventsKeepIdleStreamAliveAcrossHiddenNotifications(t *testing.T) {
	store, id := newEventThread(t)
	bus := sessionevents.New()
	srv := &Server{Store: store, Events: bus, sseKeepaliveInterval: 15 * time.Millisecond}
	stream := openThreadEvents(t, srv, id, "desktop")
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		ticker := time.NewTicker(3 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-stop:
				return
			case <-ticker.C:
				bus.Publish(sessionevents.Event{SessionID: id, Type: sessionevents.TypeVoiceDiagnostic, Content: "{}"})
			}
		}
	}()
	if !stream.Scan() || stream.Text() != ": live" || !stream.Scan() || stream.Text() != "" {
		t.Fatal("empty replay did not enter live mode")
	}
	if !stream.Scan() || stream.Text() != ": keepalive" {
		t.Fatalf("expected heartbeat, got %q (%v)", stream.Text(), stream.Err())
	}
	bus.Publish(sessionevents.Event{SessionID: id, Type: sessionevents.TypeQueueUpdated})
	if event := nextThreadEvent(t, stream); event.Type != sessionevents.TypeQueueUpdated || event.Seq != 0 {
		t.Fatalf("unexpected queue notification: %+v", event)
	}
}
