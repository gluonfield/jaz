package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gluonfield/acp-transport/jsonrpc"
	"github.com/gluonfield/acp-transport/stdio"
	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/httpapi/modelcapabilities"
	"github.com/gluonfield/jaz/backend/internal/machinebridge"
	"github.com/gluonfield/jaz/backend/internal/modelcatalog"
	"github.com/gluonfield/jaz/backend/internal/projects"
	"github.com/gluonfield/jaz/backend/internal/runtimefiles"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/sessionlock"
	"github.com/gluonfield/jaz/backend/internal/storage"
	sqlitestore "github.com/gluonfield/jaz/backend/internal/storage/sqlite"
	"github.com/gluonfield/jaz/protocol"
)

func TestCloudExecutionACPProcess(t *testing.T) {
	canceledPath := os.Getenv("JAZ_TEST_CLOUD_EXECUTION_CANCEL")
	if canceledPath == "" {
		return
	}
	canceled := make(chan struct{}, 1)
	var peer *jsonrpc.Peer
	peer = jsonrpc.NewPeer(stdio.New(os.Stdin, os.Stdout), jsonrpc.HandlerFunc(func(ctx context.Context, req jsonrpc.Request) (json.RawMessage, *jsonrpc.Error) {
		switch req.Method {
		case "initialize":
			return json.RawMessage(`{"protocolVersion":1,"agentCapabilities":{"loadSession":true}}`), nil
		case "session/new":
			return json.RawMessage(`{"sessionId":"fixture-session"}`), nil
		case "session/load":
			return json.RawMessage(`{}`), nil
		case "session/cancel":
			canceled <- struct{}{}
			return nil, nil
		case "session/prompt":
			var input struct {
				SessionID string `json:"sessionId"`
				Prompt    []struct {
					Text string `json:"text"`
				} `json:"prompt"`
			}
			if err := json.Unmarshal(req.Params, &input); err != nil || len(input.Prompt) == 0 {
				return nil, jsonrpc.InvalidParams("prompt text is required", nil)
			}
			message := input.Prompt[len(input.Prompt)-1].Text
			for _, chunk := range []struct{ kind, text string }{
				{"agent_thought_chunk", "Fixture reasoning"},
				{"agent_message_chunk", "Answer to " + message},
			} {
				if err := peer.Notify(ctx, "session/update", map[string]any{
					"sessionId": input.SessionID,
					"update":    map[string]any{"sessionUpdate": chunk.kind, "content": map[string]string{"type": "text", "text": chunk.text}},
				}); err != nil {
					return nil, jsonrpc.InternalError(err.Error(), nil)
				}
			}
			if message == "fence" {
				select {
				case <-canceled:
				case <-ctx.Done():
					return nil, jsonrpc.InternalError(ctx.Err().Error(), nil)
				}
				if err := os.WriteFile(canceledPath, nil, 0o600); err != nil {
					return nil, jsonrpc.InternalError(err.Error(), nil)
				}
				return json.RawMessage(`{"stopReason":"cancelled"}`), nil
			}
			return json.RawMessage(`{"stopReason":"end_turn"}`), nil
		default:
			return nil, jsonrpc.MethodNotFound(req.Method)
		}
	}))
	_ = peer.Serve(t.Context())
}

