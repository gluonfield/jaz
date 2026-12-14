package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	sessionsapi "github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionlock"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/transcript"
	"github.com/gluonfield/jaz/protocol"
)

func canonicalRequest(handler http.Handler, method, path, body string) *httptest.ResponseRecorder {
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(method, path, strings.NewReader(body)))
	return response
}

func TestCanonicalThreadMutationsUpdateLocalStateAndRemoveHistory(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	bus := sessionevents.New()
	s := &Server{Store: store, Events: bus, Locks: sessionlock.New(), Projects: projects.New(runtimefiles.New(root), store, bus)}
	thread, err := store.CreateSession(storage.CreateSession{Title: "Before"})
	if err != nil {
		t.Fatal(err)
	}
	project, err := s.Projects.Create(t.Context(), projects.Project{Name: "Filed"})
	if err != nil {
		t.Fatal(err)
	}
	path := "/v1/threads/" + thread.ID
	handler := s.Handler()
	request := func(method, suffix, body string, want int) *httptest.ResponseRecorder {
		t.Helper()
		got := canonicalRequest(handler, method, path+suffix, body)
		if got.Code != want {
			t.Fatalf("%s %s: %d %s, want %d", method, suffix, got.Code, got.Body, want)
		}
		return got
	}
	request("PATCH", "", `{"title":"Invalid","space_id":"invalid"}`, 400)
	if got, err := store.LoadSession(thread.ID); err != nil || got.Title != "Before" {
		t.Fatalf("invalid patch changed title: %+v %v", got, err)
	}
	request("PATCH", "", fmt.Sprintf(`{"title":" After ","space_id":%q}`, project.ID), 200)
	request("PATCH", "", `{"title":"Renamed"}`, 200)
	if got, err := store.LoadSession(thread.ID); err != nil || got.Title != "Renamed" || got.SpaceID != project.ID || !got.ManualTitle {
		t.Fatalf("updated thread = %+v %v", got, err)
	}
	request("POST", "/steer", `{"mode":"queue","text":"queued from steer"}`, 202)
	if got := request("GET", "/queue", "", 200); !strings.Contains(got.Body.String(), "queued from steer") {
		t.Fatalf("steer queue = %s", got.Body)
	}
	if err := store.AppendMessageRecords(thread.ID, storage.Message{Role: "assistant", Content: "Answer"}); err != nil {
		t.Fatal(err)
	}
	var state storage.ThreadUserState
	got := request("PUT", "/user-state", `{"pinned":true,"unread":false,"last_read_seq":7}`, 200)
	if err := json.Unmarshal(got.Body.Bytes(), &state); err != nil || !state.Pinned || state.LastReadSeq != 7 || state.Unread {
		t.Fatalf("user state = %s (%v)", got.Body, err)
	}
	got = request("PUT", "/user-state", `{"pinned":false,"last_read_seq":1}`, 200)
	if err := json.Unmarshal(got.Body.Bytes(), &state); err != nil || state.Pinned || state.LastReadSeq != 7 {
		t.Fatalf("read cursor regressed = %s (%v)", got.Body, err)
	}
	request("DELETE", "", "", 200)
	request("GET", "", "", 404)
	if messages, err := store.LoadMessageRecords(thread.ID); err != nil || len(messages) != 0 {
		t.Fatalf("deleted thread retained messages: %v (%v)", messages, err)
	}
}

func TestCanonicalHistoryPagesAndResumesAcrossHiddenEvents(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	session, err := store.CreateSession(storage.CreateSession{})
	if err != nil {
		t.Fatal(err)
	}
	appendEvent := func(typ string) {
		t.Helper()
		if err := store.AppendSessionEvents(session.ID, sessionevents.Event{Type: typ}); err != nil {
			t.Fatal(err)
		}
	}
	appendEvent(sessionevents.TypeSession)
	if err := store.AppendMessageRecords(session.ID, storage.Message{Role: "user", Content: "first message"}); err != nil {
		t.Fatal(err)
	}
	appendEvent(sessionevents.TypeVoiceDiagnostic)

	messages := sessionsapi.NewMessagesHandler(transcript.NewService(store, noLiveTranscript{}))
	handler := (&Server{Store: store, Events: sessionevents.New(), Routes: Routes{
		{Pattern: "GET /v1/threads/{id}/messages", Handler: http.HandlerFunc(messages.CanonicalHistory)},
		{Pattern: "GET /v1/sessions/{session}/messages", Handler: messages},
	}}).Handler()
	path := "/v1/threads/" + session.ID
	type historyPage struct {
		Messages []storage.Message     `json:"messages"`
		Events   []sessionevents.Event `json:"events"`
		Oldest   int64                 `json:"oldest_seq"`
		Head     int64                 `json:"server_head_seq"`
		Cursor   int64                 `json:"replay_cursor"`
		Earlier  bool                  `json:"has_earlier"`
	}
	getPage := func(query string) historyPage {
		t.Helper()
		response := canonicalRequest(handler, "GET", path+"/messages"+query, "")
		var page historyPage
		if err := json.Unmarshal(response.Body.Bytes(), &page); response.Code != 200 || err != nil {
			t.Fatalf("history %s = %d %s (%v)", query, response.Code, response.Body, err)
		}
		return page
	}
	latest := getPage("?limit=2")
	if len(latest.Messages) != 1 || latest.Messages[0].Content != "first message" || len(latest.Events) != 0 ||
		latest.Events == nil || !latest.Earlier || latest.Oldest >= latest.Cursor || latest.Cursor != latest.Head {
		t.Fatalf("latest page = %+v", latest)
	}
	empty := getPage("?before_seq=1&limit=2")
	if empty.Oldest != 0 || empty.Cursor != 0 || empty.Head != latest.Head || empty.Messages == nil {
		t.Fatalf("empty page = %+v", empty)
	}
	appendEvent(sessionevents.TypeSession)
	older := getPage(fmt.Sprintf("?before_seq=%d&limit=2", latest.Oldest))
	if older.Earlier || len(older.Events) != 1 || older.Head <= latest.Head || older.Cursor >= latest.Oldest {
		t.Fatalf("older page = %+v", older)
	}
	req := httptest.NewRequest("GET", path+"/events?format=session&once=1&after_seq=0", nil)
	req.Header.Set("Origin", "http://localhost:5173")
	req.Header.Set("Last-Event-ID", fmt.Sprint(latest.Cursor))
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, req)
	if got := response.Header().Get("X-Jaz-Swarm"); got != "false" {
		t.Fatalf("stream advertised swarm availability %q for an ordinary thread", got)
	}
	if !strings.Contains(response.Header().Get("Access-Control-Expose-Headers"), "X-Jaz-Swarm") {
		t.Fatal("browser cannot read swarm availability")
	}
	if response.Code != 200 || strings.Count(response.Body.String(), "event: session") != 1 ||
		!strings.Contains(response.Body.String(), fmt.Sprintf("id: %d\n", older.Head)) {
		t.Fatalf("replay = %d %s", response.Code, response.Body)
	}
	for _, query := range []string{"?limit=1001", "?limit=0", "?before_seq=0", "?before_seq=x"} {
		if response := canonicalRequest(handler, "GET", path+"/messages"+query, ""); response.Code != 400 {
			t.Fatalf("invalid query %s returned %d", query, response.Code)
		}
	}
	legacy := canonicalRequest(handler, "GET", "/v1/sessions/"+session.ID+"/messages", "")
	if legacy.Code != 200 || strings.Contains(legacy.Body.String(), "replay_cursor") || !strings.Contains(legacy.Body.String(), "first message") {
		t.Fatalf("legacy history = %d %s", legacy.Code, legacy.Body)
	}
}

