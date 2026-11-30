package sqlite

import (
	"fmt"
	"testing"

	"github.com/wins/jaz/backend/internal/sessionevents"
	"github.com/wins/jaz/backend/internal/storage"
	"github.com/wins/jaz/backend/internal/storage/sqlite/generated/eventdb"
)

func TestCanonicalBotHistorySurvivesPrivateToolTailAndCompaction(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	bot, err := store.CreateSession(storage.CreateSession{SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.AppendMessageRecords(bot.ID, storage.Message{Role: "user", FromUser: true, Content: "saved question"}); err != nil {
		t.Fatal(err)
	}
	if err := store.AppendSessionEvents(bot.ID, sessionevents.Event{
		Type: sessionevents.TypeRoomMessage, RoomMessage: &sessionevents.RoomMessageEvent{Speaker: "bot", Text: "saved reply"},
	}); err != nil {
		t.Fatal(err)
	}
	read := func(request storage.TranscriptPageRequest) storage.TranscriptPage {
		t.Helper()
		page, err := store.LoadTranscriptPage(t.Context(), bot.ID, request)
		if err != nil {
			t.Fatal(err)
		}
		return page
	}
	request := storage.TranscriptPageRequest{Limit: 200, ChatOnly: true}
	initial := read(request)
	private := make([]sessionevents.Event, 205)
	for i := range private {
		private[i] = sessionevents.Event{Type: "acp_tool", ACP: &sessionevents.ACPEvent{
			ID: bot.ID, Title: "legacy metadata to compact", State: "running", ToolCalls: []sessionevents.ACPToolCall{{ID: fmt.Sprint(i)}},
		}}
	}
	if err := store.AppendSessionEvents(bot.ID, private...); err != nil {
		t.Fatal(err)
	}
	if err := store.AppendMessageRecords(bot.ID, storage.Message{Role: "user", Content: "private instruction"}); err != nil {
		t.Fatal(err)
	}
	if err := store.AppendSessionEvents(bot.ID, sessionevents.Event{
		Type: sessionevents.TypeACPMessage, Content: "private stream", ACP: &sessionevents.ACPEvent{ID: bot.ID, TextRunID: "turn"},
	}); err != nil {
		t.Fatal(err)
	}
	raw := read(storage.TranscriptPageRequest{Limit: 200})
	if !raw.HasEarlier || raw.OldestSeq <= initial.ReplayCursor {
		t.Fatalf("fixture did not crowd chat out of the raw latest page: %+v", raw)
	}
	crowded := read(request)
	if len(crowded.Messages) != 1 || crowded.Messages[0].Content != "saved question" || len(crowded.Events) != 1 ||
		crowded.Events[0].RoomMessage == nil || crowded.Events[0].RoomMessage.Text != "saved reply" || crowded.HasEarlier ||
		crowded.OldestSeq != initial.OldestSeq || crowded.ReplayCursor != raw.ServerHead {
		t.Fatalf("crowded bot page = %+v", crowded)
	}
	toolSeq := raw.Events[0].Seq
	for {
		result, err := store.CompactNextSessionEvents(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if result.ThreadID == "" || result.Complete {
			break
		}
	}
	after := read(request)
	compacted := read(storage.TranscriptPageRequest{Limit: 200})
	if after.ReplayCursor != crowded.ReplayCursor || after.HistoryRevision <= crowded.HistoryRevision || len(after.Events) != 1 ||
		after.Events[0].Seq != crowded.Events[0].Seq || compacted.Events[0].Seq != toolSeq || compacted.Events[0].ACP.Title != "" {
		t.Fatalf("maintenance moved a surviving row: before head=%d, after head=%d, tool seq=%d -> %d", crowded.ReplayCursor, after.ReplayCursor, toolSeq, compacted.Events[0].Seq)
	}
	latest := read(storage.TranscriptPageRequest{Limit: 1, ChatOnly: true})
	earlier := read(storage.TranscriptPageRequest{Limit: 1, ChatOnly: true, BeforeSeq: latest.OldestSeq, HistoryRevision: latest.HistoryRevision})
	if !latest.HasEarlier || len(latest.Events) != 1 || len(earlier.Messages) != 1 || earlier.HasEarlier || earlier.ReplayCursor >= latest.OldestSeq {
		t.Fatalf("bot page cursor skipped chat: latest=%+v earlier=%+v", latest, earlier)
	}

	statuses := []sessionevents.Event{
		{Type: "acp", ACP: &sessionevents.ACPEvent{ID: bot.ID, State: "idle", SuggestedPrompt: "older"}},
		{Type: "acp", ACP: &sessionevents.ACPEvent{ID: bot.ID, State: "idle", SuggestedPrompt: "current"}},
	}
	if err := store.AppendSessionEvents(bot.ID, statuses...); err != nil {
		t.Fatal(err)
	}
	// Simulate the canonical ordering left by legacy delete-and-reinsert maintenance.
	queries := eventdb.New(store.db)
	if err := queries.DeleteSessionEvent(t.Context(), eventdb.DeleteSessionEventParams{ThreadID: bot.ID, Seq: statuses[0].Seq}); err != nil {
		t.Fatal(err)
	}
	if err := insertSessionEvent(t.Context(), queries, statuses[0], ""); err != nil {
		t.Fatal(err)
	}
	page := read(request)
	if len(page.Events) != 2 || page.Events[1].ACP == nil || page.Events[1].ACP.SuggestedPrompt != "current" {
		t.Fatalf("bot page selected a stale status: %+v", page.Events)
	}
}
