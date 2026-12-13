package acp_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	sessionsapi "github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/server"
	"github.com/gluonfield/jaz/backend/internal/sessiongoal"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/transcript"
	"github.com/gluonfield/jaz/protocol"
)

func TestChatSendReplayAfterLostAcknowledgement(t *testing.T) {
	for _, test := range []struct{ name, source string }{{"bot", storage.SourceBot}, {"thread", ""}} {
		t.Run(test.name, func(t *testing.T) {
			store, root := newTestStore(t)
			jaz := startJaz(t, testContext(t), store, root, map[string]string{"JAZ_FAKE_ACP_UNIQUE_SESSION": "1"})
			thread, err := jaz.manager.CreateSession(jaz.ctx, acp.SpawnRequest{Slug: "receipt", SourceType: test.source, Directory: root})
			if err != nil {
				t.Fatal(err)
			}
			history := sessionsapi.NewMessagesHandler(transcript.NewService(store, jaz.manager))
			jaz.server.Routes = server.Routes{
				{Pattern: "GET /v1/sessions/{session}/messages", Handler: history},
				{Pattern: "GET /v1/threads/{id}/messages", Handler: http.HandlerFunc(history.CanonicalHistory)},
			}
			handler := jaz.server.Handler()
			const body = `{"message":"check the label","client_request_id":"label-send"}`
			send := func(ctx context.Context, w http.ResponseWriter) {
				req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/v1/sessions/"+thread.ID+"/messages:stream", strings.NewReader(body))
				handler.ServeHTTP(w, req)
			}
			client, disconnect := context.WithCancel(jaz.ctx)
			defer disconnect()
			lost := httptest.NewRecorder()
			send(client, disconnectedChatStream{ResponseRecorder: lost, disconnect: disconnect})
			if lost.Code != http.StatusOK || lost.Body.Len() != 0 || client.Err() == nil {
				t.Fatalf("disconnected stream = %d %q, context = %v", lost.Code, lost.Body, client.Err())
			}
			jaz.idle(thread.ID)
			retry := httptest.NewRecorder()
			send(jaz.ctx, retry)
			if retry.Code != http.StatusOK || !strings.Contains(retry.Body.String(), `"type":"accepted"`) {
				t.Fatalf("retry = %d %s", retry.Code, retry.Body)
			}
			if got := jaz.promptsContaining("check the label"); got != 1 {
				t.Fatalf("dispatched %d prompts for the same send", got)
			}
			for _, path := range []string{"/v1/sessions/", "/v1/threads/"} {
				response := httptest.NewRecorder()
				req := httptest.NewRequestWithContext(jaz.ctx, http.MethodGet, path+thread.ID+"/messages", nil)
				handler.ServeHTTP(response, req)
				var page struct {
					Messages []struct {
						Role            string `json:"role"`
						Content         string `json:"content"`
						FromUser        bool   `json:"from_user"`
						ClientMessageID string `json:"client_message_id"`
					} `json:"messages"`
				}
				if err := json.Unmarshal(response.Body.Bytes(), &page); response.Code != http.StatusOK || err != nil {
					t.Fatalf("history = %d %s (%v)", response.Code, response.Body, err)
				}
				if strings.Contains(response.Body.String(), `"type":"client_request"`) {
					t.Fatalf("history exposed the internal receipt block: %s", response.Body)
				}
				count := 0
				for _, message := range page.Messages {
					if message.Role == "user" && message.FromUser {
						count++
						if message.Content != "check the label" || message.ClientMessageID != "label-send" {
							t.Fatalf("unexpected user message: %+v", message)
						}
					}
				}
				if count != 1 {
					t.Fatalf("history contains %d user messages", count)
				}
			}
		})
	}
}

type disconnectedChatStream struct {
	*httptest.ResponseRecorder
	disconnect context.CancelFunc
}

func (w disconnectedChatStream) Write([]byte) (int, error) {
	w.disconnect()
	return 0, context.Canceled
}

