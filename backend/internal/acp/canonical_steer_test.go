package acp_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/provider"
	"github.com/gluonfield/jaz/backend/internal/sessionview"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/protocol/protocoltest"
)

func TestCanonicalSendSteersAheadOfExplicitQueue(t *testing.T) {
	jaz, id := nativeSteeringFixture(t, "")
	request := jaz.chatHTTP()
	path := "/v1/threads/" + id
	request("POST", path+"/turns", protocoltest.EmptyReply, http.StatusBadRequest)
	var waiting protocol.TurnSubmission
	raw := request("POST", path+"/turns", protocoltest.Queue, http.StatusAccepted)
	if err := json.Unmarshal(raw, &waiting); err != nil || !waiting.Queued || waiting.Turn.ClientRequestID != "later" {
		t.Fatalf("explicit queue = %s (%v)", raw, err)
	}

	var sent protocol.TurnSubmission
	raw = request("POST", path+"/turns", protocoltest.Steer, http.StatusCreated)
	if err := json.Unmarshal(raw, &sent); err != nil || sent.Queued || sent.Replayed || sent.Turn.ClientRequestID != "change" || sent.Turn.ID == "" {
		t.Fatalf("send = %s (%v)", raw, err)
	}
	jaz.idle(id)
	var replay protocol.TurnSubmission
	raw = request("POST", path+"/turns", protocoltest.Retry, http.StatusOK)
	if err := json.Unmarshal(raw, &replay); err != nil || !replay.Replayed || replay.Queued || replay.Turn.ID != sent.Turn.ID {
		t.Fatalf("replay = %s (%v)", raw, err)
	}
	request("POST", path+"/turns", protocoltest.Conflict, http.StatusConflict)
	var methods []string
	for _, req := range readFakeACPRequests(t, filepath.Join(jaz.root, "requests.jsonl")) {
		if req.Method == "_session/steering" {
			type block struct{ Type, Text string }
			var params struct{ Prompt []block }
			want := []block{{"text", protocoltest.SteerText}, {"text", protocoltest.SteerContext}}
			if err := json.Unmarshal(req.Params, &params); err != nil || !slices.Equal(params.Prompt, want) {
				t.Fatalf("wrong native steer: %s (%v)", req.Params, err)
			}
		}
		switch req.Method {
		case "session/prompt", "_session/steering", "session/cancel":
			methods = append(methods, req.Method)
		}
	}
	if !slices.Equal(methods, []string{"session/prompt", "_session/steering", "session/prompt"}) {
		t.Fatalf("provider calls = %v", methods)
	}
	var history struct {
		Messages []sessionview.Message `json:"messages"`
	}
	if err := json.Unmarshal(request("GET", path+"/messages", "", http.StatusOK), &history); err != nil {
		t.Fatal(err)
	}
	var keys []string
	for _, message := range history.Messages {
		if message.FromUser && message.ClientMessageID != "" {
			keys = append(keys, message.ClientMessageID)
		}
	}
	if !slices.Equal(keys, []string{"change", "later"}) {
		t.Fatalf("saved user messages = %q", keys)
	}
	events := request("GET", path+"/events?format=session&once=1", "", http.StatusOK)
	if updates := strings.Count(string(events), "event: queue_updated"); updates != 1 {
		t.Fatalf("expected one event for explicit Queue only, got %d", updates)
	}
}

