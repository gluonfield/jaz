package acp_test

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/bots"
	"github.com/gluonfield/jaz/backend/internal/instructions"
	"github.com/gluonfield/jaz/backend/internal/loops"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
)

// owe opens a commitment of bot for the threads a test starts from it.
func owe(t *testing.T, store *sqlitestore.Store, bot string) int64 {
	t.Helper()
	commitment, err := store.OpenCommitment(storage.Commitment{BotID: bot, Request: "the test's work"})
	if err != nil {
		t.Fatal(err)
	}
	return commitment.ID
}

// commit opens or changes one of bot's commitments the way its agent's
// commitment tool does.
func (p *jazProcess) commit(bot string, input bots.Commit) (int64, error) {
	return p.bots.Commit(bot, input)
}

func (p *jazProcess) commitment(id int64) storage.Commitment {
	p.t.Helper()
	commitment, err := p.store.LoadCommitment(id)
	if err != nil {
		p.t.Fatal(err)
	}
	return commitment
}

// lastPrompt is the last prompt bot's agent was sent.
func (p *jazProcess) lastPrompt() string {
	p.t.Helper()
	prompts := p.prompts()
	if len(prompts) == 0 {
		p.t.Fatal("no prompts")
	}
	return prompts[len(prompts)-1]
}

// promptWith is the last prompt an agent was sent that contains text, if any.
func (p *jazProcess) promptWith(text string) string {
	p.t.Helper()
	prompts := p.prompts()
	for i := len(prompts) - 1; i >= 0; i-- {
		if strings.Contains(prompts[i], text) {
			return prompts[i]
		}
	}
	return ""
}

