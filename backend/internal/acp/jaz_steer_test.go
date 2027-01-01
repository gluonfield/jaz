package acp

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestJazSteersAtToolBoundary(t *testing.T) {
	t.Run("ordered follow-ups", func(t *testing.T) { testJazFollowUp(t, false) })
	t.Run("supersede question", func(t *testing.T) { testJazFollowUp(t, true) })
}

func testJazFollowUp(t *testing.T, asking bool) {
	server := mcp.NewServer(&mcp.Implementation{Name: "jaztools", Version: "1"}, nil)
	endpoint := httptest.NewServer(mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server {
		return server
	}, &mcp.StreamableHTTPOptions{JSONResponse: true}))
	t.Cleanup(endpoint.Close)
	m, store := newJazCodexManager(t, Config{
		Root: t.TempDir(),
		MCPServers: staticMCPServerStore{servers: []mcpconfig.Server{{
			ID: "jaztools", Name: "jaztools", Enabled: true,
			Transport: mcpconfig.TransportStreamableHTTP, URL: endpoint.URL,
			Headers: []mcpconfig.Header{{Name: mcpsession.HeaderName, Value: mcpsession.HeaderPlaceholder}},
		}}},
	})
	m.Events = sessionevents.New()
	NewMCPTools(m).AddTo(server)
	spawned, err := m.Spawn(t.Context(), SpawnRequest{ACPAgent: AgentJaz, Model: "gpt-6.3-astra"})
	if err != nil {
		t.Fatal(err)
	}
	id := spawned.SessionID
	questions := m.Events.Subscribe(t.Context(), id, "permission_request")
	entered, release := make(chan struct{}), make(chan struct{})
	requests := captureJazCodex(t, http.DefaultTransport, func(ctx context.Context, req jazCodexRequest) string {
		if bytes.Contains(req.Input, []byte("add two")) {
			return jazTextResponse("12", 50, 5)
		}
		if bytes.Contains(req.Input, []byte("function_call_output")) {
			return jazTextResponse("10", 50, 5)
		}
		if !asking {
			close(entered)
			select {
			case <-release:
			case <-ctx.Done():
				return ""
			}
		}
		return `data: {"type":"response.completed","response":{"id":"call","status":"completed","usage":{"input_tokens":40,"output_tokens":3},"output":[{"type":"function_call","name":"ask_user","call_id":"choice","arguments":"{\"questions\":[{\"id\":\"choice\",\"question\":\"Which one?\"}]}"}]}}

`
	})
	send := func(text string) {
		t.Helper()
		if _, err := m.Input(t.Context(), SendRequest{Session: id, Message: text, FromUser: true, ClientRequestID: text}); err != nil {
			t.Fatal(err)
		}
	}
	send("help me choose")
	select {
	case <-entered:
	case <-questions:
	case <-time.After(5 * time.Second):
		t.Fatal("first request did not reach its waiting point")
	}
	if !m.CanSteer(id) {
		close(release)
		t.Fatal("local Jaz cannot accept a live follow-up")
	}
	expected := []string{"help me choose", "cancelled"}
	if !asking {
		send("change of plan")
		expected = append(expected, "change of plan")
	}
	send("what is 5+5")
	send("what is 5+5")
	if !asking {
		waitForJazSteer(t, m, id)
		close(release)
	}
	done, err := m.Wait(t.Context(), WaitRequest{Session: id, Timeout: 5 * time.Second})
	if err != nil || done.State != StateIdle || done.Assistant != "10" || len(requests) != 2 {
		t.Fatalf("reply %q state %s requests %d: %s %v", done.Assistant, done.State, len(requests), done.Error, err)
	}
	first, next := <-requests, <-requests
	assertJazPrefix(t, first, next)
	offset := -1
	for _, text := range append(expected, "what is 5+5") {
		index := bytes.Index(next.Input, []byte(text))
		if index <= offset || bytes.Count(next.Input, []byte(text)) != 1 {
			t.Fatalf("missing, reordered or duplicate %q", text)
		}
		offset = index
	}
	m.teardown(id)
	send("add two")
	done, err = m.Wait(t.Context(), WaitRequest{Session: id, Timeout: 5 * time.Second})
	if err != nil || done.State != StateIdle || done.Assistant != "12" || len(requests) != 1 {
		t.Fatalf("resumed reply %q state %s requests %d: %v", done.Assistant, done.State, len(requests), err)
	}
	resumed := <-requests
	assertJazPrefix(t, next, resumed)
	if bytes.Count(resumed.Input, []byte("what is 5+5")) != 1 || !bytes.Contains(resumed.Input, []byte(`"10"`)) {
		t.Fatal("reload lost or repeated a follow-up or its answer")
	}
	session, err := store.LoadSession(id)
	if err != nil || session.Usage.InputTokens != 140 || session.Usage.OutputTokens != 13 {
		t.Fatalf("usage after continuation and resume: %+v, %v", session.Usage, err)
	}
}

