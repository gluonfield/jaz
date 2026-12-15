package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"path"
	"strings"
	"sync"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/cloudlocal"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	cloudapi "github.com/gluonfield/jaz/backend/internal/httpapi/cloud"
	sessionsapi "github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/backend/internal/turnrunner"
	"github.com/gluonfield/jaz/protocol"
)

type cloudLocalTurnBridge interface {
	cloudThreadCreator
	cloudlocal.LeaseAPI
	PollLocalLeases(context.Context, string, []protocol.LocalRunner) ([]string, error)
	ClaimLocalTurn(context.Context, string, protocol.LocalRunner) (protocol.LocalTurnLease, error)
	OpenWorkspaceRunFile(context.Context, string, string, string) (*http.Response, error)
	SendThreadInput(context.Context, string, string, cloudsync.ThreadInput, json.RawMessage) (json.RawMessage, int, error)
}

type activeCloudLocalTurn struct {
	runnerID  string
	turnID    string
	admission context.CancelFunc
	finished  chan *sessionevents.ACPEvent
	once      sync.Once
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
		if message, err := normalizeCanonicalPrompt(req.InitialMessage); err != nil {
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
	input.ExecutionMode = "local_acp"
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
	binding := protocol.LocalRunner{ThreadID: id, RunnerID: runner.ID}
	if _, err := bridge.PollLocalLeases(r.Context(), workspace, []protocol.LocalRunner{binding}); err != nil {
		cloudapi.WriteError(w, err)
		return
	}
	if req.InitialMessage != nil {
		request, err := json.Marshal(protocol.SubmitTurn{
			ClientRequestID: firstNonEmpty(optionalRequestID(req.ClientMessageID), optionalRequestID(req.IdempotencyKey), id+":opening"),
			ThreadPrompt:    *req.InitialMessage, ExecutionMode: "local_acp",
		})
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		raw, _, err := bridge.SendThreadInput(r.Context(), workspace, id, cloudsync.SubmitTurn, request)
		if err != nil {
			cloudapi.WriteError(w, err)
			return
		}
		var turnResp protocol.TurnSubmission
		if err := json.Unmarshal(raw, &turnResp); err != nil || turnResp.Turn.ID == "" {
			writeError(w, http.StatusBadGateway, fmt.Errorf("missing opening turn receipt"))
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

func (s *Server) stageCloudLocalInputs(ctx context.Context, bridge cloudLocalTurnBridge, workspace, runnerID, runID string, images []sessionsapi.InlineImage, uploads []protocol.LeasedAttachment) ([]storage.Attachment, error) {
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
	key := cloudLocalKey(workspace, threadID)
	value, ok := s.activeLocalTurns.Load(key)
	if !ok {
		return
	}
	active := value.(*activeCloudLocalTurn)
	if active.turnID != turnID {
		return
	}
	active.admission()
	runner, err := s.Store.LoadSession(active.runnerID)
	if err != nil || runner.Turn == nil || runner.Turn.ID == "" {
		return
	}
	if current, _ := s.activeLocalTurns.Load(key); current == active {
		_, _ = s.ACP.CancelTurn(context.Background(), turnrunner.CancelRequest{ThreadID: runner.ID, TurnID: runner.Turn.ID, Origin: "user_stop"})
	}
}