func TestCanonicalQueuedSteerPersistsClientMessageID(t *testing.T) {
	jaz, id := nativeSteeringFixture(t, "")
	handler := jaz.server.Handler()
	post := func(path, body string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		request := httptest.NewRequestWithContext(jaz.ctx, http.MethodPost, "/v1/threads/"+id+path, strings.NewReader(body))
		handler.ServeHTTP(response, request)
		return response
	}
	queued := post("/turns", `{"mode":"queue","text":"apply correction","client_request_id":"queue-send"}`)
	var submission struct{ Turn storage.ThreadTurn }
	if err := json.Unmarshal(queued.Body.Bytes(), &submission); queued.Code != http.StatusAccepted || err != nil || submission.Turn.ID == "" {
		t.Fatalf("queue turn = %d %s (%v)", queued.Code, queued.Body, err)
	}
	steered := post("/queue", fmt.Sprintf(`{"op":"steer","id":%q}`, submission.Turn.ID))
	var snapshot protocol.Queue
	if err := json.Unmarshal(steered.Body.Bytes(), &snapshot); steered.Code != http.StatusAccepted || err != nil ||
		snapshot.Queue == nil || len(snapshot.Queue) != 0 || snapshot.PendingSteers == nil || snapshot.Revision == "" {
		t.Fatalf("steer = %d %s (%v)", steered.Code, steered.Body, err)
	}
	receipt := storage.InputMessageReceipts("queue-send", nil)
	settled, err := jaz.store.HasInputMessageReceipt(id, receipt)
	if err != nil || !settled || len(jaz.queued(id)) != 0 {
		t.Fatalf("steered input receipt = %v (%v), queue = %+v", settled, err, jaz.queued(id))
	}
}

