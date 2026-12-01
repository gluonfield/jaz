package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/wins/jaz/backend/internal/acp"
	"github.com/wins/jaz/backend/internal/cloudlocal"
	"github.com/wins/jaz/backend/internal/cloudsync"
	cloudapi "github.com/wins/jaz/backend/internal/httpapi/cloud"
	sessionsapi "github.com/wins/jaz/backend/internal/httpapi/sessions"
	"github.com/wins/jaz/backend/internal/sessionevents"
	"github.com/wins/jaz/backend/internal/storage"
)

type cloudLocalTurnBridge interface {
	cloudThreadCreator
	cloudlocal.LeaseAPI
	OpenWorkspaceRunFile(context.Context, string, string, string) (*http.Response, error)
	StartLocalTurn(context.Context, string, string, cloudsync.StartLocalTurnRequest) (cloudsync.StartLocalTurnResponse, int, error)
}

type activeCloudLocalTurn struct {
	runnerID  string
	turnID    string
	requestID string
	admission context.CancelFunc
	finished  chan *sessionevents.ACPEvent
}

func isLocalACPCreate(req sessionsapi.CreateRequest) bool {
	if mode := strings.TrimSpace(req.ExecutionMode); mode != "" {
		return mode == "local_acp"
	}
	return req.Backend != "cloud" && req.ModelProfileID == "" && req.ExecutorTarget == "" && req.MachineID == ""
}

func (s *Server) createModeBCloudThread(w http.ResponseWriter, r *http.Request, workspace string, req *sessionsapi.ThreadCreateRequest) {
	if s.ACP == nil {
		writeError(w, http.StatusServiceUnavailable, fmt.Errorf("acp manager is not configured"))
		return
	}
	bridge, ok := s.Cloud.(cloudLocalTurnBridge)
	if !ok {
		writeError(w, http.StatusServiceUnavailable, cloudsync.ErrNotConnected)
		return
	}
	if req.InitialMessage != nil {
		if message, err := queuedCanonicalPrompt(*req.InitialMessage); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		} else if len(message.AttachmentIDs) > 0 {
			writeError(w, http.StatusBadRequest, fmt.Errorf("opening attachments must be inline images"))
			return
		}
	}
	spawn, err := s.acpSpawnRequest(r.Context(), req.CreateRequest, workspace)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if err := s.ACP.CheckSpawn(spawn); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	input := req.CloudThread(workspace)
	input.ModelProfileID = ""
	input.GitRepo, input.GitBaseBranch, input.GitBranch = "", "", ""
	input.DeviceCwd, input.DeviceGrantID = "", ""
	input.GitRepos = []cloudsync.ThreadGitRepoSpec{}
	input.SourceType = strings.TrimSpace(req.SourceType)
	input.SourceID = strings.TrimSpace(req.SourceID)
	input.EnvironmentID = ""
	if input.ExecutorTarget == "" {
		input.EnvironmentID = "default"
	}
	body, err := json.Marshal(struct {
		cloudsync.CreateThreadRequest
		IdempotencyKey  string `json:"idempotency_key,omitempty"`
		ClientMessageID string `json:"client_message_id,omitempty"`
	}{input, optionalRequestID(req.IdempotencyKey), optionalRequestID(req.ClientMessageID)})
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	rawThread, status, err := bridge.CreateCanonicalThread(r.Context(), workspace, input.ExecutorTarget, body)
	if err != nil {
		cloudapi.WriteError(w, err)
		return
	}
	id, err := canonicalCloudID(rawThread)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	unlock := s.lockSession("cloud-local:" + id)
	defer unlock()
	runner, err := s.ensureCloudLocalRunner(workspace, id, spawn)
	if err != nil {
		writeError(w, http.StatusBadGateway, err)
		return
	}
	if len(req.ConfigOptions) > 0 {
		setter, ok := s.ACP.(interface {
			SetSessionConfig(context.Context, string, string, string) error
		})
		if !ok {
			writeError(w, http.StatusServiceUnavailable, fmt.Errorf("agent settings are unavailable"))
			return
		}
		for key, value := range req.ConfigOptions {
			if err := setter.SetSessionConfig(r.Context(), runner.ID, key, value); err != nil {
				writeError(w, http.StatusBadRequest, err)
				return
			}
		}
	}
	if req.InitialMessage != nil {
		turnResp, _, err := s.startCloudLocalTurn(r.Context(), bridge, workspace, id, runner, cloudsync.StartLocalTurnRequest{
			ClientRequestID: firstNonEmpty(optionalRequestID(req.ClientMessageID), optionalRequestID(req.IdempotencyKey)),
			Text:            req.InitialMessage.Text,
			Images:          req.InitialMessage.Images,
			Contexts:        req.InitialMessage.Contexts,
			ExecutorTarget:  input.ExecutorTarget,
		}, req.InitialMessage.PlanRequested, req.InitialMessage.GoalRequested)
		if err != nil {
			cloudapi.WriteError(w, err)
			return
		}
		var response map[string]json.RawMessage
		if err := json.Unmarshal(rawThread, &response); err != nil {
			writeError(w, http.StatusBadGateway, err)
			return
		}
		response["opening_turn_id"], _ = json.Marshal(turnResp.Turn.ID)
		rawThread, _ = json.Marshal(response)
	}
	cloudapi.WriteRawJSON(w, status, rawThread)
}