func TestABotsCommitmentLinksItsThreadAndClosesOnlyWhenTheResultReachesTheUserAcrossARestart(t *testing.T) {
	store, root := newTestStore(t)
	jaz := startJaz(t, testContext(t), store, root, map[string]string{})
	bot := jaz.newBot("Gimli")
	jaz.busy(bot.ID)
	tools := acp.NewMCPTools(jaz.manager)
	if _, _, err := tools.Create(jaz.ctx, callAs(bot.ID), acp.MCPCreateInput{Prompt: "Compare the two quotes until released"}); err == nil || !strings.Contains(err.Error(), "task") {
		t.Fatalf("a thread started without a commitment: %v", err)
	}
	id, err := jaz.commit(bot.ID, bots.Commit{Request: "Compare the two quotes", Next: "send the comparison"})
	if err != nil {
		t.Fatal(err)
	}
	_, thread, err := tools.Create(jaz.ctx, callAs(bot.ID), acp.MCPCreateInput{Slug: "quotes", Prompt: "Compare the two quotes until released", Commitment: id})
	if err != nil {
		t.Fatal(err)
	}
	waitForBlockingTool(t, jaz.ctx, jaz.manager, thread.ThreadID)
	if commitment := jaz.commitment(id); commitment.Requester != "" || len(commitment.Threads) != 1 || commitment.Threads[0].ID != thread.ThreadID {
		t.Fatalf("commitment = %+v, want it owed to the user and serving the thread", commitment)
	}
	if err := jaz.bots.Say(bot.ID, "Here it is.", id); err == nil || !strings.Contains(err.Error(), "still working") {
		t.Fatalf("closed while its thread works: %v", err)
	}

	jaz = jaz.restart(nil)
	jaz.release()
	jaz.eventually("the thread's result reaching the bot", func() bool {
		return jaz.promptWith("ACP session quotes") != ""
	})
	if note := fmt.Sprintf("#%d [in_progress] for the user: Compare the two quotes · thread quotes finished · next: send the comparison", id); !strings.Contains(jaz.promptWith("ACP session quotes"), note) {
		t.Fatalf("the result turn opened with %q, want the note %q", jaz.promptWith("ACP session quotes"), note)
	}
	if commitment := jaz.commitment(id); !commitment.IsOpen() {
		t.Fatalf("closed before delivery: %+v", commitment)
	}
	if err := jaz.bots.Say(bot.ID, "The first quote is cheaper.", id); err != nil {
		t.Fatal(err)
	}
	if commitment := jaz.commitment(id); commitment.Status != storage.CommitmentDone || commitment.ClosedAt.IsZero() {
		t.Fatalf("delivered commitment = %+v, want done", commitment)
	}
	jaz.idle(bot.ID)
	session, err := store.LoadSession(bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	inst := instructions.NewLocalFSStore(root, instructions.WithBotHomeResolver(bots.HomeResolver(store)))
	if note, _ := bots.TurnNote(store, inst)(session); strings.Contains(note.Text(), fmt.Sprintf("#%d ", id)) {
		t.Fatalf("a closed commitment stayed in the bot's note: %q", note)
	}
}

func TestACommitmentToABotClosesWithTheAnswerThatReachesIt(t *testing.T) {
	store, root := newTestStore(t)
	jaz := startJaz(t, testContext(t), store, root, map[string]string{})
	asker, helper := jaz.newBot("Asker"), jaz.newBot("Helper")
	opened := make(chan int64, 1)
	jaz.server.ACP = earlyReplyManager{Manager: jaz.manager, hold: filepath.Join(jaz.root, "scripted-turn"), speak: func(req acp.InternalTurnRequest) error {
		if req.Session != helper.ID {
			return nil
		}
		if strings.HasPrefix(req.Message, "[message from Asker]") {
			// Answered later, without a thread: a check-back.
			id, err := jaz.commit(helper.ID, bots.Commit{Request: "Tell Asker the price", Next: "ask the user"})
			opened <- id
			return err
		}
		return nil
	}}
	if err := jaz.bots.Message(asker.ID, helper.ID, "What does the part cost?"); err != nil {
		t.Fatal(err)
	}
	id := <-opened
	jaz.idle(helper.ID)
	if err := jaz.bots.Say(helper.ID, "It costs four pounds.", id); err == nil || !strings.Contains(err.Error(), "owed to Asker") {
		t.Fatalf("a commitment to Asker closed with a message to the user: %v", err)
	}
	if err := jaz.bots.Message(helper.ID, asker.ID, "It costs four pounds.", id); err != nil {
		t.Fatal(err)
	}
	if commitment := jaz.commitment(id); commitment.Status != storage.CommitmentDone {
		t.Fatalf("commitment = %+v, want done once Asker has the answer", commitment)
	}
	jaz.eventually("the answer reaching Asker", func() bool {
		return jaz.promptsContaining("It costs four pounds.") == 1
	})
}

func TestADroppedCommitmentClosesWithItsReasonOnceItsThreadStopped(t *testing.T) {
	store, root := newTestStore(t)
	jaz := startJaz(t, testContext(t), store, root, map[string]string{})
	bot := jaz.newBot("Gimli")
	id, err := jaz.commit(bot.ID, bots.Commit{Request: "Draft the brochure"})
	if err != nil {
		t.Fatal(err)
	}
	_, thread, err := acp.NewMCPTools(jaz.manager).Create(jaz.ctx, callAs(bot.ID), acp.MCPCreateInput{Prompt: "Draft the brochure until released", Commitment: id})
	if err != nil {
		t.Fatal(err)
	}
	waitForBlockingTool(t, jaz.ctx, jaz.manager, thread.ThreadID)
	if _, err := jaz.commit(bot.ID, bots.Commit{ID: id, Status: storage.CommitmentDropped, Message: "the user cancelled it"}); err == nil {
		t.Fatal("dropped while its thread works")
	}
	jaz.cancel(thread.ThreadID)
	jaz.eventually("the thread stopping", func() bool {
		session, err := store.LoadSession(thread.ThreadID)
		return err == nil && session.Status != storage.StatusRunning
	})
	if _, err := jaz.commit(bot.ID, bots.Commit{ID: id, Status: storage.CommitmentDropped, Message: "the user cancelled it"}); err != nil {
		t.Fatal(err)
	}
	if commitment := jaz.commitment(id); commitment.Status != storage.CommitmentDropped || commitment.Note != "the user cancelled it" {
		t.Fatalf("commitment = %+v, want dropped with its reason", commitment)
	}
	if _, err := jaz.commit(bot.ID, bots.Commit{ID: id, Next: "start again"}); err == nil {
		t.Fatal("a dropped commitment took a new step")
	}
}

func TestAnAnswerWithDoneGoesToTheThreadThatAsked(t *testing.T) {
	store, root := newTestStore(t)
	jaz := startJaz(t, testContext(t), store, root, map[string]string{})
	asker, helper := jaz.newBot("Asker"), jaz.newBot("Helper")
	routine := jaz.routine(loops.CreateLoop{Name: "Scout", Prompt: "scout until released", BotID: asker.ID})
	run, err := jaz.loops.RunNow(jaz.ctx, routine.ID)
	if err != nil {
		t.Fatal(err)
	}
	child := jaz.waitRun(run.ID, loops.RunStatusRunning).ThreadID
	opened := make(chan int64, 1)
	replies := make(chan string, 1)
	jaz.server.ACP = earlyReplyManager{Manager: jaz.manager, hold: filepath.Join(jaz.root, "scripted-turn"), speak: func(req acp.InternalTurnRequest) error {
		switch {
		case req.Session == helper.ID && strings.HasPrefix(req.Message, "[message from Asker]"):
			id, err := jaz.commit(helper.ID, bots.Commit{Request: "Price the part"})
			opened <- id
			return err
		case req.Session == child && strings.HasPrefix(req.Message, "[message from Helper]"):
			return jaz.bots.Say(child, "Thanks, noted.")
		case req.Session == helper.ID && !strings.HasPrefix(req.Message, "[owed]"):
			replies <- req.Message
		}
		return nil
	}}
	// Asker's routine asks from a thread of its own.
	if err := jaz.bots.Message(child, "Helper", "What does the part cost?"); err != nil {
		t.Fatal(err)
	}
	id := <-opened
	jaz.idle(helper.ID)
	if err := jaz.bots.Say(helper.ID, "It costs four pounds.", id); err == nil || !strings.Contains(err.Error(), "owed to Asker") {
		t.Fatalf("an answer to the user closed what Asker asked: %v", err)
	}
	if err := jaz.bots.Message(helper.ID, "Asker", "It costs four pounds.", id); err != nil {
		t.Fatal(err)
	}
	if commitment := jaz.commitment(id); commitment.Requester != child || commitment.Status != storage.CommitmentDone {
		t.Fatalf("commitment = %+v, want it closed by the answer to the routine's thread", commitment)
	}
	answer := func(thread string) bool {
		for _, message := range jaz.queued(thread) {
			if strings.Contains(message.Text, "It costs four pounds.") {
				return true
			}
		}
		return false
	}
	if !answer(child) || answer(asker.ID) {
		t.Fatalf("the answer went to %v, want only the routine's thread %s", map[string]bool{"routine": answer(child), "Asker's chat": answer(asker.ID)}, child)
	}
	// The routine's thread answers Helper as a bot, not as a routine report.
	jaz.release()
	select {
	case reply := <-replies:
		if !strings.HasPrefix(reply, "[reply from") || !strings.Contains(reply, "Thanks, noted.") {
			t.Fatalf("Helper got %q, want the routine thread's reply", reply)
		}
	case <-jaz.ctx.Done():
		t.Fatal("the routine's thread never answered Helper")
	}
}

func TestABotsTurnsShowItsTasksAgainOnlyAsTheyChange(t *testing.T) {
	store, root := newTestStore(t)
	jaz := startJaz(t, testContext(t), store, root, map[string]string{})
	bot := jaz.newBot("Gimli")
	// The agent's session starts before the tasks open.
	jaz.write(bot.ID, "hello")
	open := func(request, next string) int64 {
		t.Helper()
		id, err := jaz.commit(bot.ID, bots.Commit{Request: request, Next: next})
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	quotes, brochure := open("Compare the two quotes", "send the comparison"), open("Draft the brochure", "ask for the logo")
	jaz.write(bot.ID, "what is open?")
	if prompt := jaz.promptWith("what is open?"); !strings.Contains(prompt, "Compare the two quotes") || !strings.Contains(prompt, "Draft the brochure") {
		t.Fatalf("the first turn opened with %q, want every open task", prompt)
	}
	jaz.write(bot.ID, "anything new?")
	if prompt := jaz.promptWith("anything new?"); prompt == "" || strings.Contains(prompt, "Your open tasks") {
		t.Fatalf("a turn after nothing changed opened with %q, want no tasks", prompt)
	}
	if _, err := jaz.commit(bot.ID, bots.Commit{ID: brochure, Next: "send the draft"}); err != nil {
		t.Fatal(err)
	}
	jaz.write(bot.ID, "and now?")
	if prompt := jaz.promptWith("and now?"); !strings.Contains(prompt, "Draft the brochure · next: send the draft") || strings.Contains(prompt, "Compare the two quotes") || !strings.Contains(prompt, fmt.Sprintf("Unchanged: #%d.", quotes)) {
		t.Fatalf("after one task moved the turn opened with %q, want only it and the other's number", prompt)
	}
}
