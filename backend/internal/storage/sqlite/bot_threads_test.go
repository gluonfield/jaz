package sqlite

import (
	"strconv"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
)

func TestBotArtifactPages(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	bot, err := store.CreateSession(storage.CreateSession{Slug: "test", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	at := time.Now().UTC().Add(-time.Minute).Truncate(time.Millisecond)
	events := []protocol.Event{{Type: "room_message", At: at, RoomMessage: &protocol.RoomMessageEvent{Text: "[Summary](report.md) [Logs](debug.txt)"}}}
	for i := range 27 {
		events = append(events, protocol.Event{Type: "artifact", At: at, Artifact: &protocol.PresentationEvent{
			Kind: protocol.PresentationArtifact, Presented: i != 0, Artifact: &protocol.ArtifactEvent{Title: strconv.Itoa(i), WidgetCode: "<p>Chart</p>"},
		}})
	}
	if err := store.AppendSessionEvents(bot.ID, events...); err != nil {
		t.Fatal(err)
	}
	read := func(raw string) protocol.BotArtifactPage {
		t.Helper()
		before, err := protocol.ParseArtifactCursor(raw)
		if err != nil {
			t.Fatal(err)
		}
		page, err := store.BotArtifacts(t.Context(), bot.ID, before)
		if err != nil {
			t.Fatal(err)
		}
		return page
	}
	for _, kind := range []string{storage.AppKindArtifact, storage.AppKindDocument} {
		draft, err := store.CreateAppDraft(t.Context(), storage.AppDraft{
			ID: kind, Title: kind, Kind: kind, WorkspaceID: storage.LocalWorkspaceID, SourceThreadID: bot.ID, BundleSHA256: kind, ExpiresAt: at.Add(time.Hour),
			EntryPath: "index.html", CreatedAt: at, StorageDir: t.TempDir(), FileCount: 1,
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := store.PublishAppFromDraft(t.Context(), storage.PublishAppDraftParams{
			AppID: kind, DraftID: draft.ID, ExpectedSHA256: kind, Visibility: storage.AppVisibilityPrivate, StorageDir: t.TempDir(),
		}); err != nil {
			t.Fatal(err)
		}
	}
	page := read("")
	if len(page.Items) != 24 || page.Next == "" || page.Items[0].ID != storage.AppKindArtifact || page.Items[1].Title != "26" || page.Items[23].Title != "4" || page.Items[1].Widget == nil {
		t.Fatalf("newest widgets: %+v", page)
	}
	if err := store.AppendSessionEvents(bot.ID, events[2]); err != nil {
		t.Fatal(err)
	}
	last := read(page.Next)
	if len(last.Items) != 3 || last.Next != "" || last.Items[0].Title != "3" || last.Items[2].Title != "1" {
		t.Fatalf("older widgets: %+v", last)
	}
}

func TestBotThreadQuestionsAfterSuccessfulWork(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	bot, err := store.CreateSession(storage.CreateSession{Slug: "test", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	worker, err := store.CreateSession(storage.CreateSession{SourceType: storage.SourceBotWorker, SourceID: bot.ID, ParentID: bot.ID})
	if err != nil {
		t.Fatal(err)
	}
	check := func(section string, count int) {
		t.Helper()
		facts, err := store.BotThreadFacts(t.Context(), storage.LocalWorkspaceID, bot.ID)
		if err != nil {
			t.Fatal(err)
		}
		page := facts.Page(bot.ID, 1)
		if row := page.Threads[0]; row.Section != section || len(row.Questions) != count || len(page.Questions) != 1 {
			t.Fatalf("expected %s with %d questions, got %+v", section, count, page)
		}
	}
	now := time.Now().Truncate(time.Millisecond)
	ask := func(owner, id string, at time.Time) {
		t.Helper()
		p := protocol.ACPPermission{ID: id, SessionID: owner, Status: "pending", Questions: []protocol.ACPQuestion{{ID: "q", Question: "Which build?"}}}
		if err := store.AppendSessionEvents(owner, protocol.Event{Type: "permission_request", At: at, Permission: &p}); err != nil {
			t.Fatal(err)
		}
	}
	for _, id := range []string{worker.ID, bot.ID} {
		if err := store.StartSessionTurn(id, storage.Turn{StartedAt: now.Add(-time.Minute)}); err != nil {
			t.Fatal(err)
		}
		ask(id, "initial", now.Add(-time.Second*2))
		if err := store.FinishSessionTurn(id, storage.StatusInterrupted, "", now.Add(-time.Second), nil); err != nil {
			t.Fatal(err)
		}
	}
	check("waiting", 1)
	for _, id := range []string{worker.ID, bot.ID} {
		if err := store.StartSessionTurn(id, storage.Turn{StartedAt: now.Add(-time.Millisecond)}); err != nil {
			t.Fatal(err)
		}
		if err := store.FinishSessionTurn(id, storage.StatusIdle, "", now, nil); err != nil {
			t.Fatal(err)
		}
	}
	check("resolved", 0)
	ask(worker.ID, "follow-up", now.Add(time.Second))
	check("waiting", 1)
}

func TestBotThreadDescriptionAndQuestionOwner(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	bot, err := store.CreateSession(storage.CreateSession{Slug: "test", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	task, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Request: "Prepare release"})
	if err != nil {
		t.Fatal(err)
	}
	worker, err := store.CreateSession(storage.CreateSession{SourceType: storage.SourceBotWorker, SourceID: bot.ID, ParentID: bot.ID, Commitment: task.ID, Description: "Verify the build"})
	if err != nil {
		t.Fatal(err)
	}
	worker.Description = ""
	worker.Status = storage.StatusIdle
	if err := store.SaveSession(worker); err != nil {
		t.Fatal(err)
	}
	form, err := (protocol.AskUserInput{Task: task.ID, WorkerThreadID: "wrong", Questions: []protocol.UserQuestion{{ID: "check", Question: "Which build?"}}}).Permission(bot.ID, "ask")
	if err != nil {
		t.Fatal(err)
	}
	ask := func() error {
		_, err := store.AskCommitment(task, protocol.Event{Type: "permission_request", SessionID: bot.ID, Permission: &form})
		return err
	}
	if ask() == nil {
		t.Fatal("allowed an unrelated thread")
	}
	form.WorkerThreadID = ""
	if err := ask(); err != nil {
		t.Fatal(err)
	}
	facts, err := store.BotThreadFacts(t.Context(), storage.LocalWorkspaceID, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	page := facts.Page(bot.ID, 50)
	if len(page.Threads) != 1 || len(page.Questions) != 0 {
		t.Fatalf("page: %+v", page)
	}
	row := page.Threads[0]
	if row.ID != worker.ID || row.Description != "Verify the build" || row.Section != "waiting" || len(row.Questions) != 1 || row.Questions[0].SessionID != bot.ID || row.Questions[0].Permission.WorkerThreadID != worker.ID {
		t.Fatalf("worker: %+v", row)
	}
	question, err := store.AskCommitment(task, protocol.Event{Type: "room_message", SessionID: bot.ID,
		RoomMessage: &protocol.RoomMessageEvent{Speaker: "bot", Text: "Which build should I ship?"}})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.AppendSessionEvents(bot.ID, protocol.Event{Type: "room_message", RoomMessage: &protocol.RoomMessageEvent{Speaker: "bot", Text: "Other update"}}); err != nil {
		t.Fatal(err)
	}
	facts, err = store.BotThreadFacts(t.Context(), storage.LocalWorkspaceID, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	page = facts.Page(bot.ID, 50)
	row = page.Threads[0]
	if row.Section != "waiting" || row.Reviewing || len(page.Questions) != 0 || len(row.Questions) != 1 {
		t.Fatalf("replaced question: %+v", page)
	}
	if q := row.Questions[0]; q.SessionID != bot.ID || q.Seq != question.Seq || q.RoomMessage == nil || q.RoomMessage.Text != question.RoomMessage.Text {
		t.Fatalf("wrong reply target: %+v", q)
	}
}