func TestCloudDesktopExecutionUsesCanonicalThreadAndTurn(t *testing.T) {
	const workspace = "cloud-workspace"
	const remoteThread = "cloud-native"
	const nativePath = "/v1/threads/" + remoteThread
	store, err := sqlitestore.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	reply := make(chan protocol.CompleteLocalTurnRequest, 1)
	events := make(chan protocol.AppendLocalTurnEventsRequest, 5)
	fenceArrived := make(chan struct{}, 1)
	releaseFence := make(chan struct{})
	folder, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(t.TempDir(), "project")
	if err := os.Symlink(folder, alias); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	mode := "local_acp"
	seen := map[string]bool{}
	var waiting string
	var throttled bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture" {
			t.Error("Cloud request did not use workspace credentials")
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/v1/spaces/project-1":
			writeJSON(w, http.StatusOK, map[string]any{"id": "project-1", "local_folders": []storage.ProjectLocalFolder{
				{ID: "fld_pumps", DeviceID: "machine-1", Path: alias, IsDefault: true, WorktreeMode: "off"},
			}})
		case "/v1/threads":
			var create map[string]any
			_ = json.NewDecoder(r.Body).Decode(&create)
			if create["space_id"] != "project-1" || create["directory"] != nil {
				t.Errorf("canonical create = %v", create)
			}
			id := remoteThread
			if create["executor_target"] == "device:machine-1" {
				id = "cloud-device"
				if create["device_grant_id"] != "workspace" || create["device_cwd"] != folder || create["initial_message"] == nil {
					t.Errorf("device thread lost its execution binding: %v", create)
				}
			} else if create["initial_message"] != nil {
				t.Errorf("native opening was sent to the Cloud harness: %v", create)
			}
			writeJSON(w, http.StatusCreated, map[string]any{"id": id, "run_id": "run-1", "status": "idle"})
		case nativePath:
			mu.Lock()
			defer mu.Unlock()
			writeJSON(w, http.StatusOK, map[string]any{"id": remoteThread, "runtime_ref_json": map[string]string{"execution_mode": mode}})
		case nativePath + "/turns":
			writeJSON(w, http.StatusCreated, map[string]any{"turn": map[string]string{"id": "switched-on-web"}})
		case nativePath + "/local-turns":
			var input cloudsync.StartLocalTurnRequest
			_ = json.NewDecoder(r.Body).Decode(&input)
			mu.Lock()
			defer mu.Unlock()
			if input.RunnerID == "" || (!input.ClaimNext && input.ClientRequestID == "") {
				t.Error("unbound lease")
			}
			if input.ExecutorTarget != "" {
				t.Errorf("machine status changed admission identity for %q: %q", input.ClientRequestID, input.ExecutorTarget)
			}
			if input.ClaimNext {
				if waiting == "" {
					writeJSON(w, 200, protocol.LocalTurnLease{})
					return
				}
				if !throttled {
					throttled = true
					writeError(w, http.StatusTooManyRequests, errors.New("retry claim"))
					return
				}
				lease := protocol.LocalTurnLease{TurnEpoch: 10, RunID: "run-1", Input: &protocol.ThreadPrompt{Text: waiting}}
				lease.Turn = protocol.Turn{ID: "edited", ThreadID: remoteThread, TurnEpoch: 10, ClientRequestID: "followup", Status: "running"}
				waiting = ""
				writeJSON(w, 201, lease)
				return
			}
			if input.Text == "overlap" || strings.HasSuffix(input.Text, "followup") {
				if input.Text == "overlap" && input.Mode != "queue" {
					t.Errorf("explicit Queue reached Cloud with mode %q", input.Mode)
				}
				id := input.ClientRequestID
				replay := seen[id]
				seen[id] = true
				if !replay && id == "followup" {
					waiting = input.Text
				}
				status := http.StatusAccepted
				if replay {
					status = http.StatusOK
				}
				lease := protocol.LocalTurnLease{
					Turn:     protocol.Turn{ID: id, ThreadID: remoteThread, ClientRequestID: id, Status: "queued"},
					Replayed: replay, Waiting: id != "followup" || waiting != "",
				}
				if !lease.Waiting {
					lease.Turn.Status = "completed"
				}
				writeJSON(w, status, lease)
				return
			}
			if input.Agent != "fixture" || (input.Text == "" && len(input.Contexts) != 2) {
				t.Errorf("local turn input = %+v", input)
			}
			id := input.Text
			if id == "" {
				id = "comments"
			}
			writeJSON(w, http.StatusCreated, map[string]any{
				"turn":       map[string]any{"id": id, "thread_id": remoteThread, "turn_epoch": 9, "status": "running"},
				"turn_epoch": 9, "run_id": "run-1",
			})
		case nativePath + "/local-turns/opening/events":
			var batch protocol.AppendLocalTurnEventsRequest
			_ = json.NewDecoder(r.Body).Decode(&batch)
			events <- batch
			writeJSON(w, http.StatusCreated, map[string]any{"last_seq": 4})
		case nativePath + "/local-turns/opening/complete":
			var result protocol.CompleteLocalTurnRequest
			_ = json.NewDecoder(r.Body).Decode(&result)
			reply <- result
			writeJSON(w, http.StatusOK, map[string]any{"thread": map[string]any{"id": remoteThread, "run_id": "run-1", "status": "idle"}})
		case nativePath + "/local-turns/edited/events", nativePath + "/local-turns/comments/events":
			writeJSON(w, http.StatusCreated, map[string]any{"last_seq": 5})
		case nativePath + "/local-turns/edited/complete", nativePath + "/local-turns/comments/complete":
			var result protocol.CompleteLocalTurnRequest
			_ = json.NewDecoder(r.Body).Decode(&result)
			reply <- result
			writeJSON(w, http.StatusOK, map[string]any{"thread": map[string]any{"id": remoteThread, "run_id": "run-1", "status": "idle"}})
		case nativePath + "/local-turns/fence/events":
			fenceArrived <- struct{}{}
			select {
			case <-releaseFence:
			case <-r.Context().Done():
				return
			}
			writeJSON(w, http.StatusConflict, map[string]any{"error": "local turn is no longer active", "code": "turn_fenced"})
		case nativePath + "/cancel":
			writeJSON(w, http.StatusOK, map[string]any{"canceled": true, "turn": map[string]any{"id": "previous-turn"}})
		case nativePath + "/queue":
			mu.Lock()
			defer mu.Unlock()
			if r.Method == http.MethodPost {
				var req queueRequest
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
					t.Error(err)
				}
				if req.Op == "edit" && req.ID == "followup" {
					waiting = req.Message.Text
				}
			}
			var queue []protocol.QueuedTurn
			if waiting != "" {
				queue = append(queue, protocol.QueuedTurn{Turn: protocol.Turn{ID: "followup", ThreadID: remoteThread}, Message: protocol.QueuedPrompt{ThreadPrompt: protocol.ThreadPrompt{Text: waiting}}})
			}
			writeJSON(w, http.StatusOK, protocol.QueueState(queue, nil, true, false))
		case "/v1/threads/cloud-device/turns":
			var in map[string]any
			_ = json.NewDecoder(r.Body).Decode(&in)
			if in["executor_target"] != nil || in["device_grant_id"] != nil || in["device_cwd"] != nil {
				t.Errorf("desktop overrode Cloud execution: %v", in)
			}
			writeJSON(w, http.StatusCreated, map[string]any{"turn": map[string]string{"id": "device-turn"}})
		default:
			if r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/v1/threads/") {
				http.NotFound(w, r)
				return
			}
			t.Errorf("unexpected Cloud request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	defer func() {
		select {
		case <-releaseFence:
		default:
			close(releaseFence)
		}
	}()
	if err := store.SaveCloudAccount(t.Context(), storage.CloudAccount{ID: workspace, BaseURL: upstream.URL, Token: "fixture"}); err != nil {
		t.Fatal(err)
	}
	if err := store.ApplyCloudWorkspaceChange(t.Context(), storage.CloudWorkspaceChange{ActiveID: workspace}); err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	catalog := modelcatalog.NewService(nil)
	canceledPath := filepath.Join(root, "agent-canceled")
	manager := acp.NewManager(store, acp.Config{
		Root: root, Workspace: filepath.Join(root, "workspace"),
		Agents: map[string]acp.AgentConfig{"fixture": {
			Command: os.Args[0],
			Args:    []string{"-test.run=^TestCloudExecutionACPProcess$"},
			Env:     map[string]string{"JAZ_TEST_CLOUD_EXECUTION_CANCEL": canceledPath},
		}},
		ModelCatalog: catalog,
	}, nil)
	defer manager.Close()
	bus := sessionevents.New()
	manager.Events = bus
	cloud := cloudsync.New(store, nil)
	projectService := projects.New(runtimefiles.New(root), store, sessionevents.New())
	projectService.CloudFolders = cloud.SpaceLocalFolders
	server := &Server{Store: store, ACP: manager, Cloud: cloud, ModelCatalog: catalog, Projects: projectService, Locks: sessionlock.New(), Events: bus}
	server.MachineStatus = func() machinebridge.BridgeStatus {
		cfg := machinebridge.DefaultShareConfig(folder, "test")
		cfg.AllowExec = true
		return machinebridge.BridgeStatus{DeviceID: "machine-1", Connected: true, Config: cfg}
	}
	server.Routes = Routes{{
		Pattern: "GET /v1/model-providers/{provider}/models",
		Handler: http.HandlerFunc(modelcapabilities.NewHandler(catalog).ProviderModels),
	}}
	manager.TurnFinished = server.HandleACPTurnFinished
	handler := server.Handler()
	request := func(method, route, body string, status int) string {
		t.Helper()
		req := httptest.NewRequestWithContext(t.Context(), method, route, strings.NewReader(body))
		req.Header.Set("X-Jaz-Cloud-Workspace", workspace)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != status {
			t.Fatalf("%s %s = %d %s, want %d", method, route, rec.Code, rec.Body, status)
		}
		return rec.Body.String()
	}
	var settings agentSettingsResponse
	if err := json.Unmarshal([]byte(request(http.MethodGet, "/v1/settings/agents", "", http.StatusOK)), &settings); err != nil || len(settings.Agents) == 0 {
		t.Fatalf("Cloud workspace lost Desktop agent settings: %v", err)
	}
	var models struct {
		Models []acp.AgentModel `json:"models"`
	}
	modelBody := request(http.MethodGet, "/v1/model-providers/openai/models?agent=codex", "", http.StatusOK)
	if err := json.Unmarshal([]byte(modelBody), &models); err != nil || len(models.Models) == 0 {
		t.Fatalf("Cloud workspace lost Desktop provider models: %v", err)
	}
	out := request(http.MethodPost, "/v1/threads", `{"agent":"fixture","space_id":"project-1","execution_mode":"local_acp","initial_message":{"text":"opening"}}`, http.StatusCreated)
	if !strings.Contains(out, `"id":"cloud-native"`) || !strings.Contains(out, `"opening_turn_id":"opening"`) {
		t.Fatalf("missing canonical opening identifiers: %s", out)
	}
	select {
	case complete := <-reply:
		if complete.DeviceID != "machine-1" || complete.Status != "completed" || complete.TurnEpoch != 9 || !strings.Contains(complete.AssistantText, "Answer to opening") {
			t.Fatalf("completion = %+v", complete)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("native turn did not complete in Cloud")
	}
	var thought, answer bool
	for len(events) > 0 {
		batch := <-events
		if batch.TurnEpoch != 9 {
			t.Fatalf("event batch epoch = %d", batch.TurnEpoch)
		}
		for _, ev := range batch.Events {
			var frame protocol.Event
			if err := json.Unmarshal(ev.Payload, &frame); err != nil || frame.SessionID != remoteThread {
				t.Fatalf("invalid canonical event: %s, %v", ev.Payload, err)
			}
			thought = thought || ev.Type == protocol.TypeACPThought && frame.ACP != nil && frame.ACP.ID == remoteThread && frame.ACP.Thought == "Fixture reasoning"
			answer = answer || ev.Type == protocol.TypeACPMessage && frame.ACP != nil && frame.ACP.ID == remoteThread && frame.Content == "Answer to opening"
		}
	}
	if !thought || !answer {
		t.Fatalf("Cloud transcript missed native events, reasoning=%t answer=%t", thought, answer)
	}
	runner, err := server.findCloudLocalRunner(workspace, remoteThread)
	if err != nil || runner.ID == "" {
		t.Fatal("native runtime did not save resumable execution state")
	}
	if runner.SpaceID != "project-1" {
		t.Fatalf("runner project = %q, want the Cloud thread's project so its agent gets the project's instructions", runner.SpaceID)
	}
	request(http.MethodGet, "/v1/sessions/"+runner.ID, "", http.StatusNotFound)
	waitForRelayIdle := func() {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for {
			if _, active := server.activeLocalTurns.Load(cloudLocalKey(workspace, remoteThread)); !active {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("native turn relay did not release the runner after Cloud completion")
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
	waitForRelayIdle()
	if out := request(http.MethodPost, nativePath+"/turns", `{"contexts":[{"type":"selection","text":"first passage","comment":"check the timing"},{"type":"selection","text":"second passage","comment":"keep the example"}]}`, http.StatusCreated); !strings.Contains(out, `"comments"`) {
		t.Fatalf("comment-only turn did not start: %s", out)
	}
	select {
	case complete := <-reply:
		if complete.Status != "completed" || !strings.Contains(complete.AssistantText, "check the timing") || !strings.Contains(complete.AssistantText, "keep the example") {
			t.Fatalf("Desktop ACP did not receive both Cloud comments: %+v", complete)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("comment-only turn did not complete in Cloud")
	}
	waitForRelayIdle()
	request(http.MethodPost, nativePath+"/turns", `{"text":"fence"}`, http.StatusCreated)
	select {
	case <-fenceArrived:
	case <-time.After(5 * time.Second):
		t.Fatal("the native turn did not relay events")
	}
	const followup = `{"mode":"queue","text":"overlap","client_request_id":"followup"}`
	var accepted struct {
		Turn   cloudsync.LocalTurn `json:"turn"`
		Queued bool                `json:"queued"`
	}
	out = request(http.MethodPost, nativePath+"/turns", followup, http.StatusAccepted)
	if err := json.Unmarshal([]byte(out), &accepted); err != nil || !accepted.Queued || accepted.Turn.ThreadID != remoteThread {
		t.Fatalf("follow-up admission = %s (%v)", out, err)
	}
	if out := request(http.MethodPost, nativePath+"/turns", followup, http.StatusOK); !strings.Contains(out, accepted.Turn.ID) {
		t.Fatalf("follow-up replay = %s", out)
	}
	const voiceQueued = `{"message":"spoken followup","mode":"queue","contexts":[{"type":"voice","id":"call-b","request_id":"req-b"}]}`
	voiceOut := request(http.MethodPost, nativePath+"/agent/input", voiceQueued, http.StatusAccepted)
	if !strings.Contains(voiceOut, `"queued":true`) {
		t.Fatalf("mode B voice queue = %s", voiceOut)
	}
	if replay := request(http.MethodPost, nativePath+"/agent/input", voiceQueued, http.StatusOK); !strings.Contains(replay, `"replayed":true`) {
		t.Fatalf("mode B voice queue replay = %s", replay)
	}
	const voiceQueuedDefaultMode = `{"message":"spoken followup","contexts":[{"type":"voice","id":"call-b","request_id":"req-b"}]}`
	if crossReplay := request(http.MethodPost, nativePath+"/agent/input", voiceQueuedDefaultMode, http.StatusOK); !strings.Contains(crossReplay, `"replayed":true`) {
		t.Fatalf("mode B voice receipt must replay before ACP.Steer (no 501): %s", crossReplay)
	}
	const voiceQueuedExplicitID = `{"message":"spoken followup","mode":"queue","client_request_id":"explicit-retry-id","contexts":[{"type":"voice","id":"call-b","request_id":"req-b"}]}`
	if explicitReplay := request(http.MethodPost, nativePath+"/agent/input", voiceQueuedExplicitID, http.StatusOK); !strings.Contains(explicitReplay, `"replayed":true`) {
		t.Fatalf("mode B retry with explicit client_request_id must still match existing voiceKey receipt: %s", explicitReplay)
	}
	const voiceQueuedExplicitFirst = `{"message":"explicit first followup","mode":"queue","client_request_id":"explicit-b-first","contexts":[{"type":"voice","id":"call-b","request_id":"req-b2"}]}`
	explicitFirstOut := request(http.MethodPost, nativePath+"/agent/input", voiceQueuedExplicitFirst, http.StatusAccepted)
	if !strings.Contains(explicitFirstOut, `"queued":true`) {
		t.Fatalf("mode B explicit-first voice queue = %s", explicitFirstOut)
	}
	const voiceOnlyReplay = `{"message":"explicit first followup","mode":"queue","contexts":[{"type":"voice","id":"call-b","request_id":"req-b2"}]}`
	if replay := request(http.MethodPost, nativePath+"/agent/input", voiceOnlyReplay, http.StatusOK); !strings.Contains(replay, `"replayed":true`) {
		t.Fatalf("mode B voice-only retry of explicit-id queued delegation must replay without double-queueing: %s", replay)
	}
	var explicitFirstAccepted struct {
		Turn cloudsync.LocalTurn `json:"turn"`
	}
	_ = json.Unmarshal([]byte(explicitFirstOut), &explicitFirstAccepted)
	removeExplicitFirst, _ := json.Marshal(queueRequest{Op: "delete", ID: explicitFirstAccepted.Turn.ID})
	request(http.MethodPost, nativePath+"/queue", string(removeExplicitFirst), http.StatusOK)
	request(http.MethodPost, nativePath+"/agent/input", `{"message":"live steer"}`, http.StatusNotImplemented)
	request(http.MethodPost, nativePath+"/agent/input", `{"message":"bad","mode":"bogus"}`, http.StatusBadRequest)
	var voiceAccepted struct {
		Turn cloudsync.LocalTurn `json:"turn"`
	}
	_ = json.Unmarshal([]byte(voiceOut), &voiceAccepted)
	removeVoice, _ := json.Marshal(queueRequest{Op: "delete", ID: voiceAccepted.Turn.ID})
	request(http.MethodPost, nativePath+"/queue", string(removeVoice), http.StatusOK)
	if out := request(http.MethodGet, nativePath+"/queue", "", http.StatusOK); !strings.Contains(out, accepted.Turn.ID) {
		t.Fatalf("queued follow-up missing: %s", out)
	}
	if stored, err := store.LoadSession(runner.ID); err != nil || len(stored.QueuedMessages) != 0 {
		t.Fatalf("accepted Cloud turns left in Desktop outbox: %+v, %v", stored.QueuedMessages, err)
	}
	edit, _ := json.Marshal(queueRequest{Op: "edit", ID: accepted.Turn.ID, Message: storage.QueuedMessage{Text: "edited"}})
	request(http.MethodPost, nativePath+"/queue", string(edit), http.StatusOK)
	request(http.MethodPost, nativePath+"/cancel", "", http.StatusOK)
	if job, err := manager.Status(runner.ID); err != nil || job.State != acp.StateRunning || !manager.HasActiveTurn() {
		t.Fatalf("cancellation for an earlier turn affected the active runner: %+v, %v", job, err)
	}
	close(releaseFence)
	select {
	case complete := <-reply:
		if complete.DeviceID != "machine-1" || complete.Status != "completed" || complete.AssistantText != "Answer to edited" {
			t.Fatalf("queued completion = %+v", complete)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("queued native turn did not complete in Cloud")
	}
	if _, err := os.Stat(canceledPath); err != nil {
		t.Fatalf("turn_fenced did not cancel the native run: %v", err)
	}
	if response := request(http.MethodPost, nativePath+"/turns", followup, http.StatusOK); !strings.Contains(response, `"queued":false`) {
		t.Fatalf("completed follow-up replay = %s", response)
	}
	if out := request(http.MethodGet, nativePath+"/queue", "", http.StatusOK); !strings.Contains(out, `"queue":[]`) {
		t.Fatalf("Cloud must return the now-empty queue: %s", out)
	}
	mu.Lock()
	mode = "cloud"
	mu.Unlock()
	if out := request(http.MethodPost, nativePath+"/turns", `{"text":"continue after switch"}`, http.StatusCreated); !strings.Contains(out, "switched-on-web") {
		t.Fatalf("stale runner overrode the new execution choice: %s", out)
	}
	deviceCreate, _ := json.Marshal(map[string]any{
		"backend": "cloud", "space_id": "project-1", "model_profile_id": "fixture", "executor_target": "device:machine-1",
		"device_grant_id": "workspace", "device_cwd": folder, "initial_message": map[string]string{"text": "open"},
	})
	if err := os.Remove(alias); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(folder, "other")
	if err := os.Mkdir(other, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(other, alias); err != nil {
		t.Fatal(err)
	}
	request(http.MethodPost, "/v1/threads", string(deviceCreate), http.StatusForbidden)
	if err := os.Remove(alias); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(folder, alias); err != nil {
		t.Fatal(err)
	}
	request(http.MethodPost, "/v1/threads", string(deviceCreate), http.StatusCreated)
	request(http.MethodPost, "/v1/threads/cloud-device/turns", `{"text":"use the folder"}`, http.StatusCreated)
}
