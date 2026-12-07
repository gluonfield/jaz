package acp

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/acp-transport/jsonrpc"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
)

func TestCloudLocalACPDoesNotWaitForInteractiveApproval(t *testing.T) {
	const permission = `{"sessionId":"native","toolCall":{"toolCallId":"tool"},"options":[{"optionId":"allow","name":"Allow","kind":"allow_once"}]}`
	for _, tc := range []struct {
		name       string
		toolKind   string
		method     string
		params     string
		wantResult string
		promptErr  error
		allowed    bool
	}{
		{name: "plan exit", toolKind: "switch_mode", method: acpschema.ClientMethodSessionRequestPermission, params: permission, wantResult: `"outcome":"cancelled"`},
		{name: "unknown tool kind", method: acpschema.ClientMethodSessionRequestPermission, params: permission, wantResult: `"outcome":"cancelled"`},
		{
			name: "structured question", method: acpschema.ClientMethodElicitationCreate,
			params:     `{"sessionId":"native","mode":"form","message":"Where?","requestedSchema":{"type":"object","properties":{"path":{"type":"string"}}}}`,
			wantResult: `"action":"cancel"`, promptErr: errors.New("adapter discarded the form"),
		},
		{name: "ordinary read", toolKind: "read", method: acpschema.ClientMethodSessionRequestPermission, params: permission, wantResult: `"optionId":"allow"`, allowed: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store, err := jsonstore.New(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			session, err := store.CreateSession(storage.CreateSession{
				Slug: "cloud-native", Runtime: storage.RuntimeACP, SourceType: storage.SourceCloudLocalExec,
			})
			if err != nil {
				t.Fatal(err)
			}
			manager := NewManager(store, Config{}, nil)
			manager.Events = sessionevents.New()
			job := newIdleJob(session, AgentClaude, "native", "", ModeState{})
			manager.addJob(job, nil)
			done := job.startTurn(CompletionAsync, false, false)
			if tc.toolKind != "" {
				manager.applyJobUpdate(job, mustJSON(t, map[string]string{
					"sessionUpdate": "tool_call", "toolCallId": "tool", "kind": tc.toolKind, "title": "Test tool", "status": "pending",
				}))
			}
			ctx, cancel := context.WithTimeout(t.Context(), time.Second)
			defer cancel()
			response, rpcErr := manager.handleJSONRPC(ctx, jsonrpc.Request{
				Method: tc.method, Params: json.RawMessage(tc.params),
			})
			if ctx.Err() != nil || rpcErr != nil || !strings.Contains(string(response), tc.wantResult) {
				t.Fatalf("ACP callback response = %s, RPC error = %v, context error = %v", response, rpcErr, ctx.Err())
			}
			events, err := store.LoadSessionEvents(session.ID)
			if err != nil {
				t.Fatal(err)
			}
			for _, event := range events {
				if event.Type == "permission_request" {
					t.Fatal("Cloud-local runner published an unanswerable permission")
				}
			}

			if tc.promptErr != nil {
				manager.failPromptCall(done, job, tc.promptErr)
			} else if tc.allowed {
				manager.completePromptCall(done, job, StopReasonEndTurn, nil)
			} else {
				manager.completePromptCall(done, job, StopReasonCancelled, nil)
			}
			final := job.Snapshot()
			if tc.allowed {
				if final.State != StateIdle || final.Error != "" {
					t.Fatalf("ordinary tool turn = %s, %q", final.State, final.Error)
				}
			} else if final.State != StateFailed || !strings.Contains(final.Error, "Start a Local thread") {
				t.Fatalf("blocked turn = %s, %q", final.State, final.Error)
			}
		})
	}
}
