package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
)

func TestSessionMessagesPreservesToolPayloadAcrossPlatforms(t *testing.T) {
	store, id := newEventThread(t)
	call := transcriptToolPayload(t)
	event := transcriptToolEvent(id, call)
	if err := store.AppendSessionEvents(id, event); err != nil {
		t.Fatal(err)
	}
	handler := sessionMessagesHandler(store, store, nil)
	for _, platform := range []string{"mobile", "desktop"} {
		t.Run(platform, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/v1/threads/"+id+"/messages", nil)
			req.Header.Set(clientPlatformHeader, platform)
			res := httptest.NewRecorder()
			handler.ServeHTTP(res, req)
			if res.Code != http.StatusOK {
				t.Fatalf("status = %d, body = %s", res.Code, res.Body.String())
			}
			var got struct {
				Events []sessionevents.Event       `json:"events"`
				Calls  []sessionevents.ACPToolCall `json:"acp_tool_calls"`
			}
			if err := json.Unmarshal(res.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if len(got.Events) != 1 || got.Events[0].ACP == nil {
				t.Fatalf("unexpected history: %s", res.Body.String())
			}
			assertTranscriptToolPayload(t, got.Events[0].ACP.ToolCalls, call)
			if len(got.Calls) != 0 {
				t.Fatalf("snapshot repeated transcript tools: %#v", got.Calls)
			}
		})
	}
	stored, err := store.LoadSessionEvents(id)
	if err != nil || len(stored) != 1 || stored[0].ACP == nil {
		t.Fatalf("stored events = %#v, err = %v", stored, err)
	}
	assertTranscriptToolPayload(t, stored[0].ACP.ToolCalls, call)
}

func TestCanonicalEventsPreserveToolPayloadAcrossPlatforms(t *testing.T) {
	for _, platform := range []string{"mobile", "desktop"} {
		t.Run(platform, func(t *testing.T) {
			store, id := newEventThread(t)
			srv := &Server{Store: store, Events: sessionevents.New()}
			call := transcriptToolPayload(t)
			appendTool := func() sessionevents.Event {
				t.Helper()
				events := []sessionevents.Event{transcriptToolEvent(id, call)}
				if err := store.AppendSessionEvents(id, events...); err != nil {
					t.Fatal(err)
				}
				return events[0]
			}
			appendTool()
			stream := openThreadEvents(t, srv, id, platform)
			replay := nextThreadEvent(t, stream)
			if replay.Seq == 0 || replay.ACP == nil {
				t.Fatalf("unexpected tool replay: %+v", replay)
			}
			assertTranscriptToolPayload(t, replay.ACP.ToolCalls, call)
			call.ID = "tool-2"
			srv.Events.Publish(appendTool())
			live := nextThreadEvent(t, stream)
			if live.Seq <= replay.Seq || live.ACP == nil {
				t.Fatalf("unexpected live tool: %+v", live)
			}
			assertTranscriptToolPayload(t, live.ACP.ToolCalls, call)
		})
	}
}

func transcriptToolEvent(sessionID string, call sessionevents.ACPToolCall) sessionevents.Event {
	return sessionevents.Event{
		SessionID: sessionID, Type: "acp_tool",
		ACP: &sessionevents.ACPEvent{
			ID: sessionID, Agent: "claude", State: acp.StateRunning,
			ToolCalls: []sessionevents.ACPToolCall{call},
		},
	}
}

func transcriptToolPayload(t *testing.T) sessionevents.ACPToolCall {
	t.Helper()
	var call sessionevents.ACPToolCall
	if err := json.Unmarshal([]byte(`{
		"id":"tool-1","title":"Inspect project files","status":"completed",
		"kind":"execute","tool_name":"Bash",
		"raw_input":{"command":"ls src","description":"Inspect project files","timeout":120000},
		"raw_output":{"stdout":"app.go\n","exit_code":0},
		"content":[{"type":"text","text":"app.go\n"}],
		"locations":[{"path":"/workspace/src/app.go","line":12}],
		"runtime":{"terminal_id":"terminal-1","terminal_cwd":"/workspace","elapsed_time_seconds":1.5,"terminal_output":"ok\n","terminal_exit_code":0},
		"started_at":"2026-09-14T12:00:00Z","updated_at":"2026-09-14T12:00:02Z"
	}`), &call); err != nil {
		t.Fatal(err)
	}
	return call
}

func assertTranscriptToolPayload(t *testing.T, calls []sessionevents.ACPToolCall, want sessionevents.ACPToolCall) {
	t.Helper()
	if len(calls) != 1 {
		t.Fatalf("tool calls = %#v", calls)
	}
	gotJSON, err := json.Marshal(calls[0])
	if err != nil {
		t.Fatal(err)
	}
	wantJSON, err := json.Marshal(want)
	if err != nil {
		t.Fatal(err)
	}
	if string(gotJSON) != string(wantJSON) {
		t.Fatalf("tool payload changed\ngot:  %s\nwant: %s", gotJSON, wantJSON)
	}
}