func waitForJazSteer(t *testing.T, m *Manager, id string) {
	t.Helper()
	job := m.jobByID(id)
	job.mu.RLock()
	sent := job.turn.steerSent
	job.mu.RUnlock()
	select {
	case <-sent:
	case <-time.After(5 * time.Second):
		t.Fatal("steering stalled behind the model request")
	}
}

func TestJazFollowUpWhileFinishingText(t *testing.T) {
	t.Run("finish", func(t *testing.T) { testJazTextFollowUp(t, false) })
	t.Run("cancel both", func(t *testing.T) { testJazTextFollowUp(t, true) })
}

func testJazTextFollowUp(t *testing.T, cancel bool) {
	release := make(chan struct{})
	requests := captureJazCodex(t, http.DefaultTransport, func(ctx context.Context, req jazCodexRequest) string {
		if bytes.Contains(req.Input, []byte("next question")) {
			return jazTextResponse("second answer", 60, 6)
		}
		select {
		case <-release:
			return jazTextResponse("first answer", 40, 4)
		case <-ctx.Done():
			return ""
		}
	})
	m, store := newJazCodexManager(t, Config{Root: t.TempDir()})
	spawned, err := m.Spawn(t.Context(), SpawnRequest{ACPAgent: AgentJaz, Model: "gpt-6.3-astra"})
	if err != nil {
		t.Fatal(err)
	}
	id := spawned.SessionID
	if _, err := m.Input(t.Context(), SendRequest{Session: id, Message: "first question", FromUser: true}); err != nil {
		t.Fatal(err)
	}
	var first jazCodexRequest
	select {
	case first = <-requests:
	case <-time.After(5 * time.Second):
		t.Fatal("first request did not reach provider")
	}
	if _, err := m.Input(t.Context(), SendRequest{Session: id, Message: "next question", FromUser: true}); err != nil {
		t.Fatal(err)
	}
	waitForJazSteer(t, m, id)
	if cancel {
		stopped, err := m.Cancel(t.Context(), id)
		if err != nil || stopped.State != StateCancelled || len(requests) != 0 {
			t.Fatalf("cancel with queued follow-up: state %s, requests %d, %v", stopped.State, len(requests), err)
		}
		return
	}
	close(release)
	done, err := m.Wait(t.Context(), WaitRequest{Session: id, Timeout: 5 * time.Second})
	if err != nil || done.State != StateIdle || len(requests) != 1 {
		t.Fatalf("state %s requests %d: %s %v", done.State, len(requests), done.Error, err)
	}
	next := <-requests
	assertJazPrefix(t, first, next)
	answer := bytes.Index(next.Input, []byte("first answer"))
	if answer < 0 || bytes.Index(next.Input, []byte("next question")) <= answer || !strings.Contains(done.Assistant, "second answer") {
		t.Fatalf("follow-up lost its preceding answer or failed to complete: %q", done.Assistant)
	}
	session, err := store.LoadSession(id)
	if err != nil || session.Usage.InputTokens != 100 || session.Usage.OutputTokens != 10 {
		t.Fatalf("usage across text completions: %+v, %v", session.Usage, err)
	}
}
