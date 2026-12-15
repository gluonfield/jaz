package server

import (
	"context"
	"encoding/json"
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
	var offered protocol.LocalTurnLease
	var runnerID string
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
		case "/v1/threads/local-leases":
			var poll protocol.LocalLeasePoll
			err := json.NewDecoder(r.Body).Decode(&poll)
			if err != nil || len(poll.Runners) != 1 || poll.Runners[0].ThreadID != remoteThread || poll.Runners[0].RunnerID == "" {
				t.Errorf("runner poll = %+v, %v", poll, err)
				w.WriteHeader(400)
				return
			}
			mu.Lock()
			defer mu.Unlock()
			runnerID = poll.Runners[0].RunnerID
			var offers protocol.LocalLeaseOffers
			if offered.Turn.ID != "" || waiting != "" {
				offers.Threads = []string{remoteThread}
			}
			writeJSON(w, 200, offers)
		case nativePath + "/local-turns":
			var claim protocol.LocalTurnRequest
			_ = json.NewDecoder(r.Body).Decode(&claim)
			mu.Lock()
			defer mu.Unlock()
			if !claim.ClaimNext || claim.RunnerID != runnerID || runnerID == "" {
				t.Errorf("unbound lease: %+v", claim)
			}
			if waiting != "" {
				offered = protocol.LocalTurnLease{Input: &protocol.ThreadPrompt{Text: waiting},
					Turn: protocol.Turn{TurnEpoch: 10, ID: "edited", ThreadID: remoteThread, ClientRequestID: "followup", Status: "running"}}
				waiting = ""
			}
			offered.SpaceID = "project-1"
			offered.RunID = "run-1"
			offered.LeaseUntil = time.Now().Add(time.Minute)
			writeJSON(w, 201, offered)
			offered = protocol.LocalTurnLease{}
		case nativePath + "/turns":
			var input protocol.SubmitTurn
			_ = json.NewDecoder(r.Body).Decode(&input)
			mu.Lock()
			defer mu.Unlock()
			if mode == "cloud" {
				writeJSON(w, 201, protocol.TurnSubmission{Turn: protocol.Turn{ID: "switched-on-web"}})
				return
			}
			if input.Mode == "queue" {
				id := input.ClientRequestID
				replay := seen[id]
				seen[id] = true
				if !replay {
					waiting = input.Text
				}
				receipt := protocol.TurnSubmission{Turn: protocol.Turn{ID: id, ThreadID: remoteThread, ClientRequestID: id, Status: "queued"}, Queued: waiting != "", Replayed: replay}
				writeJSON(w, receipt.HTTPStatus(), receipt)
				return
			}
			id := input.Text
			if id == "" {
				id = "comments"
			}
			offered = protocol.LocalTurnLease{Input: &input.ThreadPrompt,
				Turn: protocol.Turn{TurnEpoch: 9, ID: id, ThreadID: remoteThread, ClientRequestID: input.ClientRequestID, Status: "running"}}
			writeJSON(w, 201, protocol.TurnSubmission{Turn: offered.Turn})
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
		case nativePath + "/local-turns/edited/complete", nativePath + "/local-turns/comments/complete", nativePath + "/local-turns/invalid/complete":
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
	poll := func() {
		t.Helper()
		err := server.pollCloudLeases(t.Context(), cloud, workspace, func(binding protocol.LocalRunner) {
			if err := server.claimCloudLease(t.Context(), cloud, workspace, binding); err != nil {
				t.Fatal(err)
			}
		})
		if err != nil {
			t.Fatal(err)
		}
	}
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
	poll()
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
	request(http.MethodGet, "/v1/threads/"+runner.ID, "", http.StatusNotFound)
	request(http.MethodPost, "/v1/threads/local-leases", "{}", http.StatusNotFound)
	request(http.MethodPost, nativePath+"/local-turns", "{}", http.StatusNotFound)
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
	poll()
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
	poll()
	select {
	case <-fenceArrived:
	case <-time.After(5 * time.Second):
		t.Fatal("the native turn did not relay events")
	}
	const followup = `{"mode":"queue","text":"overlap","client_request_id":"followup"}`
	var accepted struct {
		Turn   protocol.Turn `json:"turn"`
		Queued bool          `json:"queued"`
	}
	out = request(http.MethodPost, nativePath+"/turns", followup, http.StatusAccepted)
	if err := json.Unmarshal([]byte(out), &accepted); err != nil || !accepted.Queued || accepted.Turn.ThreadID != remoteThread {
		t.Fatalf("follow-up admission = %s (%v)", out, err)
	}
	if out := request(http.MethodPost, nativePath+"/turns", followup, http.StatusOK); !strings.Contains(out, accepted.Turn.ID) {
		t.Fatalf("follow-up replay = %s", out)
	}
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
	waitForRelayIdle()
	poll()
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
	waitForRelayIdle()
	invalid := protocol.LocalTurnLease{
		Turn:        protocol.Turn{ID: "invalid", ThreadID: remoteThread, TurnEpoch: 11, Status: "running"},
		Input:       &protocol.ThreadPrompt{Text: "do not dispatch"},
		Attachments: []protocol.LeasedAttachment{{URI: "/v1/runs/another-run/files/upload"}},
	}
	for _, replay := range []bool{false, true} {
		invalid.Replayed = replay
		mu.Lock()
		offered = invalid
		mu.Unlock()
		err := server.claimCloudLease(t.Context(), cloud, workspace, protocol.LocalRunner{ThreadID: remoteThread, RunnerID: runner.ID})
		if (err != nil) == replay {
			t.Fatalf("invalid staging (replay=%t): %v", replay, err)
		}
		select {
		case result := <-reply:
			if result.Status != "failed" || result.TurnEpoch != 11 || !strings.Contains(result.ErrorMessage, "this Cloud run") {
				t.Fatalf("lost staging failure on replay=%t: %+v", replay, result)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("missing failed completion")
		}
		waitForRelayIdle()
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
