package cloudlocal

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/protocol"
)

type interruptedLink struct {
	batches     []protocol.AppendLocalTurnEventsRequest
	completions []protocol.CompleteLocalTurnRequest
}

func (l *interruptedLink) AppendLocalTurnEvents(_ context.Context, _ cloudsync.LocalTurnRef, req protocol.AppendLocalTurnEventsRequest) (time.Time, error) {
	l.batches = append(l.batches, req)
	if len(l.batches) == 1 {
		return time.Time{}, errors.New("lost receipt")
	}
	return time.Now().Add(time.Minute), nil
}

func (l *interruptedLink) CompleteLocalTurn(_ context.Context, _ cloudsync.LocalTurnRef, req protocol.CompleteLocalTurnRequest) error {
	l.completions = append(l.completions, req)
	if len(l.completions) == 1 {
		return errors.New("lost completion")
	}
	return nil
}

func TestRelayReopensBufferedNativeTurn(t *testing.T) {
	root := t.TempDir()
	open := func() *sqlite.Store {
		store, err := sqlite.New(root)
		if err != nil {
			t.Fatal(err)
		}
		return store
	}
	store := open()
	runner, err := store.CreateSession(storage.CreateSession{WorkspaceID: "team", SourceType: storage.SourceCloudLocalExec, SourceID: "thread"})
	if err != nil {
		t.Fatal(err)
	}
	ref := cloudsync.LocalTurnRef{RunnerID: runner.ID, WorkspaceID: "team", ThreadID: "thread", TurnID: "turn", Epoch: 3}
	pending := Relay{Ref: ref, Events: store}
	if result, err := pending.Restore(false); err != nil || result != nil {
		t.Fatalf("first claim = %+v, %v", result, err)
	}
	if interrupted, err := pending.Restore(true); err != nil || interrupted == nil || interrupted.State != acp.StateInterrupted {
		t.Fatalf("must not start the same prompt twice: %+v, %v", interrupted, err)
	}
	tool := func(status string) protocol.Event {
		return protocol.Event{Type: "acp_tool", ACP: &protocol.ACPEvent{ID: runner.ID, ToolCalls: []protocol.ACPToolCall{
			{ID: "same-call", Status: status, ToolName: "read", RawInput: map[string]any{"key": "document"}, RawOutput: json.RawMessage(`{"label":"result"}`)},
		}}}
	}
	err = store.AppendSessionEvents(runner.ID, tool("running"), tool("completed"),
		protocol.Event{Type: "acp_image", ACP: &protocol.ACPEvent{ID: runner.ID, Images: []protocol.Image{{Base64: "YWJj", Path: "private.png"}}}},
		*InputEvent("followup"),
		protocol.Event{Type: sessionevents.TypeTurnFinished, Content: ref.TurnID, ACP: &protocol.ACPEvent{State: acp.StateIdle, Assistant: "final"}},
	)
	if err != nil {
		t.Fatal(err)
	}
	store.Close()
	db := open()
	defer db.Close()
	link := &interruptedLink{}
	finished := make(chan *protocol.ACPEvent, 1)
	resumed := Relay{Ref: ref, Events: db, Finished: finished, Cloud: link, Bus: sessionevents.New(), ExpiresAt: time.Now().Add(time.Minute)}
	result, err := resumed.Restore(true)
	if err != nil || result == nil {
		t.Fatalf("recovery = %+v, %v", result, err)
	}
	finished <- result
	resumed.Run()
	if len(link.batches) != 2 || !reflect.DeepEqual(link.batches[0], link.batches[1]) || !reflect.DeepEqual(link.batches[0].AckIDs, []string{"followup"}) || len(link.batches[0].Events) != 2 {
		t.Fatalf("lost or inconsistent retry across %d batches", len(link.batches))
	}
	for _, item := range link.batches[0].Events {
		if strings.Contains(string(item.Payload), runner.ID) || strings.Contains(string(item.Payload), "private.png") {
			t.Fatalf("private runner details crossed the relay: %s", item.Payload)
		}
	}
	if len(link.completions) != 2 || !reflect.DeepEqual(link.completions[0], link.completions[1]) {
		t.Fatalf("replayed completions = %+v", link.completions)
	}
	completion := link.completions[0]
	if completion.Status != "completed" || completion.AssistantText != "final" || len(completion.Steps) != 3 || completion.Steps[2].InputID != "followup" {
		t.Fatalf("completion = %+v", completion)
	}
	calls, images := completion.Steps[0].Tools, completion.Steps[1].Images
	if len(calls) != 1 || calls[0].IsError || !strings.Contains(calls[0].Output, "result") || string(calls[0].Arguments) != `{"key":"document"}` || len(images) != 1 || images[0].Base64 != "YWJj" || images[0].Path != "" {
		t.Fatalf("handoff = %+v", completion.Steps)
	}
}
