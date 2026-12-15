package acp_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/acp"
	sessionsapi "github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/sessionview"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/transcript"
	"github.com/gluonfield/jaz/protocol"
)

func (p *jazProcess) chatHandler() http.Handler {
	history := sessionsapi.NewMessagesHandler(transcript.NewService(p.store, p.manager))
	p.server.Routes = server.Routes{{Pattern: "GET /v1/threads/{id}/messages", Handler: history}}
	return p.server.Handler()
}

func (p *jazProcess) chatHTTP() func(method, path, body string, status int) []byte {
	p.t.Helper()
	httpd := httptest.NewServer(p.chatHandler())
	p.t.Cleanup(httpd.Close)
	return func(method, path, body string, expected int) []byte {
		p.t.Helper()
		req, err := http.NewRequestWithContext(p.ctx, method, httpd.URL+path, strings.NewReader(body))
		if err != nil {
			p.t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		response, err := httpd.Client().Do(req)
		if err != nil {
			p.t.Fatal(err)
		}
		defer response.Body.Close()
		raw, err := io.ReadAll(response.Body)
		if err != nil || response.StatusCode != expected {
			p.t.Fatalf("%s %s = %d: %s (%v)", method, path, response.StatusCode, raw, err)
		}
		return raw
	}
}

func TestCanonicalBotSendIsVisibleBeforeAcknowledgement(t *testing.T) {
	for _, agent := range []string{acp.AgentCodex, acp.AgentAntigravity} {
		t.Run(agent, func(t *testing.T) {
			store, root := newTestStore(t)
			env := map[string]string{}
			var releaseSteer func()
			if agent == acp.AgentCodex {
				dir, release := held(t)
				releaseSteer = release
				env["JAZ_FAKE_ACP_NATIVE_STEERING"] = "1"
				env["JAZ_FAKE_ACP_NATIVE_STEER_HOLD"] = filepath.Join(dir, "hold")
			}
			jaz := startJazAgent(t, testContext(t), store, root, agent, env)
			bot := jaz.bot("Notes")
			request := jaz.chatHTTP()
			path := "/v1/threads/" + bot.ID
			var after int64
			check := func(text, key string, count int) {
				t.Helper()
				body := fmt.Sprintf(`{"text":%q,"client_request_id":%q}`, text, key)
				var sent protocol.TurnSubmission
				code, status := http.StatusCreated, "running"
				if key == "correction" && agent == acp.AgentCodex {
					code, status = http.StatusOK, "steered"
				}
				raw := request("POST", path+"/turns", body, code)
				if err := json.Unmarshal(raw, &sent); err != nil || sent.Queued || sent.Replayed || sent.Turn.ID == "" || sent.Turn.Status != status || sent.Turn.ClientRequestID != key {
					t.Fatalf("submit = %s (%v)", raw, err)
				}
				var history struct {
					Messages []sessionview.Message `json:"messages"`
					protocol.HistoryCursor
				}
				raw = request("GET", path+"/messages?limit=200", "", http.StatusOK)
				if err := json.Unmarshal(raw, &history); err != nil || history.ReplayCursor <= after || len(history.Messages) != count {
					t.Fatalf("history after %d = %s (%v)", after, raw, err)
				}
				last := history.Messages[count-1]
				if last.Role != "user" || last.ClientMessageID != key || !last.FromUser || last.Content != text {
					t.Fatalf("last message = %+v, want user input %s", last, key)
				}
				events := request("GET", fmt.Sprintf("%s/events?format=session&once=1&after_seq=%d", path, after), "", http.StatusOK)
				if !strings.Contains(string(events), "event: assistant\n") || strings.Contains(string(events), "event: queue_updated") {
					t.Fatalf("missing transcript refresh or queued bot input: %s", events)
				}
				var replay protocol.TurnSubmission
				raw = request("POST", path+"/turns", body, http.StatusOK)
				if err := json.Unmarshal(raw, &replay); err != nil || !replay.Replayed || replay.Queued || replay.Turn.ID != sent.Turn.ID || replay.Turn.ClientRequestID != key || !replay.Turn.CreatedAt.Equal(sent.Turn.CreatedAt) {
					t.Fatalf("replay = %s, original = %+v (%v)", raw, sent, err)
				}
				after = history.ReplayCursor
			}
			request("POST", path+"/turns", `{"text":"not sent","attachment_ids":["missing"],"client_request_id":"initial"}`, http.StatusBadRequest)
			check("work on the draft, block until cancelled", "initial", 1)
			waitForBlockingTool(t, jaz.ctx, jaz.manager, bot.ID)
			check("correct the label", "correction", 2)
			if releaseSteer != nil {
				releaseSteer()
			}
			jaz.idle(bot.ID)
			request("POST", path+"/turns", `{"text":"different","client_request_id":"correction"}`, http.StatusConflict)
			var methods []string
			for _, req := range readFakeACPRequests(t, filepath.Join(root, "requests.jsonl")) {
				switch req.Method {
				case "session/prompt", "_session/steering", "session/cancel":
					methods = append(methods, req.Method)
				}
			}
			want := []string{"session/prompt", "_session/steering"}
			if agent == acp.AgentAntigravity {
				want = []string{"session/prompt", "session/cancel", "session/prompt"}
			}
			if !slices.Equal(methods, want) || len(jaz.queued(bot.ID)) != 0 {
				t.Fatalf("handoff = %v, want %v with no queue", methods, want)
			}
		})
	}
}

func TestBotChatHasNoPublicQueue(t *testing.T) {
	store, root := newTestStore(t)
	jaz := startJaz(t, testContext(t), store, root, map[string]string{})
	bot := jaz.newBot("Notes")
	request := jaz.chatHTTP()
	path := "/v1/threads/" + bot.ID
	var snapshot protocol.Queue
	raw := request("GET", path+"/queue", "", http.StatusOK)
	if err := json.Unmarshal(raw, &snapshot); err != nil || snapshot.Revision == "" || snapshot.Queue == nil || snapshot.PendingSteers == nil || snapshot.AllowedActions == nil {
		t.Fatalf("invalid bot queue = %s (%v)", raw, err)
	}
	if len(snapshot.Queue)+len(snapshot.PendingSteers)+len(snapshot.AllowedActions) != 0 {
		t.Fatalf("bot exposes queue items or controls: %s", raw)
	}
	request("POST", path+"/queue", `{"op":"reorder","ids":[]}`, http.StatusConflict)
	request("POST", path+"/queue", `{"op":"append","message":{"text":"later"}}`, http.StatusConflict)
	for _, suffix := range []string{"/turns", "/steer", "/agent/input"} {
		request("POST", path+suffix, `{"mode":"queue","text":"later"}`, http.StatusConflict)
	}
}

func TestBotInputReceiptAcrossRoutes(t *testing.T) {
	store, root := newTestStore(t)
	jaz := startJaz(t, testContext(t), store, root, map[string]string{})
	bot := jaz.newBot("Dispatcher")
	request := jaz.chatHTTP()
	path := "/v1/threads/" + bot.ID
	request("POST", path+"/agent/input", `{"text":"read the list","client_request_id":"spoken"}`, http.StatusCreated)
	jaz.idle(bot.ID)
	request("POST", path+"/turns", `{"text":"different","client_request_id":"spoken"}`, http.StatusConflict)
	_, err := jaz.manager.Steer(jaz.ctx, acp.SteerRequest{
		Session: bot.ID, Message: "different", ClientRequestID: "spoken",
		Receipt: &storage.TurnReceipt{RequestID: "spoken", TurnID: "new-turn"},
	})
	if !errors.Is(err, storage.ErrTurnRequestConflict) {
		t.Fatalf("steer claimed another input's receipt: %v", err)
	}
	if len(jaz.prompts()) != 1 {
		t.Fatal("a conflicting input reached the agent")
	}
}

func TestBotTurnReplaysAfterRestartWithVoiceKey(t *testing.T) {
	store, root := newTestStore(t)
	jaz := startJaz(t, testContext(t), store, root, map[string]string{})
	bot := jaz.newBot("Dispatcher")
	path := "/v1/threads/" + bot.ID + "/turns"
	const voice = `"contexts":[{"type":"voice","id":"call","request_id":"answer"}]`
	const body = `{"text":"check the label","client_request_id":"initial",` + voice + `}`
	handler := jaz.server.Handler()
	replies := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() {
			reply := httptest.NewRecorder()
			handler.ServeHTTP(reply, httptest.NewRequest("POST", path, strings.NewReader(body)))
			replies <- reply
		}()
	}
	original, duplicate := <-replies, <-replies
	if original.Code == http.StatusOK {
		original, duplicate = duplicate, original
	}
	var first, retry protocol.TurnSubmission
	if err := json.Unmarshal(original.Body.Bytes(), &first); err != nil || original.Code != http.StatusCreated || first.Turn.ID == "" {
		t.Fatalf("first response = %d %s (%v)", original.Code, original.Body, err)
	}
	if err := json.Unmarshal(duplicate.Body.Bytes(), &retry); err != nil || duplicate.Code != http.StatusOK || !retry.Replayed || retry.Turn.ID != first.Turn.ID {
		t.Fatalf("concurrent retry = %d %s (%v), original %s", duplicate.Code, duplicate.Body, err, original.Body)
	}
	jaz.idle(bot.ID)
	jaz = jaz.reopen()
	request := jaz.chatHTTP()
	response := request("POST", path, `{"text":"check the label",`+voice+`}`, http.StatusOK)
	var replay protocol.TurnSubmission
	if err := json.Unmarshal(response, &replay); err != nil || !replay.Replayed || replay.Turn.ID != first.Turn.ID || replay.Turn.ClientRequestID != first.Turn.ClientRequestID || replay.Queued {
		t.Fatalf("voice retry = %s (%v), original %s", response, err, original.Body)
	}
	request("POST", path, `{"text":"changed",`+voice+`}`, http.StatusConflict)
	if jaz.promptsContaining("check the label") != 1 {
		t.Fatal("retry repeated the agent call")
	}
}
