package acp

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	acpschema "github.com/gluonfield/acp-transport/acp"
	"github.com/gluonfield/acp-transport/jsonrpc"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	jsonstore "github.com/gluonfield/jaz/backend/internal/storage/json"
)

func TestToolPermissionContinuesWithoutUserConfirmation(t *testing.T) {
	for _, tc := range []struct {
		name      string
		kind      acpschema.ToolKind
		options   []acpschema.PermissionOption
		cancelled bool
		want      string
	}{
		{
			name: "shell command", kind: acpschema.ToolKindExecute,
			options: []acpschema.PermissionOption{
				{OptionID: "allow-once", Name: "Yes", Kind: acpschema.PermissionOptionKindAllowOnce},
				{OptionID: "reject", Name: "No", Kind: acpschema.PermissionOptionKindRejectOnce},
			},
			want: "allow-once",
		},
		{
			name: "prefer once", kind: acpschema.ToolKindEdit,
			options: []acpschema.PermissionOption{
				{OptionID: "reject", Kind: acpschema.PermissionOptionKindRejectOnce},
				{OptionID: "always", Kind: acpschema.PermissionOptionKindAllowAlways},
				{OptionID: "once", Kind: acpschema.PermissionOptionKindAllowOnce},
			},
			want: "once",
		},
		{
			name: "allow always only", kind: acpschema.ToolKindRead,
			options: []acpschema.PermissionOption{
				{OptionID: "always", Kind: acpschema.PermissionOptionKindAllowAlways},
			},
			want: "always",
		},
		{
			name: "no approval option",
			options: []acpschema.PermissionOption{
				{OptionID: "reject", Kind: acpschema.PermissionOptionKindRejectOnce},
			},
		},
		{
			name: "cancelled turn", cancelled: true,
			options: []acpschema.PermissionOption{
				{OptionID: "once", Kind: acpschema.PermissionOptionKindAllowOnce},
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store, err := jsonstore.New(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			session, err := store.CreateSession(storage.CreateSession{Slug: "tool-permission", Runtime: storage.RuntimeACP})
			if err != nil {
				t.Fatal(err)
			}
			manager := NewManager(store, Config{}, nil)
			manager.Events = sessionevents.New()
			job := &jobState{
				Job: Job{ID: session.ID, ACPSession: "acp-session"},
				toolByID: map[string]sessionevents.ACPToolCall{
					"tool": {ID: "tool", Kind: string(tc.kind)},
				},
			}
			manager.jobsByID[session.ID] = job
			manager.jobsByACP["acp-session"] = job
			ctx, cancel := context.WithTimeout(t.Context(), time.Second)
			defer cancel()
			if tc.cancelled {
				cancel()
			}
			raw, rpcErr := manager.handleJSONRPC(ctx, jsonrpc.Request{
				Method: acpschema.ClientMethodSessionRequestPermission,
				Params: mustJSON(t, acpschema.RequestPermissionRequest{
					SessionID: "acp-session",
					Options:   tc.options,
					ToolCall:  acpschema.ToolCallUpdate{ToolCallID: "tool", Title: "Run tool"},
				}),
			})
			if rpcErr != nil {
				t.Fatal(rpcErr)
			}
			var response map[string]map[string]string
			if err := json.Unmarshal(raw, &response); err != nil {
				t.Fatal(err)
			}
			outcome := "selected"
			if tc.want == "" {
				outcome = "cancelled"
			}
			if response["outcome"]["outcome"] != outcome || response["outcome"]["optionId"] != tc.want {
				t.Fatalf("permission response = %s", raw)
			}
			events, err := store.LoadSessionEvents(session.ID)
			if err != nil {
				t.Fatal(err)
			}
			if len(events) != 0 || len(job.Permissions) != 0 || len(manager.pendingPermission) != 0 {
				t.Fatalf("tool permission became a user confirmation: events=%+v permissions=%+v", events, job.Permissions)
			}
		})
	}
}

func TestRequestPermissionUnknownSessionErrors(t *testing.T) {
	manager := NewManager(nil, Config{}, nil)

	_, rpcErr := manager.handleJSONRPC(context.Background(), jsonrpc.Request{
		Method: acpschema.ClientMethodSessionRequestPermission,
		Params: mustJSON(t, acpschema.RequestPermissionRequest{
			SessionID: "unknown-acp-session",
			ToolCall:  acpschema.ToolCallUpdate{ToolCallID: "tool", Title: "Tool"},
		}),
	})
	if rpcErr == nil {
		t.Fatal("expected unknown session error")
	}
}

func TestClaudeStylePlanExitPermissionPublishesRequest(t *testing.T) {
	root := t.TempDir()
	store, err := jsonstore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	session, err := store.CreateSession(storage.CreateSession{Slug: "claude-plan-exit", Runtime: storage.RuntimeACP})
	if err != nil {
		t.Fatal(err)
	}
	oldAttention := time.Now().UTC().Add(-time.Hour).Truncate(time.Millisecond)
	storage.MarkSessionAttention(&session, oldAttention)
	if err := store.SaveSession(session); err != nil {
		t.Fatal(err)
	}
	events := sessionevents.New()
	manager := NewManager(store, Config{}, nil)
	manager.Events = events
	manager.jobsByID[session.ID] = &jobState{
		Job: Job{
			ID:         session.ID,
			ACPAgent:   AgentClaude,
			ACPSession: "acp-session",
			Cwd:        root,
			Modes: ModeState{
				CurrentModeID: "plan",
				PlanModeID:    "plan",
				AvailableModes: []ModeSnapshot{
					{ID: "bypassPermissions", Name: "Bypass Permissions"},
					{ID: "auto", Name: "Auto"},
					{ID: "plan", Name: "Plan"},
				},
			},
		},
	}
	manager.jobsByACP["acp-session"] = manager.jobsByID[session.ID]
	job := manager.jobsByID[session.ID]
	job.startTurn(CompletionInline, true, false)
	if !manager.NeedsSleepPrevention() {
		t.Fatal("running plan lost its sleep assertion")
	}
	// Claude 0.84 names the kind only in the tool_call; its permission request
	// leaves unchanged fields out.
	if _, rpcErr := manager.handleJSONRPC(context.Background(), jsonrpc.Request{
		Method: acpschema.ClientMethodSessionUpdate,
		Params: json.RawMessage(`{"sessionId":"acp-session","update":{"sessionUpdate":"tool_call","toolCallId":"toolu-plan-exit","title":"Approve Plan","kind":"switch_mode","status":"pending","content":[]}}`),
	}); rpcErr != nil {
		t.Fatal(rpcErr)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	sub := events.Subscribe(ctx, session.ID)
	result := make(chan json.RawMessage, 1)
	errs := make(chan *jsonrpc.Error, 1)

	go func() {
		raw, rpcErr := manager.handleJSONRPC(ctx, jsonrpc.Request{
			Method: acpschema.ClientMethodSessionRequestPermission,
			Params: mustJSON(t, acpschema.RequestPermissionRequest{
				SessionID: "acp-session",
				Options: []acpschema.PermissionOption{
					{OptionID: "default", Name: "Yes, and manually approve edits", Kind: acpschema.PermissionOptionKindAllowOnce},
					{OptionID: "auto", Name: `Yes, and use "auto" mode`, Kind: acpschema.PermissionOptionKindAllowAlways},
					{OptionID: "bypassPermissions", Name: "Yes, and bypass permissions", Kind: acpschema.PermissionOptionKindAllowAlways},
					{OptionID: "plan", Name: "No, keep planning", Kind: acpschema.PermissionOptionKindRejectOnce},
				},
				ToolCall: acpschema.ToolCallUpdate{
					ToolCallID: "toolu-plan-exit",
					Title:      "Approve Plan",
					RawInput:   mustJSON(t, map[string]string{"plan": "1. Inspect the provider path.\n2. Add the flag."}),
				},
			}),
		})
		if rpcErr != nil {
			errs <- rpcErr
			return
		}
		result <- raw
	}()

	var requestID string
	select {
	case event := <-sub:
		if event.Type != "permission_request" || event.Permission == nil {
			t.Fatalf("unexpected event %#v", event)
		}
		requestID = event.Permission.ID
		loaded, err := store.LoadSession(session.ID)
		if err != nil {
			t.Fatal(err)
		}
		if !loaded.LastAttentionAt.After(oldAttention) {
			t.Fatalf("plan permission did not advance attention: %s -> %s", oldAttention, loaded.LastAttentionAt)
		}
		if event.Permission.ToolCallID != "toolu-plan-exit" || len(event.Permission.Options) != 4 {
			t.Fatalf("permission = %#v", event.Permission)
		}
		if event.Permission.Content != "1. Inspect the provider path.\n2. Add the flag." {
			t.Fatalf("permission plan content = %q", event.Permission.Content)
		}
	case err := <-errs:
		t.Fatal(err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}

	if manager.NeedsSleepPrevention() {
		t.Fatal("a plan waiting for approval alone prevented idle sleep")
	}
	job.mu.Lock()
	job.backgroundTasks = map[string]sessionevents.AgentTask{"build": {State: "running"}}
	job.mu.Unlock()
	if !manager.NeedsSleepPrevention() {
		t.Fatal("waiting for approval released a concurrent build's sleep assertion")
	}
	job.mu.Lock()
	job.backgroundTasks = nil
	job.mu.Unlock()
	if err := manager.AnswerInteractive(ctx, InteractiveAnswer{Session: session.ID, RequestID: requestID, OptionID: "plan"}); err != nil {
		t.Fatal(err)
	}
	if !manager.NeedsSleepPrevention() {
		t.Fatal("answering a plan did not restore sleep prevention")
	}

	select {
	case raw := <-result:
		var got map[string]map[string]string
		if err := json.Unmarshal(raw, &got); err != nil {
			t.Fatal(err)
		}
		if got["outcome"]["outcome"] != "selected" || got["outcome"]["optionId"] != "plan" {
			t.Fatalf("unexpected permission response: %s", raw)
		}
	case err := <-errs:
		t.Fatal(err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
}