func TestCanonicalSendWaitsWhenSteeringUnsupported(t *testing.T) {
	store, root := newTestStore(t)
	jaz := startJazAgent(t, testContext(t), store, root, acp.AgentAntigravity, map[string]string{})
	thread, err := jaz.manager.CreateSession(jaz.ctx, acp.SpawnRequest{Slug: "unsupported", Directory: root})
	if err != nil {
		t.Fatal(err)
	}
	request := jaz.chatHTTP()
	path := "/v1/threads/" + thread.ID
	request("POST", path+"/turns", `{"text":"block until cancelled","client_request_id":"start"}`, http.StatusCreated)
	waitForBlockingTool(t, jaz.ctx, jaz.manager, thread.ID)
	check := func(want ...string) {
		t.Helper()
		events := request("GET", path+"/events?format=session&once=1", "", http.StatusOK)
		if strings.Contains(string(events), "event: queue_updated") {
			t.Error("Send published a queue update")
		}
		var queue protocol.Queue
		if err := json.Unmarshal(request("GET", path+"/queue", "", http.StatusOK), &queue); err != nil || len(queue.Queue) != 0 || len(queue.PendingSteers) != 0 {
			t.Fatalf("public queue = %+v (%v)", queue, err)
		}
		var history struct {
			Messages []sessionview.Message `json:"messages"`
			Session  sessionview.Response  `json:"session"`
		}
		if err := json.Unmarshal(request("GET", path+"/messages?limit=200", "", http.StatusOK), &history); err != nil {
			t.Fatal(err)
		}
		if len(history.Session.QueuedMessages) != 0 || history.Session.PendingSteer != nil {
			t.Fatal("Send appeared in history queue metadata")
		}
		var keys []string
		for _, message := range history.Messages {
			if message.FromUser {
				keys = append(keys, message.ClientMessageID)
			}
		}
		if !slices.Equal(keys, want) {
			t.Fatalf("transcript = %q, want %q", keys, want)
		}
	}
	check("start")
	const followup = `{"mode":"steer","text":"first follow-up, block until cancelled","client_request_id":"followup"}`
	raw := request("POST", path+"/turns", followup, http.StatusAccepted)
	var sent protocol.TurnSubmission
	if err := json.Unmarshal(raw, &sent); err != nil || sent.Queued || len(jaz.queued(thread.ID)) != 1 || jaz.status(thread.ID).State != acp.StateRunning {
		t.Fatalf("unsupported follow-up = %s (%v)", raw, err)
	}
	var retry protocol.TurnSubmission
	asQueue := strings.Replace(followup, `"steer"`, `"queue"`, 1)
	if err := json.Unmarshal(request("POST", path+"/turns", asQueue, http.StatusOK), &retry); err != nil || !retry.Replayed || retry.Queued || retry.Turn.ID != sent.Turn.ID {
		t.Fatalf("retry = %+v (%v)", retry, err)
	}
	check("start", "followup")
	request("POST", path+"/turns", `{"mode":"steer","text":"second follow-up","client_request_id":"second"}`, http.StatusAccepted)
	check("start", "followup", "second")
	request("POST", path+"/queue", fmt.Sprintf(`{"op":"delete","id":%q}`, sent.Turn.ID), http.StatusNotFound)
	checkAgent := func(want ...string) {
		t.Helper()
		records, err := store.LoadMessages(thread.ID)
		if err != nil {
			t.Fatal(err)
		}
		var users []string
		for _, record := range records {
			if provider.MessageRole(record) == "user" {
				users = append(users, provider.MessageContent(record))
			}
		}
		if !slices.Equal(users, want) {
			t.Fatalf("agent transcript = %q, want %q", users, want)
		}
	}
	checkAgent("block until cancelled")
	jaz.cancel(thread.ID)
	jaz.eventually("first follow-up reaches the agent", func() bool { return jaz.promptsContaining("first follow-up") == 1 })
	checkAgent("block until cancelled", "first follow-up, block until cancelled")
	check("start", "followup", "second")
	jaz.cancel(thread.ID)
	jaz.eventually("second follow-up reaches the agent", func() bool { return jaz.promptsContaining("second follow-up") == 1 })
	jaz.idle(thread.ID)
	check("start", "followup", "second")
	checkAgent("block until cancelled", "first follow-up, block until cancelled", "second follow-up")
}

func TestCanonicalSendResumesAfterAdmissionBeforeAgentStartup(t *testing.T) {
	t.Run("waiting", func(t *testing.T) { resumePendingSend(t, false) })
	t.Run("claimed", func(t *testing.T) { resumePendingSend(t, true) })
}

func resumePendingSend(t *testing.T, claim bool) {
	store, root := newTestStore(t)
	jaz := startJaz(t, testContext(t), store, root, map[string]string{})
	thread, err := jaz.manager.CreateSession(jaz.ctx, acp.SpawnRequest{Slug: "restart", Title: "Saved thread", Directory: root})
	if err != nil {
		t.Fatal(err)
	}
	jaz.server.ACP = nil
	request := jaz.chatHTTP()
	path := "/v1/threads/" + thread.ID
	const body = `{"text":"resume this pending send","client_request_id":"resume"}`
	var accepted protocol.TurnSubmission
	if err := json.Unmarshal(request("POST", path+"/turns", body, http.StatusAccepted), &accepted); err != nil || accepted.Queued || accepted.Turn.Status != "submitted" {
		t.Fatalf("pending send = %+v (%v)", accepted, err)
	}
	var before struct {
		Messages []sessionview.Message `json:"messages"`
		protocol.HistoryCursor
	}
	if err := json.Unmarshal(request("GET", path+"/messages?limit=1", "", http.StatusOK), &before); err != nil || len(before.Messages) != 1 || before.Messages[0].ClientMessageID != "resume" {
		t.Fatalf("pending history = %+v (%v)", before, err)
	}
	if claim {
		if err := store.ClaimQueuedTurn(thread, jaz.queued(thread.ID)[0]); err != nil {
			t.Fatal(err)
		}
	}
	if seen, err := store.HasAgentTranscript(thread.ID); err != nil || seen {
		t.Fatalf("pending send became agent history before dispatch = %t (%v)", seen, err)
	}
	jaz = jaz.reopen()
	jaz.eventually("admitted send dispatched once", func() bool { return jaz.promptsContaining("resume this pending send") == 1 })
	jaz.idle(thread.ID)
	request = jaz.chatHTTP()
	var replay protocol.TurnSubmission
	if err := json.Unmarshal(request("POST", path+"/turns", body, http.StatusOK), &replay); err != nil || replay.Queued || !replay.Replayed || replay.Turn.ID != accepted.Turn.ID {
		t.Fatalf("retry = %+v (%v)", replay, err)
	}
	cursor := fmt.Sprintf("/messages?after_seq=%d&history_revision=%d", before.ServerHead, before.HistoryRevision)
	if delta := request("GET", path+cursor, "", http.StatusOK); strings.Contains(string(delta), `"client_message_id":"resume"`) {
		t.Fatalf("dispatch duplicated the user message in history: %s", delta)
	}
	if seen, err := jaz.store.HasAgentTranscript(thread.ID); err != nil || !seen {
		t.Fatalf("provider history after dispatch = %t (%v)", seen, err)
	}
	if calls := jaz.promptsContaining("resume this pending send"); calls != 1 {
		t.Fatalf("dispatched pending send %d times", calls)
	}
}
