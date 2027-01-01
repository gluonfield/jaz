package bots

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/loops"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/protocol/botdoc"
)

// acceptingQueue stands in for the durable turn queue, which takes every turn.
type acceptingQueue struct{}

func (acceptingQueue) NotifyQueuedThread(string) {}

func (acceptingQueue) QueueInternalTurn(context.Context, storage.TurnDelivery) error {
	return nil
}

func newHomeService(t *testing.T) (*Service, *sqlitestore.Store, *acp.Manager) {
	t.Helper()
	service, store, manager := newConfiguredBotService(t, t.TempDir())
	service.queue = acceptingQueue{}
	return service, store, manager
}

func homeOf(t *testing.T, store *sqlitestore.Store, id string) string {
	t.Helper()
	session, err := store.LoadSession(id)
	if err != nil || session.RuntimeRef == nil || session.RuntimeRef.Cwd == "" {
		t.Fatalf("bot %s has no home: %+v, %v", id, session.RuntimeRef, err)
	}
	return session.RuntimeRef.Cwd
}

func write(t *testing.T, path, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

func assertTaskLifecycleGuidance(t *testing.T, prompt string, want int) {
	t.Helper()
	for _, guidance := range []string{
		"A worker or thread ending is not task completion",
		"Keep partial work in_progress",
		"Stop known owned outside jobs through their owner",
		"answered_question equal to its current question_seq",
		"check_at (RFC3339)",
		"depends_on=[] clear",
		"task to create_thread or send_message_to_thread",
	} {
		if got := strings.Count(prompt, guidance); got != want {
			t.Errorf("task lifecycle guidance %q appears %d times, want %d", guidance, got, want)
		}
	}
}

func TestBotChatsReceiveIdentityAndRoutineWorkersReceiveMemoryAccess(t *testing.T) {
	service, store, manager := newHomeService(t)
	bot, err := service.Create(t.Context(), CreateBot{Name: "Research", Prompt: "Follow robotics research."})
	if err != nil {
		t.Fatal(err)
	}
	peer, err := service.Create(t.Context(), CreateBot{Name: "Operations"})
	if err != nil {
		t.Fatal(err)
	}
	group, err := service.CreateGroup("Launch", []string{bot.ID, peer.ID})
	if err != nil {
		t.Fatal(err)
	}
	seat, err := manager.CreateSession(t.Context(), acp.SpawnRequest{Slug: "seat", SourceType: storage.SourceBotMember, SourceID: bot.ID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.ownDocument(t.Context(), seat.ID, botdoc.Memory, &botdoc.Edit{Content: "Unbound"}); !errors.Is(err, storage.ErrBotNotFound) {
		t.Fatalf("a thread without a group membership edited its claimed owner's Memory: %v", err)
	}
	if err := store.SaveMembership(storage.BotMembership{GroupID: group.ID, BotID: bot.ID, ThreadID: seat.ID}); err != nil {
		t.Fatal(err)
	}
	prompt := func(id string) []string {
		t.Helper()
		thread, err := store.LoadSession(id)
		if err != nil {
			t.Fatal(err)
		}
		modules, err := Prompt(store, thread)
		if err != nil {
			t.Fatal(err)
		}
		return modules.Strings()
	}
	routine := func(directory string) string {
		return RoutineInstructions(store)(loops.Loop{BotID: bot.ID, Directory: directory}, loops.Run{}).Text
	}

	for kind, body := range map[botdoc.Kind]string{botdoc.Memory: "The user's dog is Biscuit.", botdoc.Instructions: "Sign reports as Research."} {
		doc, err := service.ownDocument(t.Context(), seat.ID, kind, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := service.ownDocument(t.Context(), seat.ID, kind, &botdoc.Edit{Content: body, Version: doc.Version}); err != nil {
			t.Fatal(err)
		}
	}
	for _, id := range []string{bot.ID, seat.ID} {
		modules := prompt(id)
		if text := strings.Join(modules, "\n"); !strings.Contains(text, "Biscuit") || !strings.Contains(text, "Sign reports") || strings.Contains(text, "Follow robotics research.") {
			t.Fatalf("thread %s must receive identity instructions and memory: %q", id, modules)
		}
		assertTaskLifecycleGuidance(t, strings.Join(modules, "\n"), 1)
	}
	for _, dir := range []string{"", "/projects/site"} {
		if text := routine(dir); !strings.Contains(text, "Biscuit") || strings.Contains(text, "Sign reports") || strings.Contains(text, "Follow robotics research.") {
			t.Fatalf("routine knowledge and policy: %s", text)
		}
	}
}

func TestLegacyBotWorkspacesRoundTripWithoutAffectingBotContext(t *testing.T) {
	service, store, manager := newHomeService(t)
	project := filepath.Join(t.TempDir(), "old-project")
	bot, err := service.Create(t.Context(), CreateBot{Name: "VPN", Prompt: "Maintain the VPN project.", Workspaces: []string{project}})
	if err != nil {
		t.Fatal(err)
	}
	if len(bot.Workspaces) != 1 || bot.Workspaces[0] != project {
		t.Fatalf("created bot workspaces = %v, want %s", bot.Workspaces, project)
	}
	if _, err := service.SaveFile(t.Context(), bot.ID, "MEMORY.md", botdoc.Edit{Content: "VPN uses the north tunnel."}); err != nil {
		t.Fatal(err)
	}
	commitment, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Request: "inspect tunnel health"})
	if err != nil {
		t.Fatal(err)
	}
	worker, err := manager.CreateSession(t.Context(), acp.SpawnRequest{ParentID: bot.ID, Slug: "inspect", Commitment: commitment.ID})
	if err != nil {
		t.Fatal(err)
	}
	modules, err := WorkerPrompt(store, worker)
	if err != nil {
		t.Fatal(err)
	}
	if worker.RuntimeRef.Cwd != homeOf(t, store, bot.ID) {
		t.Fatalf("worker used legacy workspace as cwd: %s", worker.RuntimeRef.Cwd)
	}
	if updated, err := service.Update(t.Context(), bot.ID, UpdateBot{Workspaces: &[]string{project, "/old-server/other"}}); err != nil || len(updated.Workspaces) != 2 {
		t.Fatalf("legacy workspace wire update = %v, %v", updated.Workspaces, err)
	}
	botSession, err := store.LoadSession(bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if modules, err := Prompt(store, botSession); err != nil || strings.Contains(modules.Text(), project) {
		t.Fatalf("legacy workspace in bot prompt: %v, %v", modules, err)
	}
	prompt := strings.Join(modules.Strings(), "\n")
	for _, expected := range []string{"## Memory", "VPN uses the north tunnel."} {
		if !strings.Contains(prompt, expected) {
			t.Errorf("worker context omitted %q: %s", expected, prompt)
		}
	}
	if strings.Contains(prompt, "Maintain the VPN project.") || strings.Contains(prompt, "BOTS.md") || strings.Contains(prompt, project) {
		t.Fatalf("worker inherited bot coordination policy: %s", prompt)
	}
}

func TestBotDocumentSaveRecordsOnlySuccessfulEdits(t *testing.T) {
	service, store, _ := newHomeService(t)
	bot, err := service.Create(t.Context(), CreateBot{Name: "Research"})
	if err != nil {
		t.Fatal(err)
	}
	home := homeOf(t, store, bot.ID)
	files, err := service.Files(t.Context(), bot.ID)
	if err != nil || len(files) != 2 || files[0].Name != "BOTS.md" || files[1].Name != "MEMORY.md" || files[1].Version != "" {
		t.Fatalf("files of a new bot = %+v, %v", files, err)
	}
	saved, err := service.SaveFile(t.Context(), bot.ID, "MEMORY.md", botdoc.Edit{Content: "Biscuit is a dog.\n"})
	if err != nil || saved.Content != "Biscuit is a dog.\n" || saved.Version == "" {
		t.Fatalf("creating MEMORY.md = %+v, %v", saved, err)
	}
	if _, err := service.SaveFile(t.Context(), bot.ID, "MEMORY.md", botdoc.Edit{Content: "overwritten\n"}); err != ErrFileChanged {
		t.Fatalf("a save over a file read before it existed = %v, want ErrFileChanged", err)
	}
	changes, err := store.LoadBotActivity(bot.ID, time.Unix(0, 0))
	if err != nil || len(changes) != 1 || changes[0].BotActivity.Kind != "file_edited" || changes[0].BotActivity.Label != "Memory" {
		t.Fatalf("document activity = %+v, %v", changes, err)
	}
	if _, err := os.Stat(filepath.Join(home, "MEMORY.md")); !os.IsNotExist(err) {
		t.Fatalf("database edit touched disk: %v", err)
	}
	for _, name := range []string{"notes.md", "../BOTS.md"} {
		if _, err := service.SaveFile(t.Context(), bot.ID, name, botdoc.Edit{Content: "x"}); err == nil {
			t.Fatalf("saved %q, which is not an identity file", name)
		}
	}
}

func TestActivityListsWhatABotDidAcrossItsThreads(t *testing.T) {
	service, store, manager := newHomeService(t)
	research, err := service.Create(t.Context(), CreateBot{Name: "Research"})
	if err != nil {
		t.Fatal(err)
	}
	operations, err := service.Create(t.Context(), CreateBot{Name: "Operations"})
	if err != nil {
		t.Fatal(err)
	}
	commitments := map[string]int64{}
	sideChat := func(owner, title string) string {
		t.Helper()
		owed, err := store.OpenCommitment(storage.Commitment{BotID: owner, Request: title})
		if err != nil {
			t.Fatal(err)
		}
		session, err := manager.CreateSession(t.Context(), acp.SpawnRequest{Slug: title, Title: title, ParentID: owner, Commitment: owed.ID})
		if err != nil {
			t.Fatal(err)
		}
		commitments[title] = owed.ID
		return session.ID
	}
	finished, working, archived, rerun := sideChat(research.ID, "Plan review"), sideChat(research.ID, "Queue fixes"), sideChat(research.ID, "Old idea"), sideChat(research.ID, "Rerun")
	cancelled, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := service.Activity(cancelled, research.ID); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled activity returned %v", err)
	}
	sideChat(operations.ID, "Their chat")
	// A side chat from before commitments serves none.
	legacy, err := store.CreateSession(storage.CreateSession{Slug: "legacy", Title: "Legacy notes", ParentID: research.ID, SourceType: storage.SourceBotWorker, SourceID: research.ID})
	if err != nil {
		t.Fatal(err)
	}
	running := legacy.ID
	for _, id := range []string{finished, archived, rerun} {
		if err := store.StartSessionTurn(id, storage.Turn{}); err != nil {
			t.Fatal(err)
		}
		if err := store.FinishSessionTurn(id, storage.StatusIdle, "", time.Now().UTC(), nil); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.SetArchived(archived, true); err != nil {
		t.Fatal(err)
	}
	// The bot dropped the request its archived side chat served.
	if _, err := service.Commit(research.ID, Commit{ID: commitments["Old idea"], Status: storage.CommitmentDropped, Message: "Abandoned"}); err != nil {
		t.Fatal(err)
	}
	// A thread taken up again after its commitment closed runs on its own.
	if _, err := service.Commit(research.ID, Commit{ID: commitments["Rerun"], Status: storage.CommitmentDropped, Message: "Superseded"}); err != nil {
		t.Fatal(err)
	}
	// A task closed before Activity looks back is left out.
	ancient, err := store.OpenCommitment(storage.Commitment{BotID: research.ID, Request: "Ancient idea"})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.DropCommitment(ancient.ID, "Too old", time.Now().Add(-40*24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{working, running, rerun} {
		if err := store.StartSessionTurn(id, storage.Turn{}); err != nil {
			t.Fatal(err)
		}
	}
	started, err := store.LoadSession(running)
	if err != nil || started.Turn == nil || started.Turn.StartedAt.IsZero() {
		t.Fatalf("a started turn keeps no start time: %+v, %v", started.Turn, err)
	}
	routine, err := service.routines.Create(loops.CreateLoop{Name: "Morning brief", Prompt: "Brief me.", BotID: research.ID, Schedule: loops.Schedule{Kind: loops.ScheduleCron, Expr: "0 9 * * *", Timezone: "UTC"}})
	if err != nil {
		t.Fatal(err)
	}
	// A run in a thread of its own is listed; one in the bot's own thread
	// shows in its chat instead.
	run := func(at time.Time, status, failure string, own bool) {
		id := store.NewRunID()
		thread := research.ID
		if own {
			session, err := store.CreateSession(storage.CreateSession{Slug: "morning-brief", Title: "Morning brief", ParentID: research.ID, SourceType: storage.SourceLoopRun, SourceID: id})
			if err != nil {
				t.Fatal(err)
			}
			thread = session.ID
		}
		if err := store.SaveRun(loops.Run{ID: id, LoopID: routine.ID, ThreadID: thread, ScheduledFor: at, StartedAt: at, FinishedAt: at, Status: status, Error: failure, CreatedAt: at}); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Now().UTC()
	run(now, loops.RunStatusOK, "", true)
	run(now, loops.RunStatusError, "Gmail sign-in expired", true)
	run(now, loops.RunStatusOK, "", false)
	// A run older than Activity looks back is left out.
	run(now.Add(-40*24*time.Hour), loops.RunStatusOK, "", true)
	// A bot writes to another and answers in a turn another bot gave it.
	if err := service.Message(research.ID, "Operations", "Which fixes matter this week?"); err != nil {
		t.Fatal(err)
	}
	if err := store.StartSessionTurn(operations.ID, storage.Turn{Output: &storage.TurnOutput{ReplyTo: research.ID}}); err != nil {
		t.Fatal(err)
	}
	if err := service.Say(operations.ID, "The queue fixes."); err != nil {
		t.Fatal(err)
	}
	if _, err := service.SaveFile(t.Context(), research.ID, "BOTS.md", botdoc.Edit{Content: "Cite every source."}); err != nil {
		t.Fatal(err)
	}
	// What a side chat started is listed under it, oldest first, and what
	// that started under that, archived or not; what a thread Activity does
	// not list started is listed on its own.
	startedBy := func(parent, title string, done time.Time) string {
		t.Helper()
		session, err := manager.CreateSession(t.Context(), acp.SpawnRequest{Slug: title, Title: title, ParentID: parent})
		if err != nil {
			t.Fatal(err)
		}
		if err := store.StartSessionTurn(session.ID, storage.Turn{}); err != nil {
			t.Fatal(err)
		}
		if err := store.FinishSessionTurn(session.ID, storage.StatusIdle, "", done, nil); err != nil {
			t.Fatal(err)
		}
		return session.ID
	}
	diff := startedBy(finished, "Diff review", time.Now().Add(-time.Hour).UTC())
	design := startedBy(finished, "Design review", time.Now().Add(-2*time.Hour).UTC())
	second := startedBy(diff, "Second opinion", time.Now().Add(-30*time.Minute).UTC())
	if err := store.SetArchived(design, true); err != nil {
		t.Fatal(err)
	}
	seat, err := manager.CreateSession(t.Context(), acp.SpawnRequest{Slug: "research in team", SourceType: storage.SourceBotMember, SourceID: research.ID})
	if err != nil {
		t.Fatal(err)
	}
	startedBy(seat.ID, "Errand for the team", time.Now().Add(-3*time.Hour).UTC())

	view, err := service.Activity(t.Context(), research.ID)
	if err != nil {
		t.Fatal(err)
	}
	listed := func(parent string) []string {
		var ids []string
		for _, item := range view.Started[parent] {
			ids = append(ids, item.ThreadID)
		}
		return ids
	}
	if len(view.Started) != 2 || !slices.Equal(listed(finished), []string{design, diff}) || !slices.Equal(listed(diff), []string{second}) {
		t.Fatalf("started = %+v, want the reviews under their side chat and the second opinion under its review", view.Started)
	}
	items := view.Items
	var got []string
	for i, item := range items {
		if i > 0 && item.At.After(items[i-1].At) {
			t.Fatalf("activity is not newest first: %+v before %+v", items[i-1], item)
		}
		line := item.Kind + ":" + item.Title + ":" + item.Text + ":" + item.Status
		if item.Running {
			line += ":running"
		}
		if item.ThreadID == running && !item.At.Equal(started.Turn.StartedAt) {
			t.Fatalf("a running side chat is dated %v, want its turn's start %v", item.At, started.Turn.StartedAt)
		}
		got = append(got, line)
	}
	slices.Sort(got)
	// Side chats that serve commitments show through them, open or closed,
	// unless taken up again; a change to MEMORY.md is not a thread and is
	// left out.
	want := []string{
		"routine:Morning brief::ok",
		"routine:Morning brief:Gmail sign-in expired:error",
		"side_chat:Errand for the team::idle",
		"side_chat:Legacy notes::running:running",
		"side_chat:Rerun::running:running",
		"task:Old idea::cancelled",
		"task:Rerun::cancelled",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("activity =\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	var lines []string
	for _, item := range view.Owed {
		for _, thread := range item.Threads {
			lines = append(lines, fmt.Sprintf("#%d %s: %s %s %s %s", item.ID, item.Request, thread.ID, thread.ParentID, thread.Title, thread.State))
		}
	}
	if want := []string{
		fmt.Sprintf("#%d Plan review: %s  Plan review finished", commitments["Plan review"], finished),
		fmt.Sprintf("#%d Plan review: %s %s Diff review finished", commitments["Plan review"], diff, finished),
		fmt.Sprintf("#%d Plan review: %s %s Design review gone", commitments["Plan review"], design, finished),
		fmt.Sprintf("#%d Plan review: %s %s Second opinion finished", commitments["Plan review"], second, diff),
		fmt.Sprintf("#%d Queue fixes: %s  Queue fixes working", commitments["Queue fixes"], working),
	}; !slices.Equal(lines, want) {
		t.Fatalf("owed =\n%s\nwant\n%s", strings.Join(lines, "\n"), strings.Join(want, "\n"))
	}
	if _, err := service.Commit(research.ID, Commit{ID: commitments["Plan review"], Status: storage.CommitmentDone, Message: "Review delivered"}); err != nil {
		t.Fatal(err)
	}
	delivered, err := service.Activity(t.Context(), research.ID)
	if err != nil {
		t.Fatal(err)
	}
	if slices.ContainsFunc(delivered.Owed, func(task Owed) bool { return task.ID == commitments["Plan review"] }) || !slices.ContainsFunc(delivered.Items, func(item Activity) bool {
		return item.Kind == "task" && item.Status == storage.CommitmentDone && item.Task.ID == commitments["Plan review"] && len(item.Task.Threads) == 4 && item.Task.Threads[0].ID == finished
	}) || slices.ContainsFunc(delivered.Items, func(item Activity) bool { return item.ThreadID == finished }) {
		t.Fatalf("delivered work did not move from tasks to history as its task: %+v", delivered)
	}
	if len(delivered.Started[finished]) != 2 || len(delivered.Started[diff]) != 1 {
		t.Fatalf("delivered work lost its nested threads: %+v", delivered.Started)
	}
	// Messages between bots stay in each bot's thread, out of Activity.
	theirs, err := service.Activity(t.Context(), operations.ID)
	if err != nil {
		t.Fatal(err)
	}
	received, err := store.LoadBotActivity(operations.ID, time.Unix(0, 0))
	if err != nil {
		t.Fatal(err)
	}
	if len(theirs.Items) != 0 || !slices.ContainsFunc(received, func(event sessionevents.Event) bool {
		return event.BotActivity.Kind == "message_received" && event.BotActivity.Text == "Which fixes matter this week?"
	}) {
		t.Fatalf("Activity lists a message between bots, or the bot written to has no record of it: %+v, %+v", theirs.Items, received)
	}
}

func TestActivityListsTheNewestThirtyShownRowsAcrossDays(t *testing.T) {
	service, store, _ := newHomeService(t)
	bot, err := service.Create(t.Context(), CreateBot{Name: "Research"})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	hours := func(n int) time.Time { return now.Add(-time.Duration(n) * time.Hour) }
	finish := func(id string, at time.Time) {
		t.Helper()
		if err := store.StartSessionTurn(id, storage.Turn{StartedAt: at}); err != nil {
			t.Fatal(err)
		}
		if err := store.FinishSessionTurn(id, storage.StatusIdle, "", at, nil); err != nil {
			t.Fatal(err)
		}
	}
	thread := func(parent, title string, task int64, done time.Time) string {
		t.Helper()
		session, err := store.CreateSession(storage.CreateSession{Slug: title, Title: title, ParentID: parent, SourceType: storage.SourceBotWorker, SourceID: bot.ID})
		if err != nil {
			t.Fatal(err)
		}
		if task > 0 {
			if err := store.LinkCommitmentThread(bot.ID, session.ID, task); err != nil {
				t.Fatal(err)
			}
		}
		finish(session.ID, done)
		return session.ID
	}
	task := func(request string) int64 {
		t.Helper()
		owed, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Request: request})
		if err != nil {
			t.Fatal(err)
		}
		return owed.ID
	}
	// Rows that do not show, all newer than any that do, take no place: the
	// threads of open and closed tasks, even the oldest closed one's, what a
	// side chat started, and a routine's many runs in the bot's own thread.
	delivered := task("Delivered")
	worked := []string{thread(bot.ID, "Delivery draft", delivered, now.Add(-10*time.Minute)), thread(bot.ID, "Delivery check", delivered, now.Add(-11*time.Minute))}
	if _, err := service.Commit(bot.ID, Commit{ID: delivered, Status: storage.CommitmentDone, Message: "Delivered"}); err != nil {
		t.Fatal(err)
	}
	for h := 1; h < 69; h += 2 {
		dropped := task(fmt.Sprintf("Dropped %dh", h))
		if h == 67 {
			thread(bot.ID, "Late follow-up", dropped, now.Add(-15*time.Minute))
		}
		if err := store.DropCommitment(dropped, "Superseded", hours(h)); err != nil {
			t.Fatal(err)
		}
	}
	open := task("Still open")
	thread(bot.ID, "Open work", open, now.Add(-time.Minute))
	var chats []string
	for h := 2; h <= 20; h += 2 {
		chat := thread(bot.ID, fmt.Sprintf("Chat %dh", h), 0, hours(h))
		chats = append(chats, chat)
	}
	thread(chats[0], "Nested review", 0, now.Add(-20*time.Minute))
	// A running side chat counts by when it started, like any other row.
	for title, started := range map[string]time.Time{"Recent run": now.Add(-28*time.Hour - 30*time.Minute), "Long run": hours(72)} {
		session, err := store.CreateSession(storage.CreateSession{Slug: title, Title: title, ParentID: bot.ID, SourceType: storage.SourceBotWorker, SourceID: bot.ID})
		if err != nil {
			t.Fatal(err)
		}
		if err := store.StartSessionTurn(session.ID, storage.Turn{StartedAt: started}); err != nil {
			t.Fatal(err)
		}
	}
	routine, err := service.routines.Create(loops.CreateLoop{Name: "Nightly sweep", Prompt: "Sweep.", BotID: bot.ID, Schedule: loops.Schedule{Kind: loops.ScheduleCron, Expr: "0 2 * * *", Timezone: "UTC"}})
	if err != nil {
		t.Fatal(err)
	}
	run := func(at time.Time, own bool) {
		t.Helper()
		id := store.NewRunID()
		threadID := bot.ID
		if own {
			session, err := store.CreateSession(storage.CreateSession{Slug: "nightly-sweep", Title: "Nightly sweep", ParentID: bot.ID, SourceType: storage.SourceLoopRun, SourceID: id})
			if err != nil {
				t.Fatal(err)
			}
			threadID = session.ID
		}
		if err := store.SaveRun(loops.Run{ID: id, LoopID: routine.ID, ThreadID: threadID, ScheduledFor: at, StartedAt: at, FinishedAt: at, Status: loops.RunStatusOK, CreatedAt: at}); err != nil {
			t.Fatal(err)
		}
	}
	for h := 22; h <= 30; h += 2 {
		run(hours(h), true)
	}
	for m := range 25 {
		run(now.Add(-time.Duration(m+5)*time.Minute), false)
	}

	view, err := service.Activity(t.Context(), bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	// The newest 30: hours 0 to 28, then the side chat running since 28.5
	// hours ago; the task dropped 29 hours ago and the side chat running for
	// three days are cut.
	want := []string{"task:Delivered"}
	for h := 1; h <= 28; h++ {
		switch {
		case h%2 == 1:
			want = append(want, fmt.Sprintf("task:Dropped %dh", h))
		case h <= 20:
			want = append(want, fmt.Sprintf("side_chat:Chat %dh", h))
		default:
			want = append(want, "routine:Nightly sweep")
		}
	}
	want = append(want, "side_chat:Recent run")
	var got []string
	for _, item := range view.Items {
		got = append(got, item.Kind+":"+item.Title)
	}
	if !slices.Equal(got, want) || !view.Items[activityShown-1].Running {
		t.Fatalf("activity =\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	if threads := view.Items[0].Task.Threads; len(threads) != 2 || !slices.ContainsFunc(threads, func(thread OwedThread) bool { return thread.ID == worked[0] }) || !slices.ContainsFunc(threads, func(thread OwedThread) bool { return thread.ID == worked[1] }) {
		t.Fatalf("a listed task lost its threads: %+v", threads)
	}
	if len(view.Owed) != 1 || view.Owed[0].ID != open || len(view.Owed[0].Threads) != 1 || len(view.Started[chats[0]]) != 1 {
		t.Fatalf("the open task or what a side chat started went missing: %+v, %+v", view.Owed, view.Started)
	}
}

func TestActivityIncludesConnectedTaskThreadsBeyondTheActivityWindow(t *testing.T) {
	service, store, _ := newHomeService(t)
	bot, err := service.Create(t.Context(), CreateBot{Name: "Research"})
	if err != nil {
		t.Fatal(err)
	}
	old := time.Now().UTC().Add(-45 * 24 * time.Hour).Truncate(time.Millisecond)
	recent := time.Now().UTC().Add(-time.Hour).Truncate(time.Millisecond)
	finishAt := func(id string, at time.Time) {
		t.Helper()
		if err := store.StartSessionTurn(id, storage.Turn{StartedAt: at}); err != nil {
			t.Fatal(err)
		}
		if err := store.FinishSessionTurn(id, storage.StatusIdle, "", at, nil); err != nil {
			t.Fatal(err)
		}
		session, err := store.LoadSession(id)
		if err != nil {
			t.Fatal(err)
		}
		if !session.UpdatedAt.Equal(at) {
			t.Fatalf("updated_at = %v, want %v", session.UpdatedAt, at)
		}
	}

	openTask, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Name: "Long-running audit", Request: "Audit long-running threads"})
	if err != nil {
		t.Fatal(err)
	}
	oldWorker, err := store.CreateSession(storage.CreateSession{Slug: "old-worker", Title: "Old worker", ParentID: bot.ID, SourceType: storage.SourceBotWorker, SourceID: bot.ID, Commitment: openTask.ID})
	if err != nil {
		t.Fatal(err)
	}
	finishAt(oldWorker.ID, old)
	oldChild, err := store.CreateSession(storage.CreateSession{Slug: "old-child", Title: "Old child", ParentID: oldWorker.ID, SourceType: storage.SourceBotWorker, SourceID: bot.ID})
	if err != nil {
		t.Fatal(err)
	}
	finishAt(oldChild.ID, old.Add(time.Minute))
	recentGrandchild, err := store.CreateSession(storage.CreateSession{Slug: "recent-grandchild", Title: "Recent grandchild", ParentID: oldChild.ID, SourceType: storage.SourceBotWorker, SourceID: bot.ID})
	if err != nil {
		t.Fatal(err)
	}
	finishAt(recentGrandchild.ID, recent)

	closedTask, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Name: "Completed audit", Request: "Finish older audit"})
	if err != nil {
		t.Fatal(err)
	}
	closedWorker, err := store.CreateSession(storage.CreateSession{Slug: "closed-worker", Title: "Closed worker", ParentID: bot.ID, SourceType: storage.SourceBotWorker, SourceID: bot.ID, Commitment: closedTask.ID})
	if err != nil {
		t.Fatal(err)
	}
	finishAt(closedWorker.ID, old)
	closedChild, err := store.CreateSession(storage.CreateSession{Slug: "closed-child", Title: "Closed child", ParentID: closedWorker.ID, SourceType: storage.SourceBotWorker, SourceID: bot.ID})
	if err != nil {
		t.Fatal(err)
	}
	finishAt(closedChild.ID, old.Add(2*time.Minute))
	if _, err := service.Commit(bot.ID, Commit{ID: closedTask.ID, Status: storage.CommitmentDone, Message: "Delivered"}); err != nil {
		t.Fatal(err)
	}

	view, err := service.Activity(t.Context(), bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Owed) != 1 {
		t.Fatalf("owed = %+v, want 1 open task", view.Owed)
	}
	wantOpen := []OwedThread{
		{ID: oldWorker.ID, Title: "Old worker", State: "finished"},
		{ID: oldChild.ID, ParentID: oldWorker.ID, Title: "Old child", State: "finished"},
		{ID: recentGrandchild.ID, ParentID: oldChild.ID, Title: "Recent grandchild", State: "finished"},
	}
	if !slices.Equal(view.Owed[0].Threads, wantOpen) {
		t.Fatalf("open task threads = %+v, want %+v", view.Owed[0].Threads, wantOpen)
	}
	if len(view.Started[oldWorker.ID]) != 1 || view.Started[oldWorker.ID][0].ThreadID != oldChild.ID {
		t.Fatalf("started[oldWorker] = %+v, want [%s]", view.Started[oldWorker.ID], oldChild.ID)
	}
	if len(view.Started[oldChild.ID]) != 1 || view.Started[oldChild.ID][0].ThreadID != recentGrandchild.ID {
		t.Fatalf("started[oldChild] = %+v, want [%s]", view.Started[oldChild.ID], recentGrandchild.ID)
	}
	if slices.ContainsFunc(view.Items, func(item Activity) bool { return item.Kind == "side_chat" }) {
		t.Fatalf("descendant thread leaked as top-level side_chat: %+v", view.Items)
	}
	if len(view.Items) != 1 || view.Items[0].Kind != "task" || view.Items[0].Task == nil {
		t.Fatalf("items = %+v, want 1 closed task", view.Items)
	}
	wantClosed := []OwedThread{
		{ID: closedWorker.ID, Title: "Closed worker", State: "finished"},
		{ID: closedChild.ID, ParentID: closedWorker.ID, Title: "Closed child", State: "finished"},
	}
	if !slices.Equal(view.Items[0].Task.Threads, wantClosed) {
		t.Fatalf("closed task threads = %+v, want %+v", view.Items[0].Task.Threads, wantClosed)
	}
	if len(view.Started[closedWorker.ID]) != 1 || view.Started[closedWorker.ID][0].ThreadID != closedChild.ID {
		t.Fatalf("started[closedWorker] = %+v, want [%s]", view.Started[closedWorker.ID], closedChild.ID)
	}
	tasks, err := service.Tasks(t.Context(), bot.ID)
	if err != nil || len(tasks) != 1 || !slices.Equal(tasks[0].Threads, wantOpen) {
		t.Fatalf("Tasks() = %+v, %v; want %+v", tasks, err, wantOpen)
	}

	// A running descendant of a closed task cut past activityShown stays visible
	// as a standalone side_chat when its parent is not shown.
	cutTask, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Request: "Cut closed task"})
	if err != nil {
		t.Fatal(err)
	}
	cutParent, err := store.CreateSession(storage.CreateSession{Slug: "cut-parent", Title: "Cut parent", ParentID: bot.ID, SourceType: storage.SourceBotWorker, SourceID: bot.ID, Commitment: cutTask.ID})
	if err != nil {
		t.Fatal(err)
	}
	finishAt(cutParent.ID, old)
	cutChild, err := store.CreateSession(storage.CreateSession{Slug: "cut-child", Title: "Cut child rerun", ParentID: cutParent.ID, SourceType: storage.SourceBotWorker, SourceID: bot.ID})
	if err != nil {
		t.Fatal(err)
	}
	finishAt(cutChild.ID, old.Add(time.Minute))
	if err := store.DropCommitment(cutTask.ID, "Old", time.Now().UTC().Add(-20*24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	for i := range activityShown {
		newer, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Request: fmt.Sprintf("Newer closed %d", i)})
		if err != nil {
			t.Fatal(err)
		}
		if err := store.DropCommitment(newer.ID, "Closed", time.Now().UTC().Add(-time.Duration(i+1)*time.Minute)); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.StartSessionTurn(cutChild.ID, storage.Turn{StartedAt: time.Now().UTC()}); err != nil {
		t.Fatal(err)
	}
	withCut, err := service.Activity(t.Context(), bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(withCut.Items, func(item Activity) bool {
		return item.Kind == "side_chat" && item.ThreadID == cutChild.ID && item.Running
	}) {
		t.Fatalf("running rerun of a cut closed task vanished from Activity items: %+v, started=%+v", withCut.Items, withCut.Started)
	}
}

func TestCreationPromptIsEditableInstructions(t *testing.T) {
	service, store, _ := newHomeService(t)
	ctx := t.Context()
	bot, err := service.Create(ctx, CreateBot{Name: "Guide", Prompt: "  Prioritize access.  "})
	if err != nil {
		t.Fatal(err)
	}
	files, err := service.Files(ctx, bot.ID)
	if err != nil || len(files) != 2 || files[0].Name != "BOTS.md" || files[0].Content != "Prioritize access." || files[0].Version == "" || files[1].Content != "" {
		t.Fatalf("created documents = %+v, %v", files, err)
	}
	doc := files[0]
	for _, content := range []string{"Prioritize cost.", ""} {
		doc, err = service.SaveFile(ctx, bot.ID, doc.Name, botdoc.Edit{Content: content, Version: doc.Version})
		if err != nil {
			t.Fatal(err)
		}
		thread, err := store.LoadSession(bot.ID)
		if err != nil {
			t.Fatal(err)
		}
		modules, err := Prompt(store, thread)
		if err != nil || strings.Contains(modules.Text(), "Prioritize access.") || strings.Contains(modules.Text(), "Prioritize cost.") != (content != "") {
			t.Fatalf("stale bot context after editing Instructions: %v, %v", modules, err)
		}
	}
}

func TestBotChatReplyResumesOnlyTheNamedForm(t *testing.T) {
	service, store, _ := newHomeService(t)
	ctx := t.Context()
	bot, err := service.Create(ctx, CreateBot{Name: "Research"})
	if err != nil {
		t.Fatal(err)
	}
	ask := func(id string) (int64, int64) {
		t.Helper()
		task, err := store.OpenCommitment(storage.Commitment{BotID: bot.ID, Request: "Choose " + id})
		if err != nil {
			t.Fatal(err)
		}
		form, err := (acp.AskUserInput{Task: task.ID, Questions: []acp.UserQuestion{{ID: "choice", Question: "Which " + id + "?", Options: []string{"One", "Two"}, MultiSelect: true}}}).Permission(bot.ID, id)
		if err != nil {
			t.Fatal(err)
		}
		event, err := store.AskCommitment(task, sessionevents.Event{SessionID: bot.ID, Type: "permission_request", Permission: &form})
		if err != nil {
			t.Fatal(err)
		}
		return task.ID, event.Seq
	}
	first, seq := ask("supplier")
	second, other := ask("region")
	if err := store.AppendMessageRecords(bot.ID, storage.Message{Role: "user", FromUser: true, Content: "What's the weather?"}); err != nil {
		t.Fatal(err)
	}
	view, err := service.Activity(ctx, bot.ID)
	if err != nil || len(view.Questions) != 2 || len(view.Owed) != 2 || view.Owed[0].Question != "Which supplier?" || !view.Questions[0].Permission.Questions[0].MultiSelect {
		t.Fatalf("activity after unrelated input: %+v, %v", view, err)
	}
	if _, err = service.Commit(bot.ID, Commit{ID: first, Status: storage.CommitmentPending, AnsweredQuestion: other}); err == nil {
		t.Fatal("resumed with the wrong question")
	}
	if err := store.AppendMessageRecords(bot.ID, storage.Message{Role: "user", FromUser: true, Content: "Use the second supplier"}); err != nil {
		t.Fatal(err)
	}
	if _, err = service.Commit(bot.ID, Commit{ID: first, Status: storage.CommitmentPending, AnsweredQuestion: seq}); err != nil {
		t.Fatal(err)
	}
	view, err = service.Activity(ctx, bot.ID)
	if err != nil || len(view.Questions) != 1 || view.Questions[0].Seq != other || view.Owed[0].Status != storage.CommitmentPending {
		t.Fatalf("activity after chat answer: %+v, %v", view, err)
	}
	events, err := store.LoadSessionQuestionEvents(bot.ID)
	if err != nil || len(events) != 3 || events[2].Permission.Origin != "chat" || events[2].Permission.ID != "supplier" {
		t.Fatalf("saved responses: %+v, %v", events, err)
	}
	if _, err := service.Commit(bot.ID, Commit{ID: second, Status: storage.CommitmentDropped, Message: "No longer needed"}); err != nil {
		t.Fatal(err)
	}
	if open, err := store.HasOpenQuestion(bot.ID); err != nil || open {
		t.Fatalf("cancelled task left an open form: %v", err)
	}
}