func TestChatCommentsReachACPUserInputAndTranscript(t *testing.T) {
	for _, mode := range []struct {
		name, body, contextCapability string
		bot                           bool
	}{
		{"bot comment only", "", "1", true},
		{"bot with a body", "Check both", "1", true},
		{"thread comment only", "", "0", false},
		{"thread with a body", "Check both", "0", false},
	} {
		t.Run(mode.name, func(t *testing.T) {
			store, root := newTestStore(t)
			jaz := startJaz(t, testContext(t), store, root, map[string]string{"JAZ_FAKE_ACP_TURN_CONTEXT": mode.contextCapability})
			var id string
			if mode.bot {
				id = jaz.newBot("Review comments").ID
			} else {
				thread, err := jaz.manager.CreateSession(jaz.ctx, acp.SpawnRequest{Slug: "comment-thread", Directory: root})
				if err != nil {
					t.Fatal(err)
				}
				id = thread.ID
			}
			request := httptest.NewRequestWithContext(jaz.ctx, http.MethodPost, "/v1/sessions/"+id+"/messages:stream",
				strings.NewReader(fmt.Sprintf(`{"message":%q,"contexts":[
					{"type":"selection","text":"First excerpt","comment":"Explain priority"},
					{"type":"selection","text":"Second excerpt","comment":"Correct this step"},
					{"type":"reply","id":"m2","role":"assistant","text":"Earlier response"},
					{"type":"browser_annotation","browser_annotation":{"target":"Banner","comment":"Change the heading"}},
					{"type":"voice","id":"call","text":"Voice excerpt"}]}`, mode.body)))
			response := httptest.NewRecorder()
			jaz.server.Handler().ServeHTTP(response, request)
			if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"type":"accepted"`) || strings.Contains(response.Body.String(), `"type":"error"`) {
				t.Fatalf("send = %d %s", response.Code, response.Body.String())
			}
			for _, req := range readFakeACPRequests(t, filepath.Join(root, "requests.jsonl")) {
				if req.Method != "session/prompt" {
					continue
				}
				var wire struct {
					Prompt []struct{ Text string }
					Meta   json.RawMessage `json:"_meta"`
				}
				if err := json.Unmarshal(req.Params, &wire); err != nil {
					t.Fatal(err)
				}
				var texts []string
				for _, block := range wire.Prompt {
					texts = append(texts, block.Text)
				}
				for _, want := range []string{"First excerpt", "Explain priority", "Second excerpt", "Correct this step", "Earlier response", "Change the heading", "Voice excerpt"} {
					if !strings.Contains(strings.Join(texts, "\n"), want) || strings.Contains(string(wire.Meta), want) {
						t.Fatalf("%q missing from user input or present in metadata: %s", want, req.Params)
					}
				}
				if mode.body != "" && !slices.Contains(texts, mode.body) {
					t.Fatalf("missing user body: %s", req.Params)
				}
			}
			if jaz.promptsContaining("Correct this step") != 1 {
				t.Fatalf("expected one prompt with both comments: %q", jaz.prompts())
			}
			messages, err := store.LoadMessageRecords(id)
			if err != nil || len(messages) == 0 || messages[0].Content != mode.body {
				t.Fatalf("stored transcript = %+v, %v", messages, err)
			}
			var comments []string
			for _, block := range messages[0].Blocks {
				if block.Type == storage.BlockTypeQuote {
					comments = append(comments, block.Comment)
				}
			}
			if !slices.Equal(comments, []string{"Explain priority", "Correct this step"}) {
				t.Fatalf("saved comments = %q", comments)
			}
		})
	}
}

func TestChatSendInterruptsWhenAgentCannotSteer(t *testing.T) {
	t.Run("agent without steering", func(t *testing.T) {
		testChatInterrupt(t, acp.AgentAntigravity, map[string]string{}, false)
	})
	t.Run("plan needs a new turn", func(t *testing.T) {
		testChatInterrupt(t, acp.AgentCodex, map[string]string{
			"JAZ_FAKE_ACP_NATIVE_STEERING": "1",
			"JAZ_FAKE_ACP_PLAN_CONFIG":     "1",
			"JAZ_FAKE_ACP_SET_CONFIG":      "1",
		}, true)
	})
}

func testChatInterrupt(t *testing.T, agent string, env map[string]string, plan bool) {
	t.Helper()
	store, root := newTestStore(t)
	jaz := startJazAgent(t, testContext(t), store, root, agent, env)
	jaz.server.Workspace = root
	thread, err := jaz.manager.CreateSession(jaz.ctx, acp.SpawnRequest{Slug: "chat", Directory: root})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := jaz.manager.Send(jaz.ctx, acp.SendRequest{Session: thread.ID, Message: "work on the original request, block until cancelled", GoalRequested: true}); err != nil {
		t.Fatal(err)
	}
	waitForBlockingTool(t, jaz.ctx, jaz.manager, thread.ID)
	if _, err := sessiongoal.New(store, jaz.events).Create(jaz.ctx, thread.ID, sessiongoal.CreateInput{Objective: "Explain the deployment questions"}); err != nil {
		t.Fatal(err)
	}
	nativeSession := jaz.session(thread.ID).RuntimeRef.SessionID
	jaz.queueUser(thread.ID, `{"text":"do this later"}`)
	handler := jaz.server.Handler()
	path := "/v1/sessions/" + thread.ID
	attachment := uploadChatTestScreenshot(t, handler, path, "questions.png")

	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, path+"/messages:stream", strings.NewReader(`{"message":"explain the questions until released","contexts":[{"type":"selection","text":"the deployment question"}],"attachment_ids":["`+attachment.ID+`"],"plan_requested":`+strconv.FormatBool(plan)+`}`))
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"type":"accepted"`) || strings.Contains(response.Body.String(), `"type":"error"`) {
		t.Fatalf("send = %d %s", response.Code, response.Body.String())
	}
	stored := jaz.session(thread.ID)
	if stored.Turn == nil || stored.Turn.PlanRequested != plan || stored.RuntimeRef.SessionID != nativeSession || len(stored.QueuedMessages) != 1 || stored.QueuedMessages[0].Text != "do this later" {
		t.Fatalf("Send now should resume the same thread ahead of the queue: %+v, prompts = %q", stored, jaz.prompts())
	}
	if stored.Goal == nil || stored.Goal.Objective != "Explain the deployment questions" {
		t.Fatalf("replacing the turn cleared its goal: %+v", stored.Goal)
	}
	jaz.eventually("follow-up delivered", func() bool { return jaz.promptsContaining("explain the questions") == 1 })
	requests, err := os.ReadFile(filepath.Join(root, "requests.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	cancel := bytes.Index(requests, []byte(`"method":"session/cancel"`))
	if cancel < 0 || cancel > bytes.Index(requests, []byte("explain the questions")) || jaz.promptsContaining("do this later") != 0 {
		t.Fatalf("ACP did not cancel the current turn first: %s", requests)
	}
	if err := jaz.manager.ClearGoal(jaz.ctx, thread.ID); err != nil {
		t.Fatal(err)
	}
	jaz.release()
	jaz.idle(thread.ID)
	prompt := jaz.promptWith("explain the questions")
	if len(jaz.prompts()) != 3 || !strings.Contains(prompt, "the deployment question") || !strings.Contains(prompt, attachment.ID+"-questions.png") || jaz.promptsContaining("do this later") != 1 {
		t.Fatalf("follow-up payload or delivery count changed: %q", jaz.prompts())
	}
}

func uploadChatTestScreenshot(t *testing.T, handler http.Handler, path, filename string) storage.Attachment {
	t.Helper()
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	part, err := form.CreateFormFile("file", filename)
	if err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(part, image.NewRGBA(image.Rect(0, 0, 1, 1))); err != nil {
		t.Fatal(err)
	}
	if err := form.Close(); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodPost, path+"/attachments", &body)
	request.Header.Set("Content-Type", form.FormDataContentType())
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	var attachment storage.Attachment
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &attachment) != nil || attachment.ID == "" {
		t.Fatalf("upload = %d %s", response.Code, response.Body.String())
	}
	return attachment
}

func TestChatSendInterruptsUnsupportedProviderRetry(t *testing.T) {
	acp.SetProviderRetryDelays(t, time.Hour)
	store, root := newTestStore(t)
	jaz := startJazAgent(t, testContext(t), store, root, acp.AgentAntigravity, failingProvider(root))
	thread, err := jaz.manager.CreateSession(jaz.ctx, acp.SpawnRequest{Slug: "chat", Directory: root})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := jaz.manager.Send(jaz.ctx, acp.SendRequest{Session: thread.ID, Message: "obsolete request provider fails 1 disconnected"}); err != nil {
		t.Fatal(err)
	}
	jaz.eventually("the provider retry waiting", func() bool { return strings.Contains(jaz.status(thread.ID).Error, "Retrying in") })
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/v1/sessions/"+thread.ID+"/messages:stream", strings.NewReader(`{"message":"new request"}`))
	done := make(chan struct{})
	go func() {
		defer close(done)
		jaz.server.Handler().ServeHTTP(response, request)
	}()
	select {
	case <-done:
	case <-jaz.ctx.Done():
		t.Fatal("Send now waited for the unsupported provider to retry")
	}
	if !strings.Contains(response.Body.String(), `"type":"accepted"`) || strings.Contains(response.Body.String(), `"type":"error"`) {
		t.Fatalf("Send now = %s", response.Body.String())
	}
	jaz.idle(thread.ID)
	if jaz.promptsContaining("new request") != 1 || jaz.promptsContaining(continuation) != 0 {
		t.Fatalf("Send now should replace the retry: %q", jaz.prompts())
	}
}

func TestBotChatPendingSendIsNotAcknowledgedAcrossRestart(t *testing.T) {
	jaz := startFailingJaz(t, time.Hour)
	bot := jaz.newBot("Dispatcher")
	if _, err := jaz.manager.Send(jaz.ctx, acp.SendRequest{Session: bot.ID, Message: "plan the trip provider fails 1 overloaded", FromUser: true}); err != nil {
		t.Fatal(err)
	}
	jaz.eventually("the bot waiting to retry", func() bool { return strings.Contains(jaz.status(bot.ID).Error, "Retrying in") })
	admitted := make(chan struct{})
	jaz.manager.ThreadStarted = func(storage.Session, string) { close(admitted) }
	response := httptest.NewRecorder()
	client, disconnect := context.WithCancel(jaz.ctx)
	request := httptest.NewRequest(http.MethodPost, "/v1/threads/"+bot.ID+"/turns", strings.NewReader(`{"text":"an unacknowledged follow-up","client_request_id":"unconfirmed"}`)).WithContext(client)
	finished := make(chan struct{})
	go func() {
		jaz.server.Handler().ServeHTTP(response, request)
		close(finished)
	}()
	select {
	case <-admitted:
	case <-finished:
		t.Fatalf("Send bypassed live admission: %s", response.Body.String())
	case <-jaz.ctx.Done():
		t.Fatal("Send did not reach the runtime")
	}
	disconnect()
	jaz.manager.Close()
	select {
	case <-finished:
	case <-jaz.ctx.Done():
		t.Fatal("Send did not fail when its backend stopped")
	}
	if response.Code < http.StatusBadRequest {
		t.Fatalf("unreceived input was acknowledged: %d %s", response.Code, response.Body.String())
	}
	jaz = jaz.restart(nil)
	if _, found, err := jaz.store.LoadTurnReceipt(bot.ID, "unconfirmed"); err != nil || found {
		t.Fatalf("unreceived input has a durable receipt: %v (%v)", found, err)
	}
	jaz.idle(bot.ID)
	messages, err := jaz.store.LoadMessageRecords(bot.ID)
	if err != nil || len(messages) != 1 || len(jaz.session(bot.ID).QueuedMessages) != 0 || jaz.promptsContaining("an unacknowledged follow-up") != 0 {
		t.Fatalf("restart replayed unacknowledged input: messages=%+v, error=%v, prompts=%q", messages, err, jaz.prompts())
	}
}

func TestChatSendGeneratesItsTitleOnce(t *testing.T) {
	store, root := newTestStore(t)
	jaz := startJaz(t, testContext(t), store, root, map[string]string{"JAZ_FAKE_ACP_UNIQUE_SESSION": "1"})
	jaz.manager.ThreadStarted = jaz.server.TitleThread
	thread, err := jaz.manager.CreateSession(jaz.ctx, acp.SpawnRequest{Slug: "untitled", Directory: root})
	if err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/v1/sessions/"+thread.ID+"/messages:stream", strings.NewReader(`{"message":"repair generated thread names"}`))
	jaz.server.Handler().ServeHTTP(response, request)
	if !strings.Contains(response.Body.String(), `"type":"accepted"`) {
		t.Fatalf("Send = %s", response.Body.String())
	}
	jaz.eventually("the generated title", func() bool { return jaz.session(thread.ID).TitleLocked })
	if jaz.promptsContaining("Write a concise 2-6 word display title") != 1 || jaz.promptsContaining("\"text\":\"repair generated thread names\"") != 1 {
		t.Fatalf("Send duplicated its first prompt or title: %q", jaz.prompts())
	}
}

func TestBotChatSendDuringProviderRetryReachesLiveInput(t *testing.T) {
	acp.SetProviderRetryDelays(t, time.Hour)
	store, root := newTestStore(t)
	env := failingProvider(root)
	env["JAZ_FAKE_ACP_NATIVE_STEERING"] = "1"
	env["JAZ_FAKE_ACP_UNIQUE_SESSION"] = "1"
	jaz := startJaz(t, testContext(t), store, root, env)
	bot := jaz.newBot("Dispatcher")
	if _, err := jaz.manager.Send(jaz.ctx, acp.SendRequest{Session: bot.ID, Message: "plan the trip provider fails 1 overloaded", FromUser: true}); err != nil {
		t.Fatal(err)
	}
	jaz.eventually("the bot waiting to retry", func() bool { return strings.Contains(jaz.status(bot.ID).Error, "Retrying in") })
	admitted := make(chan string, 2)
	jaz.manager.ThreadStarted = func(session storage.Session, message string) {
		if session.ID == bot.ID {
			admitted <- message
		}
	}
	post := func(payload string) (*httptest.ResponseRecorder, <-chan struct{}) {
		response := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, "/v1/sessions/"+bot.ID+"/messages:stream", strings.NewReader(payload))
		finished := make(chan struct{})
		go func() {
			jaz.server.Handler().ServeHTTP(response, request)
			close(finished)
		}()
		return response, finished
	}

	response, finished := post(`{"message":"also book the hotel","contexts":[{"type":"selection","text":"near the station"}]}`)
	select {
	case <-admitted:
	case <-finished:
		t.Fatalf("Send did not reach live admission: %s", response.Body.String())
	case <-jaz.ctx.Done():
		t.Fatal("Send did not reach the runtime")
	}
	second, secondFinished := post(`{"message":"then check the train"}`)
	select {
	case <-finished:
		t.Fatalf("Send finished before the bot could receive the message: %s", response.Body.String())
	case <-admitted:
		t.Fatal("the later message overtook pending input")
	case <-time.After(100 * time.Millisecond):
	}
	if queued := jaz.session(bot.ID).QueuedMessages; len(queued) != 0 {
		t.Fatalf("ordinary Send queued input: %+v", queued)
	}
	other := jaz.newBot("Other")
	otherResponse := httptest.NewRecorder()
	otherRequest := httptest.NewRequest(http.MethodPost, "/v1/sessions/"+other.ID+"/messages:stream", strings.NewReader(`{"message":"check the weather"}`))
	jaz.server.Handler().ServeHTTP(otherResponse, otherRequest)
	if !strings.Contains(otherResponse.Body.String(), `"type":"accepted"`) {
		t.Fatalf("pending input blocked another bot: %s", otherResponse.Body.String())
	}
	if _, err := jaz.manager.Cancel(jaz.ctx, bot.ID); err != nil {
		t.Fatal(err)
	}
	for i, done := range []<-chan struct{}{finished, secondFinished} {
		select {
		case <-done:
		case <-jaz.ctx.Done():
			t.Fatal("Send did not continue after the turn ended")
		}
		if body := []*httptest.ResponseRecorder{response, second}[i].Body.String(); !strings.Contains(body, `"type":"accepted"`) || strings.Contains(body, `"type":"error"`) {
			t.Fatalf("Send = %s", body)
		}
	}
	jaz.idle(bot.ID)
	if jaz.promptsContaining("also book the hotel") != 1 || !strings.Contains(jaz.promptWith("also book the hotel"), "near the station") {
		t.Fatalf("input lost or duplicated: %q", jaz.prompts())
	}
	jaz = jaz.restart(nil)
	messages, err := jaz.store.LoadMessageRecords(bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	var received []string
	for _, message := range messages {
		if message.Role == "user" && message.FromUser {
			received = append(received, message.Content)
		}
	}
	requests, err := os.ReadFile(filepath.Join(jaz.root, "requests.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(received, "|") != "plan the trip provider fails 1 overloaded|also book the hotel|then check the train" || len(jaz.session(bot.ID).QueuedMessages) != 0 || strings.Count(string(requests), "also book the hotel") != 1 || strings.Count(string(requests), "then check the train") != 1 {
		t.Fatalf("restart changed accepted input: messages=%+v, requests=%s", messages, requests)
	}
}
