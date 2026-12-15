package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/goal"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
	"github.com/gluonfield/jaz/protocol"
)

func TestSessionQueueActionAppendsQueuedMessage(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "queue"})
	if err != nil {
		t.Fatal(err)
	}

	// The user's message cannot pose as one an agent sent.
	req := httptest.NewRequest(http.MethodPost, "/v1/threads/"+session.ID+"/queue", strings.NewReader(`{"op":"append","message":{"text":" one ","from":"agent-thread","parent_output":{"reply_to":"other-bot"}}}`))
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()

	(&Server{Store: store}).Handler().ServeHTTP(res, req)

	if res.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
	var got protocol.Queue
	if err := json.Unmarshal(res.Body.Bytes(), &got); err != nil || len(got.Queue) != 1 || got.Queue[0].Message.Text != "one" || got.Queue[0].ID == "" {
		t.Fatalf("response queue = %s, %v", res.Body.String(), err)
	}
	loaded, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if queuedTexts(loaded.QueuedMessages) != "one" {
		t.Fatalf("stored queue = %#v", loaded.QueuedMessages)
	}
	if loaded.QueuedMessages[0].ID == "" {
		t.Fatalf("stored queue missing id: %#v", loaded.QueuedMessages)
	}
	if message := loaded.QueuedMessages[0]; message.From != "" || message.ParentOutput != nil {
		t.Fatalf("stored queue took an agent's sender from the user: %#v", message)
	}
}

func TestSessionQueueActionStoresJazGoalRequest(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{
		Slug:    "queue-goal-unsupported",
		Runtime: storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{
			Type:  storage.RuntimeACP,
			Agent: acp.AgentClaude,
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequest(http.MethodPost, "/v1/threads/"+session.ID+"/queue", strings.NewReader(`{"op":"append","message":{"text":"keep going","goal_requested":true}}`))
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()

	(&Server{Store: store}).Handler().ServeHTTP(res, req)

	if res.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
	loaded, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(loaded.QueuedMessages) != 1 || !loaded.QueuedMessages[0].GoalRequested {
		t.Fatalf("queue = %#v, want one goal-requested prompt", loaded.QueuedMessages)
	}
}

func TestSessionQueueActionMutatesStoredQueue(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "queue-mutate"})
	if err != nil {
		t.Fatal(err)
	}
	session.QueuedMessages = queuedMessages("first", "second")
	if err := store.SaveSession(session); err != nil {
		t.Fatal(err)
	}

	secondID := queuedMessageID(t, store, session.ID, "second")
	req := httptest.NewRequest(http.MethodPost, "/v1/threads/"+session.ID+"/queue", strings.NewReader(`{"op":"edit","id":"`+secondID+`","message":{"text":"changed"}}`))
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()

	(&Server{Store: store}).Handler().ServeHTTP(res, req)

	if res.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
	loaded, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if queuedTexts(loaded.QueuedMessages) != "first|changed" {
		t.Fatalf("queue = %#v", loaded.QueuedMessages)
	}

	req = httptest.NewRequest(http.MethodPost, "/v1/threads/"+session.ID+"/queue", strings.NewReader(`{"op":"delete","id":"missing"}`))
	req.Header.Set("Content-Type", "application/json")
	res = httptest.NewRecorder()

	(&Server{Store: store}).Handler().ServeHTTP(res, req)

	if res.Code == http.StatusOK {
		t.Fatal("expected stale queued prompt id to be rejected")
	}
	loaded, err = store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if queuedTexts(loaded.QueuedMessages) != "first|changed" {
		t.Fatalf("stale mutation changed queue: %#v", loaded.QueuedMessages)
	}
}

