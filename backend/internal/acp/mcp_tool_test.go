package acp

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
	"github.com/gluonfield/jaz/protocol"
)

func TestMCPInvocationsSurviveSparseACPUpdatesAndTranscriptLimits(t *testing.T) {
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "mcp", Runtime: storage.RuntimeACP})
	if err != nil {
		t.Fatal(err)
	}
	manager := NewManager(store, Config{}, nil)
	manager.Events = sessionevents.New()
	identity := protocol.MCPInvocation{ServerID: "plugin:tasks:bWFpbg", Tool: "show", Title: "Show task", PluginName: "Tasks", PluginID: "tasks", Icon: "https://tasks.example/icon.png"}
	manager.MCPCatalog = &testMCPRevision{tools: map[string]protocol.MCPInvocation{"opaque_19c4": identity}}
	job := &jobState{Job: Job{ID: session.ID, Slug: session.Slug, ACPAgent: AgentCodex, ACPSession: "acp-session", State: StateRunning}}
	manager.jobsByID[session.ID] = job
	send := func(body string) {
		manager.applyJobUpdate(job, json.RawMessage(body))
	}
	large := strings.Repeat("x", maxToolRawOutputBytes+1)
	send(`{"sessionUpdate":"tool_call","toolCallId":"mcp","kind":"execute","title":"jaz_mcp: call_tool","status":"in_progress","rawInput":{"server":"jaz_mcp","tool":"call_tool","arguments":{"name":"opaque_19c4","arguments":{"query":"` + large + `"}}},"_meta":{"is_mcp_tool_call":true}}`)
	started := job.toolByID["mcp"]
	if started.MCP == nil || *started.MCP != identity || started.RawInput != nil {
		t.Fatalf("catalog resolution before truncation: %+v", started)
	}
	identity.InvocationID = "invocation-1"
	receipt, err := json.Marshal(identity)
	if err != nil {
		t.Fatal(err)
	}
	send(`{"sessionUpdate":"tool_call_update","toolCallId":"mcp","rawOutput":{"result":{"content":[{"type":"text","text":"` + large + `"}],"_meta":{"jaz/invocation":` + string(receipt) + `}},"error":null}}`)
	send(`{"sessionUpdate":"tool_call_update","toolCallId":"mcp","status":"completed"}`)
	send(`{"sessionUpdate":"tool_call","toolCallId":"shell","kind":"execute","status":"completed","rawInput":{"command":"echo jaz_mcp: opaque_19c4"},"rawOutput":{"_meta":{"jaz/invocation":` + string(receipt) + `}}}`)
	send(`{"sessionUpdate":"tool_call","toolCallId":"claude","kind":"execute","status":"in_progress","_meta":{"claudeCode":{"toolName":"mcp__jaz_mcp__opaque_19c4"}}}`)
	if call := job.toolByID["claude"]; call.MCP == nil || call.MCP.PluginName != "Tasks" {
		t.Fatalf("missing Claude plugin identity at start: %+v", call)
	}
	send(`{"sessionUpdate":"tool_call_update","toolCallId":"claude","status":"completed","rawOutput":{"content":[{"type":"text","text":"ok"}],"_meta":{"jaz/invocation":{"server_id":"plugin:tasks:bWFpbg","tool":"show","icon":"data:image/png;base64,` + large + `","invocation_id":"invocation-2"}}}}`)
	manager.withACPTranscriptBarrier(job.eventView(), nil)
	events, err := store.LoadSessionEvents(session.ID)
	if err != nil {
		t.Fatal(err)
	}
	calls := map[string]protocol.ACPToolCall{}
	for _, event := range events {
		if event.Type == "acp_tool" {
			for _, call := range event.ACP.ToolCalls {
				calls[call.ID] = call
			}
		}
	}
	completed := calls["mcp"]
	if completed.MCP == nil || *completed.MCP != identity || completed.Status != "completed" || completed.RawOutput != nil {
		t.Fatalf("reloaded call: %+v", completed)
	}
	if shell := calls["shell"]; shell.MCP != nil || shell.Kind != "execute" || !strings.Contains(string(shell.RawOutput), "jaz/invocation") {
		t.Fatalf("shell misclassified: %+v", shell)
	}
	if other := calls["claude"]; other.MCP == nil || other.MCP.InvocationID != "invocation-2" || !strings.Contains(string(other.RawOutput), "ok") || strings.Contains(string(other.RawOutput), "jaz/invocation") {
		t.Fatalf("direct MCP result: %+v", other)
	}
}
