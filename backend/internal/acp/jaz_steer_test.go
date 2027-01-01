package acp

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/mcpconfig"
	"github.com/gluonfield/jaz/backend/internal/mcpsession"
	"github.com/gluonfield/jaz/backend/internal/modelcatalog"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestJazSteersAtToolBoundary(t *testing.T) {
	t.Run("ordered follow-ups", func(t *testing.T) { testJazFollowUp(t, false) })
	t.Run("supersede question", func(t *testing.T) { testJazFollowUp(t, true) })
}

func testJazFollowUp(t *testing.T, asking bool) {
	root := t.TempDir()
	home := runtimefiles.New(root).ACPCodexHome
	writeJazFile(t, filepath.Join(home, "auth.json"), `{"auth_mode":"chatgpt","tokens":{"access_token":"test","account_id":"account"}}`)
	writeJazFile(t, filepath.Join(home, "models_cache.json"), `{"models":[{"slug":"gpt-6.3-astra","display_name":"Test","visibility":"list","context_window":32768}]}`)
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	server := mcp.NewServer(&mcp.Implementation{Name: "jaztools", Version: "1"}, nil)
	endpoint := httptest.NewServer(mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server {
		return server
	}, &mcp.StreamableHTTPOptions{JSONResponse: true}))
	defer endpoint.Close()
	m := NewManager(store, Config{
		Root: root, Workspace: t.TempDir(), ModelCatalog: modelcatalog.NewService(nil),
		Agents: BuiltinAgents(), SystemPrompt: testPrompt("stable policy"),
		MCPServers: staticMCPServerStore{servers: []mcpconfig.Server{{
			ID: "jaztools", Name: "jaztools", Enabled: true,
			Transport: mcpconfig.TransportStreamableHTTP, URL: endpoint.URL,
			Headers: []mcpconfig.Header{{Name: mcpsession.HeaderName, Value: mcpsession.HeaderPlaceholder}},
		}}},
	}, nil)
	defer m.Close()
	m.Events = sessionevents.New()
	NewMCPTools(m).AddTo(server)
	spawned, err := m.Spawn(t.Context(), SpawnRequest{ACPAgent: AgentJaz, Model: "gpt-6.3-astra"})
	if err != nil {
		t.Fatal(err)
	}
	id := spawned.SessionID
	questions := m.Events.Subscribe(t.Context(), id, "permission_request")
	entered, release := make(chan struct{}), make(chan struct{})
	type request struct {
		Instructions, Tools, Input json.RawMessage
		Key                        string `json:"prompt_cache_key"`
	}
	requests := make(chan request, 4)
	transport := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = transport })
	http.DefaultTransport = codexTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() == endpoint.URL {
			return transport.RoundTrip(r)
		}
		if !strings.HasSuffix(r.URL.Path, "/responses") {
			return nil, fmt.Errorf("unexpected HTTP request")
		}
		var req request
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			return nil, err
		}
		requests <- req
		stream := `data: {"type":"response.completed","response":{"id":"call","status":"completed","usage":{"input_tokens":40,"output_tokens":3},"output":[{"type":"function_call","name":"ask_user","call_id":"choice","arguments":"{\"questions\":[{\"id\":\"choice\",\"question\":\"Which one?\"}]}"}]}}

`
		if !asking && !bytes.Contains(req.Input, []byte("function_call_output")) {
			close(entered)
			select {
			case <-release:
			case <-r.Context().Done():
				return nil, r.Context().Err()
			}
		}
		if bytes.Contains(req.Input, []byte("function_call_output")) {
			stream = `data: {"type":"response.output_text.delta","delta":"10"}

data: {"type":"response.completed","response":{"id":"reply","status":"completed","usage":{"input_tokens":50,"output_tokens":5},"output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"10"}]}]}}

`
		}
		if bytes.Contains(req.Input, []byte("add two")) {
			stream = strings.ReplaceAll(stream, `"10"`, `"12"`)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(stream)), Header: http.Header{"Content-Type": {"text/event-stream"}}}, nil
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
		job := m.jobByID(id)
		job.mu.RLock()
		sent := job.turn.steerSent
		job.mu.RUnlock()
		select {
		case <-sent:
		case <-time.After(5 * time.Second):
			t.Fatal("steering stalled behind the model request")
		}
		close(release)
	}
	done, err := m.Wait(t.Context(), WaitRequest{Session: id, Timeout: 5 * time.Second})
	if err != nil || done.State != StateIdle || done.Assistant != "10" || len(requests) != 2 {
		t.Fatalf("reply %q state %s requests %d: %s %v", done.Assistant, done.State, len(requests), done.Error, err)
	}
	first, next := <-requests, <-requests
	if first.Key == "" || first.Key != next.Key || !bytes.Equal(first.Tools, next.Tools) || !bytes.Equal(first.Instructions, next.Instructions) ||
		!bytes.HasPrefix(next.Input, bytes.TrimSuffix(first.Input, []byte("]"))) {
		t.Fatal("steering changed the prior request prefix")
	}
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
	if !bytes.HasPrefix(resumed.Input, bytes.TrimSuffix(next.Input, []byte("]"))) ||
		bytes.Count(resumed.Input, []byte("what is 5+5")) != 1 || !bytes.Contains(resumed.Input, []byte(`"10"`)) {
		t.Fatal("reload lost or repeated a follow-up or its answer")
	}
	session, err := store.LoadSession(id)
	if err != nil || session.Usage.InputTokens != 140 || session.Usage.OutputTokens != 13 {
		t.Fatalf("usage after continuation and resume: %+v, %v", session.Usage, err)
	}
}