func TestSessionQueueActionReordersQueuedMessagesByID(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "queue-reorder"})
	if err != nil {
		t.Fatal(err)
	}
	session.QueuedMessages = queuedMessages("first", "second", "third")
	if err := store.SaveSession(session); err != nil {
		t.Fatal(err)
	}

	firstID := queuedMessageID(t, store, session.ID, "first")
	secondID := queuedMessageID(t, store, session.ID, "second")
	thirdID := queuedMessageID(t, store, session.ID, "third")
	req := httptest.NewRequest(http.MethodPost, "/v1/threads/"+session.ID+"/queue", strings.NewReader(`{"op":"reorder","ids":["`+thirdID+`","`+firstID+`","`+secondID+`"]}`))
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()

	(&Server{Store: store}).Handler().ServeHTTP(res, req)

	if res.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
	loaded, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if queuedTexts(loaded.QueuedMessages) != "third|first|second" {
		t.Fatalf("queue = %#v", loaded.QueuedMessages)
	}

	req = httptest.NewRequest(http.MethodPost, "/v1/threads/"+session.ID+"/queue", strings.NewReader(`{"op":"reorder","ids":["`+thirdID+`","`+thirdID+`","`+firstID+`"]}`))
	req.Header.Set("Content-Type", "application/json")
	res = httptest.NewRecorder()
	(&Server{Store: store}).Handler().ServeHTTP(res, req)
	if res.Code == http.StatusOK {
		t.Fatal("expected duplicate queued prompt ids to be rejected")
	}
}

func TestSessionQueueActionAppendsAttachmentIDs(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "queue-attachment"})
	if err != nil {
		t.Fatal(err)
	}
	srv := &Server{Store: store, Workspace: t.TempDir()}
	handler := srv.Handler()
	attachment := uploadTestAttachment(t, handler, session.ID, "image.png", "image-bytes")

	req := httptest.NewRequest(http.MethodPost, "/v1/threads/"+session.ID+"/queue", strings.NewReader(`{"op":"append","message":{"text":"inspect this","attachment_ids":["`+attachment.ID+`"]}}`))
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, req)

	if res.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
	loaded, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if queuedTexts(loaded.QueuedMessages) != "inspect this" {
		t.Fatalf("queue = %#v", loaded.QueuedMessages)
	}
	if got := loaded.QueuedMessages[0].AttachmentIDs; len(got) != 1 || got[0] != attachment.ID {
		t.Fatalf("queued attachment ids = %#v", got)
	}
}

func TestSessionQueueActionRunsQueuedArchiveWhenIdle(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "queue-archive"})
	if err != nil {
		t.Fatal(err)
	}
	srv := &Server{Store: store}

	req := httptest.NewRequest(http.MethodPost, "/v1/threads/"+session.ID+"/queue", strings.NewReader(`{"op":"append","message":{"action":"archive","text":"Archive thread"}}`))
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()
	srv.Handler().ServeHTTP(res, req)

	if res.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
	loaded := waitForSession(t, store, session.ID, func(loaded storage.Session) bool {
		return loaded.Archived && loaded.Status == storage.StatusIdle && len(loaded.QueuedMessages) == 0
	})
	if !loaded.Archived {
		t.Fatalf("session was not archived: %#v", loaded)
	}
}