func (s *Server) ensureCloudLocalRunner(workspace, cloudThreadID string, spawn acp.SpawnRequest) (storage.Session, error) {
	existing, err := s.findCloudLocalRunner(workspace, cloudThreadID)
	if err != nil || existing.ID != "" {
		return existing, err
	}
	spawn.WorkspaceID = workspace
	spawn.SourceType = storage.SourceCloudLocalExec
	spawn.SourceID = cloudThreadID
	bootCtx, cancel := serverACPBootstrapContext()
	defer cancel()
	return s.ACP.CreateSession(bootCtx, spawn)
}

// refileCloudLocalRunner keeps the agent running a Cloud thread on this device
// in the project the thread moved to.
func (s *Server) refileCloudLocalRunner(workspace, cloudThreadID string, body json.RawMessage) error {
	var patch struct {
		SpaceID *string `json:"space_id"`
	}
	if json.Unmarshal(body, &patch) != nil || patch.SpaceID == nil {
		return nil
	}
	runner, err := s.findCloudLocalRunner(workspace, cloudThreadID)
	if err != nil || runner.ID == "" {
		return err
	}
	return s.Store.SetThreadSpace(runner.ID, strings.TrimSpace(*patch.SpaceID))
}

func (s *Server) findCloudLocalRunner(workspace, cloudThreadID string) (storage.Session, error) {
	sessions, err := s.Store.ListSessions(storage.SessionFilter{
		WorkspaceID:     workspace,
		SourceType:      storage.SourceCloudLocalExec,
		SourceID:        cloudThreadID,
		IncludeSourced:  true,
		IncludeChildren: true,
		Limit:           1,
	})
	if err != nil || len(sessions) == 0 {
		return storage.Session{}, err
	}
	return sessions[0], nil
}

func canonicalCloudID(data json.RawMessage) (string, error) {
	var created struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(data, &created); err != nil || created.ID == "" || path.Base(created.ID) != created.ID || created.ID == "." || created.ID == ".." || strings.ContainsAny(created.ID, "\\:") {
		return "", fmt.Errorf("cloud returned an invalid thread response")
	}
	return created.ID, nil
}

func (s *Server) trySubmitModeBTurn(w http.ResponseWriter, r *http.Request, workspace, cloudThreadID string, raw json.RawMessage) bool {
	var req struct {
		cloudsync.StartLocalTurnRequest
		ExecutionMode  string `json:"execution_mode"`
		ModelProfileID string `json:"model_profile_id"`
		MachineID      string `json:"machine_id"`
		PlanRequested  bool   `json:"plan_requested"`
		GoalRequested  bool   `json:"goal_requested"`
		RequireSandbox bool   `json:"require_sandbox"`
	}
	if json.Unmarshal(raw, &req) != nil {
		return false
	}
	explicitLocal := req.ExecutionMode == "local_acp"
	if !explicitLocal && (req.ExecutionMode != "" || req.ModelProfileID != "" || req.ExecutorTarget != "" || req.MachineID != "" || req.DeviceID != "") {
		return false
	}
	unlock := s.lockSession("cloud-local:" + cloudThreadID)
	defer unlock()
	runner, err := s.findCloudLocalRunner(workspace, cloudThreadID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return true
	}
	if runner.ID == "" {
		if explicitLocal {
			writeError(w, http.StatusConflict, fmt.Errorf("this thread has no local agent on this device"))
		}
		return explicitLocal
	}
	bridge, ok := s.Cloud.(cloudLocalTurnBridge)
	if !ok || s.ACP == nil {
		writeError(w, http.StatusServiceUnavailable, cloudsync.ErrNotConnected)
		return true
	}
	if req.RequireSandbox {
		writeError(w, http.StatusBadRequest, fmt.Errorf("local ACP cannot run in a Cloud sandbox"))
		return true
	}
	req.ExecutorTarget = firstNonEmpty(req.ExecutorTarget, req.MachineID)
	req.ClientRequestID = strings.TrimSpace(req.ClientRequestID)
	turnResp, status, err := s.startCloudLocalTurn(r.Context(), bridge, workspace, cloudThreadID, runner, req.StartLocalTurnRequest, req.PlanRequested, req.GoalRequested)
	if err != nil {
		cloudapi.WriteError(w, err)
		return true
	}
	writeJSON(w, status, map[string]any{
		"turn":     turnResp.Turn,
		"replayed": turnResp.Replayed,
		"queued":   false,
	})
	return true
}

