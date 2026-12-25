package sqlite

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"reflect"
	"testing"
	"time"

	"github.com/pressly/goose/v3"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/eventdb"
)

func TestBotHistoryKeepsOnlyUserFacingArtifactReceipts(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	bot, err := store.CreateSession(storage.CreateSession{SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now().UTC().Add(-time.Minute)
	if err := store.AppendMessageRecords(bot.ID, storage.Message{Role: "user", FromUser: true, Content: "Make a clock", CreatedAt: start}); err != nil {
		t.Fatal(err)
	}
	save := sessionevents.ACPToolCall{
		ID: "save", Title: "MCP Tool create_artifact", Status: "completed",
		RawOutput: json.RawMessage(`"{\"app_id\":\"clock\",\"title\":\"Clock\"}"`),
	}
	draft := sessionevents.ACPToolCall{
		ID: "draft", ToolName: "mcp__jaztools__call_tool", Status: "completed",
		RawInput:  map[string]any{"name": "create_artifact", "arguments": map[string]any{"html": "private source"}},
		RawOutput: json.RawMessage(`{"draft_id":"approval","bundle_sha256":"hash"}`),
	}
	tool := func(second int, call sessionevents.ACPToolCall) sessionevents.Event {
		return sessionevents.Event{Type: "acp_tool", At: start.Add(time.Duration(second) * time.Second),
			ACP: &sessionevents.ACPEvent{ID: bot.ID, ToolCalls: []sessionevents.ACPToolCall{call}}}
	}
	plugin := save
	plugin.ID, plugin.ToolName = "plugin", "mcp__other__create_artifact"
	unrelated := save
	unrelated.ID, unrelated.Title = "other", "Search tools"
	unrelated.RawInput = map[string]any{"tool": "create_artifact"}
	failed := save
	failed.ID, failed.Status = "failed", "failed"
	peer := save
	peer.ID = "private"
	legacy := save
	legacy.ID, legacy.Title = "legacy", "jaztools: publish_app"
	legacy.RawOutput = json.RawMessage(`{"content":[{"type":"text","text":"{\"app_id\":\"old-clock\"}"}]}`)
	empty := save
	empty.ID, empty.RawOutput = "error", json.RawMessage(`{"isError":true,"app_id":"invalid"}`)
	hint := save
	hint.ID, hint.RawOutput = "hint", json.RawMessage(`{"app_id_hint":"not a saved app"}`)
	if err := store.AppendSessionEvents(bot.ID,
		tool(1, failed), tool(1, legacy), tool(2, save), tool(3, draft),
		tool(4, plugin), tool(4, unrelated), tool(4, empty), tool(4, hint),
		sessionevents.Event{Type: sessionevents.TypeBotActivity, At: start.Add(5 * time.Second), BotActivity: &sessionevents.BotActivityEvent{Kind: "message_received"}},
		tool(6, peer)); err != nil {
		t.Fatal(err)
	}
	receipts := func(events []sessionevents.Event) []sessionevents.ACPToolCall {
		var calls []sessionevents.ACPToolCall
		for _, event := range events {
			if event.ACP != nil {
				calls = append(calls, event.ACP.ToolCalls...)
			}
		}
		return calls
	}
	published := sessionevents.ACPToolCall{ID: save.ID, ToolName: "create_artifact", Status: "completed", RawOutput: save.RawOutput}
	old := published
	old.ID, old.RawOutput = legacy.ID, legacy.RawOutput
	approval := sessionevents.ACPToolCall{ID: draft.ID, ToolName: "create_artifact", Status: "completed", RawOutput: draft.RawOutput}
	page, err := store.LoadTranscriptPage(t.Context(), bot.ID, storage.TranscriptPageRequest{Turns: 1, ChatOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	if got := receipts(page.Events); !reflect.DeepEqual(got, []sessionevents.ACPToolCall{approval}) || !page.HasEarlier {
		t.Errorf("private receipt displaced the last public turn: %v", got)
	}
	replay, _, err := store.LoadCanonicalEvents(t.Context(), bot.ID, 0, page.ServerHead)
	if err != nil {
		t.Fatal(err)
	}
	if got := receipts(replay); !reflect.DeepEqual(got, []sessionevents.ACPToolCall{failed, old, published, approval, plugin, unrelated, empty, hint}) {
		t.Errorf("unexpected tool replay: %+v", got)
	}
	for _, request := range []storage.TranscriptPageRequest{
		{Limit: 4, ChatOnly: true},
		{Limit: 10, ChatOnly: true, AfterSeq: new(int64), HistoryRevision: page.HistoryRevision},
		{Turns: 10, ChatOnly: true},
	} {
		page, err := store.LoadTranscriptPage(t.Context(), bot.ID, request)
		if err != nil {
			t.Fatal(err)
		}
		if got := receipts(page.Events); !reflect.DeepEqual(got, []sessionevents.ACPToolCall{old, published, approval}) {
			t.Errorf("receipts for %+v: %+v", request, got)
		}
	}
}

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
	for _, prompt := range []string{"first delta", "second delta"} {
		if err := store.AppendSessionEvents(bot.ID, sessionevents.Event{Type: "acp", ACP: &sessionevents.ACPEvent{
			ID: bot.ID, State: "idle", SuggestedPrompt: prompt,
		}}); err != nil {
			t.Fatal(err)
		}
		if err := store.AppendMessageRecords(bot.ID, storage.Message{Role: "user", FromUser: true, Content: prompt}); err != nil {
			t.Fatal(err)
		}
	}
	firstDelta := read(storage.TranscriptPageRequest{Limit: 1, ChatOnly: true, AfterSeq: &page.ReplayCursor, HistoryRevision: page.HistoryRevision})
	if len(firstDelta.Events) != 1 || firstDelta.Events[0].ACP == nil || firstDelta.Events[0].ACP.SuggestedPrompt != "first delta" ||
		len(firstDelta.Messages) != 1 || firstDelta.Messages[0].Content != "first delta" || firstDelta.ReplayCursor >= firstDelta.ServerHead {
		t.Fatalf("bot delta skipped status inside the page: %+v", firstDelta)
	}
}

func TestRepairThreadHistoryRestoresCorruptedMapsAndLatestMessages(t *testing.T) {
	dir := t.TempDir()
	store, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	session, err := store.CreateSession(storage.CreateSession{})
	if err != nil {
		t.Fatal(err)
	}
	base := int64(1_795_800_000_000)
	var mapSeqs []int64
	for i := range 6 {
		turnAt := msToTime(base + int64(i*60_000))
		if err := store.AppendMessageRecords(session.ID, storage.Message{
			Role: "user", FromUser: true, Content: fmt.Sprintf("turn %d prompt", i+1), CreatedAt: turnAt,
		}); err != nil {
			t.Fatal(err)
		}
		mapEvent := sessionevents.Event{
			Type:          sessionevents.TypeArtifact,
			ProjectionKey: fmt.Sprintf("map:%s:%d:Map %d", session.ID, turnAt.UnixNano(), i+1),
			ProjectionOp:  sessionevents.ProjectionReplace,
			Artifact: &sessionevents.PresentationEvent{
				Kind:      sessionevents.PresentationMap,
				Presented: true,
				Map: &sessionevents.PlaceMap{
					Title:  fmt.Sprintf("Map %d", i+1),
					Places: []sessionevents.Place{{Name: fmt.Sprintf("Place %d", i+1), Latitude: new(22.5 + float64(i)*0.01), Longitude: new(114.0)}},
				},
			},
			At: msToTime(base + int64(i*60_000) + 1_000),
		}
		mapEvents := []sessionevents.Event{mapEvent}
		if err := store.AppendSessionEvents(session.ID, mapEvents...); err != nil {
			t.Fatal(err)
		}
		mapSeqs = append(mapSeqs, mapEvents[0].Seq)
	}
	// Add 205 old tool events before the photo turn, matching China Visit.
	oldTools := make([]sessionevents.Event, 205)
	for i := range oldTools {
		oldTools[i] = sessionevents.Event{
			Type: "acp_tool",
			ACP: &sessionevents.ACPEvent{
				ID: session.ID, Title: "legacy tool", State: "running",
				ToolCalls: []sessionevents.ACPToolCall{{ID: fmt.Sprintf("tool-%d", i)}},
			},
			At: msToTime(base + 400_000 + int64(i)),
		}
	}
	if err := store.AppendSessionEvents(session.ID, oldTools...); err != nil {
		t.Fatal(err)
	}
	photoTurnAt := msToTime(base + 1_000_000)
	if err := store.AppendMessageRecords(session.ID, storage.Message{
		Role: "user", FromUser: true, Content: "show me 5 photos", CreatedAt: photoTurnAt,
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.AppendSessionEvents(session.ID, sessionevents.Event{
		Type: sessionevents.TypeACPMessage, Content: "Here are 5 photos and zero maps.",
		ACP: &sessionevents.ACPEvent{ID: session.ID, TextRunID: "photos-turn"},
		At:  msToTime(base + 1_001_000),
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.AppendMessageRecords(session.ID, storage.Message{
		Role: "user", FromUser: true, Content: "how many map embeds?", CreatedAt: msToTime(base + 1_010_000),
	}); err != nil {
		t.Fatal(err)
	}

	// Simulate legacy delete-and-reinsert compaction scrambling thread_history:
	// move all 205 old tools and all 6 old map artifacts after the latest messages.
	if _, err := store.db.ExecContext(t.Context(), `
		DELETE FROM thread_history WHERE thread_id = ? AND is_message = 0 AND source_seq IN (
			SELECT seq FROM session_events WHERE thread_id = ? AND (type = 'artifact' OR type = 'acp_tool')
		);
		INSERT INTO thread_history(thread_id, is_message, source_seq)
		SELECT thread_id, 0, seq FROM session_events
		WHERE thread_id = ? AND (type = 'artifact' OR type = 'acp_tool')
		ORDER BY seq;
		INSERT INTO thread_history_heads(thread_id, seq)
		SELECT thread_id, MAX(seq) FROM thread_history WHERE thread_id = ? GROUP BY thread_id
		ON CONFLICT(thread_id) DO UPDATE SET seq = MAX(thread_history_heads.seq, excluded.seq);
	`, session.ID, session.ID, session.ID, session.ID); err != nil {
		t.Fatal(err)
	}
	corrupted, err := store.LoadTranscriptPage(t.Context(), session.ID, storage.TranscriptPageRequest{Limit: 200})
	if err != nil {
		t.Fatal(err)
	}
	if len(corrupted.Messages) != 0 {
		t.Fatalf("expected corrupted tail to hide latest messages, got %d messages", len(corrupted.Messages))
	}

	migrations, err := fs.Sub(sqliteMigrations, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	provider, err := goose.NewProvider(goose.DialectSQLite3, store.db, migrations, goose.WithDisableGlobalRegistry(true))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(t.Context(), 108); err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	repairedStore, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer repairedStore.Close()
	store = repairedStore

	repaired, err := store.LoadTranscriptPage(t.Context(), session.ID, storage.TranscriptPageRequest{Limit: 200})
	if err != nil {
		t.Fatal(err)
	}
	if repaired.HistoryRevision <= corrupted.HistoryRevision {
		t.Fatalf("expected repair migration to advance transcript_revision: %d -> %d", corrupted.HistoryRevision, repaired.HistoryRevision)
	}
	if repaired.ServerHead <= corrupted.ServerHead {
		t.Fatalf("expected repair migration to advance head monotonically: %d -> %d", corrupted.ServerHead, repaired.ServerHead)
	}
	if len(repaired.Messages) != 2 || repaired.Messages[0].Content != "show me 5 photos" || repaired.Messages[1].Content != "how many map embeds?" {
		t.Fatalf("expected latest photo & question turns on first repaired page, got %+v", repaired.Messages)
	}
	for _, ev := range repaired.Events {
		if ev.Type == sessionevents.TypeArtifact {
			t.Fatalf("expected zero old map artifacts on repaired latest page, got %+v", ev)
		}
	}
	// Verify compaction updates rows in place and never moves surviving thread_history seqs.
	beforeCompactionHead := repaired.ServerHead
	for {
		res, err := store.CompactNextSessionEvents(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if res.ThreadID == "" || res.Complete {
			break
		}
	}
	afterCompaction, err := store.LoadTranscriptPage(t.Context(), session.ID, storage.TranscriptPageRequest{Limit: 200})
	if err != nil {
		t.Fatal(err)
	}
	if afterCompaction.ServerHead != beforeCompactionHead {
		t.Fatalf("compaction moved thread_history head: %d -> %d", beforeCompactionHead, afterCompaction.ServerHead)
	}
	if len(afterCompaction.Messages) != 2 {
		t.Fatalf("compaction hid latest messages: %+v", afterCompaction.Messages)
	}
	for _, seq := range mapSeqs {
		var hSeq int64
		if err := store.db.QueryRowContext(t.Context(),
			`SELECT seq FROM thread_history WHERE thread_id = ? AND is_message = 0 AND source_seq = ?`,
			session.ID, seq,
		).Scan(&hSeq); err != nil {
			t.Fatal(err)
		}
		if hSeq >= afterCompaction.OldestSeq {
			t.Fatalf("map source_seq=%d leaked into latest page (hSeq=%d >= oldest=%d)", seq, hSeq, afterCompaction.OldestSeq)
		}
	}
}