func TestSessionQueueActionRunsQueuedArchiveAfterRunningTurn(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{
		Slug:    "queue-archive-running",
		Runtime: storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{
			Type:      storage.RuntimeACP,
			Agent:     "codex",
			SessionID: "acp-session",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	session.Status = storage.StatusRunning
	if err := store.SaveSession(session); err != nil {
		t.Fatal(err)
	}
	manager := &fakeACPManager{job: acp.Job{
		ID:    session.ID,
		Slug:  session.Slug,
		State: acp.StateRunning,
	}}
	srv := &Server{Store: store, ACP: manager}

	req := httptest.NewRequest(http.MethodPost, "/v1/threads/"+session.ID+"/queue", strings.NewReader(`{"op":"append","message":{"action":"archive","text":"Archive thread"}}`))
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()
	srv.Handler().ServeHTTP(res, req)

	if res.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
	loaded, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Archived || queuedTexts(loaded.QueuedMessages) != "Archive thread" {
		t.Fatalf("queued archive ran before turn finished: %#v", loaded)
	}

	manager.job.State = acp.StateIdle
	srv.HandleACPTurnFinished(context.Background(), acp.Job{
		ID:    session.ID,
		Slug:  session.Slug,
		State: acp.StateIdle,
	})

	loaded = waitForSession(t, store, session.ID, func(loaded storage.Session) bool {
		return loaded.Archived && loaded.Status == storage.StatusIdle && len(loaded.QueuedMessages) == 0
	})
	if !loaded.Archived {
		t.Fatalf("session was not archived after turn finished: %#v", loaded)
	}
}

func TestSessionQueueRejectsUnsupportedQueuedAction(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{
		Slug:    "queue-unsupported-action",
		Runtime: storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{
			Type:      storage.RuntimeACP,
			Agent:     "grok",
			SessionID: "acp-session",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	srv := &Server{Store: store, ACP: &fakeACPManager{job: acp.Job{
		ID:    session.ID,
		Slug:  session.Slug,
		State: acp.StateIdle,
	}}}

	req := httptest.NewRequest(http.MethodPost, "/v1/threads/"+session.ID+"/queue", strings.NewReader(`{"op":"append","message":{"action":"compact","text":"Compact"}}`))
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()
	srv.Handler().ServeHTTP(res, req)

	if res.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
	loaded, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(loaded.QueuedMessages) != 0 {
		t.Fatalf("queue = %#v, want empty", loaded.QueuedMessages)
	}
}

func TestSessionQueueRejectsRepoActionWithoutWorkingDirectory(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "queue-repo-action-no-cwd"})
	if err != nil {
		t.Fatal(err)
	}
	srv := &Server{Store: store}

	req := httptest.NewRequest(http.MethodPost, "/v1/threads/"+session.ID+"/queue", strings.NewReader(`{"op":"append","message":{"action":"repo/commit","text":"Commit changes"}}`))
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()
	srv.Handler().ServeHTTP(res, req)

	if res.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
	}
	loaded, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(loaded.QueuedMessages) != 0 {
		t.Fatalf("queue = %#v, want empty", loaded.QueuedMessages)
	}
}

func TestSessionQueueAttentionFollowsUserSendNotQueueEdits(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "queue-attention"})
	if err != nil {
		t.Fatal(err)
	}
	oldAttention := time.Now().UTC().Add(-time.Hour).Truncate(time.Millisecond)
	session.QueuedMessages = queuedMessages("first")
	storage.MarkSessionAttention(&session, oldAttention)
	if err := store.SaveSession(session); err != nil {
		t.Fatal(err)
	}

	firstID := queuedMessageID(t, store, session.ID, "first")
	req := httptest.NewRequest(http.MethodPost, "/v1/threads/"+session.ID+"/queue", strings.NewReader(`{"op":"edit","id":"`+firstID+`","message":{"text":"changed"}}`))
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()
	(&Server{Store: store}).Handler().ServeHTTP(res, req)
	if res.Code != http.StatusOK {
		t.Fatalf("edit status = %d, body = %s", res.Code, res.Body.String())
	}
	loaded, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !loaded.LastAttentionAt.Equal(oldAttention) {
		t.Fatalf("edit changed attention: %s -> %s", oldAttention, loaded.LastAttentionAt)
	}

	req = httptest.NewRequest(http.MethodPost, "/v1/threads/"+session.ID+"/queue", strings.NewReader(`{"op":"append","message":{"text":"new prompt"}}`))
	req.Header.Set("Content-Type", "application/json")
	res = httptest.NewRecorder()
	(&Server{Store: store}).Handler().ServeHTTP(res, req)
	if res.Code != http.StatusOK {
		t.Fatalf("append status = %d, body = %s", res.Code, res.Body.String())
	}
	loaded, err = store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !loaded.LastAttentionAt.After(oldAttention) {
		t.Fatalf("append did not advance attention: %s -> %s", oldAttention, loaded.LastAttentionAt)
	}
}

