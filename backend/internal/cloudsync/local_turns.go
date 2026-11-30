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

type AppendLocalTurnEventsResponse struct {
	LastSeq    int64     `json:"last_seq"`
	LeaseUntil time.Time `json:"lease_until"`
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

type CompleteLocalTurnResponse struct {
	Turn             LocalTurn  `json:"turn"`
	AlreadyCompleted bool       `json:"already_completed"`
	Thread           wireThread `json:"thread"`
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

func (s *Service) StartLocalTurn(ctx context.Context, workspace, threadID string, req StartLocalTurnRequest) (StartLocalTurnResponse, json.RawMessage, int, error) {
	if err := validatePathSegment(threadID); err != nil {
		return StartLocalTurnResponse{}, nil, 0, err
	}
	acc, ok := s.currentAccountToken(workspace)
	if !ok || acc.Token == "" {
		return StartLocalTurnResponse{}, nil, 0, ErrNotConnected
	}
	if len(req.Uploads) > 0 {
		uploads := make([]LocalTurnUpload, len(req.Uploads))
		for i, upload := range req.Uploads {
			uploads[i].ID = upload.ID
		}
		req.Uploads = uploads
	}
	raw, code, err := s.clientFor(acc.ID).doJSON(ctx, http.MethodPost, acc.BaseURL, "/v1/threads/"+url.PathEscape(threadID)+"/local-turns", acc.Token, req)
	if err != nil {
		if isTurnFencedError(err) {
			return StartLocalTurnResponse{}, nil, code, errors.Join(ErrTurnFenced, err)
		}
		return StartLocalTurnResponse{}, nil, code, err
	}
	var resp StartLocalTurnResponse
	if err := json.Unmarshal(raw, &resp); err != nil {
		return StartLocalTurnResponse{}, raw, code, err
	}
	if !resp.Replayed && s.ActiveWorkspaceID() == workspace {
		_ = s.store.UpdateCloudThreadStatus(ctx, acc.ID, threadID, storage.StatusRunning, time.Now().UTC())
	}
	return resp, raw, code, nil
}

func (s *Service) AppendLocalTurnEvents(ctx context.Context, workspace, threadID, turnID string, req AppendLocalTurnEventsRequest) (AppendLocalTurnEventsResponse, error) {
	if err := validatePathSegment(threadID); err != nil {
		return AppendLocalTurnEventsResponse{}, err
	}
	if err := validatePathSegment(turnID); err != nil {
		return AppendLocalTurnEventsResponse{}, err
	}
	acc, ok := s.currentAccountToken(workspace)
	if !ok || acc.Token == "" {
		return AppendLocalTurnEventsResponse{}, ErrNotConnected
	}
	path := "/v1/threads/" + url.PathEscape(threadID) + "/local-turns/" + url.PathEscape(turnID) + "/events"
	raw, _, err := s.clientFor(acc.ID).doJSON(ctx, http.MethodPost, acc.BaseURL, path, acc.Token, req)
	if err != nil {
		if isTurnFencedError(err) {
			return AppendLocalTurnEventsResponse{}, errors.Join(ErrTurnFenced, err)
		}
		return AppendLocalTurnEventsResponse{}, err
	}
	var resp AppendLocalTurnEventsResponse
	if err := json.Unmarshal(raw, &resp); err != nil {
		return AppendLocalTurnEventsResponse{}, err
	}
	return resp, nil
}

func (s *Service) CompleteLocalTurn(ctx context.Context, workspace, threadID, turnID string, req CompleteLocalTurnRequest) (CompleteLocalTurnResponse, error) {
	if err := validatePathSegment(threadID); err != nil {
		return CompleteLocalTurnResponse{}, err
	}
	if err := validatePathSegment(turnID); err != nil {
		return CompleteLocalTurnResponse{}, err
	}
	acc, ok := s.currentAccountToken(workspace)
	if !ok || acc.Token == "" {
		return CompleteLocalTurnResponse{}, ErrNotConnected
	}
	path := "/v1/threads/" + url.PathEscape(threadID) + "/local-turns/" + url.PathEscape(turnID) + "/complete"
	raw, _, err := s.clientFor(acc.ID).doJSON(ctx, http.MethodPost, acc.BaseURL, path, acc.Token, req)
	if err != nil {
		if isTurnFencedError(err) {
			return CompleteLocalTurnResponse{}, errors.Join(ErrTurnFenced, err)
		}
		return CompleteLocalTurnResponse{}, err
	}
	var resp CompleteLocalTurnResponse
	if err := json.Unmarshal(raw, &resp); err != nil {
		return CompleteLocalTurnResponse{}, err
	}
	if s.ActiveWorkspaceID() == workspace {
		if resp.Thread.ID != "" {
			stored := resp.Thread.toStorage()
			stored.AccountID = acc.ID
			_ = s.store.UpsertCloudThread(ctx, acc.ID, stored)
		} else {
			status := storage.StatusIdle
			if req.Status == "failed" {
				status = storage.StatusError
			} else if req.Status == "interrupted" {
				status = storage.StatusInterrupted
			}
			_ = s.store.UpdateCloudThreadStatus(ctx, acc.ID, threadID, status, time.Now().UTC())
		}
		s.TriggerSync()
	}
	return resp, nil
}

func (s *Service) OpenWorkspaceRunFile(ctx context.Context, workspace, runID, relpath string) (*http.Response, error) {
	acc, ok := s.currentAccountToken(workspace)
	if !ok || acc.Token == "" {
		return nil, ErrNotConnected
	}
	return s.clientFor(acc.ID).openRunFile(ctx, acc.BaseURL, acc.Token, runID, relpath)
}
