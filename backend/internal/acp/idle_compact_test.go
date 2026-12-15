package acp_test

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/acp"
)

// queueUser appends a message through the session queue endpoint.
func (p *jazProcess) queueUser(thread, message string) {
	p.t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/v1/threads/"+thread+"/queue", strings.NewReader(`{"op":"append","message":`+message+`}`))
	res := httptest.NewRecorder()
	p.server.Handler().ServeHTTP(res, req)
	if res.Code != http.StatusOK {
		p.t.Fatalf("queue status = %d, body = %s", res.Code, res.Body.String())
	}
}

// compacts counts the provider compacts sent to the agent.
func (p *jazProcess) compacts() int {
	return p.promptsContaining(acp.CompactCommand)
}

func TestAFullBotCompactsOnlyWhenRequested(t *testing.T) {
	store, root := newTestStore(t)
	jaz := startJaz(t, testContext(t), store, root, map[string]string{})
	bot := jaz.newBot("Gimli")

	for _, message := range []string{"offer compact, plan the week context 800/1000", "draft the reply context 990/1000"} {
		jaz.write(bot.ID, message)
		if got := jaz.compacts(); got != 0 {
			t.Fatalf("compacts = %d after %q, want the provider to own automatic compaction", got, message)
		}
	}
	request := jaz.chatHTTP()
	request("PUT", "/v1/threads/"+bot.ID+"/user-state", `{"unread":false}`, http.StatusOK)
	request("POST", "/v1/sessions/"+bot.ID+"/compact", "", http.StatusOK)
	jaz.idle(bot.ID)
	if got := jaz.compacts(); got != 1 {
		t.Fatalf("compacts = %d, want one requested compact", got)
	}
	if prompts := jaz.prompts(); !strings.Contains(prompts[len(prompts)-1], acp.CompactCommand) {
		t.Fatalf("prompts = %q, want the requested compact after the full turn", prompts)
	}
	if session, err := store.LoadSession(bot.ID); err != nil || session.Unread {
		t.Fatalf("bot = %+v, %v; want the read reply to stay read after the compact", session, err)
	}
	if bots, err := jaz.bots.List(); err != nil || len(bots) != 1 || bots[0].ContextTokens != 990 || bots[0].ContextWindowTokens != 1000 {
		t.Fatalf("bots = %+v, %v; want the bot's fill", bots, err)
	}
}

func TestARequestedCompactWaitsForQueuedWork(t *testing.T) {
	store, root := newTestStore(t)
	jaz := startJaz(t, testContext(t), store, root, map[string]string{})
	thread, err := jaz.manager.CreateSession(jaz.ctx, acp.SpawnRequest{Slug: "compact", Directory: root})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := jaz.manager.Send(jaz.ctx, acp.SendRequest{Session: thread.ID, Message: "offer compact, work context 900/1000 until released", Completion: acp.CompletionAsync}); err != nil {
		t.Fatal(err)
	}
	waitForBlockingTool(t, jaz.ctx, jaz.manager, thread.ID)
	jaz.queueUser(thread.ID, `{"text":"and then this context 950/1000"}`)
	jaz.queueUser(thread.ID, `{"action":"compact"}`)
	jaz.release()
	jaz.idle(thread.ID)
	prompts := jaz.prompts()
	followUp := slices.IndexFunc(prompts, func(prompt string) bool { return strings.Contains(prompt, "and then this") })
	compact := slices.IndexFunc(prompts, func(prompt string) bool { return strings.Contains(prompt, acp.CompactCommand) })
	if followUp < 0 || compact != followUp+1 || jaz.compacts() != 1 {
		t.Fatalf("prompts = %q, want one compact, after the queued message", prompts)
	}
}

func TestAQueuedCompactThatCannotStartDoesNotHoldUpTheUser(t *testing.T) {
	store, root := newTestStore(t)
	jaz := startJaz(t, testContext(t), store, root, map[string]string{})
	thread, err := jaz.manager.CreateSession(jaz.ctx, acp.SpawnRequest{Slug: "compact", Directory: root})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := jaz.manager.Send(jaz.ctx, acp.SendRequest{Session: thread.ID, Message: "withdraw compact until released", Completion: acp.CompletionAsync}); err != nil {
		t.Fatal(err)
	}
	waitForBlockingTool(t, jaz.ctx, jaz.manager, thread.ID)
	jaz.queueUser(thread.ID, `{"action":"compact"}`)
	jaz.queueUser(thread.ID, `{"text":"are you there"}`)

	jaz.release()
	jaz.idle(thread.ID)
	if jaz.promptsContaining("are you there") != 1 || jaz.compacts() != 0 {
		t.Fatalf("prompts = %q, want the user's message run after the compact failed", jaz.prompts())
	}
}