func TestSessionQueueActionDoesNotWaitForRunningACPTurn(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{
		Slug:    "queue-running",
		Runtime: storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{
			Type:      storage.RuntimeACP,
			Agent:     "codex",
			SessionID: "acp-session",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	session.Status = storage.StatusRunning
	if err := store.SaveSession(session); err != nil {
		t.Fatal(err)
	}
	srv := &Server{Store: store, ACP: &fakeACPManager{job: acp.Job{
		ID:    session.ID,
		Slug:  session.Slug,
		State: acp.StateRunning,
	}}}

	queueReq := httptest.NewRequest(http.MethodPost, "/v1/threads/"+session.ID+"/queue", strings.NewReader(`{"op":"append","message":{"text":"queued while running"}}`))
	queueReq.Header.Set("Content-Type", "application/json")
	queueRes := httptest.NewRecorder()
	queueDone := make(chan struct{})
	go func() {
		defer close(queueDone)
		srv.Handler().ServeHTTP(queueRes, queueReq)
	}()
	select {
	case <-queueDone:
	case <-time.After(150 * time.Millisecond):
		t.Fatal("queue action waited for the running ACP turn")
	}
	if queueRes.Code != http.StatusOK {
		t.Fatalf("queue status = %d, body = %s", queueRes.Code, queueRes.Body.String())
	}
	loaded, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if queuedTexts(loaded.QueuedMessages) != "queued while running" {
		t.Fatalf("queue = %#v", loaded.QueuedMessages)
	}
	if loaded.Status != storage.StatusRunning {
		t.Fatalf("status = %q, want running", loaded.Status)
	}
}

func queuedMessages(texts ...string) []storage.QueuedMessage {
	out := make([]storage.QueuedMessage, 0, len(texts))
	for i, text := range texts {
		message := storage.NewQueuedMessage(text, nil)
		message.ID = fmt.Sprintf("queue-test-%d", i)
		out = append(out, message)
	}
	return out
}

func queuedMessageID(t *testing.T, store storage.SessionStore, sessionID string, text string) string {
	t.Helper()
	session, err := store.LoadSession(sessionID)
	if err != nil {
		t.Fatal(err)
	}
	for _, message := range session.QueuedMessages {
		if message.Text == text {
			if message.ID == "" {
				t.Fatalf("queued message %q has no id: %#v", text, session.QueuedMessages)
			}
			return message.ID
		}
	}
	t.Fatalf("queued message %q not found in %#v", text, session.QueuedMessages)
	return ""
}

func queuedTexts(messages []storage.QueuedMessage) string {
	out := make([]string, 0, len(messages))
	for _, message := range messages {
		if text := strings.TrimSpace(message.Text); text != "" {
			out = append(out, text)
		}
	}
	return strings.Join(out, "|")
}

func TestACPTurnFinishedDrainsQueuedPromptWithoutActiveClient(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{
		Slug:    "codex-queue",
		Runtime: storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{
			Type:      storage.RuntimeACP,
			Agent:     "codex",
			SessionID: "acp-session",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	session.Status = storage.StatusRunning
	session.QueuedMessages = queuedMessages("next prompt")
	session.QueuedMessages[0].PlanRequested = true
	if err := store.SaveSession(session); err != nil {
		t.Fatal(err)
	}
	manager := &fakeACPManager{job: acp.Job{
		ID:    session.ID,
		Slug:  session.Slug,
		State: acp.StateIdle,
	}}
	srv := &Server{Store: store, ACP: manager}

	srv.HandleACPTurnFinished(context.Background(), acp.Job{
		ID:    session.ID,
		Slug:  session.Slug,
		State: acp.StateIdle,
	})

	var sent acp.SendRequest
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		manager.mu.Lock()
		sent = manager.sent
		manager.mu.Unlock()
		if sent.Message != "" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if sent.Session != session.ID || sent.Message != "next prompt" {
		t.Fatalf("unexpected queued send %#v", sent)
	}
	if sent.Completion != acp.CompletionAsync {
		t.Fatalf("queued send should be async: %#v", sent)
	}
	if !sent.PlanRequested {
		t.Fatalf("queued send did not preserve plan mode: %#v", sent)
	}
	loaded, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(loaded.QueuedMessages) != 0 {
		t.Fatalf("queue was not popped: %#v", loaded.QueuedMessages)
	}
	if loaded.Status != storage.StatusRunning {
		t.Fatalf("status = %q, want running while queued prompt is active", loaded.Status)
	}
}

func TestQueuedACPDrainSendsAttachments(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{
		Slug:    "codex-queue-attachment",
		Runtime: storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{
			Type:      storage.RuntimeACP,
			Agent:     "codex",
			SessionID: "acp-session",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	workspace := t.TempDir()
	srv := &Server{Store: store, Workspace: workspace}
	attachment := uploadTestAttachment(t, srv.Handler(), session.ID, "image.png", "image-bytes")
	metadata := readTestAttachmentMetadata(t, workspace, session.ID, attachment.ID)
	session.QueuedMessages = []storage.QueuedMessage{
		storage.NewQueuedMessage("inspect this", []string{attachment.ID}),
	}
	if err := store.SaveSession(session); err != nil {
		t.Fatal(err)
	}
	manager := &fakeACPManager{job: acp.Job{
		ID:    session.ID,
		Slug:  session.Slug,
		State: acp.StateIdle,
	}}
	srv.ACP = manager

	srv.drainQueuedPrompt(context.Background(), session.ID)

	sent := waitForACPSend(t, manager, "inspect this")
	if len(sent.Attachments) != 1 {
		t.Fatalf("attachments = %#v", sent.Attachments)
	}
	if got := sent.Attachments[0]; got.ID != attachment.ID || got.URI != "" || got.ServerPath != metadata.ServerPath {
		t.Fatalf("sent attachment = %#v, want server path %q", got, metadata.ServerPath)
	}
}

func TestQueuedACPDrainClaimsOnlyOnePrompt(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{
		Slug:    "codex-queue",
		Runtime: storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{
			Type:      storage.RuntimeACP,
			Agent:     "codex",
			SessionID: "acp-session",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	session.QueuedMessages = queuedMessages("first", "second")
	if err := store.SaveSession(session); err != nil {
		t.Fatal(err)
	}
	manager := &fakeACPManager{job: acp.Job{
		ID:    session.ID,
		Slug:  session.Slug,
		State: acp.StateIdle,
	}}
	srv := &Server{Store: store, ACP: manager}

	srv.drainQueuedPrompt(context.Background(), session.ID)

	manager.mu.Lock()
	sent := manager.sent
	manager.mu.Unlock()
	if sent.Session != session.ID || sent.Message != "first" {
		t.Fatalf("unexpected queued send %#v", sent)
	}
	loaded, err := store.LoadSession(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	if queuedTexts(loaded.QueuedMessages) != "second" {
		t.Fatalf("queue = %#v, want only second prompt left", loaded.QueuedMessages)
	}
}

func goalSession(t *testing.T, store storage.Store, slug string, status goal.Status) storage.Session {
	t.Helper()
	session, err := store.CreateSession(storage.CreateSession{
		Slug:    slug,
		Runtime: storage.RuntimeACP,
		RuntimeRef: &storage.RuntimeRef{
			Type:      storage.RuntimeACP,
			Agent:     "claude",
			SessionID: "acp-session",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	session.Goal = &goal.State{
		Identity: goal.Identity{ID: "goal-1", ThreadID: session.ID, Objective: "ship the thing", Status: status},
	}
	if err := store.AppendSessionEvents(session.ID, sessionevents.Event{Type: sessionevents.TypeGoalUpdate, Goal: session.Goal}); err != nil {
		t.Fatal(err)
	}
	return session
}

func TestGoalContinuationStartsWhenActiveAndQueueEmpty(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session := goalSession(t, store, "goal-active", goal.StatusActive)
	manager := &fakeACPManager{job: acp.Job{ID: session.ID, Slug: session.Slug, State: acp.StateIdle}}
	srv := &Server{Store: store, ACP: manager}

	srv.drainQueuedPrompt(context.Background(), session.ID)

	manager.mu.Lock()
	continued := append([]string(nil), manager.continueGoals...)
	sent := manager.sent
	manager.mu.Unlock()
	if len(continued) != 1 || continued[0] != session.ID {
		t.Fatalf("continueGoals = %#v, want one for %s", continued, session.ID)
	}
	if sent.Session != "" {
		t.Fatalf("goal continuation must not go through Send: %#v", sent)
	}
}

func TestGoalContinuationSkippedForTerminalStatus(t *testing.T) {
	for _, status := range []goal.Status{goal.StatusComplete, goal.StatusBlocked, goal.StatusPaused} {
		t.Run(string(status), func(t *testing.T) {
			store, err := jsonstore.New(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			session := goalSession(t, store, "goal-"+string(status), status)
			manager := &fakeACPManager{job: acp.Job{ID: session.ID, Slug: session.Slug, State: acp.StateIdle}}
			srv := &Server{Store: store, ACP: manager}

			srv.drainQueuedPrompt(context.Background(), session.ID)

			manager.mu.Lock()
			continued := len(manager.continueGoals)
			manager.mu.Unlock()
			if continued != 0 {
				t.Fatalf("continueGoals = %d for status %s, want 0", continued, status)
			}
		})
	}
}

func TestGoalContinuationYieldsToQueuedPrompt(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session := goalSession(t, store, "goal-with-queue", goal.StatusActive)
	session.QueuedMessages = queuedMessages("user says hi")
	if err := store.SaveSession(session); err != nil {
		t.Fatal(err)
	}
	manager := &fakeACPManager{job: acp.Job{ID: session.ID, Slug: session.Slug, State: acp.StateIdle}}
	srv := &Server{Store: store, ACP: manager}

	srv.drainQueuedPrompt(context.Background(), session.ID)

	sent := waitForACPSend(t, manager, "user says hi")
	if sent.Message != "user says hi" {
		t.Fatalf("queued prompt should win, got %#v", sent)
	}
	manager.mu.Lock()
	continued := len(manager.continueGoals)
	manager.mu.Unlock()
	if continued != 0 {
		t.Fatalf("continueGoals = %d, want 0 while a user prompt is queued", continued)
	}
}

func waitForACPSend(t *testing.T, manager *fakeACPManager, text string) acp.SendRequest {
	t.Helper()
	var sent acp.SendRequest
	waitFor(t, time.Second, func() bool {
		sent = sentACPRequest(manager)
		return sent.Message == text
	})
	return sent
}

func sentACPRequest(manager *fakeACPManager) acp.SendRequest {
	manager.mu.Lock()
	defer manager.mu.Unlock()
	return manager.sent
}

func waitForSession(t *testing.T, store interface {
	LoadSession(string) (storage.Session, error)
}, sessionID string, ready func(storage.Session) bool) storage.Session {
	t.Helper()
	var loaded storage.Session
	waitFor(t, time.Second, func() bool {
		var err error
		loaded, err = store.LoadSession(sessionID)
		if err != nil {
			t.Fatal(err)
		}
		return ready(loaded)
	})
	return loaded
}

func waitFor(t *testing.T, timeout time.Duration, ready func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if ready() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !ready() {
		t.Fatal("condition not met before timeout")
	}
}
