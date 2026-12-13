package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/cloudlocal"
	"github.com/gluonfield/jaz/backend/internal/sessionlock"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/protocol"
)

type waitingLocalBridge struct {
	stubModeBBridge
	requests []protocol.LocalTurnRequest
}

func (b *waitingLocalBridge) StartLocalTurn(_ context.Context, _, _ string, req protocol.LocalTurnRequest) (protocol.LocalTurnLease, int, error) {
	b.requests = append(b.requests, req)
	state := "queued"
	if req.Mode == "steer" {
		state = "submitted"
	}
	return protocol.LocalTurnLease{TurnSubmission: protocol.TurnSubmission{
		Turn: protocol.Turn{ID: "queued", ClientRequestID: req.ClientRequestID, Status: state}, Queued: true,
	}}, http.StatusAccepted, nil
}

func TestDesktopSteersActiveCloudRunner(t *testing.T) {
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	const workspace, id = "ws-cloud", "cloud-thread"
	runner, err := store.CreateSession(storage.CreateSession{
		Runtime: storage.RuntimeACP, RuntimeRef: &storage.RuntimeRef{Type: storage.RuntimeACP, Agent: acp.AgentCodex},
		SourceType: storage.SourceCloudLocalExec, SourceID: id, WorkspaceID: workspace,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.StartSessionTurn(runner.ID, storage.Turn{}, storage.UserMessageRecord("Original", nil, nil)); err != nil {
		t.Fatal(err)
	}
	bridge := &waitingLocalBridge{}
	manager := &fakeACPManager{job: acp.Job{ID: runner.ID, State: acp.StateRunning}, steerSupported: true}
	srv := &Server{Store: store, ACP: manager, Cloud: bridge, Locks: sessionlock.New()}
	key := cloudLocalKey(workspace, id)
	srv.activeLocalTurns.Store(key, &activeCloudLocalTurn{runnerID: runner.ID, turnID: "turn-one", requestID: "initial"})
	post := func(body string, expected int) protocol.TurnSubmission {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "/v1/threads/"+id+"/turns", nil)
		req.Pattern = threadTurnRoute
		rec := httptest.NewRecorder()
		var result protocol.TurnSubmission
		if !srv.trySubmitModeBTurn(rec, req, workspace, id, json.RawMessage(body)) || rec.Code != expected || json.Unmarshal(rec.Body.Bytes(), &result) != nil {
			t.Fatalf("response = %d %s", rec.Code, rec.Body)
		}
		return result
	}
	post(`{"mode":"invalid","text":"bad"}`, http.StatusBadRequest)
	post(`{"mode":"steer","text":"bad","require_sandbox":true}`, http.StatusBadRequest)
	post(`{"mode":"steer","text":"bad","device_grant_id":"device"}`, http.StatusBadRequest)
	post(`{"mode":"steer","text":"bad","execution_mode":"local_acp","device_cwd":"/work"}`, http.StatusBadRequest)
	queue := post(`{"mode":"queue","text":"later","client_request_id":"later"}`, http.StatusAccepted)
	if !queue.Queued || manager.steered.Message != "" || len(bridge.requests) != 1 || bridge.requests[0].Mode != "queue" {
		t.Fatalf("explicit queue = %+v, requests = %+v", queue, bridge.requests)
	}
	const voice = `"contexts":[{"type":"voice","id":"call","request_id":"answer"}]`
	const body = `{"mode":"steer","text":"edit now","client_request_id":"edit",` + voice + `}`
	sent := post(body, http.StatusCreated)
	input := manager.steered
	if sent.Queued || sent.Replayed || sent.Turn.ID != "turn-one" || sent.Turn.ThreadID != id || sent.Turn.ClientRequestID != "edit" ||
		input.ClientRequestID != "edit" || input.Message != "edit now" || input.InputEvent == nil || input.InputEvent.Type != cloudlocal.InputEventType {
		t.Fatalf("send = %+v, steer = %+v", sent, input)
	}
	// Persist the receipt and relay event written together by ACP.Steer.
	msg := storage.UserMessageRecord(input.Message, nil, nil)
	msg.Receipt = input.Receipt
	if err := store.UpdateTurn(runner.ID, storage.TurnUpdate{InputEvent: input.InputEvent}, msg); err != nil {
		t.Fatal(err)
	}
	manager.steered = acp.SteerRequest{}
	srv.activeLocalTurns.Store(key, &activeCloudLocalTurn{runnerID: runner.ID, turnID: "turn-two", requestID: "next"})
	retry := post(`{"mode":"steer","text":"edit now",`+voice+`}`, http.StatusOK)
	if !retry.Replayed || retry.Queued || retry.Turn.ID != sent.Turn.ID || retry.Turn.ClientRequestID != sent.Turn.ClientRequestID || manager.steered.Message != "" || len(bridge.requests) != 1 {
		t.Fatalf("replay = %+v, requests = %+v", retry, bridge.requests)
	}
	post(`{"mode":"steer","text":"different","client_request_id":"edit"}`, http.StatusConflict)
	media := post(`{"mode":"steer","attachment_ids":["upload"],"client_request_id":"file"}`, http.StatusAccepted)
	if media.Queued || len(bridge.requests) != 2 || bridge.requests[1].Mode != "steer" || len(bridge.requests[1].AttachmentIDs) != 1 || bridge.requests[1].AttachmentIDs[0] != "upload" || manager.steered.Message != "" {
		t.Fatal("Cloud media must stay with its lease")
	}
	manager.steerErr = acp.ErrSteeringUnsupported
	fallback := post(`{"mode":"steer","text":"still send","client_request_id":"late"}`, http.StatusAccepted)
	if fallback.Queued || len(bridge.requests) != 3 || bridge.requests[2].Mode != "steer" || bridge.requests[2].ClientRequestID != "late" {
		t.Fatalf("late fallback = %+v, requests = %+v", fallback, bridge.requests)
	}
}
