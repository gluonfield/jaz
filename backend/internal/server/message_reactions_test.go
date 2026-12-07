package server

import (
	"bufio"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	sessionsapi "github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/transcript"
)

func TestMessageReactionsReachHistoryAndLiveStreams(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	session, err := store.CreateSession(storage.CreateSession{})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.AppendMessageRecords(session.ID, storage.Message{Role: "user", Content: "ship it"}); err != nil {
		t.Fatal(err)
	}
	if err := store.AppendSessionEvents(session.ID, sessionevents.Event{Type: sessionevents.TypeRoomMessage, RoomMessage: &sessionevents.RoomMessageEvent{Speaker: "bot", Text: "Shipped."}}); err != nil {
		t.Fatal(err)
	}
	events := sessionevents.New()
	messages := sessionsapi.NewMessagesHandler(transcript.NewService(store, noLiveTranscript{}))
	reactions := sessionsapi.NewReactionsHandler(store, events)
	server := httptest.NewServer((&Server{
		Store:  store,
		Events: events,
		Routes: Routes{{Pattern: "GET /v1/threads/{id}/messages", Handler: http.HandlerFunc(messages.CanonicalHistory)}},
		ThreadRoutes: ThreadRoutes{
			{Pattern: "POST /v1/sessions/{id}/messages/{message}/reactions", Handle: reactions.Change},
			{Pattern: "POST /v1/threads/{id}/messages/{message}/reactions", Handle: reactions.Change},
		},
	}).Handler())
	defer server.Close()

	type history struct {
		Messages []storage.Message     `json:"messages"`
		Events   []sessionevents.Event `json:"events"`
	}
	loadHistory := func() history {
		t.Helper()
		response, err := http.Get(server.URL + "/v1/threads/" + session.ID + "/messages")
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		var page history
		if err := json.NewDecoder(response.Body).Decode(&page); err != nil || len(page.Messages) != 1 || len(page.Events) != 1 {
			t.Fatalf("history = %+v (%v)", page, err)
		}
		return page
	}
	react := func(path, body string) (int, string) {
		t.Helper()
		response, err := http.Post(server.URL+path, "application/json", strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		var raw strings.Builder
		if _, err := bufio.NewReader(response.Body).WriteTo(&raw); err != nil {
			t.Fatal(err)
		}
		return response.StatusCode, strings.TrimSpace(raw.String())
	}

	stream, err := http.Get(server.URL + "/v1/threads/" + session.ID + "/events?format=session&after_seq=" + "999")
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Body.Close()

	if status, body := react("/v1/threads/"+session.ID+"/messages/1/reactions", `{"emoji":"❤️"}`); status != 200 ||
		body != `{"message_id":"1","reactions":[{"emoji":"❤️","count":1,"reacted_by_me":true}]}` {
		t.Fatalf("toggle on = %d %s", status, body)
	}
	lines := bufio.NewScanner(stream.Body)
	var frame string
	for lines.Scan() {
		if data, ok := strings.CutPrefix(lines.Text(), "data: "); ok {
			frame = data
			break
		}
	}
	var update struct {
		Type      string             `json:"type"`
		SessionID string             `json:"session_id"`
		MessageID string             `json:"message_id"`
		Reactions []storage.Reaction `json:"reactions"`
	}
	if err := json.Unmarshal([]byte(frame), &update); err != nil || update.Type != "message_reactions_updated" || update.SessionID != session.ID ||
		update.MessageID != "1" || len(update.Reactions) != 1 || update.Reactions[0].Emoji != "❤️" {
		t.Fatalf("live frame = %s (%v)", frame, err)
	}

	botMessage := "e" + session.ID + ":1"
	if status, body := react("/v1/sessions/"+session.ID+"/messages/"+botMessage+"/reactions", `{"emoji":"👍","action":"add"}`); status != 200 || !strings.Contains(body, `"message_id":"`+botMessage+`"`) {
		t.Fatalf("reaction to a bot message = %d %s", status, body)
	}
	page := loadHistory()
	if given := page.Messages[0].Reactions; len(given) != 1 || given[0] != (storage.Reaction{Emoji: "❤️", Count: 1, ReactedByMe: true}) {
		t.Fatalf("message reactions = %+v", given)
	}
	if given := page.Events[0].MessageReactions; given == nil || given.MessageID != botMessage || len(given.Reactions) != 1 || given.Reactions[0].Emoji != "👍" {
		t.Fatalf("bot message reactions = %+v", given)
	}

	if status, body := react("/v1/threads/"+session.ID+"/messages/1/reactions", `{"emoji":"❤️","action":"toggle"}`); status != 200 || body != `{"message_id":"1","reactions":[]}` {
		t.Fatalf("toggle off = %d %s", status, body)
	}
	if page := loadHistory(); page.Messages[0].Reactions != nil {
		t.Fatalf("cleared reactions stayed in history: %+v", page.Messages[0].Reactions)
	}
	for path, body := range map[string]string{
		"/v1/threads/" + session.ID + "/messages/1/reactions":  `{"emoji":"❤️","action":"shout"}`,
		"/v1/sessions/" + session.ID + "/messages/1/reactions": `{"emoji":" "}`,
	} {
		if status, _ := react(path, body); status != 400 {
			t.Fatalf("%s %s = %d", path, body, status)
		}
	}
	for _, path := range []string{"/v1/threads/" + session.ID + "/messages/2/reactions", "/v1/threads/missing/messages/1/reactions"} {
		if status, _ := react(path, `{"emoji":"❤️"}`); status != 404 {
			t.Fatalf("%s = %d", path, status)
		}
	}
	response, err := http.Get(server.URL + "/.well-known/jaz-server")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var discovery struct {
		Capabilities map[string]bool `json:"capabilities"`
	}
	if err := json.NewDecoder(response.Body).Decode(&discovery); err != nil || !discovery.Capabilities["message_reactions"] {
		t.Fatalf("discovery = %+v (%v)", discovery, err)
	}
}
