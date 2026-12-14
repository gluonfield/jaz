package server

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/gluonfield/jaz/backend/internal/acp"
	"github.com/gluonfield/jaz/backend/internal/cloudlocal"
	"github.com/gluonfield/jaz/backend/internal/cloudsync"
	"github.com/gluonfield/jaz/backend/internal/httpapi/agentsessions"
	cloudapi "github.com/gluonfield/jaz/backend/internal/httpapi/cloud"
	sessionsapi "github.com/gluonfield/jaz/backend/internal/httpapi/sessions"
	"github.com/gluonfield/jaz/backend/internal/sessionevents"
	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
	"github.com/gluonfield/jaz/turnengine"
)

type cloudLocalTurnBridge interface {
	cloudThreadCreator
	cloudlocal.LeaseAPI
	UsesLocalAgent(context.Context, string, string) (bool, error)
	OpenWorkspaceRunFile(context.Context, string, string, string) (*http.Response, error)
	StartLocalTurn(context.Context, string, string, cloudsync.StartLocalTurnRequest) (cloudsync.StartLocalTurnResponse, int, error)
}

type activeCloudLocalTurn struct {
	runnerID  string
	runID     string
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
	if req.InitialMessage != nil {
		turnResp, _, ok := s.submitCloudLocalTurn(w, r, bridge, workspace, id, runner, protocol.LocalTurnRequest{
			SubmitTurn: protocol.SubmitTurn{
				ClientRequestID: firstNonEmpty(optionalRequestID(req.ClientMessageID), optionalRequestID(req.IdempotencyKey), id+":opening"),
				ThreadPrompt:    *req.InitialMessage, ExecutorTarget: input.ExecutorTarget,
			},
		})
		if !ok {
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
	var req protocol.AgentInput
	if json.Unmarshal(raw, &req) != nil {
		return false
	}
	explicitLocal := req.ExecutionMode == "local_acp"
	if !explicitLocal && (req.ExecutionMode != "" || req.ModelProfileID != "" || req.ExecutorTarget != "" || req.MachineID != "") {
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
	if req.DeviceCwd != "" || req.DeviceGrantID != "" || req.ModelProfileID != "" {
		writeError(w, http.StatusBadRequest, errors.New("a local agent cannot accept Cloud device or model settings"))
		return true
	}
	bridge, ok := s.Cloud.(cloudLocalTurnBridge)
	if !ok || s.ACP == nil {
		writeError(w, http.StatusServiceUnavailable, cloudsync.ErrNotConnected)
		return true
	}
	if !explicitLocal {
		local, err := bridge.UsesLocalAgent(r.Context(), workspace, cloudThreadID)
		if err != nil {
			cloudapi.WriteError(w, err)
			return true
		}
		if !local {
			return false
		}
	}
	req.ExecutorTarget = firstNonEmpty(req.ExecutorTarget, req.MachineID)
	if r.Pattern == threadTurnRoute {
		if err := req.NormalizeMode(); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return true
		}
		if _, err := normalizeCanonicalPrompt(&req.ThreadPrompt); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return true
		}
	} else {
		if r.Pattern == threadInputRoute {
			req.Text = cmp.Or(strings.TrimSpace(req.Text), req.Message)
		}
		if err := req.Normalize(); err != nil {
			writeError(w, http.StatusBadRequest, err)
			return true
		}
		if req.RequireSandbox {
			writeError(w, http.StatusBadRequest, fmt.Errorf("sandbox execution requires a Cloud thread"))
			return true
		}
	}
	explicitID := strings.TrimSpace(req.ClientRequestID)
	req.ClientRequestID = cmp.Or(explicitID, storage.VoiceDelegationKey(req.Contexts))
	if req.ClientRequestID == "" {
		req.ClientRequestID = s.Store.NewSessionID()
	}
	local := protocol.LocalTurnRequest{SubmitTurn: req.SubmitTurn}
	if r.Pattern != threadTurnRoute {
		local.Interrupt = req.Mode == "interrupt"
		if s.trySteerCloudLocalTurn(w, r, runner, local, explicitID, req.Mode) {
			return true
		}
	}
	started, status, sent := s.submitCloudLocalTurn(w, r, bridge, workspace, cloudThreadID, runner, local)
	if sent {
		writeJSON(w, status, started)
	}
	return true
}

func (s *Server) trySteerCloudLocalTurn(w http.ResponseWriter, r *http.Request, runner storage.Session, req protocol.LocalTurnRequest, explicitID, mode string) bool {
	active, running := s.activeLocalTurns.Load(cloudLocalKey(runner.WorkspaceID, runner.SourceID))
	if running && active.(*activeCloudLocalTurn).requestID == req.ClientRequestID {
		return false
	}
	receipts := storage.InputMessageReceipts(explicitID, req.Contexts)
	received, err := storage.HasInputMessageReceipt(s.Store, runner.ID, receipts)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return true
	}
	if received {
		writeJSON(w, http.StatusOK, map[string]any{"mode": "steer", "action": "steered", "replayed": true, "queued": false})
		return true
	}
	if !running || mode == "queue" || mode == "interrupt" {
		return false
	}
	store, ok := s.Store.(storage.ThreadTurnQueue)
	if !ok {
		writeError(w, http.StatusServiceUnavailable, errors.New("canonical turn storage is unavailable"))
		return true
	}
	_, submitted, err := store.LoadTurnReceipt(runner.ID, req.ClientRequestID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err)
		return true
	}
	if submitted {
		return false
	}
	_, err = s.ACP.Steer(r.Context(), cloudLocalSteer(runner.ID, req))
	switch {
	case err == nil:
		writeJSON(w, http.StatusAccepted, map[string]any{"mode": "steer", "action": "steered", "queued": false})
	case r.Pattern == threadInputRoute:
		agentsessions.WriteInputError(w, err)
	default:
		writeError(w, http.StatusConflict, err)
	}
	return true
}