func TestCanonicalOpeningTurnIsAtomicAndReplayable(t *testing.T) {
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	manager := acp.NewManager(store, acp.Config{
		Root: root, Workspace: filepath.Join(root, "workspaces", "default"),
		Agents: map[string]acp.AgentConfig{acp.AgentClaude: {Command: "/bin/sh", Args: []string{"-c", "cat >/dev/null"}, Model: "opus"}},
	}, nil)
	defer manager.Close()
	projectService := projects.New(runtimefiles.New(t.TempDir()), store, sessionevents.New())
	project, err := projectService.Create(t.Context(), projects.Project{Name: "Openings"})
	if err != nil {
		t.Fatal(err)
	}
	handler := (&Server{Store: store, ACP: manager, Projects: projectService, Locks: sessionlock.New()}).Handler()
	body := fmt.Sprintf(`{"agent":"claude","title":"Start here","space_id":%q,"idempotency_key":"creation","client_message_id":"msg01","initial_message":{"text":"Open this conversation"}}`, project.ID)
	type receipt struct {
		ID      string `json:"id"`
		Opening string `json:"opening_turn_id"`
		SpaceID string `json:"space_id"`
	}
	responses := make([]*httptest.ResponseRecorder, 4)
	var requests sync.WaitGroup
	for i := range responses {
		requests.Go(func() {
			responses[i] = canonicalRequest(handler, "POST", "/v1/threads", body)
		})
	}
	requests.Wait()
	var expected receipt
	created := 0
	for _, response := range responses {
		if response.Code == 201 {
			created++
		} else if response.Code != 200 {
			t.Fatalf("create = %d %s", response.Code, response.Body)
		}
		var actual receipt
		if err := json.Unmarshal(response.Body.Bytes(), &actual); err != nil || actual.ID == "" || actual.Opening == "" || actual.SpaceID != project.ID {
			t.Fatalf("create response = %s (%v)", response.Body, err)
		}
		if expected == (receipt{}) {
			expected = actual
		} else if expected != actual {
			t.Fatalf("receipt changed: %+v vs %+v", expected, actual)
		}
	}
	if created != 1 {
		t.Fatalf("created %d threads, want one", created)
	}
	sessions, err := store.ListSessions(storage.SessionFilter{})
	if err != nil || len(sessions) != 1 || sessions[0].RuntimeRef.Cwd == "" || sessions[0].SpaceID != project.ID {
		t.Fatalf("sessions = %+v (%v)", sessions, err)
	}
	saved, err := store.LoadSession(expected.ID)
	if err != nil || saved.Turn == nil || saved.Turn.PendingMessage == nil || saved.Turn.PendingMessage.ID != expected.Opening {
		t.Fatalf("opening turn not claimed once: %+v (%v)", saved.Turn, err)
	}
	retry := canonicalRequest(handler, "POST", "/v1/threads/"+expected.ID+"/turns", `{"client_request_id":"msg01","text":"Open this conversation"}`)
	var receiptTurn protocol.TurnSubmission
	if retry.Code != 200 || json.Unmarshal(retry.Body.Bytes(), &receiptTurn) != nil || !receiptTurn.Replayed || receiptTurn.Turn.ID != expected.Opening {
		t.Fatalf("opening retry = %d %s", retry.Code, retry.Body)
	}
	records, err := store.LoadMessageRecords(expected.ID)
	if err != nil || len(records) != 1 || records[0].Content != "Open this conversation" || !records[0].FromUser {
		t.Fatalf("opening transcript = %+v (%v)", records, err)
	}
	if seen, err := store.HasAgentTranscript(expected.ID); err != nil || seen {
		t.Fatalf("unstarted opening counted as provider history: %t (%v)", seen, err)
	}
	if provider, err := store.LoadMessages(expected.ID); err != nil || len(provider) != 0 {
		t.Fatalf("opening leaked into unstarted provider history: %+v (%v)", provider, err)
	}
	for _, response := range responses {
		if strings.Contains(response.Body.String(), "queued_messages") {
			t.Fatalf("opening leaked to public queue: %s", response.Body)
		}
	}
	reordered := fmt.Sprintf(`{"initial_message":{"text":"Open this conversation"},"client_message_id":"msg01","idempotency_key":"creation","title":"Start here","space_id":%q,"agent":"claude"}`, project.ID)
	if response := canonicalRequest(handler, "POST", "/v1/threads", reordered); response.Code != 200 {
		t.Fatalf("identical request = %d %s", response.Code, response.Body)
	}
	changed := strings.Replace(body, "Open this conversation", "Other opening", 1)
	if response := canonicalRequest(handler, "POST", "/v1/threads", changed); response.Code != 409 {
		t.Fatalf("changed request = %d %s", response.Code, response.Body)
	}
}

