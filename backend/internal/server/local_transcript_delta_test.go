package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	sessionsapi "github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionview"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/transcript"
)

func TestLocalTranscriptCheckpointAndDeltas(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	session, err := store.CreateSession(storage.CreateSession{})
	if err != nil {
		t.Fatal(err)
	}
	bot, err := store.CreateSession(storage.CreateSession{SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	messages := sessionsapi.NewMessagesHandler(transcript.NewService(store, noLiveTranscript{}))
	handler := (&Server{Store: store, Events: sessionevents.New(), Routes: Routes{
		{Pattern: "GET /v1/sessions", Handler: sessionsapi.NewListHandler(store)},
		{Pattern: "GET /v1/sessions/{session}/messages", Handler: messages},
		{Pattern: "GET /v1/threads/{id}/messages", Handler: http.HandlerFunc(messages.CanonicalHistory)},
	}}).Handler()
	get := func(path string, status int, out any) {
		t.Helper()
		response := canonicalRequest(handler, http.MethodGet, path, "")
		if response.Code != status {
			t.Fatalf("GET %s = %d %s, want %d", path, response.Code, response.Body, status)
		}
		if status == http.StatusNotModified && response.Body.Len() != 0 {
			t.Fatalf("GET %s returned a body with 304: %s", path, response.Body)
		}
		if out != nil {
			if err := json.Unmarshal(response.Body.Bytes(), out); err != nil {
				t.Fatalf("GET %s: %v", path, err)
			}
		}
	}
	appendMessage := func(id, role, content string) {
		t.Helper()
		if err := store.AppendMessageRecords(id, storage.Message{Role: role, Content: content, FromUser: role == "user"}); err != nil {
			t.Fatal(err)
		}
	}
	appendEvent := func(id, kind string) {
		t.Helper()
		if err := store.AppendSessionEvents(id, sessionevents.Event{Type: kind}); err != nil {
			t.Fatal(err)
		}
	}
	query := func(cursor, revision int64) string {
		return fmt.Sprintf("?after_seq=%d&history_revision=%d", cursor, revision)
	}
	type page struct {
		Session      sessionview.Response  `json:"session"`
		Messages     []storage.Message     `json:"messages"`
		Events       []sessionevents.Event `json:"events"`
		Oldest       int64                 `json:"oldest_seq"`
		Latest       int64                 `json:"latest_event_seq"`
		Cursor       int64                 `json:"replay_cursor"`
		Head         int64                 `json:"server_head_seq"`
		Revision     int64                 `json:"history_revision"`
		HasEarlier   bool                  `json:"has_earlier"`
		View         string                `json:"history_view"`
		MetadataETag string                `json:"metadata_etag"`
	}
	detail := "/v1/sessions/" + session.ID
	var empty struct {
		Revision int64  `json:"transcript_revision"`
		Head     *int64 `json:"latest_event_seq"`
	}
	get(detail, http.StatusOK, &empty)
	if empty.Head == nil || *empty.Head != 0 || empty.Revision <= 0 {
		t.Fatalf("empty thread checkpoint = %v", empty)
	}
	var blank page
	get(detail+"/messages"+query(0, empty.Revision), http.StatusOK, &blank)
	get(detail+"/messages"+query(0, empty.Revision)+"&history_view="+blank.View, http.StatusNotModified, nil)

	appendEvent(session.ID, sessionevents.TypeSession)
	appendMessage(session.ID, "user", "before catch-up")
	var sessionDetail sessionview.Response
	get(detail, http.StatusOK, &sessionDetail)
	checkpoint := sessionDetail.TranscriptCheckpoint
	var listed struct {
		Sessions []sessionview.Response `json:"sessions"`
	}
	get("/v1/sessions", http.StatusOK, &listed)
	if checkpoint == nil || checkpoint.Revision != empty.Revision || checkpoint.Head <= 1 ||
		len(listed.Sessions) != 1 || listed.Sessions[0].TranscriptCheckpoint == nil || *listed.Sessions[0].TranscriptCheckpoint != *checkpoint {
		t.Fatalf("thread checkpoints: detail=%+v list=%+v", checkpoint, listed.Sessions)
	}
	legacy := canonicalRequest(handler, http.MethodGet, detail+"/messages", "")
	var before page
	if err := json.Unmarshal(legacy.Body.Bytes(), &before); legacy.Code != http.StatusOK || err != nil ||
		before.Latest != 1 || before.Session.TranscriptCheckpoint == nil || *before.Session.TranscriptCheckpoint != *checkpoint ||
		strings.Contains(legacy.Body.String(), `"replay_cursor"`) {
		t.Fatalf("legacy transcript = %d %s (%v)", legacy.Code, legacy.Body, err)
	}

	appendMessage(session.ID, "assistant", "message-only write")
	appendEvent(session.ID, sessionevents.TypeSession)
	appendMessage(session.ID, "user", "last write")
	for _, endpoint := range []string{detail + "/messages", "/v1/threads/" + session.ID + "/messages"} {
		var first, rest page
		get(endpoint+query(checkpoint.Head, checkpoint.Revision)+"&limit=1", http.StatusOK, &first)
		if len(first.Messages) != 1 || first.Messages[0].Content != "message-only write" || len(first.Events) != 0 ||
			first.Cursor <= checkpoint.Head || first.Cursor >= first.Head || first.HasEarlier || first.Revision != checkpoint.Revision {
			t.Fatalf("%s first delta = %+v", endpoint, first)
		}
		get(endpoint+query(first.Cursor, first.Revision), http.StatusOK, &rest)
		if len(rest.Events) != 1 || rest.Events[0].Seq <= first.Cursor || len(rest.Messages) != 1 || rest.Messages[0].Content != "last write" || rest.Cursor != first.Head {
			t.Fatalf("%s remaining delta = %+v", endpoint, rest)
		}
		get(endpoint+query(rest.Cursor, rest.Revision)+"&history_view="+rest.View, http.StatusNotModified, nil)
		get(endpoint+query(rest.Cursor+1, rest.Revision), http.StatusConflict, nil)
		get(endpoint+"?after_seq=0", http.StatusBadRequest, nil)
		get(endpoint+query(0, rest.Revision)+"&before_seq=1", http.StatusBadRequest, nil)
	}

	endpoint := "/v1/threads/" + session.ID + "/messages"
	etagRequest := func(path string, validators ...string) *httptest.ResponseRecorder {
		t.Helper()
		request := httptest.NewRequest(http.MethodGet, path, nil)
		for _, value := range validators {
			request.Header.Add("If-None-Match", value)
		}
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		return response
	}
	baseline := etagRequest(endpoint)
	tag := baseline.Header().Get("ETag")
	if baseline.Code != http.StatusOK || tag == "" {
		t.Fatalf("initial ETag = %q, status %d", tag, baseline.Code)
	}
	unchanged := etagRequest(endpoint, `"unrelated"`, "W/"+tag)
	if unchanged.Code != http.StatusNotModified || unchanged.Header().Get("ETag") != tag || unchanged.Body.Len() != 0 {
		t.Fatalf("matching weak ETag returned %d %q", unchanged.Code, unchanged.Body)
	}
	var named, renamed page
	get(endpoint, http.StatusOK, &named)
	rename := canonicalRequest(handler, http.MethodPost, detail+"/rename", `{"title":"A new title"}`)
	if rename.Code != http.StatusOK {
		t.Fatalf("rename = %d %s", rename.Code, rename.Body)
	}
	delta := endpoint + query(named.Cursor, named.Revision)
	get(delta+"&history_view="+named.View, http.StatusOK, &renamed)
	if renamed.Session.Title != "A new title" || renamed.Cursor != named.Cursor || renamed.Head != named.Head ||
		renamed.Revision != named.Revision || renamed.View == named.View || renamed.MetadataETag == named.MetadataETag ||
		len(renamed.Events) != 0 || len(renamed.Messages) != 0 {
		t.Fatalf("rename delta = %+v, before %+v", renamed, named)
	}
	get(delta+"&history_view="+renamed.View, http.StatusNotModified, nil)
	if response := etagRequest(delta, "W/"+named.MetadataETag); response.Code != http.StatusOK {
		t.Fatalf("stale metadata ETag returned %d %q", response.Code, response.Body)
	}
	if response := etagRequest(delta, `"unrelated", W/`+renamed.MetadataETag); response.Code != http.StatusNotModified || response.Body.Len() != 0 {
		t.Fatalf("current metadata ETag returned %d %q", response.Code, response.Body)
	}

	var latest sessionview.Response
	get(detail, http.StatusOK, &latest)
	if err := store.AppendSessionEvents(session.ID, sessionevents.Event{Type: sessionevents.TypeSession, Seq: 1, Content: "revised"}); err != nil {
		t.Fatal(err)
	}
	get(detail+"/messages"+query(latest.Head, latest.Revision), http.StatusConflict, nil)
	var rewritten sessionview.Response
	get(detail, http.StatusOK, &rewritten)
	if rewritten.Head != latest.Head || rewritten.Revision <= latest.Revision {
		t.Fatalf("event replacement checkpoint = %+v, before %+v", rewritten.TranscriptCheckpoint, latest.TranscriptCheckpoint)
	}

	botThread := "/v1/threads/" + bot.ID
	botPath := botThread + "/messages"
	var botDetail sessionview.Response
	get("/v1/sessions/"+bot.ID, http.StatusOK, &botDetail)
	appendMessage(bot.ID, "user", "visible")
	var botPage, hidden page
	get(botPath+query(0, botDetail.Revision), http.StatusOK, &botPage)
	if len(botPage.Messages) != 1 || botPage.Messages[0].Content != "visible" || botPage.Cursor != botPage.Head {
		t.Fatalf("bot delta from zero = %+v", botPage)
	}
	appendMessage(bot.ID, "assistant", "private")
	get(botPath+query(botPage.Cursor, botPage.Revision), http.StatusOK, &hidden)
	if len(hidden.Messages) != 0 || len(hidden.Events) != 0 || hidden.Cursor <= botPage.Cursor || hidden.Cursor != hidden.Head {
		t.Fatalf("private bot delta = %+v", hidden)
	}
	get(botPath+query(hidden.Cursor, hidden.Revision)+"&history_view="+hidden.View, http.StatusNotModified, nil)
	if _, err := store.ChangeMessageReaction(t.Context(), bot.ID, "1", "👍", storage.ReactionAdd); err != nil {
		t.Fatal(err)
	}
	get(botPath+query(hidden.Cursor, hidden.Revision), http.StatusConflict, nil)
	var reacted page
	get(botPath, http.StatusOK, &reacted)
	if reacted.Cursor != hidden.Cursor || len(reacted.Messages) != 1 || len(reacted.Messages[0].Reactions) != 1 {
		t.Fatalf("reaction revision did not refresh the existing message: %+v", reacted)
	}
	if _, err := store.ChangeMessageReaction(t.Context(), bot.ID, "1", "👍", storage.ReactionAdd); err != nil {
		t.Fatal(err)
	}
	get(botPath+query(reacted.Cursor, reacted.Revision)+"&history_view="+reacted.View, http.StatusNotModified, nil)

	reply, err := store.DeliverMessage(sessionevents.Event{
		SessionID: bot.ID, Type: sessionevents.TypeRoomMessage,
		RoomMessage: &sessionevents.RoomMessageEvent{Speaker: "bot", Text: "Delivered bot reply"},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	replay := fmt.Sprintf("%s/events?once=1&format=session&after_seq=%d", botThread, reacted.Cursor)
	stream := canonicalRequest(handler, http.MethodGet, replay, "")
	var live sessionevents.Event
	_, data, ok := strings.Cut(stream.Body.String(), "data: ")
	if err := json.Unmarshal([]byte(data), &live); stream.Code != http.StatusOK || !ok || err != nil {
		t.Fatalf("reply replay: %d %s (%v)", stream.Code, stream.Body, err)
	}
	if live.Seq <= reacted.Cursor || live.SourceSeq != reply.Seq ||
		live.RoomMessage == nil || live.RoomMessage.Text != reply.RoomMessage.Text {
		t.Fatalf("unexpected live reply: %+v", live)
	}
	if _, err := store.ChangeMessageReaction(t.Context(), bot.ID, "1", "👍", storage.ReactionRemove); err != nil {
		t.Fatal(err)
	}
	var settled, earlier page
	get(botPath+"?limit=1", http.StatusOK, &settled)
	if settled.Revision <= reacted.Revision || !settled.HasEarlier || len(settled.Events) != 1 ||
		settled.Events[0].Seq != live.Seq || settled.Events[0].SourceSeq != live.SourceSeq ||
		settled.Events[0].RoomMessage == nil || settled.Events[0].RoomMessage.Text != live.RoomMessage.Text {
		t.Fatalf("snapshot changed the replayed reply: %+v", settled)
	}
	get(fmt.Sprintf("%s?limit=1&before_seq=%d&history_revision=%d", botPath, settled.Oldest, settled.Revision), http.StatusOK, &earlier)
	if len(earlier.Messages) != 1 || !earlier.Messages[0].FromUser || earlier.Messages[0].Content != "visible" {
		t.Fatalf("earlier bot message: %+v", earlier)
	}
}