func cloudLocalSteer(runnerID string, req protocol.LocalTurnRequest) acp.SteerRequest {
	return acp.SteerRequest{
		Session: runnerID, Message: req.Text, Contexts: req.Contexts, FromUser: true,
		InputEvent: cloudlocal.InputEvent(req), ClientRequestID: req.ClientRequestID,
		PlanRequested: req.PlanRequested, GoalRequested: req.GoalRequested,
	}
}

func (s *Server) submitCloudLocalTurn(w http.ResponseWriter, r *http.Request, bridge cloudLocalTurnBridge, workspace, cloudThreadID string, runner storage.Session, local protocol.LocalTurnRequest) (protocol.TurnSubmission, int, bool) {
	req := local.SubmitTurn
	// Persist until Cloud returns a receipt. Reconnects retry the same request ID.
	message := storage.QueuedMessage{
		Submitted: req.Mode != "queue",
		Text:      req.Text, Contexts: req.Contexts, ClientRequestID: req.ClientRequestID, PlanRequested: req.PlanRequested, GoalRequested: req.GoalRequested,
		CloudLocal: &storage.CloudLocalPrompt{Images: req.Images, AttachmentIDs: req.AttachmentIDs, ExecutorTarget: req.ExecutorTarget, Interrupt: local.Interrupt},
	}
	accepted, ok := prepareSubmission(w, s.Store, runner.ID, message, req.ThreadPrompt)
	if !ok {
		return protocol.TurnSubmission{}, 0, false
	}
	local = cloudLocalRequest(accepted.Message)
	active, running := s.activeLocalTurns.Load(cloudLocalKey(workspace, cloudThreadID))
	if !accepted.Replayed && running && !message.CloudLocal.HasMedia() && decidePrompt(s.ACP, accepted.Session, req) == turnengine.Steer {
		receipt := *accepted.Receipt
		receipt.TurnID = active.(*activeCloudLocalTurn).turnID
		receipt.Steered = true
		input := cloudLocalSteer(runner.ID, local)
		input.Receipt = &receipt
		_, err := s.ACP.Steer(r.Context(), input)
		if err == nil {
			accepted.Receipt = &receipt
		} else if !errors.Is(err, acp.ErrSteeringUnsupported) {
			agentsessions.WriteInputError(w, err)
			return protocol.TurnSubmission{}, 0, false
		}
	}
	if accepted.Receipt != nil && accepted.Receipt.Steered {
		response := submissionResponse(accepted, false)
		response.Turn.ThreadID = cloudThreadID
		return response, response.HTTPStatus(), true
	}
	if !accepted.Replayed {
		if cloudLocalQueueFull(accepted.Session.QueuedMessages, message.CloudLocal) {
			writeError(w, http.StatusTooManyRequests, errCloudLocalQueueFull)
			return protocol.TurnSubmission{}, 0, false
		}
		var err error
		runner, err = s.mutateSessionQueue(runner.ID, queueRequest{Op: "append", Message: accepted.Message}, accepted.Receipt)
		if err != nil {
			writeSubmissionError(w, err)
			return protocol.TurnSubmission{}, 0, false
		}
	}
	started, status, err := s.startCloudLocalTurn(r.Context(), bridge, workspace, cloudThreadID, runner, local)
	if !accepted.Replayed || accepted.Waiting() {
		if pendingCloudLocalDelivery(started, status) {
			s.kickCloudLocalQueue(bridge, workspace, cloudThreadID, runner.ID)
			pending := queueTurn(runner, accepted.Message, "pending")
			pending.ThreadID = cloudThreadID
			return pending.Submission(accepted.Replayed), http.StatusAccepted, true
		}
		err = errors.Join(err, s.removeCloudLocalSend(runner, accepted.Message.ID))
	}
	if err != nil {
		s.kickCloudLocalQueue(bridge, workspace, cloudThreadID, runner.ID)
		cloudapi.WriteError(w, err)
		return protocol.TurnSubmission{}, 0, false
	}
	if started.Waiting {
		if local.Interrupt && running && !started.Replayed {
			active.(*activeCloudLocalTurn).admission()
			_, _ = s.ACP.Cancel(r.Context(), runner.ID)
		}
		s.kickCloudLocalQueue(bridge, workspace, cloudThreadID, runner.ID)
	}
	return started.Turn.Submission(started.Replayed), status, true
}