func TestCanonicalQueueMutatesPersistedWaitingTurns(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	session, err := store.CreateSession(storage.CreateSession{Title: "Running"})
	if err != nil {
		t.Fatal(err)
	}
	srv := &Server{Store: store, Events: sessionevents.New(), Locks: sessionlock.New()}
	handler := srv.Handler()
	path := "/v1/threads/" + session.ID
	post := func(suffix, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		res := canonicalRequest(handler, "POST", path+suffix, body)
		if res.Code != status {
			t.Fatalf("%s %s = %d %s", suffix, body, res.Code, res.Body)
		}
		return res
	}
	post("/turns", `{"client_request_id":"file","text":"bad","attachment_ids":["other-session-file"]}`, 400)
	post("/steer", `{"text":"bad","attachment_ids":["other-session-file"]}`, 400)
	const firstTurn = `{"mode":"queue","text":"first","client_request_id":"m1"}`
	first := post("/turns", firstTurn, 202)
	var submitted struct {
		Turn   storage.ThreadTurn `json:"turn"`
		Queued bool               `json:"queued"`
	}
	if err := json.Unmarshal(first.Body.Bytes(), &submitted); err != nil || !submitted.Queued || submitted.Turn.ID == "" {
		t.Fatalf("submission = %s (%v)", first.Body, err)
	}
	replayed := post("/turns", `{"text":"first","client_request_id":"m1"}`, 200)
	if !strings.Contains(replayed.Body.String(), submitted.Turn.ID) || !strings.Contains(replayed.Body.String(), `"replayed":true`) || !strings.Contains(replayed.Body.String(), `"queued":true`) {
		t.Fatalf("replayed submission = %s", replayed.Body)
	}
	post("/turns", `{"text":"different","client_request_id":"m1"}`, 409)
	post("/turns", `{"mode":"queue","text":"second"}`, 202)
	sent := post("/turns", `{"text":"send first","client_request_id":"send"}`, 202)
	var accepted protocol.TurnSubmission
	if err := json.Unmarshal(sent.Body.Bytes(), &accepted); err != nil {
		t.Fatal(err)
	}
	retry := post("/agent/input", `{"message":"send first","client_request_id":"send"}`, 200)
	var replay protocol.TurnSubmission
	if err := json.Unmarshal(retry.Body.Bytes(), &replay); err != nil || !replay.Replayed || replay.Queued || replay.Turn.Status != "submitted" || replay.Turn.ID != accepted.Turn.ID {
		t.Fatalf("agent input replay of a waiting send = %s (%v)", retry.Body, err)
	}
	post("/turns", `{"mode":"steer","text":"send next","client_request_id":"next"}`, 202)
	type queueResponse = protocol.Queue
	read := func(res *httptest.ResponseRecorder) queueResponse {
		t.Helper()
		var q queueResponse
		if err := json.Unmarshal(res.Body.Bytes(), &q); err != nil {
			t.Fatal(err)
		}
		return q
	}
	q := read(canonicalRequest(handler, "GET", path+"/queue", ""))
	if len(q.Queue) != 2 {
		t.Fatalf("non-queue messages leaked into queue: %+v", q.Queue)
	}
	one, two := q.Queue[0].ID, q.Queue[1].ID
	if one != submitted.Turn.ID || q.Queue[0].ClientRequestID != "m1" {
		t.Fatalf("queue = %+v", q)
	}
	post("/queue", fmt.Sprintf(`{"op":"reorder","ids":[%q,%q]}`, one, one), 409)
	q = read(post("/queue", fmt.Sprintf(`{"op":"steer","id":%q}`, one), 200))
	if q.Revision == "" || slices.Contains(q.AllowedActions, "steer") || len(q.Queue) != 2 || q.Queue[0].ID != one {
		t.Fatalf("unavailable steer must leave the queue intact: %+v", q)
	}
	post("/queue", fmt.Sprintf(`{"op":"reorder","ids":[%q,%q]}`, two, one), 200)
	q = read(post("/queue", fmt.Sprintf(`{"op":"edit","id":%q,"message":{"text":"edited"}}`, two), 200))
	if q.Queue[0].ID != two || q.Queue[0].Message.Text != "edited" || q.Queue[1].ID != one {
		t.Fatalf("edited queue = %+v", q)
	}
	post("/queue", fmt.Sprintf(`{"op":"delete","id":%q}`, one), 200)
	post("/queue", fmt.Sprintf(`{"op":"delete","id":%q}`, one), 404)
	replayed = post("/turns", firstTurn, 200)
	if !strings.Contains(replayed.Body.String(), submitted.Turn.ID) || !strings.Contains(replayed.Body.String(), `"queued":false`) {
		t.Fatalf("replay after removal = %s", replayed.Body)
	}
	q = read(canonicalRequest(handler, "GET", path+"/queue", ""))
	if len(q.Queue) != 1 || q.Queue[0].ID != two || q.Queue[0].Message.Text != "edited" {
		t.Fatalf("persisted queue = %+v", q)
	}
	_, next, claimed, err := srv.claimNextTurn(session.ID)
	if err != nil || !claimed || next == nil || next.ClientRequestID != "send" {
		t.Fatalf("expected FIFO Send before edited Queue, got %+v (%v)", next, err)
	}
}

