package acp_test

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"slices"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/sessionview"
	"github.com/gluonfield/jaz/protocol"
)

func TestCanonicalSendSteersAheadOfExplicitQueue(t *testing.T) {
	jaz, id := nativeSteeringFixture(t, "")
	request := jaz.chatHTTP()
	path := "/v1/threads/" + id
	var waiting protocol.TurnSubmission
	raw := request("POST", path+"/turns", `{"mode":"queue","text":"wait for completion","client_request_id":"later"}`, http.StatusAccepted)
	if err := json.Unmarshal(raw, &waiting); err != nil || !waiting.Queued || waiting.Turn.ClientRequestID != "later" {
		t.Fatalf("explicit queue = %s (%v)", raw, err)
	}

	const prompt = `{"mode":"steer","text":"correct the label","client_request_id":"correction"}`
	var sent protocol.TurnSubmission
	raw = request("POST", path+"/turns", prompt, http.StatusCreated)
	if err := json.Unmarshal(raw, &sent); err != nil || sent.Queued || sent.Replayed || sent.Turn.ClientRequestID != "correction" || sent.Turn.ID == "" {
		t.Fatalf("send = %s (%v)", raw, err)
	}
	jaz.idle(id)
	var replay protocol.TurnSubmission
	raw = request("POST", path+"/turns", prompt, http.StatusOK)
	if err := json.Unmarshal(raw, &replay); err != nil || !replay.Replayed || replay.Queued || replay.Turn.ID != sent.Turn.ID {
		t.Fatalf("replay = %s (%v)", raw, err)
	}
	request("POST", path+"/turns", `{"mode":"steer","text":"different","client_request_id":"correction"}`, http.StatusConflict)
	var methods []string
	for _, req := range readFakeACPRequests(t, filepath.Join(jaz.root, "requests.jsonl")) {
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
	if !slices.Equal(keys, []string{"correction", "later"}) {
		t.Fatalf("saved user messages = %q", keys)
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
	path := "/v1/threads/" + thread.ID + "/turns"
	request("POST", path, `{"mode":"steer","text":"block until cancelled","client_request_id":"start"}`, http.StatusCreated)
	waitForBlockingTool(t, jaz.ctx, jaz.manager, thread.ID)
	raw := request("POST", path, `{"mode":"steer","text":"after","client_request_id":"followup"}`, http.StatusAccepted)
	var sent protocol.TurnSubmission
	if err := json.Unmarshal(raw, &sent); err != nil || !sent.Queued || len(jaz.queued(thread.ID)) != 1 || jaz.status(thread.ID).State != acp.StateRunning {
		t.Fatalf("unsupported follow-up = %s (%v)", raw, err)
	}
	jaz.cancel(thread.ID)
}