func (s *Server) startCloudLocalTurn(
	ctx context.Context,
	bridge cloudLocalTurnBridge,
	workspace, threadID string,
	runner storage.Session,
	req cloudsync.StartLocalTurnRequest,
) (cloudsync.StartLocalTurnResponse, int, error) {
	key := cloudLocalKey(workspace, threadID)
	req.RunnerID = runner.ID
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
	if err != nil {
		return cloudsync.StartLocalTurnResponse{}, status, err
	}
	if started.Waiting || started.Turn.ID == "" || started.Replayed && started.LeaseUntil.IsZero() {
		return started, status, nil
	}
	if started.Input != nil {
		req.ThreadPrompt = *started.Input
		req.ClientRequestID = started.Turn.ClientRequestID
	}
	if running, ok := s.activeLocalTurns.Load(key); ok {
		if running.(*activeCloudLocalTurn).turnID == started.Turn.ID {
			return started, status, nil
		}
		return started, status, errors.New("local runner is still finishing the preceding turn")
	}
	if req.ClaimNext || started.Replayed {
		queue, ok := s.Store.(storage.ThreadTurnQueue)
		if !ok {
			return started, status, errors.New("canonical turn storage is unavailable")
		}
		receipt, _, err := queue.LoadTurnReceipt(runner.ID, req.ClientRequestID)
		if err != nil {
			return started, status, err
		}
		received, err := storage.HasInputMessageReceipt(s.Store, runner.ID, storage.InputMessageReceipts(req.ClientRequestID, req.Contexts))
		if err != nil {
			return started, status, err
		}
		if receipt.Discarded || received {
			ref := cloudsync.LocalTurnRef{WorkspaceID: workspace, ThreadID: threadID, TurnID: started.Turn.ID, Epoch: started.TurnEpoch}
			err = bridge.CompleteLocalTurn(ctx, ref, protocol.CompleteLocalTurnRequest{Status: "interrupted"})
			return started, status, err
		}
	}
	admitCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute)
	defer cancel()
	active := &activeCloudLocalTurn{
		runnerID: runner.ID, runID: started.RunID, turnID: started.Turn.ID, requestID: req.ClientRequestID,
		admission: cancel, finished: make(chan *sessionevents.ACPEvent, 1),
	}
	s.activeLocalTurns.Store(key, active)
	relay := cloudlocal.Relay{
		Ref:       cloudsync.LocalTurnRef{WorkspaceID: workspace, ThreadID: threadID, TurnID: started.Turn.ID, Epoch: started.TurnEpoch},
		ExpiresAt: started.LeaseUntil, RunnerID: runner.ID, Cursor: cursor, Finished: active.finished,
		Events: s.Store, Bus: s.Events, Cloud: bridge, Log: s.logger(),
		Cancel: func() {
			_, _ = s.ACP.Cancel(context.Background(), runner.ID)
			select {
			case <-active.finished:
			case <-time.After(5 * time.Second):
			}
		},
	}
	// Bind file staging to the runner, including turns claimed from the queue.
	// The submitted request must retain its original fingerprint across reconnects.
	if s.MachineStatus != nil && s.activeWorkspaceID() == workspace {
		relay.DeviceID = s.MachineStatus().DeviceID
	}
	uploads := started.Attachments
	staged, err := s.stageCloudLocalInputs(admitCtx, bridge, workspace, runner.ID, started.RunID, req.Images, uploads)
	if err == nil && len(uploads) > 0 {
		relay.ExpiresAt, err = bridge.AppendLocalTurnEvents(admitCtx, relay.Ref, nil)
	}
	if err == nil {
		_, err = s.ACP.Send(admitCtx, acp.SendRequest{
			Session: runner.ID, Message: req.Text, Contexts: req.Contexts, Attachments: staged,
			ClientRequestID: req.ClientRequestID, PlanRequested: req.PlanRequested, GoalRequested: req.GoalRequested, FromUser: true, Completion: acp.CompletionAsync,
		})
	}
	if err != nil {
		removeStagedAttachments(staged)
		relay.Complete(protocol.CompleteLocalTurnRequest{Status: "failed", ErrorMessage: err.Error()})
		s.activeLocalTurns.CompareAndDelete(key, active)
		return started, status, err
	}
	go func() {
		relay.Run()
		defer s.lockSession("cloud-local:" + threadID)()
		s.activeLocalTurns.CompareAndDelete(key, active)
		s.kickCloudLocalQueue(bridge, workspace, threadID, runner.ID)
	}()
	return started, status, nil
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
	if val, ok := s.activeLocalTurns.Load(cloudLocalKey(workspace, threadID)); ok {
		active := val.(*activeCloudLocalTurn)
		if active.turnID == turnID {
			active.admission()
			_, _ = s.ACP.Cancel(context.Background(), active.runnerID)
		}
	}
}