func (s *Server) startCloudLocalTurn(
	ctx context.Context,
	bridge cloudLocalTurnBridge,
	workspace, threadID string,
	runner storage.Session,
	req cloudsync.StartLocalTurnRequest,
	plan, goal bool,
) (cloudsync.StartLocalTurnResponse, int, error) {
	key := cloudLocalKey(workspace, threadID)
	if running, ok := s.activeLocalTurns.Load(key); ok {
		active := running.(*activeCloudLocalTurn)
		if req.ClientRequestID == "" || req.ClientRequestID != active.requestID {
			return cloudsync.StartLocalTurnResponse{}, http.StatusConflict, &cloudsync.UpstreamError{
				StatusCode: http.StatusConflict, Message: "the local agent is still finishing the previous turn",
			}
		}
	}
	req.Agent = runner.RuntimeRef.Agent
	req.Model = runner.Model
	req.ReasoningEffort = runner.ReasoningEffort
	events, err := s.Store.LoadSessionEvents(runner.ID)
	if err != nil {
		return cloudsync.StartLocalTurnResponse{}, 0, err
	}
	var cursor int64
	if len(events) > 0 {
		cursor = events[len(events)-1].Seq
	}
	started, status, err := bridge.StartLocalTurn(ctx, workspace, threadID, req)
	if err != nil || started.Replayed {
		return started, status, err
	}
	admitCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute)
	defer cancel()
	active := &activeCloudLocalTurn{
		runnerID: runner.ID, turnID: started.Turn.ID, requestID: req.ClientRequestID,
		admission: cancel, finished: make(chan *sessionevents.ACPEvent, 1),
	}
	s.activeLocalTurns.Store(key, active)
	relay := cloudlocal.Relay{
		Ref:       cloudsync.LocalTurnRef{WorkspaceID: workspace, ThreadID: threadID, TurnID: started.Turn.ID, Epoch: started.TurnEpoch},
		ExpiresAt: started.LeaseUntil, RunnerID: runner.ID, Cursor: cursor, Finished: active.finished,
		Events: s.Store, Bus: s.Events, Cloud: bridge, Log: s.logger(),
		Cancel: func() {
			_, _ = s.ACP.Cancel(context.Background(), runner.ID)
		},
	}
	staged, err := s.stageCloudLocalInputs(admitCtx, bridge, workspace, runner.ID, started.RunID, req.Images, req.Uploads)
	if err == nil && len(req.Uploads) > 0 {
		relay.ExpiresAt, err = bridge.AppendLocalTurnEvents(admitCtx, relay.Ref, nil)
	}
	if err == nil {
		_, err = s.ACP.Send(admitCtx, acp.SendRequest{
			Session: runner.ID, Message: req.Text, Contexts: req.Contexts, Attachments: staged,
			PlanRequested: plan, GoalRequested: goal, FromUser: true, Completion: acp.CompletionAsync,
		})
	}
	if err != nil {
		removeStagedAttachments(staged)
		relay.Complete(cloudsync.CompleteLocalTurnRequest{Status: "failed", ErrorMessage: err.Error()})
		s.activeLocalTurns.CompareAndDelete(key, active)
		return cloudsync.StartLocalTurnResponse{}, 0, err
	}
	go func() {
		defer s.activeLocalTurns.CompareAndDelete(key, active)
		relay.Run()
	}()
	return started, status, nil
}

func (s *Server) stageCloudLocalInputs(ctx context.Context, bridge cloudLocalTurnBridge, workspace, runnerID, runID string, images []sessionsapi.InlineImage, uploads []cloudsync.LocalTurnUpload) ([]storage.Attachment, error) {
	for _, image := range images {
		if inlineImageContentType(image) == "" {
			return nil, fmt.Errorf("inline images require base64-encoded image data")
		}
	}
	staged, err := s.stageCanonicalImages(runnerID, &storage.QueuedMessage{}, images)
	if err != nil {
		return staged, err
	}
	for _, upload := range uploads {
		uri, err := url.Parse(upload.URI)
		if err != nil {
			return staged, err
		}
		rel, ok := strings.CutPrefix(uri.Path, "/v1/runs/"+runID+"/files/")
		if !ok || rel == "" {
			return staged, fmt.Errorf("attachment needs a file path in this Cloud run")
		}
		response, err := bridge.OpenWorkspaceRunFile(ctx, workspace, runID, rel)
		if err != nil {
			return staged, err
		}
		attachment, err := s.storeAttachment(runnerID, path.Base(rel), response.Header.Get("Content-Type"), response.Body, attachmentMaxBytes())
		response.Body.Close()
		if err != nil {
			return staged, err
		}
		staged = append(staged, attachment)
	}
	return staged, nil
}

func cloudLocalKey(workspace, threadID string) [2]string {
	return [2]string{workspace, threadID}
}

func (s *Server) cancelCloudLocalTurn(workspace, threadID, turnID string) {
	if val, ok := s.activeLocalTurns.Load(cloudLocalKey(workspace, threadID)); ok {
		active := val.(*activeCloudLocalTurn)
		if active.turnID == turnID {
			active.admission()
			_, _ = s.ACP.Cancel(context.Background(), active.runnerID)
		}
	}
}