func TestCanonicalQueueKeepsPromptWhenLiveSteerBecomesUnavailable(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	session, err := store.CreateSession(storage.CreateSession{Runtime: storage.RuntimeACP})
	if err != nil {
		t.Fatal(err)
	}
	agent := &fakeACPManager{
		job: acp.Job{ID: session.ID, State: acp.StateRunning}, steerSupported: true,
	}
	agent.onSteer = func() {
		agent.mu.Lock()
		defer agent.mu.Unlock()
		agent.steerSupported = false
	}
	handler := (&Server{Store: store, ACP: agent, Events: sessionevents.New(), Locks: sessionlock.New()}).Handler()
	path := "/v1/threads/" + session.ID
	if res := canonicalRequest(handler, http.MethodPost, path+"/turns", `{"mode":"queue","text":"wait for the agent"}`); res.Code != http.StatusAccepted {
		t.Fatalf("append = %d %s", res.Code, res.Body)
	}
	res := canonicalRequest(handler, http.MethodGet, path+"/queue", "")
	var active protocol.Queue
	if err := json.Unmarshal(res.Body.Bytes(), &active); err != nil || !slices.Contains(active.AllowedActions, "steer") || len(active.Queue) != 1 {
		t.Fatalf("active queue = %d %s (%v)", res.Code, res.Body, err)
	}
	steer := fmt.Sprintf(`{"op":"steer","id":%q}`, active.Queue[0].ID)
	res = canonicalRequest(handler, http.MethodPost, path+"/queue", steer)
	if err := json.Unmarshal(res.Body.Bytes(), &active); err != nil || res.Code != http.StatusOK || slices.Contains(active.AllowedActions, "steer") || len(active.Queue) != 1 {
		t.Fatalf("missed live steer = %d %s", res.Code, res.Body)
	}
	saved, err := store.LoadSession(session.ID)
	if err != nil || len(saved.QueuedMessages) != 1 || saved.QueuedMessages[0].ID != active.Queue[0].ID {
		t.Fatalf("persisted queue = %+v (%v)", saved.QueuedMessages, err)
	}
	before := saved.QueuedMessages
	after := slices.Clone(before)
	after[0].Text = "edited while steering"
	agent.steerSupported = true
	agent.steerErr = storage.ErrQueueChanged
	agent.onSteer = func() {
		if err := store.SaveSessionQueue(session.ID, storage.QueueUpdate{Before: before, After: after}); err != nil {
			t.Fatal(err)
		}
	}
	res = canonicalRequest(handler, http.MethodPost, path+"/queue", steer)
	if err := json.Unmarshal(res.Body.Bytes(), &active); err != nil || res.Code != http.StatusOK || len(active.Queue) != 1 || active.Queue[0].Message.Text != after[0].Text {
		t.Fatalf("concurrently edited queue = %d %s (%v)", res.Code, res.Body, err)
	}
}

