package cloudsync

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"time"

	"github.com/wins/jaz/backend/internal/storage"
)

var ErrTurnFenced = errors.New("local turn is no longer active")

type LocalTurnImage struct {
	MediaType string `json:"media_type,omitempty"`
	Base64    []byte `json:"base64,omitempty"`
}

type LocalTurnUpload struct {
	ID  string `json:"id"`
	URI string `json:"uri,omitempty"`
}

type StartLocalTurnRequest struct {
	ClientRequestID string                   `json:"client_request_id,omitempty"`
	Text            string                   `json:"text"`
	Images          []LocalTurnImage         `json:"images,omitempty"`
	Uploads         []LocalTurnUpload        `json:"uploads,omitempty"`
	Contexts        []storage.MessageContext `json:"contexts,omitempty"`
	ExecutorTarget  string                   `json:"executor_target,omitempty"`
	DeviceID        string                   `json:"device_id,omitempty"`
	Agent           string                   `json:"agent,omitempty"`
	Model           string                   `json:"model,omitempty"`
	ReasoningEffort string                   `json:"reasoning_effort,omitempty"`
}

type LocalTurn struct {
	ID              string    `json:"id"`
	ThreadID        string    `json:"thread_id"`
	TurnEpoch       int64     `json:"turn_epoch"`
	ActorUserID     string    `json:"actor_user_id,omitempty"`
	ClientRequestID string    `json:"client_request_id,omitempty"`
	Status          string    `json:"status"`
	CreatedAt       time.Time `json:"created_at,omitzero"`
}

type StartLocalTurnResponse struct {
	Turn       LocalTurn `json:"turn"`
	Replayed   bool      `json:"replayed"`
	TurnEpoch  int64     `json:"turn_epoch"`
	RunID      string    `json:"run_id"`
	LeaseUntil time.Time `json:"lease_until"`
}

type LocalTurnEvent struct {
	Type           string          `json:"type"`
	Payload        json.RawMessage `json:"payload"`
	ProjectionKey  string          `json:"projection_key,omitempty"`
	IdempotencyKey string          `json:"idempotency_key,omitempty"`
}

type AppendLocalTurnEventsRequest struct {
	TurnEpoch int64            `json:"turn_epoch"`
	Events    []LocalTurnEvent `json:"events"`
}

type LocalTurnRef struct {
	WorkspaceID string
	ThreadID    string
	TurnID      string
	Epoch       int64
}

type CompleteLocalTurnRequest struct {
	TurnEpoch      int64  `json:"turn_epoch"`
	Status         string `json:"status"`
	AssistantText  string `json:"assistant_text,omitempty"`
	ErrorMessage   string `json:"error_message,omitempty"`
	NativeThreadID string `json:"native_thread_id,omitempty"`
	InputTokens    int64  `json:"input_tokens,omitempty"`
	CachedTokens   int64  `json:"cached_tokens,omitempty"`
	OutputTokens   int64  `json:"output_tokens,omitempty"`
}

func isTurnFencedError(err error) bool {
	var uerr *UpstreamError
	if !errors.As(err, &uerr) || uerr.StatusCode != http.StatusConflict || len(uerr.Body) == 0 {
		return false
	}
	var payload struct {
		Code string `json:"code"`
	}
	return json.Unmarshal(uerr.Body, &payload) == nil && payload.Code == "turn_fenced"
}

func postLocalTurn[T any](ctx context.Context, s *Service, ref LocalTurnRef, operation string, req any) (T, int, error) {
	var response T
	if err := validatePathSegment(ref.ThreadID); err != nil {
		return response, 0, err
	}
	path := "/v1/threads/" + url.PathEscape(ref.ThreadID) + "/local-turns"
	if operation != "" {
		if err := validatePathSegment(ref.TurnID); err != nil {
			return response, 0, err
		}
		path += "/" + url.PathEscape(ref.TurnID) + "/" + operation
	}
	acc, ok := s.currentAccountToken(ref.WorkspaceID)
	if !ok || acc.Token == "" {
		return response, 0, ErrNotConnected
	}
	raw, code, err := s.clientFor(acc.ID).doJSON(ctx, http.MethodPost, acc.BaseURL, path, acc.Token, req)
	if isTurnFencedError(err) {
		err = errors.Join(ErrTurnFenced, err)
	}
	if err == nil {
		err = json.Unmarshal(raw, &response)
	}
	return response, code, err
}

func (s *Service) StartLocalTurn(ctx context.Context, workspace, threadID string, req StartLocalTurnRequest) (StartLocalTurnResponse, int, error) {
	// The Cloud authorizes uploads by ID. Only the Desktop consumes their URIs.
	if len(req.Uploads) > 0 {
		uploads := make([]LocalTurnUpload, len(req.Uploads))
		for i, upload := range req.Uploads {
			uploads[i].ID = upload.ID
		}
		req.Uploads = uploads
	}
	ref := LocalTurnRef{WorkspaceID: workspace, ThreadID: threadID}
	resp, code, err := postLocalTurn[StartLocalTurnResponse](ctx, s, ref, "", req)
	if err != nil {
		return resp, code, err
	}
	if resp.Turn.ThreadID != threadID || resp.TurnEpoch <= 0 || validatePathSegment(resp.Turn.ID) != nil {
		return resp, code, errors.New("invalid Cloud local turn receipt")
	}
	if !resp.Replayed && s.ActiveWorkspaceID() == workspace {
		_ = s.store.UpdateCloudThreadStatus(ctx, workspace, threadID, storage.StatusRunning, time.Now().UTC())
	}
	return resp, code, nil
}

func (s *Service) AppendLocalTurnEvents(ctx context.Context, ref LocalTurnRef, events []LocalTurnEvent) (time.Time, error) {
	var request = AppendLocalTurnEventsRequest{TurnEpoch: ref.Epoch, Events: events}
	type receipt struct {
		LeaseUntil time.Time `json:"lease_until"`
	}
	resp, _, err := postLocalTurn[receipt](ctx, s, ref, "events", request)
	return resp.LeaseUntil, err
}

func (s *Service) CompleteLocalTurn(ctx context.Context, ref LocalTurnRef, req CompleteLocalTurnRequest) error {
	req.TurnEpoch = ref.Epoch
	type receipt struct {
		Thread wireThread `json:"thread"`
	}
	resp, _, err := postLocalTurn[receipt](ctx, s, ref, "complete", req)
	if err == nil && s.ActiveWorkspaceID() == ref.WorkspaceID {
		if resp.Thread.ID == ref.ThreadID {
			thread := resp.Thread.toStorage()
			thread.AccountID = ref.WorkspaceID
			_ = s.store.UpsertCloudThread(ctx, ref.WorkspaceID, thread)
		}
		s.TriggerSync()
	}
	return err
}

func (s *Service) OpenWorkspaceRunFile(ctx context.Context, workspace, runID, relpath string) (*http.Response, error) {
	acc, ok := s.currentAccountToken(workspace)
	if !ok || acc.Token == "" {
		return nil, ErrNotConnected
	}
	return s.clientFor(acc.ID).openRunFile(ctx, acc.BaseURL, acc.Token, runID, relpath)
}
