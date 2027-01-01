//go:build browserintegration

package browsercontrol_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"sync"
	"testing"
	"time"

	sessionsapi "github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/transcript"
	"github.com/gluonfield/jaz/protocol"
)

func mountBotChatFixture(t *testing.T, mux *http.ServeMux, store *sqlitestore.Store) {
	t.Helper()
	bot, err := store.CreateSession(storage.CreateSession{Slug: "paint-bot", SourceType: storage.SourceBot, Runtime: storage.RuntimeACP})
	if err != nil {
		t.Fatal(err)
	}
	at := time.Date(2026, 10, 1, 10, 0, 0, 0, time.UTC)
	worker, err := store.CreateSession(storage.CreateSession{
		Slug: "review-worker", Title: "Revisit the saved question", Description: "Review the release checks",
		SourceType: storage.SourceBotWorker, SourceID: bot.ID, ParentID: bot.ID, Runtime: storage.RuntimeACP,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.AppendMessageRecords(worker.ID,
		storage.Message{Role: "user", FromUser: true, Content: "Which release checks remain?", CreatedAt: at},
		storage.Message{Role: "assistant", Content: "The release checks passed. Please choose where to run the final test.", CreatedAt: at.Add(time.Minute)},
	); err != nil {
		t.Fatal(err)
	}
	form, err := (protocol.AskUserInput{Questions: []protocol.UserQuestion{{
		ID: "choice", Question: "Where should I run the final test?", Options: []string{"Local", "Cloud"},
	}}}).Permission(worker.ID, "review")
	if err != nil {
		t.Fatal(err)
	}
	if err := store.AppendSessionEvents(worker.ID, sessionevents.Event{Type: "permission_request", At: at.Add(2 * time.Minute), Permission: &form}); err != nil {
		t.Fatal(err)
	}
	for i, status := range []string{storage.StatusRunning, storage.StatusIdle, storage.StatusInterrupted} {
		title := []string{"Review overnight results", "Publish test summary", "Compare deployment options"}[i]
		other, err := store.CreateSession(storage.CreateSession{
			Slug: status, Title: title, SourceType: storage.SourceBotWorker, SourceID: bot.ID, ParentID: bot.ID, Runtime: storage.RuntimeACP,
		})
		if err != nil {
			t.Fatal(err)
		}
		other.Status = status
		if err := store.SaveSession(other); err != nil {
			t.Fatal(err)
		}
		if err := store.AppendMessageRecords(other.ID, storage.Message{Role: "assistant", Content: "Worker report for " + title, CreatedAt: at}); err != nil {
			t.Fatal(err)
		}
	}
	mux.HandleFunc("GET /v1/bots/{bot}/threads", func(w http.ResponseWriter, r *http.Request) {
		facts, err := store.BotThreadFacts(r.Context(), storage.LocalWorkspaceID, r.PathValue("bot"))
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		json.NewEncoder(w).Encode(facts.Page(bot.ID, 50))
	})
	for i := range 20 {
		when := at.Add(time.Duration(i) * time.Hour)
		if err := store.AppendMessageRecords(bot.ID,
			storage.Message{Role: "user", FromUser: true, Content: fmt.Sprintf("Human request %02d", i), CreatedAt: when},
			storage.Message{Role: "user", Content: "Private worker coordination", CreatedAt: when},
		); err != nil {
			t.Fatal(err)
		}
		if err := store.AppendSessionEvents(bot.ID, sessionevents.Event{Type: "room_message", At: when.Add(time.Minute), RoomMessage: &sessionevents.RoomMessageEvent{Speaker: "bot", Name: "Paint Bot", Text: fmt.Sprintf("Bot response %02d", i)}}); err != nil {
			t.Fatal(err)
		}
	}
	// Only bot activities and public messages count toward a chat page.
	const pageSize = 200
	const visibleExchanges = 7
	var events []sessionevents.Event
	for i := range 2*pageSize - 2*visibleExchanges {
		events = append(events,
			sessionevents.Event{Type: "acp", At: at.Add(21 * time.Hour), ACP: &sessionevents.ACPEvent{ID: fmt.Sprint("child-", i), ParentID: bot.ID, State: "idle"}},
			sessionevents.Event{Type: "bot_activity", At: at.Add(21 * time.Hour), BotActivity: &sessionevents.BotActivityEvent{Kind: "message_received", Label: "Worker"}},
		)
	}
	if err := store.AppendSessionEvents(bot.ID, events...); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var reads []int64
	handler := sessionsapi.NewMessagesHandler(transcript.NewService(store, noLiveHydration{}))
	earlier := make(chan struct{})
	var release sync.Once
	mux.HandleFunc("GET /v1/threads/{id}/messages", func(w http.ResponseWriter, r *http.Request) {
		before, _ := strconv.ParseInt(r.URL.Query().Get("before_seq"), 10, 64)
		mu.Lock()
		reads = append(reads, before)
		mu.Unlock()
		if before > 0 && before <= pageSize {
			select {
			case <-earlier:
			case <-r.Context().Done():
				return
			}
		}
		handler.ServeHTTP(w, r)
	})
	mux.HandleFunc("GET /exercise-bot-chat-reads", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		json.NewEncoder(w).Encode(reads)
	})
	mux.HandleFunc("POST /exercise-bot-chat-release", func(w http.ResponseWriter, r *http.Request) {
		release.Do(func() { close(earlier) })
		fmt.Fprint(w, "{}")
	})
	mux.HandleFunc("PUT /v1/threads/{id}/user-state", func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(bot)
	})
	mux.HandleFunc("GET /exercise-bot-chat", func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]string{"id": bot.ID, "worker": worker.ID})
	})
	streams := make(map[chan sessionevents.Event]bool)
	mux.HandleFunc("GET /v1/threads/{id}/events", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, ": ready\n\n")
		w.(http.Flusher).Flush()
		ch := make(chan sessionevents.Event, 8)
		mu.Lock()
		streams[ch] = true
		mu.Unlock()
		defer func() {
			mu.Lock()
			delete(streams, ch)
			mu.Unlock()
		}()
		for {
			select {
			case <-r.Context().Done():
				return
			case event := <-ch:
				if event.SessionID != r.PathValue("id") {
					continue
				}
				data, _ := json.Marshal(event)
				fmt.Fprintf(w, "id: %d\ndata: %s\n\n", event.Seq, data)
				w.(http.Flusher).Flush()
			}
		}
	})
	mux.HandleFunc("POST /exercise-bot-chat/{text}", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		event, err := store.DeliverMessage(sessionevents.Event{SessionID: bot.ID, Type: "room_message", At: time.Now(), RoomMessage: &sessionevents.RoomMessageEvent{Speaker: "bot", Name: "Paint Bot", Text: r.PathValue("text")}}, nil)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		event.SourceSeq = event.Seq
		event.Seq, err = store.CanonicalEventHead(r.Context(), bot.ID)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		for ch := range streams {
			ch <- event
		}
		json.NewEncoder(w).Encode(event)
	})
}