func TestCanonicalSendLosesSteeringDuringAdmission(t *testing.T) {
	for _, ending := range []string{acp.StateRunning, acp.StateIdle} {
		t.Run(ending, func(t *testing.T) {
			store, err := sqlitestore.New(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			defer store.Close()
			session, err := store.CreateSession(storage.CreateSession{Runtime: storage.RuntimeACP, Title: "In progress"})
			if err != nil {
				t.Fatal(err)
			}
			agent := &fakeACPManager{job: acp.Job{ID: session.ID, State: acp.StateRunning}, steerSupported: true}
			if err := store.StartSessionTurn(session.ID, storage.Turn{ID: "first"}); err != nil {
				t.Fatal(err)
			}
			agent.onSteer = func() {
				if ending == acp.StateIdle {
					if err := store.FinishSessionTurn(session.ID, storage.StatusIdle, "", time.Now(), nil); err != nil {
						t.Error(err)
					}
				}
				agent.mu.Lock()
				defer agent.mu.Unlock()
				agent.steerSupported = false
				agent.job.State = ending
			}
			handler := (&Server{Store: store, ACP: agent, Events: sessionevents.New(), Locks: sessionlock.New()}).Handler()
			path := "/v1/threads/" + session.ID + "/turns"
			const followup = `{"mode":"steer","text":"still send","client_request_id":"late"}`
			res := canonicalRequest(handler, http.MethodPost, path, followup)
			queued := ending == acp.StateRunning
			status := http.StatusAccepted
			if !queued {
				status = http.StatusCreated
				waitForACPSend(t, agent, "still send")
			}
			var accepted protocol.TurnSubmission
			if err := json.Unmarshal(res.Body.Bytes(), &accepted); err != nil || res.Code != status || accepted.Queued {
				t.Fatalf("steering became unavailable = %d %s", res.Code, res.Body)
			}
			res = canonicalRequest(handler, http.MethodPost, path, followup)
			var retry protocol.TurnSubmission
			if err := json.Unmarshal(res.Body.Bytes(), &retry); err != nil || res.Code != http.StatusOK || !retry.Replayed || retry.Queued || retry.Turn.ID != accepted.Turn.ID {
				t.Fatalf("retry after fallback = %d %s", res.Code, res.Body)
			}
		})
	}
}

func TestCanonicalFiniteReplayDrainsMultipleBoundedBatches(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	session, err := store.CreateSession(storage.CreateSession{})
	if err != nil {
		t.Fatal(err)
	}
	var events []sessionevents.Event
	for i := range 150 {
		events = append(events, sessionevents.Event{Type: "checkpoint", Content: fmt.Sprint(i)})
	}
	if err := store.AppendSessionEvents(session.ID, events...); err != nil {
		t.Fatal(err)
	}
	head, err := store.CanonicalEventHead(t.Context(), session.ID)
	if err != nil {
		t.Fatal(err)
	}
	batch, end, err := store.LoadCanonicalEvents(t.Context(), session.ID, 0, head)
	if err != nil || len(batch) >= len(events) || end <= 0 || end >= head {
		t.Fatalf("unbounded or invalid first replay batch: %d/%d, %d/%d (%v)", len(batch), len(events), end, head, err)
	}
	handler := (&Server{Store: store, Events: sessionevents.New()}).Handler()
	path := "/v1/threads/" + session.ID + "/events?format=session&once=1"
	response := canonicalRequest(handler, "GET", path, "")
	if response.Code != 200 || strings.Count(response.Body.String(), "event: checkpoint") != len(events) ||
		!strings.Contains(response.Body.String(), fmt.Sprintf("id: %d\n", head)) {
		t.Fatalf("finite replay = %d (%d frames)", response.Code, strings.Count(response.Body.String(), "event: checkpoint"))
	}
}

func TestCanonicalEventsReplaySignalsMissedMessages(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	session, err := store.CreateSession(storage.CreateSession{})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.AppendMessageRecords(session.ID, storage.Message{Role: "user", Content: "first"}); err != nil {
		t.Fatal(err)
	}
	headBefore, err := store.CanonicalEventHead(t.Context(), session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.AppendMessageRecords(session.ID, storage.Message{Role: "user", Content: "arrived while disconnected"}); err != nil {
		t.Fatal(err)
	}
	handler := (&Server{Store: store, Events: sessionevents.New()}).Handler()
	path := fmt.Sprintf("/v1/threads/%s/events?format=session&once=1&after_seq=%d", session.ID, headBefore)
	response := canonicalRequest(handler, "GET", path, "")
	if response.Code != 200 || !strings.Contains(response.Body.String(), "event: assistant") {
		t.Fatalf("expected replay after missed message to emit refresh event, got %d %s", response.Code, response.Body)
	}
}

func TestCanonicalHistoryAndResumeKeepProjectionKeyForUnannotatedRun(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	session, err := store.CreateSession(storage.CreateSession{})
	if err != nil {
		t.Fatal(err)
	}
	messages := sessionsapi.NewMessagesHandler(transcript.NewService(store, noLiveTranscript{}))
	handler := (&Server{Store: store, Events: sessionevents.New(), Routes: Routes{
		{Pattern: "GET /v1/threads/{id}/messages", Handler: http.HandlerFunc(messages.CanonicalHistory)},
	}}).Handler()
	thread := "/v1/threads/" + session.ID
	write := func(content string) {
		t.Helper()
		event := sessionevents.Event{
			Type:    sessionevents.TypeACPMessage,
			Content: content,
			ACP:     &sessionevents.ACPEvent{ID: session.ID, TextRunID: "test-run"},
		}
		if err := store.AppendSessionEvents(session.ID, event); err != nil {
			t.Fatal(err)
		}
	}
	load := func(query string) (historyPage struct {
		protocol.HistoryCursor
		Events []protocol.SessionEvent `json:"events"`
	}) {
		t.Helper()
		response := canonicalRequest(handler, http.MethodGet, thread+"/messages"+query, "")
		if err := json.Unmarshal(response.Body.Bytes(), &historyPage); response.Code != http.StatusOK || err != nil {
			t.Fatalf("read history %s: %d %s (%v)", query, response.Code, response.Body, err)
		}
		return
	}

	if err := store.AppendMessageRecords(session.ID, storage.Message{Role: "user", Content: "prompt"}); err != nil {
		t.Fatal(err)
	}
	write("First ")
	first := load("")
	if len(first.Events) != 1 || first.Events[0].ProjectionKey == "" {
		t.Fatalf("initial history = %+v", first)
	}
	key := first.Events[0].ProjectionKey
	write("and second")
	check := func(event protocol.SessionEvent) {
		t.Helper()
		if event.ProjectionKey != key || event.ProjectionOp != protocol.ProjectionAppend || event.Content != "and second" {
			t.Fatalf("resumed event = %+v, want append to %q", event, key)
		}
	}
	delta := load(fmt.Sprintf("?after_seq=%d&history_revision=%d", first.ReplayCursor, first.HistoryRevision))
	if len(delta.Events) != 1 {
		t.Fatalf("history delta = %+v", delta)
	}
	check(delta.Events[0])
	bounded := load("?limit=1")
	if len(bounded.Events) != 1 || !bounded.HasEarlier {
		t.Fatalf("bounded history = %+v", bounded)
	}
	check(bounded.Events[0])
	response := canonicalRequest(handler, http.MethodGet, fmt.Sprintf("%s/events?once=1&after_seq=%d", thread, first.ReplayCursor), "")
	var resumed protocol.SessionEvent
	_, data, ok := strings.Cut(response.Body.String(), "data: ")
	if err := json.Unmarshal([]byte(data), &resumed); response.Code != http.StatusOK || !ok || err != nil {
		t.Fatalf("resume stream = %d %s (%v)", response.Code, response.Body, err)
	}
	check(resumed)
	result, err := store.CompactNextSessionEvents(t.Context())
	if err != nil || result.Removed != 1 || !result.Complete {
		t.Fatalf("compact run: %+v (%v)", result, err)
	}
	compacted := load("")
	if len(compacted.Events) != 1 || compacted.Events[0].ProjectionKey != key ||
		compacted.Events[0].Content != "First and second" || compacted.HistoryRevision <= first.HistoryRevision {
		t.Fatalf("compacted history = %+v, want full text at key %q and advanced revision", compacted, key)
	}
}

func TestCanonicalVoiceAgentInputModesAndPlanMode(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	session, err := store.CreateSession(storage.CreateSession{
		Runtime: storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{
			Type: storage.RuntimeACP, Agent: acp.AgentCodex,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	fake := &fakeACPManager{job: acp.Job{ID: session.ID, State: acp.StateRunning}, steerSupported: true}
	if err := store.StartSessionTurn(session.ID, storage.Turn{PlanRequested: true}); err != nil {
		t.Fatal(err)
	}
	srv := &Server{Store: store, ACP: fake, Events: sessionevents.New(), Locks: sessionlock.New()}
	handler := srv.Handler()
	path := "/v1/threads/" + session.ID + "/agent/input"

	// 1. Default mode steers running plan-mode turn without cancelling.
	res := canonicalRequest(handler, http.MethodPost, path, `{"message":"Include rollback notes","contexts":[{"type":"voice","id":"call-1","request_id":"r1"}]}`)
	if res.Code != http.StatusOK || fake.steered.Message != "Include rollback notes" || fake.steered.PlanRequested || fake.cancelled {
		t.Fatalf("default steer = %d %s (steered=%+v cancelled=%v)", res.Code, res.Body.String(), fake.steered, fake.cancelled)
	}

	// 2. Unsupported steering returns 501 without cancelling or queueing.
	fake.steerSupported = false
	unsupported := canonicalRequest(handler, http.MethodPost, path, `{"message":"Check again"}`)
	if unsupported.Code != http.StatusNotImplemented || fake.cancelled {
		t.Fatalf("unsupported steer = %d %s (cancelled=%v)", unsupported.Code, unsupported.Body.String(), fake.cancelled)
	}
	fake.steerSupported = true

	// 3. Explicit mode="queue" enqueues behind the active turn and replays idempotently on voice context key.
	queueBody := `{"message":"Apply after plan","mode":"queue","contexts":[{"type":"voice","id":"call-1","request_id":"r2"}]}`
	res = canonicalRequest(handler, http.MethodPost, path, queueBody)
	if res.Code != http.StatusAccepted || !strings.Contains(res.Body.String(), `"queued":true`) {
		t.Fatalf("queue mode = %d %s", res.Code, res.Body.String())
	}
	replay := canonicalRequest(handler, http.MethodPost, path, queueBody)
	if replay.Code != http.StatusOK || !strings.Contains(replay.Body.String(), `"replayed":true`) {
		t.Fatalf("queue replay = %d %s", replay.Code, replay.Body.String())
	}
	explicitQueueReplay := canonicalRequest(handler, http.MethodPost, path, `{"message":"Apply after plan","mode":"queue","client_request_id":"explicit-local-q","contexts":[{"type":"voice","id":"call-1","request_id":"r2"}]}`)
	if explicitQueueReplay.Code != http.StatusOK || !strings.Contains(explicitQueueReplay.Body.String(), `"replayed":true`) {
		t.Fatalf("explicit client_request_id queue replay must match existing voiceKey receipt = %d %s", explicitQueueReplay.Code, explicitQueueReplay.Body.String())
	}
	// Reverse direction: queue with explicit client_request_id + voice context, then retry with ONLY voice context.
	explicitFirst := canonicalRequest(handler, http.MethodPost, path, `{"message":"Second queued step","mode":"queue","client_request_id":"explicit-first","contexts":[{"type":"voice","id":"call-1","request_id":"r3"}]}`)
	if explicitFirst.Code != http.StatusAccepted || !strings.Contains(explicitFirst.Body.String(), `"queued":true`) {
		t.Fatalf("explicit-first queue = %d %s", explicitFirst.Code, explicitFirst.Body.String())
	}
	voiceOnlyRetry := canonicalRequest(handler, http.MethodPost, path, `{"message":"Second queued step","mode":"queue","contexts":[{"type":"voice","id":"call-1","request_id":"r3"}]}`)
	if voiceOnlyRetry.Code != http.StatusOK || !strings.Contains(voiceOnlyRetry.Body.String(), `"replayed":true`) {
		t.Fatalf("voice-only retry of explicit-id queued item must replay without double-queueing = %d %s", voiceOnlyRetry.Code, voiceOnlyRetry.Body.String())
	}
	voiceOnlySteerRetry := canonicalRequest(handler, http.MethodPost, path, `{"message":"Second queued step","contexts":[{"type":"voice","id":"call-1","request_id":"r3"}]}`)
	if voiceOnlySteerRetry.Code != http.StatusOK || !strings.Contains(voiceOnlySteerRetry.Body.String(), `"replayed":true`) {
		t.Fatalf("voice-only steer retry of explicit-id queued item must replay = %d %s", voiceOnlySteerRetry.Code, voiceOnlySteerRetry.Body.String())
	}
	// Fingerprint conflict checks on queued voiceKey and fallback voiceKey receipts must return 409.
	conflictVoiceOnly := canonicalRequest(handler, http.MethodPost, path, `{"message":"Tampered queued step","mode":"queue","contexts":[{"type":"voice","id":"call-1","request_id":"r3"}]}`)
	if conflictVoiceOnly.Code != http.StatusConflict {
		t.Fatalf("conflicting voice-only retry of queued item must return 409, got %d %s", conflictVoiceOnly.Code, conflictVoiceOnly.Body.String())
	}
	conflictExplicitOnVoice := canonicalRequest(handler, http.MethodPost, path, `{"message":"Tampered r2 step","mode":"queue","client_request_id":"explicit-conflict-r2","contexts":[{"type":"voice","id":"call-1","request_id":"r2"}]}`)
	if conflictExplicitOnVoice.Code != http.StatusConflict {
		t.Fatalf("conflicting explicit-id retry of voiceKey queued item must return 409, got %d %s", conflictExplicitOnVoice.Code, conflictExplicitOnVoice.Body.String())
	}
	// After the queued item is removed from the queue, the persisted voiceKey TurnReceipt must still reject conflicting payloads.
	loadedSession, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SaveSessionQueue(session.ID, storage.QueueUpdate{Before: loadedSession.QueuedMessages, After: nil}); err != nil {
		t.Fatal(err)
	}
	conflictAfterDequeue := canonicalRequest(handler, http.MethodPost, path, `{"message":"Tampered after dequeue","mode":"queue","client_request_id":"explicit-after-dequeue","contexts":[{"type":"voice","id":"call-1","request_id":"r2"}]}`)
	if conflictAfterDequeue.Code != http.StatusConflict {
		t.Fatalf("conflicting retry matching persisted fallback voiceKey receipt must return 409, got %d %s", conflictAfterDequeue.Code, conflictAfterDequeue.Body.String())
	}
	// Re-queue r2 so subsequent cross-mode replay assertion continues cleanly.
	requeueR2 := canonicalRequest(handler, http.MethodPost, path, queueBody)
	if requeueR2.Code != http.StatusOK || !strings.Contains(requeueR2.Body.String(), `"replayed":true`) {
		t.Fatalf("matching replay of persisted fallback voiceKey receipt must return 200 replayed, got %d %s", requeueR2.Code, requeueR2.Body.String())
	}
	// Cross-mode retry of a queued voice receipt resolves BEFORE steer/interrupt dispatch (no 501, no cancel).
	fake.steerSupported = false
	crossModeReplay := canonicalRequest(handler, http.MethodPost, path, `{"message":"Apply after plan","contexts":[{"type":"voice","id":"call-1","request_id":"r2"}]}`)
	if crossModeReplay.Code != http.StatusOK || !strings.Contains(crossModeReplay.Body.String(), `"replayed":true`) || fake.cancelled {
		t.Fatalf("cross-mode queue receipt replay = %d %s (cancelled=%v)", crossModeReplay.Code, crossModeReplay.Body.String(), fake.cancelled)
	}
	fake.steerSupported = true

	// Durable voice message receipt also replays before mode="queue" can enqueue a duplicate.
	if err := store.StartSessionTurn(session.ID, storage.Turn{PlanRequested: true}, storage.UserMessageRecord("Already admitted", []storage.MessageContext{{Type: storage.ContextTypeVoice, ID: "call-1", RequestID: "r-msg"}}, nil)); err != nil {
		t.Fatal(err)
	}
	msgReplay := canonicalRequest(handler, http.MethodPost, path, `{"message":"Already admitted","mode":"queue","contexts":[{"type":"voice","id":"call-1","request_id":"r-msg"}]}`)
	if msgReplay.Code != http.StatusOK || !strings.Contains(msgReplay.Body.String(), `"replayed":true`) {
		t.Fatalf("voice message receipt replay = %d %s", msgReplay.Code, msgReplay.Body.String())
	}

	// 4. Invalid mode returns 400.
	bad := canonicalRequest(handler, http.MethodPost, path, `{"message":"Bad","mode":"bogus"}`)
	if bad.Code != http.StatusBadRequest {
		t.Fatalf("invalid mode = %d %s", bad.Code, bad.Body.String())
	}

	// 5. Explicit mode="interrupt" cancels the active turn and dispatches the new turn with plan_requested forwarded.
	res = canonicalRequest(handler, http.MethodPost, path, `{"message":"Interrupt and replan","mode":"interrupt","plan_requested":true}`)
	if res.Code != http.StatusOK || !fake.cancelled || fake.sent.Message != "Interrupt and replan" || !fake.sent.PlanRequested {
		t.Fatalf("interrupt mode = %d %s (cancelled=%v sent=%+v)", res.Code, res.Body.String(), fake.cancelled, fake.sent)
	}

	// 6. Local /v1/threads/{id}/steer deduplicates retries by client_request_id instead of steering twice.
	steerPath := "/v1/threads/" + session.ID + "/steer"
	fake.steered = acp.SteerRequest{}
	steerFirst := canonicalRequest(handler, http.MethodPost, steerPath, `{"text":"Live steer once","client_request_id":"canonical-steer-1"}`)
	if steerFirst.Code != http.StatusAccepted || fake.steered.ClientRequestID != "canonical-steer-1" {
		t.Fatalf("first /steer = %d %s (steered=%+v)", steerFirst.Code, steerFirst.Body.String(), fake.steered)
	}
	steerMsg := storage.UserMessageRecord("Live steer once", nil, nil)
	steerMsg.Blocks = append(steerMsg.Blocks, storage.Block{Type: storage.BlockTypeClientRequest, RequestID: "canonical-steer-1"})
	if err := store.StartSessionTurn(session.ID, storage.Turn{}, steerMsg); err != nil {
		t.Fatal(err)
	}
	fake.steered = acp.SteerRequest{}
	steerRetry := canonicalRequest(handler, http.MethodPost, steerPath, `{"text":"Live steer once","client_request_id":"canonical-steer-1"}`)
	if steerRetry.Code != http.StatusOK || !strings.Contains(steerRetry.Body.String(), `"replayed":true`) || fake.steered.Message != "" {
		t.Fatalf("retry of /steer must replay without calling ACP.Steer twice: %d %s (steered=%+v)", steerRetry.Code, steerRetry.Body.String(), fake.steered)
	}

	// 7. Releasing promptAdmissionKey after /steer drains queued work if the active turn finished
	// while /steer held the lock (whose completion TryLock had to bail out).
	if err := store.SaveSessionQueue(session.ID, storage.QueueUpdate{
		After: []storage.QueuedMessage{{ID: "q-drain-after-steer", Text: "Queued follow-up to drain"}},
	}); err != nil {
		t.Fatal(err)
	}
	fake.mu.Lock()
	fake.sent = acp.SendRequest{}
	fake.job.State = acp.StateRunning
	fake.steerErr = acp.ErrSteeringUnsupported
	fake.onSteer = func() {
		// Active turn completes while /steer holds promptAdmissionKey; completion callback's
		// TryLock cannot acquire the lock, so /steer's unlock-then-drain must drain the queue.
		fake.mu.Lock()
		fake.job.State = acp.StateIdle
		fake.mu.Unlock()
		if err := store.FinishSessionTurn(session.ID, storage.StatusIdle, "", time.Now().UTC(), nil); err != nil {
			t.Errorf("finish turn during steer: %v", err)
		}
		if started := srv.drainQueueSoon(session.ID); started != "" {
			t.Errorf("drainQueueSoon while promptAdmissionKey is held should not start queued turn, got %q", started)
		}
	}
	fake.mu.Unlock()
	drainResp := canonicalRequest(handler, http.MethodPost, steerPath, `{"text":"Late steer as turn ends"}`)
	fake.mu.Lock()
	fake.onSteer = nil
	fake.steerErr = nil
	fake.mu.Unlock()
	if drainResp.Code != http.StatusConflict {
		t.Fatalf("late steer = %d %s", drainResp.Code, drainResp.Body.String())
	}
	deadline := time.Now().Add(2 * time.Second)
	var drainedMsg string
	for time.Now().Before(deadline) {
		fake.mu.Lock()
		drainedMsg = fake.sent.Message
		fake.mu.Unlock()
		if drainedMsg == "Queued follow-up to drain" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if drainedMsg != "Queued follow-up to drain" {
		t.Fatalf("expected /steer unlock-then-drain to start queued follow-up, got sent=%q", drainedMsg)
	}
}

type stubModeBBridge struct {
	CloudBridge
	cloudLocalTurnBridge
}

func (stubModeBBridge) ActiveWorkspaceID() string {
	return "ws-cloud"
}

func (stubModeBBridge) UsesLocalAgent(context.Context, string, string) (bool, error) {
	return true, nil
}

func (stubModeBBridge) StartLocalTurn(_ context.Context, _, _ string, req cloudsync.StartLocalTurnRequest) (cloudsync.StartLocalTurnResponse, int, error) {
	if req.ClaimNext {
		return protocol.LocalTurnLease{}, http.StatusOK, nil
	}
	return cloudsync.StartLocalTurnResponse{
		Turn:       cloudsync.LocalTurn{ID: "turn-" + req.ClientRequestID, Status: "running"},
		TurnEpoch:  1,
		LeaseUntil: time.Now().Add(time.Minute),
	}, http.StatusCreated, nil
}

func (stubModeBBridge) AppendLocalTurnEvents(_ context.Context, _ cloudsync.LocalTurnRef, _ []protocol.LocalTurnEvent) (time.Time, error) {
	return time.Now().Add(time.Minute), nil
}

func (stubModeBBridge) CompleteLocalTurn(_ context.Context, _ cloudsync.LocalTurnRef, _ protocol.CompleteLocalTurnRequest) error {
	return nil
}

func TestModeBIdleStartForwardsClientRequestIDAndReplaysDuringLaterTurn(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	const workspace, cloudThreadID = "ws-cloud", "thr-modeb-idle-id"
	runner, err := store.CreateSession(storage.CreateSession{
		Runtime: storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{
			Type: storage.RuntimeACP, Agent: acp.AgentCodex,
		},
		SourceType:  storage.SourceCloudLocalExec,
		SourceID:    cloudThreadID,
		WorkspaceID: workspace,
	})
	if err != nil {
		t.Fatal(err)
	}
	fake := &fakeACPManager{job: acp.Job{ID: runner.ID, State: acp.StateIdle}, steerSupported: true}
	srv := &Server{Store: store, ACP: fake, Cloud: stubModeBBridge{}, Events: sessionevents.New(), Locks: sessionlock.New()}

	req := httptest.NewRequest(http.MethodPost, "/v1/threads/"+cloudThreadID+"/agent/input", nil)
	req.Pattern = "POST /v1/threads/{id}/agent/input"
	body := json.RawMessage(`{"message":"Idle start with id only","client_request_id":"idle-id-only"}`)
	rec := httptest.NewRecorder()
	if !srv.trySubmitModeBTurn(rec, req, workspace, cloudThreadID, body) {
		t.Fatal("expected Mode B handler to claim idle start")
	}
	if rec.Code != http.StatusCreated || fake.sent.ClientRequestID != "idle-id-only" {
		t.Fatalf("idle Mode B start = %d %s (sent=%+v)", rec.Code, rec.Body.String(), fake.sent)
	}
	// Finish the real relay before replacing its active turn or closing SQLite.
	key := cloudLocalKey(workspace, cloudThreadID)
	srv.HandleACPTurnFinished(t.Context(), acp.Job{ID: runner.ID, State: acp.StateIdle})
	waitFor(t, 5*time.Second, func() bool {
		_, active := srv.activeLocalTurns.Load(key)
		_, draining := srv.cloudLocalQueueDrains.Load(key)
		return !active && !draining
	})
	// Persist the client_request block that real ACP.Send writes on idle start.
	msg := storage.UserMessageRecord("Idle start with id only", nil, nil)
	msg.Blocks = append(msg.Blocks, storage.Block{Type: storage.BlockTypeClientRequest, RequestID: "idle-id-only"})
	if err := store.StartSessionTurn(runner.ID, storage.Turn{}, msg); err != nil {
		t.Fatal(err)
	}
	// Simulate a LATER Mode B turn now running on the same thread.
	srv.activeLocalTurns.Store(cloudLocalKey(workspace, cloudThreadID), &activeCloudLocalTurn{
		runnerID: runner.ID, turnID: "turn-later", requestID: "later-turn-id",
	})
	fake.steered = acp.SteerRequest{}

	retryRec := httptest.NewRecorder()
	if !srv.trySubmitModeBTurn(retryRec, req, workspace, cloudThreadID, body) {
		t.Fatal("expected Mode B handler to claim retry during later turn")
	}
	if retryRec.Code != http.StatusOK || !strings.Contains(retryRec.Body.String(), `"replayed":true`) || fake.steered.Message != "" {
		t.Fatalf("id-only Mode B idle start retried during later turn must replay without steering later turn: %d %s (steered=%+v)", retryRec.Code, retryRec.Body.String(), fake.steered)
	}
}

func TestModeBVoiceSteerForwardsClientRequestIDAndReplays(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	const workspace, cloudThreadID = "ws-cloud", "thr-modeb-steer"
	runner, err := store.CreateSession(storage.CreateSession{
		Runtime: storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{
			Type: storage.RuntimeACP, Agent: acp.AgentCodex,
		},
		SourceType:  storage.SourceCloudLocalExec,
		SourceID:    cloudThreadID,
		WorkspaceID: workspace,
	})
	if err != nil {
		t.Fatal(err)
	}
	fake := &fakeACPManager{job: acp.Job{ID: runner.ID, State: acp.StateRunning}, steerSupported: true}
	srv := &Server{Store: store, ACP: fake, Cloud: stubModeBBridge{}, Events: sessionevents.New(), Locks: sessionlock.New()}
	srv.activeLocalTurns.Store(cloudLocalKey(workspace, cloudThreadID), &activeCloudLocalTurn{
		runnerID: runner.ID, turnID: "turn-1", requestID: "initial-turn",
	})

	req := httptest.NewRequest(http.MethodPost, "/v1/threads/"+cloudThreadID+"/agent/input", nil)
	req.Pattern = "POST /v1/threads/{id}/agent/input"
	body := json.RawMessage(`{"message":"Steer with id only","client_request_id":"steer-id-only"}`)
	rec := httptest.NewRecorder()
	if !srv.trySubmitModeBTurn(rec, req, workspace, cloudThreadID, body) {
		t.Fatal("expected Mode B handler to claim request")
	}
	if rec.Code != http.StatusAccepted || fake.steered.ClientRequestID != "steer-id-only" {
		t.Fatalf("first steer = %d %s (steered=%+v)", rec.Code, rec.Body.String(), fake.steered)
	}

	// Persist the client_request block that real ACP.Steer writes, then retry with the same ID-only payload.
	msg := storage.UserMessageRecord("Steer with id only", nil, nil)
	msg.Blocks = append(msg.Blocks, storage.Block{Type: storage.BlockTypeClientRequest, RequestID: "steer-id-only"})
	if err := store.StartSessionTurn(runner.ID, storage.Turn{}, msg); err != nil {
		t.Fatal(err)
	}
	fake.steered = acp.SteerRequest{}
	retryRec := httptest.NewRecorder()
	if !srv.trySubmitModeBTurn(retryRec, req, workspace, cloudThreadID, body) {
		t.Fatal("expected Mode B handler to claim retry")
	}
	if retryRec.Code != http.StatusOK || !strings.Contains(retryRec.Body.String(), `"replayed":true`) || fake.steered.Message != "" {
		t.Fatalf("id-only Mode B steer retry must replay without steering twice: %d %s (steered=%+v)", retryRec.Code, retryRec.Body.String(), fake.steered)
	}
}
