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
	"github.com/wins/jaz/backend/internal/cloudsync"
	cloudapi "github.com/wins/jaz/backend/internal/httpapi/cloud"
	sessionsapi "github.com/wins/jaz/backend/internal/httpapi/sessions"
	"github.com/wins/jaz/backend/internal/sessionevents"
	"github.com/wins/jaz/backend/internal/storage"
)

type cloudLocalTurnBridge interface {
	cloudThreadCreator
	OpenWorkspaceRunFile(context.Context, string, string, string) (*http.Response, error)
	StartLocalTurn(context.Context, string, string, cloudsync.StartLocalTurnRequest) (cloudsync.StartLocalTurnResponse, json.RawMessage, int, error)
	AppendLocalTurnEvents(context.Context, string, string, string, cloudsync.AppendLocalTurnEventsRequest) (cloudsync.AppendLocalTurnEventsResponse, error)
	CompleteLocalTurn(context.Context, string, string, string, cloudsync.CompleteLocalTurnRequest) (cloudsync.CompleteLocalTurnResponse, error)
}

type activeCloudLocalTurn struct {
	runnerID string
	finished chan *sessionevents.ACPEvent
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
	spawn, err := acpSpawnRequest(req.CreateRequest, workspace)
	if err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	if err := s.ACP.CheckSpawn(spawn); err != nil {
		writeError(w, http.StatusBadRequest, err)
		return
	}
	executorTarget := firstNonEmpty(req.ExecutorTarget, req.MachineID)
	cloudBodyMap := map[string]any{
		"personal_sources_enabled": req.PersonalSourcesEnabled,
		"git_repos":                []any{},
	}
	if executorTarget == "" {
		cloudBodyMap["environment_id"] = "default"
	} else {
		cloudBodyMap["executor_target"] = executorTarget
	}
	if title := strings.TrimSpace(req.Title); title != "" {
		cloudBodyMap["title"] = title
	}
	if spaceID := strings.TrimSpace(req.SpaceID); spaceID != "" {
		cloudBodyMap["space_id"] = spaceID
	}
	if agent := strings.TrimSpace(req.Agent); agent != "" {
		cloudBodyMap["agent"] = agent
	}
	if model := strings.TrimSpace(req.Model); model != "" {
		cloudBodyMap["model"] = model
	}
	if effort := strings.TrimSpace(req.ReasoningEffort); effort != "" {
		cloudBodyMap["reasoning_effort"] = effort
	}
	if st := strings.TrimSpace(req.SourceType); st != "" {
		cloudBodyMap["source_type"] = st
	}
	if sid := strings.TrimSpace(req.SourceID); sid != "" {
		cloudBodyMap["source_id"] = sid
	}
	if key := optionalRequestID(req.IdempotencyKey); key != "" {
		cloudBodyMap["idempotency_key"] = key
	}
	if msgID := optionalRequestID(req.ClientMessageID); msgID != "" {
		cloudBodyMap["client_message_id"] = msgID
	}
	encodedBody, _ := json.Marshal(cloudBodyMap)
	rawThread, status, err := bridge.CreateCanonicalThread(r.Context(), workspace, executorTarget, encodedBody)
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
		turnResp, _, _, err := s.startCloudLocalTurn(r.Context(), bridge, workspace, id, runner, cloudsync.StartLocalTurnRequest{
			ClientRequestID: firstNonEmpty(optionalRequestID(req.ClientMessageID), optionalRequestID(req.IdempotencyKey)),
			Text:            req.InitialMessage.Text,
			Images:          req.InitialMessage.Images,
			Contexts:        req.InitialMessage.Contexts,
			ExecutorTarget:  executorTarget,
			Agent:           runner.RuntimeRef.Agent,
			Model:           runner.Model,
			ReasoningEffort: runner.ReasoningEffort,
		}, req.InitialMessage.PlanRequested, req.InitialMessage.GoalRequested)
		if err != nil {
			cloudapi.WriteError(w, err)
			return
		}
		var merged map[string]any
		if json.Unmarshal(rawThread, &merged) == nil {
			merged["opening_turn_id"] = turnResp.Turn.ID
			if patched, merr := json.Marshal(merged); merr == nil {
				rawThread = patched
			}
		}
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
		Text            string                      `json:"text"`
		ClientRequestID string                      `json:"client_request_id,omitempty"`
		ExecutionMode   string                      `json:"execution_mode,omitempty"`
		ModelProfileID  string                      `json:"model_profile_id,omitempty"`
		ExecutorTarget  string                      `json:"executor_target,omitempty"`
		MachineID       string                      `json:"machine_id,omitempty"`
		DeviceID        string                      `json:"device_id,omitempty"`
		PlanRequested   bool                        `json:"plan_requested,omitempty"`
		GoalRequested   bool                        `json:"goal_requested,omitempty"`
		Contexts        []storage.MessageContext    `json:"contexts,omitempty"`
		Images          []sessionsapi.InlineImage   `json:"images,omitempty"`
		Uploads         []cloudsync.LocalTurnUpload `json:"uploads,omitempty"`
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
	turnResp, _, status, err := s.startCloudLocalTurn(r.Context(), bridge, workspace, cloudThreadID, runner, cloudsync.StartLocalTurnRequest{
		ClientRequestID: strings.TrimSpace(req.ClientRequestID),
		Text:            req.Text,
		Images:          req.Images,
		Uploads:         req.Uploads,
		Contexts:        req.Contexts,
		ExecutorTarget:  firstNonEmpty(req.ExecutorTarget, req.MachineID),
		DeviceID:        strings.TrimSpace(req.DeviceID),
		Agent:           runner.RuntimeRef.Agent,
		Model:           runner.Model,
		ReasoningEffort: runner.ReasoningEffort,
	}, req.PlanRequested, req.GoalRequested)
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
) (cloudsync.StartLocalTurnResponse, json.RawMessage, int, error) {
	events, err := s.Store.LoadSessionEvents(runner.ID)
	if err != nil {
		return cloudsync.StartLocalTurnResponse{}, nil, 0, err
	}
	var cursor int64
	if len(events) > 0 {
		cursor = events[len(events)-1].Seq
	}
	started, raw, status, err := bridge.StartLocalTurn(ctx, workspace, threadID, req)
	if err != nil || started.Replayed {
		return started, raw, status, err
	}
	active := &activeCloudLocalTurn{runnerID: runner.ID, finished: make(chan *sessionevents.ACPEvent, 1)}
	key := cloudLocalKey(workspace, threadID)
	s.activeLocalTurns.Store(key, active)
	admitCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute)
	defer cancel()
	staged, err := s.stageCloudLocalInputs(admitCtx, bridge, workspace, runner.ID, started.RunID, req.Images, req.Uploads)
	if err == nil {
		_, err = s.ACP.Send(admitCtx, acp.SendRequest{
			Session: runner.ID, Message: req.Text, Contexts: req.Contexts, Attachments: staged,
			PlanRequested: plan, GoalRequested: goal, FromUser: true, Completion: acp.CompletionAsync,
		})
	}
	if err != nil {
		removeStagedAttachments(staged)
		s.activeLocalTurns.CompareAndDelete(key, active)
		s.completeCloudLocalTurn(bridge, workspace, threadID, started, cloudsync.CompleteLocalTurnRequest{
			TurnEpoch: started.TurnEpoch, Status: "failed", ErrorMessage: err.Error(),
		})
		return cloudsync.StartLocalTurnResponse{}, nil, 0, err
	}
	go s.syncCloudLocalTurn(bridge, workspace, threadID, started, cursor, active)
	return started, raw, status, nil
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

func (s *Server) cancelCloudLocalTurn(workspace, threadID string) {
	if val, ok := s.activeLocalTurns.Load(cloudLocalKey(workspace, threadID)); ok {
		_, _ = s.ACP.Cancel(context.Background(), val.(*activeCloudLocalTurn).runnerID)
	}
}
