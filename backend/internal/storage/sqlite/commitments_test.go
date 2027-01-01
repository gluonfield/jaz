package sqlite

import (
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite/generated/botdb"
)

func TestADeliveryAndADropOfOneCommitmentCannotBothHappen(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	bot, err := store.CreateSession(storage.CreateSession{Slug: "bot", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	asker, err := store.CreateSession(storage.CreateSession{Slug: "asker", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	open := func(request string) int64 {
		t.Helper()
		commitment, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Requester: asker.ID, Request: request})
		if err != nil {
			t.Fatal(err)
		}
		return commitment.ID
	}
	answered, dropped := open("Price the part"), open("Check the stock")
	if err := store.StartSessionTurn(bot.ID, storage.Turn{Output: &storage.TurnOutput{ReplyTo: asker.ID}}); err != nil {
		t.Fatal(err)
	}
	if err := store.AppendTurnReply(bot.ID, "Four pounds.", []int64{answered}); err != nil {
		t.Fatal(err)
	}
	if err := store.DropCommitment(answered, "no longer needed", time.Now()); !errors.Is(err, storage.ErrCommitmentStaged) {
		t.Fatalf("dropping a commitment the turn's answer delivers: %v", err)
	}
	if err := store.DropCommitment(dropped, "cancelled", time.Now()); err != nil {
		t.Fatal(err)
	}
	if err := store.AppendTurnReply(bot.ID, "In stock.", []int64{dropped}); !errors.Is(err, storage.ErrCommitmentNotOpen) {
		t.Fatalf("an answer took done for a dropped commitment: %v", err)
	}
	answer := storage.TurnDelivery{SessionID: asker.ID, Message: storage.NewInternalQueuedMessage("Four pounds."), Closes: []int64{answered}}
	if err := store.FinishSessionTurn(bot.ID, storage.StatusIdle, "", time.Now(), []storage.TurnDelivery{answer}); err != nil {
		t.Fatal(err)
	}
	// Closed tasks must be readable without walking the live progress graph.
	if _, err := store.db.Exec("DROP VIEW bot_commitment_progress"); err != nil {
		t.Fatal(err)
	}
	if tasks, err := store.ListClosedCommitments(t.Context(), bot.ID, time.Unix(0, 0)); err != nil || len(tasks) != 2 {
		t.Fatalf("closed tasks = %v, %v", tasks, err)
	}
	for id, want := range map[int64]string{answered: storage.CommitmentDone, dropped: storage.CommitmentDropped} {
		if commitment, err := store.LoadCommitment(id); err != nil || commitment.Status != want {
			t.Fatalf("commitment %d = %+v, %v; want %s", id, commitment, err, want)
		}
	}
}

func TestATaskRemembersTheTurnThatOpenedIt(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	bot, err := store.CreateSession(storage.CreateSession{Slug: "bot", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	turn := time.Now()
	other, err := store.CreateSession(storage.CreateSession{Slug: "other-bot", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.AppendSessionEvents(other.ID, sessionevents.Event{Type: sessionevents.TypeRoomMessage, RoomMessage: &sessionevents.RoomMessageEvent{Speaker: "bot", Text: "Same turn stamp in another bot", Answers: turn}}); err != nil {
		t.Fatal(err)
	}
	for _, message := range []sessionevents.RoomMessageEvent{
		{Speaker: "bot", Text: "An older turn", Answers: turn.Add(-time.Second)},
		{Speaker: "user", Text: "Not the bot's opening context", Answers: turn},
		{Speaker: "bot", Text: "The audit result", Answers: turn},
		{Speaker: "bot", Text: "Another message in this turn", Answers: turn},
	} {
		if err := store.AppendSessionEvents(bot.ID, sessionevents.Event{Type: sessionevents.TypeRoomMessage, RoomMessage: &message}); err != nil {
			t.Fatal(err)
		}
	}
	events, err := store.LoadSessionEvents(bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	opened, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Name: "Part price", Request: "Price the part", OpenedTurn: turn})
	if err != nil {
		t.Fatal(err)
	}
	if loaded, err := store.LoadCommitment(opened.ID); err != nil || !loaded.OpenedTurn.Equal(turn.Truncate(time.Millisecond)) || loaded.OpeningSeq != events[2].Seq || len(loaded.Threads) != 0 || loaded.Name != "Part price" || loaded.Request != "Price the part" {
		t.Fatalf("opening context = %+v, %v; want turn %v and message %d without a worker", loaded, err, turn, events[2].Seq)
	}
	legacy, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Request: "An older task with no recorded turn"})
	if err != nil {
		t.Fatal(err)
	}
	if loaded, err := store.LoadCommitment(legacy.ID); err != nil || loaded.OpeningSeq != 0 || loaded.Name != "" {
		t.Fatalf("unknown opening context or name was invented: %+v, %v", loaded, err)
	}
	for at, want := range map[time.Time]bool{turn: true, turn.Add(time.Second): false} {
		if got, err := store.OpenedTask(bot.ID, at); err != nil || got != want {
			t.Fatalf("OpenedTask(%v) = %v, %v; want %v", at, got, err, want)
		}
	}
}

func TestTaskQuestionContextUsesOnlyItsBotAndSavedQuestion(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	var expected []storage.Commitment
	for _, text := range []string{"Approve the exact cleanup list?", "Keep suggestions enabled?"} {
		bot, err := store.CreateSession(storage.CreateSession{Slug: text, SourceType: storage.SourceBot})
		if err != nil {
			t.Fatal(err)
		}
		task, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Request: text})
		if err != nil {
			t.Fatal(err)
		}
		question, err := store.AskCommitment(task, sessionevents.Event{SessionID: bot.ID, Type: sessionevents.TypeRoomMessage,
			RoomMessage: &sessionevents.RoomMessageEvent{Speaker: "bot", Text: text}})
		if err != nil {
			t.Fatal(err)
		}
		if err := store.AppendSessionEvents(bot.ID,
			sessionevents.Event{Type: sessionevents.TypeRoomMessage, RoomMessage: &sessionevents.RoomMessageEvent{Speaker: "bot", Text: "An unrelated later message"}},
			sessionevents.Event{Type: sessionevents.TypeRoomMessage, RoomMessage: &sessionevents.RoomMessageEvent{Speaker: "user", Text: "A user message is not the task question"}},
			sessionevents.Event{Type: sessionevents.TypeBotActivity, BotActivity: &sessionevents.BotActivityEvent{Kind: "file_changed", Label: "MEMORY.md"}},
		); err != nil {
			t.Fatal(err)
		}
		task.QuestionSeq = question.Seq
		task.Question = text
		expected = append(expected, task)
	}
	for _, task := range expected {
		tasks, err := store.ListOpenCommitments(t.Context(), task.BotID)
		if err != nil || len(tasks) != 1 || tasks[0].Question != task.Question || tasks[0].QuestionSeq != task.QuestionSeq || tasks[0].Status != storage.CommitmentWaitingForUser {
			t.Fatalf("saved question context = %+v, %v", tasks, err)
		}
		for _, seq := range []int64{task.QuestionSeq + 2, task.QuestionSeq + 3, 999} {
			if _, err := store.db.Exec("UPDATE bot_commitments SET question_seq = ? WHERE id = ?", seq, task.ID); err != nil {
				t.Fatal(err)
			}
			loaded, err := store.LoadCommitment(task.ID)
			if err != nil || loaded.Question != "" || loaded.Status != storage.CommitmentWaitingForUser {
				t.Fatalf("unavailable/non-question event %d fabricated context or changed the wait: %+v, %v", seq, loaded, err)
			}
		}
	}
}

func TestACommitmentListsItsThreadsInTheOrderTheyWereStarted(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	bot, err := store.CreateSession(storage.CreateSession{Slug: "bot", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	commitment, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Request: "Ship it"})
	if err != nil {
		t.Fatal(err)
	}
	// Thread ids share a second and differ in a random suffix, so the later
	// thread can sort first.
	for _, id := range []string{"20261019T000000-ffffffff", "20261019T000000-00000000"} {
		if err := store.SaveSession(storage.Session{ID: id, Slug: id, SourceType: storage.SourceBotWorker, SourceID: bot.ID}); err != nil {
			t.Fatal(err)
		}
		if _, err := botdb.New(store.db).LinkCommitmentThread(t.Context(), botdb.LinkCommitmentThreadParams{ThreadID: id, CommitmentID: commitment.ID, BotID: bot.ID}); err != nil {
			t.Fatal(err)
		}
	}
	loaded, err := store.LoadCommitment(commitment.ID)
	if err != nil || len(loaded.Threads) != 2 || loaded.Threads[0].ID != "20261019T000000-ffffffff" {
		t.Fatalf("threads = %+v, %v; want the first started first", loaded.Threads, err)
	}
}

func TestDeliveringACommitmentDropsTheResultsItsThreadsQueuedForTheBot(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	bot, err := store.CreateSession(storage.CreateSession{Slug: "bot", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	thread := func(request string) (int64, string) {
		t.Helper()
		commitment, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Requester: bot.ID, Request: request})
		if err != nil {
			t.Fatal(err)
		}
		worker, err := store.CreateSession(storage.CreateSession{Slug: request, ParentID: bot.ID, SourceType: storage.SourceBotWorker, SourceID: bot.ID, Commitment: commitment.ID})
		if err != nil {
			t.Fatal(err)
		}
		return commitment.ID, worker.ID
	}
	delivered, quotes := thread("quotes")
	dropped, stock := thread("stock")
	_, supplier := thread("supplier")
	if err := store.LinkCommitmentThread(bot.ID, supplier, delivered); err != nil {
		t.Fatal(err)
	}
	result := func(from, text string) storage.QueuedMessage {
		message := storage.NewInternalQueuedMessage(text)
		message.From = from
		return message
	}
	for _, message := range []storage.QueuedMessage{
		storage.NewQueuedMessage("How are the quotes going?", nil),
		result(quotes, "quotes finished"),
		{Text: "check the inbox", Kind: storage.QueuedMessageKindInternal, Output: &storage.TurnOutput{Run: "run-1"}},
		result(stock, "stock finished"),
		result(supplier, "supplier finished"),
	} {
		if err := store.QueueTurn(storage.TurnDelivery{SessionID: bot.ID, Message: message}); err != nil {
			t.Fatal(err)
		}
	}

	answer := storage.TurnDelivery{SessionID: bot.ID, Message: storage.NewInternalQueuedMessage("The quotes are in."), Closes: []int64{delivered}}
	if err := store.QueueTurn(answer); err != nil {
		t.Fatal(err)
	}
	// A drop delivers nothing, so its thread's result still wakes the bot.
	if err := store.DropCommitment(dropped, "no longer needed", time.Now()); err != nil {
		t.Fatal(err)
	}
	session, err := store.LoadSession(bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	var texts []string
	for _, message := range session.QueuedMessages {
		texts = append(texts, message.Text)
	}
	want := []string{"How are the quotes going?", "check the inbox", "stock finished", "supplier finished", "The quotes are in."}
	if !slices.Equal(texts, want) {
		t.Fatalf("bot queue = %q, want %q: only results of threads serving no other open commitment go", texts, want)
	}
}

func TestUnfinishedTasksRetryWithoutDuplicateWakesAndKeepBackoffAcrossRestart(t *testing.T) {
	root := t.TempDir()
	store, err := New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	bot, err := store.CreateSession(storage.CreateSession{Slug: "bot", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	for _, request := range []string{"Compare the quotes", "Confirm lead times"} {
		if _, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Request: request}); err != nil {
			t.Fatal(err)
		}
	}
	retryAt := func(wantAttempts int) int64 {
		t.Helper()
		var earliest, latest int64
		var minAttempts, maxAttempts int
		err := store.db.QueryRow("SELECT min(wake_at_ms), max(wake_at_ms), min(wake_attempts), max(wake_attempts) FROM bot_commitments").
			Scan(&earliest, &latest, &minAttempts, &maxAttempts)
		if err != nil || earliest == 0 || earliest != latest || minAttempts != wantAttempts || maxAttempts != wantAttempts {
			t.Fatalf("batched retry: times %d–%d, attempts %d–%d, error %v", earliest, latest, minAttempts, maxAttempts, err)
		}
		return latest
	}
	delivery := storage.TurnDelivery{SessionID: bot.ID, Message: storage.NewTaskWake("[owed]")}
	wake := func(want bool) {
		t.Helper()
		err := store.QueueTurn(delivery)
		if want && err != nil || !want && !errors.Is(err, storage.ErrNothingStalled) {
			t.Fatalf("wake = %v, want eligible %v", err, want)
		}
	}
	finish := func() {
		t.Helper()
		session, err := store.LoadSession(bot.ID)
		if err != nil || len(session.QueuedMessages) != 1 {
			t.Fatalf("expected exactly one durable wake: %+v, %v", session, err)
		}
		message := session.QueuedMessages[0]
		session.QueuedMessages = nil
		if err := store.ClaimQueuedTurn(session, message); err != nil {
			t.Fatal(err)
		}
		if err := store.FinishSessionTurn(bot.ID, storage.StatusIdle, "", time.Now(), nil); err != nil {
			t.Fatal(err)
		}
	}
	invalid := delivery
	invalid.Closes = []int64{-1}
	if err := store.QueueTurn(invalid); !errors.Is(err, storage.ErrCommitmentNotOpen) {
		t.Fatalf("wake with failed delivery = %v", err)
	}
	wake(true)
	wake(false)
	finish()
	wake(false)
	first := retryAt(1)
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store, err = New(root)
	if err != nil {
		t.Fatal(err)
	}
	wake(false)
	if _, err := store.db.Exec("UPDATE bot_commitments SET wake_at_ms = 0"); err != nil {
		t.Fatal(err)
	}
	eligible, err := store.ListWatchBots()
	if err != nil || !slices.Equal(eligible, []string{bot.ID}) {
		t.Fatalf("eligible bots = %v, %v", eligible, err)
	}
	wake(true)
	if second := retryAt(2); second <= first {
		t.Fatalf("retry did not back off: first %d, second %d", first, second)
	}
	wake(false)
	finish()
}

func TestWaitingTaskResumesOnlyItsDeliveredQuestionAfterARealUserReply(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	bot, err := store.CreateSession(storage.CreateSession{Slug: "bot", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.AppendMessageRecords(bot.ID, storage.Message{Role: "user", Content: "Compare the suppliers", FromUser: true}); err != nil {
		t.Fatal(err)
	}
	task, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Request: "Compare the suppliers"})
	if err != nil {
		t.Fatal(err)
	}
	task.Status = storage.CommitmentWaitingForUser
	if _, err := store.UpdateCommitment(task); err == nil {
		t.Fatal("a wait without a delivered question was accepted")
	}
	task.QuestionSeq = 999
	if _, err := store.UpdateCommitment(task); err == nil {
		t.Fatal("a fabricated question reference was accepted")
	}
	event, err := store.AskCommitment(task, sessionevents.Event{SessionID: bot.ID, Type: sessionevents.TypeRoomMessage,
		RoomMessage: &sessionevents.RoomMessageEvent{Speaker: "bot", Text: "Which supplier should I compare?"}})
	if err != nil {
		t.Fatal(err)
	}
	task, err = store.LoadCommitment(task.ID)
	if err != nil || task.Status != storage.CommitmentWaitingForUser || task.QuestionSeq != event.Seq || event.Seq == 0 {
		t.Fatalf("question wait = %+v, %v", task, err)
	}
	if _, err := store.UpdateCommitment(storage.Commitment{ID: task.ID, BotID: bot.ID, Note: "Use the user's choice"}); err != nil {
		t.Fatal(err)
	}
	task, err = store.LoadCommitment(task.ID)
	if err != nil || task.Status != storage.CommitmentWaitingForUser || task.QuestionSeq != event.Seq || task.Note != "Use the user's choice" {
		t.Fatalf("progress update cleared the unanswered question: %+v, %v", task, err)
	}
	eligible, err := store.ListWatchBots()
	if err != nil || len(eligible) != 0 {
		t.Fatalf("a genuine user wait woke the bot: %v, %v", eligible, err)
	}
	messages, err := store.LoadMessages(bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SaveMessages(bot.ID, messages); err != nil {
		t.Fatal(err)
	}
	loaded, err := store.LoadCommitment(task.ID)
	if err != nil || loaded.Status != storage.CommitmentWaitingForUser {
		t.Fatalf("replaying old user messages released the wait: %+v, %v", loaded, err)
	}
	if err := store.AppendMessageRecords(bot.ID, storage.Message{Role: "user", Content: "Internal report", FromUser: false}); err != nil {
		t.Fatal(err)
	}
	loaded, err = store.LoadCommitment(task.ID)
	if err != nil || loaded.Status != storage.CommitmentWaitingForUser {
		t.Fatalf("an internal message released the user wait: %+v, %v", loaded, err)
	}
	if err := store.AppendMessageRecords(bot.ID, storage.Message{Role: "user", Content: "Supplier A and B", FromUser: true}); err != nil {
		t.Fatal(err)
	}
	loaded, err = store.LoadCommitment(task.ID)
	if err != nil || loaded.Status != storage.CommitmentWaitingForUser || loaded.QuestionSeq != task.QuestionSeq || loaded.ReplySeq == 0 {
		t.Fatalf("user reply must leave the task blocked with answer evidence: %+v, %v", loaded, err)
	}
	// Earlier editors could store a check after the question was delivered.
	staleCheck := time.Now().Add(time.Hour).UnixMilli()
	if _, err := store.db.Exec("UPDATE bot_commitments SET check_at_ms = ? WHERE id = ?", staleCheck, task.ID); err != nil {
		t.Fatal(err)
	}
	resume := storage.Commitment{ID: task.ID, BotID: bot.ID, Status: storage.CommitmentPending, QuestionSeq: task.QuestionSeq + 1}
	if _, err := store.UpdateCommitment(resume); err == nil {
		t.Fatal("a different question's receipt resumed the wait")
	}
	resume.QuestionSeq = task.QuestionSeq
	if _, err := store.UpdateCommitment(resume); err != nil {
		t.Fatal(err)
	}
	loaded, err = store.LoadCommitment(task.ID)
	if err != nil || loaded.Status != storage.CommitmentPending || loaded.QuestionSeq != 0 || loaded.ReplySeq != 0 || loaded.CheckAt != nil {
		t.Fatalf("explicit resume = %+v, %v", loaded, err)
	}
	if _, err := store.UpdateCommitment(task); err == nil {
		t.Fatal("a stale update reinstated an answered question")
	}
}

func TestTaskDependenciesBlockExecutionAndRejectCyclesOrOtherBots(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	bot, err := store.CreateSession(storage.CreateSession{Slug: "bot", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	other, err := store.CreateSession(storage.CreateSession{Slug: "other", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	open := func(bot, request string) storage.Commitment {
		t.Helper()
		task, err := store.OpenCommitment(storage.Commitment{BotID: bot, Request: request})
		if err != nil {
			t.Fatal(err)
		}
		return task
	}
	prerequisite := open(bot.ID, "Read drawings")
	dependent := open(bot.ID, "Cost the part")
	foreign := open(other.ID, "Other bot's work")
	dependent.DependsOn = []int64{prerequisite.ID}
	if _, err := store.UpdateCommitment(dependent); err != nil {
		t.Fatal(err)
	}
	if _, err := store.CreateSession(storage.CreateSession{Slug: "too early", SourceType: storage.SourceBotWorker, SourceID: bot.ID, Commitment: dependent.ID}); err == nil {
		t.Fatal("a worker started before its prerequisite ended")
	}
	prerequisite.DependsOn = []int64{dependent.ID}
	if _, err := store.UpdateCommitment(prerequisite); err == nil {
		t.Fatal("a dependency cycle was accepted")
	}
	dependent.DependsOn = []int64{foreign.ID}
	if _, err := store.UpdateCommitment(dependent); err == nil {
		t.Fatal("another bot's task was accepted as a prerequisite")
	}
	loaded, err := store.LoadCommitment(dependent.ID)
	if err != nil || !slices.Equal(loaded.DependsOn, []int64{prerequisite.ID}) {
		t.Fatalf("failed dependency update was not atomic: %+v, %v", loaded, err)
	}
	if _, err := store.DeliverMessage(sessionevents.Event{SessionID: bot.ID, Type: sessionevents.TypeRoomMessage,
		RoomMessage: &sessionevents.RoomMessageEvent{Speaker: "bot", Text: "Drawings reviewed."}}, []int64{prerequisite.ID}); err != nil {
		t.Fatal(err)
	}
	worker, err := store.CreateSession(storage.CreateSession{Slug: "ready", SourceType: storage.SourceBotWorker, SourceID: bot.ID, Commitment: dependent.ID})
	if err != nil {
		t.Fatal(err)
	}
	loaded, err = store.LoadCommitment(dependent.ID)
	if err != nil || loaded.Status != storage.CommitmentInProgress || len(loaded.Threads) != 1 || loaded.Threads[0].ID != worker.ID {
		t.Fatalf("dependency-ready task did not start: %+v, %v", loaded, err)
	}
	for _, claim := range []struct {
		bot, thread string
		task        int64
	}{{other.ID, worker.ID, foreign.ID}, {bot.ID, bot.ID, dependent.ID}} {
		if err := store.LinkCommitmentThread(claim.bot, claim.thread, claim.task); !errors.Is(err, storage.ErrCommitmentNotOpen) {
			t.Fatalf("%+v linked a thread its bot did not start: %v", claim, err)
		}
	}
	if err := store.StartSessionTurn(worker.ID, storage.Turn{}); err != nil {
		t.Fatal(err)
	}
	late := open(bot.ID, "New prerequisite")
	loaded.DependsOn = []int64{late.ID}
	if _, err := store.UpdateCommitment(loaded); err == nil {
		t.Fatal("an unfinished prerequisite was added behind an active worker")
	}
	loaded, err = store.LoadCommitment(dependent.ID)
	if err != nil || !loaded.Moving || loaded.Blocked || !slices.Equal(loaded.DependsOn, []int64{prerequisite.ID}) {
		t.Fatalf("late dependency rejection was not atomic: %+v, %v", loaded, err)
	}
	loaded.Status = storage.CommitmentPending
	if _, err := store.UpdateCommitment(loaded); err == nil {
		t.Fatal("an active task was reset to pending")
	}

	// Simulate a persisted pending task with a running worker. A partial edit
	// still has to validate the status it will preserve.
	if _, err := store.db.Exec("UPDATE bot_commitments SET status = ? WHERE id = ?", storage.CommitmentPending, dependent.ID); err != nil {
		t.Fatal(err)
	}
	patch := storage.Commitment{ID: dependent.ID, BotID: bot.ID, Note: "Check supplier quotes"}
	if _, err := store.UpdateCommitment(patch); err == nil {
		t.Fatal("a partial edit preserved pending status while a worker was active")
	}
	after, err := store.LoadCommitment(dependent.ID)
	if err != nil || after.Status != storage.CommitmentPending || !after.Moving || after.Note != loaded.Note {
		t.Fatalf("failed partial edit was not rolled back: %+v, %v", after, err)
	}
}

func TestTaskQuestionSurvivesHistoryReplacementAndResumesExplicitly(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = store.Close()
	})
	bot, err := store.CreateSession(storage.CreateSession{Slug: "bot", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.AppendMessageRecords(bot.ID,
		storage.Message{Role: "user", Content: "Compare suppliers", FromUser: true},
		storage.Message{Role: "assistant", Content: "Checking the records"},
		storage.Message{Role: "user", Content: "Use the current list", FromUser: true},
	); err != nil {
		t.Fatal(err)
	}
	task, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Request: "Compare suppliers"})
	if err != nil {
		t.Fatal(err)
	}
	updates := make(chan error, 2)
	go func() {
		_, err := store.AskCommitment(storage.Commitment{ID: task.ID, BotID: bot.ID}, sessionevents.Event{SessionID: bot.ID, Type: sessionevents.TypeRoomMessage,
			RoomMessage: &sessionevents.RoomMessageEvent{Speaker: "bot", Text: "Which supplier should I use?"}})
		updates <- err
	}()
	go func() {
		_, err := store.UpdateCommitment(storage.Commitment{ID: task.ID, BotID: bot.ID, Note: "Use the user's answer"})
		updates <- err
	}()
	for range 2 {
		if err := <-updates; err != nil {
			t.Fatalf("parallel task updates: %v", err)
		}
	}
	task, err = store.LoadCommitment(task.ID)
	if err != nil || task.Note != "Use the user's answer" || task.Status != storage.CommitmentWaitingForUser || task.Request != "Compare suppliers" {
		t.Fatalf("parallel task update lost a field or question: %+v, %v", task, err)
	}
	if err := store.SaveMessages(bot.ID, nil); err != nil {
		t.Fatal(err)
	}
	loaded, err := store.LoadCommitment(task.ID)
	if err != nil || loaded.Status != storage.CommitmentWaitingForUser {
		t.Fatalf("history replacement released an unanswered question: %+v, %v", loaded, err)
	}
	if err := store.AppendMessageRecords(bot.ID, storage.Message{Role: "user", Content: "Supplier A", FromUser: true}); err != nil {
		t.Fatal(err)
	}
	loaded, err = store.LoadCommitment(task.ID)
	if err != nil || loaded.Status != storage.CommitmentWaitingForUser || loaded.ReplySeq == 0 {
		t.Fatalf("renumbered user message did not record its answer evidence: %+v, %v", loaded, err)
	}
	if _, err := store.UpdateCommitment(storage.Commitment{ID: task.ID, BotID: bot.ID, Status: storage.CommitmentPending, QuestionSeq: task.QuestionSeq}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.UpdateCommitment(task); err == nil {
		t.Fatal("a stale question update reinstated the wait after history replacement")
	}
}

func TestTaskRecoveryAndCompletionAccountForWorkersStartedByItsWorker(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = store.Close()
	})
	bot, err := store.CreateSession(storage.CreateSession{Slug: "bot", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	task, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Request: "Review the suppliers"})
	if err != nil {
		t.Fatal(err)
	}
	worker, err := store.CreateSession(storage.CreateSession{Slug: "worker", SourceType: storage.SourceBotWorker, SourceID: bot.ID, ParentID: bot.ID, Commitment: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	child, err := store.CreateSession(storage.CreateSession{Slug: "review", SourceType: storage.SourceBotWorker, SourceID: bot.ID, ParentID: worker.ID})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.StartSessionTurn(child.ID, storage.Turn{}); err != nil {
		t.Fatal(err)
	}
	loaded, err := store.LoadCommitment(task.ID)
	if err != nil || !loaded.Moving {
		t.Fatalf("task ignored its active descendant worker: %+v, %v", loaded, err)
	}
	if len(loaded.Threads) != 2 || loaded.Threads[0].ID != worker.ID || loaded.Threads[1].ID != child.ID || loaded.Threads[1].ParentID != worker.ID || loaded.Threads[1].State != "working" {
		t.Fatalf("connected task threads = %+v, want direct worker and active descendant", loaded.Threads)
	}
	watch, err := store.ListWatchBots()
	if err != nil || len(watch) != 0 {
		t.Fatalf("active descendant triggered recovery: %v, %v", watch, err)
	}
	if err := store.DropCommitment(task.ID, "Cancelled", time.Now()); !errors.Is(err, storage.ErrCommitmentWorking) {
		t.Fatalf("task closed while its descendant worked: %v", err)
	}
	if _, err := store.DeliverMessage(sessionevents.Event{SessionID: bot.ID, Type: sessionevents.TypeRoomMessage,
		RoomMessage: &sessionevents.RoomMessageEvent{Speaker: "bot", Text: "This must not be delivered"}}, []int64{task.ID}); !errors.Is(err, storage.ErrCommitmentWorking) {
		t.Fatalf("task completed while its descendant worked: %v", err)
	}
	events, err := store.LoadSessionEvents(bot.ID)
	if err != nil || len(events) != 0 {
		t.Fatalf("refused completion leaked its result: %+v, %v", events, err)
	}
	if err := store.FinishSessionTurn(child.ID, storage.StatusIdle, "", time.Now(), nil); err != nil {
		t.Fatal(err)
	}
	watch, err = store.ListWatchBots()
	if err != nil || !slices.Equal(watch, []string{bot.ID}) {
		t.Fatalf("finished descendant did not release recovery: %v, %v", watch, err)
	}
	if err := store.DropCommitment(task.ID, "Cancelled", time.Now()); err != nil {
		t.Fatal(err)
	}
}

func TestCommitmentListsAllConnectedThreadsDeduplicatedAcrossStatesAndLinks(t *testing.T) {
	store, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	bot, err := store.CreateSession(storage.CreateSession{Slug: "bot", SourceType: storage.SourceBot})
	if err != nil {
		t.Fatal(err)
	}
	task, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Request: "Audit connected threads"})
	if err != nil {
		t.Fatal(err)
	}
	finishedWorker, err := store.CreateSession(storage.CreateSession{Slug: "finished-worker", Title: "Finished worker", SourceType: storage.SourceBotWorker, SourceID: bot.ID, ParentID: bot.ID, Commitment: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.StartSessionTurn(finishedWorker.ID, storage.Turn{}); err != nil {
		t.Fatal(err)
	}
	if err := store.FinishSessionTurn(finishedWorker.ID, storage.StatusIdle, "", time.Now().UTC(), nil); err != nil {
		t.Fatal(err)
	}
	// A child worker that is also directly linked to the same task must appear once.
	childWorking, err := store.CreateSession(storage.CreateSession{Slug: "child-working", Title: "Child working", SourceType: storage.SourceBotWorker, SourceID: bot.ID, ParentID: finishedWorker.ID})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.LinkCommitmentThread(bot.ID, childWorking.ID, task.ID); err != nil {
		t.Fatal(err)
	}
	if err := store.StartSessionTurn(childWorking.ID, storage.Turn{}); err != nil {
		t.Fatal(err)
	}
	failedWorker, err := store.CreateSession(storage.CreateSession{Slug: "failed-worker", Title: "Failed worker", SourceType: storage.SourceBotWorker, SourceID: bot.ID, ParentID: bot.ID, Commitment: task.ID})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.StartSessionTurn(failedWorker.ID, storage.Turn{}); err != nil {
		t.Fatal(err)
	}
	if err := store.FinishSessionTurn(failedWorker.ID, storage.StatusError, "boom", time.Now().UTC(), nil); err != nil {
		t.Fatal(err)
	}
	idleChild, err := store.CreateSession(storage.CreateSession{Slug: "idle-child", Title: "Idle child", SourceType: storage.SourceBotWorker, SourceID: bot.ID, ParentID: failedWorker.ID})
	if err != nil {
		t.Fatal(err)
	}
	archivedGrandchild, err := store.CreateSession(storage.CreateSession{Slug: "archived-grandchild", Title: "Archived grandchild", SourceType: storage.SourceBotWorker, SourceID: bot.ID, ParentID: idleChild.ID})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SetArchived(archivedGrandchild.ID, true); err != nil {
		t.Fatal(err)
	}
	// Internal memory search threads are not user-facing task threads.
	if _, err := store.CreateSession(storage.CreateSession{Slug: "mem", Title: "Memory search", SourceType: storage.SourceMemorySearch, SourceID: "q", ParentID: finishedWorker.ID}); err != nil {
		t.Fatal(err)
	}

	loaded, err := store.LoadCommitment(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]storage.CommitmentThread{}
	for _, thread := range loaded.Threads {
		if _, dup := got[thread.ID]; dup {
			t.Fatalf("duplicate thread %s in %+v", thread.ID, loaded.Threads)
		}
		got[thread.ID] = thread
	}
	want := map[string]struct {
		parent string
		state  string
	}{
		finishedWorker.ID:     {bot.ID, "finished"},
		childWorking.ID:       {finishedWorker.ID, "working"},
		failedWorker.ID:       {bot.ID, "failed"},
		idleChild.ID:          {failedWorker.ID, "idle"},
		archivedGrandchild.ID: {idleChild.ID, "gone"},
	}
	if len(got) != len(want) {
		t.Fatalf("connected threads = %+v, want %d threads", loaded.Threads, len(want))
	}
	for id, expect := range want {
		thread, ok := got[id]
		if !ok || thread.ParentID != expect.parent || thread.State != expect.state {
			t.Fatalf("thread %s = %+v, want parent=%s state=%s", id, thread, expect.parent, expect.state)
		}
	}

	// Reusing finishedWorker for a follow-up task connects both it and its descendant.
	followup, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Request: "Follow-up task"})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.LinkCommitmentThread(bot.ID, finishedWorker.ID, followup.ID); err != nil {
		t.Fatal(err)
	}
	loadedFollowup, err := store.LoadCommitment(followup.ID)
	if err != nil {
		t.Fatal(err)
	}
	var followupIDs []string
	for _, thread := range loadedFollowup.Threads {
		followupIDs = append(followupIDs, thread.ID)
	}
	if !slices.Contains(followupIDs, finishedWorker.ID) || !slices.Contains(followupIDs, childWorking.ID) || len(followupIDs) != 2 {
		t.Fatalf("reused task threads = %+v, want [%s, %s]", loadedFollowup.Threads, finishedWorker.ID, childWorking.ID)
	}
	// A directly linked root always precedes its directly linked descendant even
	// if the descendant has an earlier created_at_ms.
	if _, err := store.db.Exec("UPDATE threads SET created_at_ms = 1 WHERE id = ?", childWorking.ID); err != nil {
		t.Fatal(err)
	}
	reloaded, err := store.LoadCommitment(task.ID)
	if err != nil || len(reloaded.Threads) < 2 || reloaded.Threads[0].ID != finishedWorker.ID || reloaded.Threads[1].ID != childWorking.ID {
		t.Fatalf("reordered root/descendant threads = %+v, %v; want root %s before child %s", reloaded.Threads, err, finishedWorker.ID, childWorking.ID)
	}
}
