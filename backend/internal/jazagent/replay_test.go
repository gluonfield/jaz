package jazagent

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/agent"
	"github.com/gluonfield/jaz/backend/internal/coordinator"
	"github.com/gluonfield/jaz/backend/internal/provider/openai"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/backend/internal/tools"
	"github.com/gluonfield/jaz/protocol/prompt"
)

type replayTool string

func (tool replayTool) Definition() tools.Definition {
	return tools.Function(string(tool), "Search the test catalogue.", false, tools.ObjectSchema(nil, nil))
}

func (tool replayTool) Execute(context.Context, map[string]any) (tools.Result, error) {
	return tools.Result{Content: `{"result":"catalogue entry"}`}, nil
}

func TestDirectWireReplaysJournaledHistoryAndFixedManifest(t *testing.T) {
	type wireRequest struct {
		Messages []json.RawMessage
		Tools    json.RawMessage
	}
	var mu sync.Mutex
	var requests []wireRequest
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request wireRequest
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		mu.Lock()
		index := len(requests)
		requests = append(requests, request)
		mu.Unlock()
		delta := `{"content":"done"}`
		stop := "stop"
		switch index {
		case 0:
			delta = `{"tool_calls":[{"index":0,"id":"search","type":"function","function":{"name":"tool_search","arguments":"{\"query\":\"catalogue\"}"}}]}`
			stop = "tool_calls"
		case 1:
			delta = `{"tool_calls":[{"index":0,"id":"call-a","type":"function","function":{"name":"tool_call","arguments":"{\"name\":\"mcp_catalogue\",\"arguments\":{}}"}},{"index":1,"id":"call-b","type":"function","function":{"name":"tool_call","arguments":"{\"name\":\"mcp_catalogue\",\"arguments\":{}}"}}]}`
			stop = "tool_calls"
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "data: {\"id\":\"replay\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"replay\",\"choices\":[{\"index\":0,\"delta\":%s,\"finish_reason\":%q}]}\n\ndata: [DONE]\n\n", delta, stop)
	}))
	t.Cleanup(server.Close)
	root := t.TempDir()
	store, err := sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "wire", Model: "replay"})
	if err != nil {
		t.Fatal(err)
	}
	registry := tools.NewRegistry()
	registry.SetGroup("mcp", []tools.Tool{replayTool("mcp_catalogue")})
	runner := Runner{Agent: &agent.Agent{
		Provider: openai.New(server.URL, "test", "replay"),
		Tools:    registry, DeferTools: func(name string) bool { return registry.InGroup("mcp", name) },
	}, Store: store, Prompts: coordinator.NewBuilder(root, "", "", nil)}
	forTurn := func(req Request) {
		t.Helper()
		for event := range runner.Run(t.Context(), req) {
			if event.Type == agent.StreamError {
				t.Fatal(event.Error)
			}
		}
	}
	forTurn(Request{
		Session: session, Message: "first turn", FromUser: true, VoiceMode: true,
		Attachments: []storage.Attachment{{ID: "attachment", Name: "brief.txt", URI: "https://example.com/brief.txt"}},
		Context:     prompt.Sections{{Kind: prompt.Memory, Text: "original memory"}},
	})
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	store, err = sqlitestore.New(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	runner.Store = store
	registry.RemoveGroup("mcp")
	forTurn(Request{Session: session, Message: "second turn", Context: prompt.Sections{{Kind: prompt.Memory, Text: "edited memory"}}})
	mu.Lock()
	defer mu.Unlock()
	if len(requests) != 4 {
		t.Fatalf("got %d wire requests, want 4", len(requests))
	}
	for i := range requests {
		if !bytes.Equal(requests[0].Tools, requests[i].Tools) {
			t.Fatalf("request %d changed the tool manifest: %s", i, requests[i].Tools)
		}
		if i == 0 {
			continue
		}
		previous := requests[i-1].Messages
		if !slices.EqualFunc(previous, requests[i].Messages[:len(previous)], func(a, b json.RawMessage) bool { return bytes.Equal(a, b) }) {
			t.Fatalf("request %d changed a previously sent message: %s", i, requests[i].Messages)
		}
	}
	first := string(requests[0].Messages[len(requests[0].Messages)-1])
	if !strings.Contains(first, "original memory") || !strings.Contains(first, "brief.txt") || !strings.Contains(first, "Voice mode:") {
		t.Fatalf("initial provider context missing: %s", first)
	}
	records, err := store.LoadMessageRecords(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	display, err := json.Marshal(records[0])
	if err != nil {
		t.Fatal(err)
	}
	if records[0].Content != "first turn" || records[0].ProviderInput == nil || bytes.Contains(display, []byte("original memory")) || bytes.Contains(display, []byte("Voice mode:")) {
		t.Fatalf("invalid display projection or missing journal: %s", display)
	}
}
