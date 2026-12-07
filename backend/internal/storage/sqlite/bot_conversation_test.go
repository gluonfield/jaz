package sqlite

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/eventdb"
)

func TestBotConversationAndPaginationDeduplicateLegacyVoicePartialsByProjectionKey(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	session, err := store.CreateSession(storage.CreateSession{Slug: "bot-dedup", Title: "Prime", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	at := time.Now().UTC().Add(-time.Minute).Truncate(time.Millisecond)

	// Insert an earlier bot room_message followed by 10 legacy un-coalesced partial
	// snapshots sharing the same projection_key (simulating pre-fix SQLite history).
	if err := store.AppendSessionEvents(session.ID, sessionevents.Event{
		Type: sessionevents.TypeRoomMessage,
		At:   at,
		RoomMessage: &sessionevents.RoomMessageEvent{
			Speaker: "bot",
			BotID:   session.ID,
			Text:    "Earlier bot answer.",
		},
	}); err != nil {
		t.Fatal(err)
	}
	q := eventdb.New(store.db)
	projKey := "voice:" + session.ID + ":call-1:utt-1"
	for i := range 10 {
		voice := sessionevents.VoiceMessage{
			ID:     "utt-1",
			CallID: "call-1",
			Role:   "assistant",
			Text:   fmt.Sprintf("Partial version %d", i+1),
			At:     at.Add(time.Duration(i+1) * time.Second),
		}
		raw, err := json.Marshal(voice)
		if err != nil {
			t.Fatal(err)
		}
		if err := q.UpsertSessionEvent(ctx, eventdb.UpsertSessionEventParams{
			ThreadID:      session.ID,
			Seq:           int64(i + 2),
			CoalesceKey:   "",
			ProjectionKey: projKey,
			ProjectionOp:  string(sessionevents.ProjectionReplace),
			Type:          sessionevents.TypeVoiceMessage,
			Content:       string(raw),
			CreatedAtMs:   timeToMs(voice.At),
		}); err != nil {
			t.Fatal(err)
		}
	}

	// LoadBotConversation with limit=2 must see both the latest voice snapshot AND
	// the earlier room_message rather than 2 duplicate partial rows.
	conv, err := store.LoadBotConversation(ctx, session.ID, 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(conv.Events) != 2 {
		t.Fatalf("LoadBotConversation events = %d, want 2: %#v", len(conv.Events), conv.Events)
	}
	if conv.Events[0].Voice == nil || conv.Events[0].Voice.Text != "Partial version 10" {
		t.Fatalf("newest event = %#v, want latest partial", conv.Events[0])
	}
	if conv.Events[1].RoomMessage == nil || conv.Events[1].RoomMessage.Text != "Earlier bot answer." {
		t.Fatalf("second event = %#v, want earlier room_message", conv.Events[1])
	}

	// BotChatPageTarget / BotChatPageStart with Turns=2 must also include seq 1
	// instead of letting 10 partial rows evict the earlier room_message.
	page, err := store.LoadTranscriptPage(ctx, session.ID, storage.TranscriptPageRequest{Turns: 2, ChatOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	if page.HistoryTargetEventSeq != 1 {
		t.Fatalf("HistoryTargetEventSeq = %d, want 1", page.HistoryTargetEventSeq)
	}
	compacted := sessionevents.CompactTranscript(page.Events)
	if len(compacted) != 2 || compacted[0].RoomMessage == nil || compacted[1].Voice == nil || compacted[1].Voice.Text != "Partial version 10" {
		t.Fatalf("compacted page events = %#v", compacted)
	}
}

func TestAppendSessionEventsCoalescesVoiceMessageByProjectionKey(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	session, err := store.CreateSession(storage.CreateSession{Slug: "voice-coalesce", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	at := time.Now().UTC().Truncate(time.Millisecond)
	for _, text := range []string{"Hel", "Hello", "Hello world."} {
		if err := store.AppendSessionEvents(session.ID, sessionevents.Event{
			SessionID:     session.ID,
			Type:          sessionevents.TypeVoiceMessage,
			ProjectionKey: "voice:" + session.ID + ":call-2:utt-1",
			ProjectionOp:  sessionevents.ProjectionReplace,
			Voice:         &sessionevents.VoiceMessage{ID: "utt-1", CallID: "call-2", Role: "user", Text: text, At: at},
		}); err != nil {
			t.Fatal(err)
		}
	}
	events, err := store.LoadSessionEvents(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 1 || events[0].Voice == nil || events[0].Voice.Text != "Hello world." {
		t.Fatalf("expected 1 coalesced voice_message row, got %d: %#v", len(events), events)
	}
}
