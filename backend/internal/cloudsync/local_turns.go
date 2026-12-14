package cloudsync

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"time"

	"github.com/gluonfield/jaz/backend/internal/storage"
	"github.com/gluonfield/jaz/protocol"
)

var ErrTurnFenced = errors.New("local turn is no longer active")

type StartLocalTurnRequest = protocol.LocalTurnRequest
type LocalTurn = protocol.Turn
type StartLocalTurnResponse = protocol.LocalTurnLease

type LocalTurnRef struct {
	WorkspaceID string
	ThreadID    string
	TurnID      string
	Epoch       int64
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

func (s *Service) UsesLocalAgent(ctx context.Context, workspace, threadID string) (bool, error) {
	acc, ok := s.currentAccountToken(workspace)
	if !ok || acc.Token == "" {
		return false, ErrNotConnected
	}
	thread, err := s.clientFor(acc.ID).getThread(ctx, acc.BaseURL, acc.Token, threadID)
	if err != nil {
		return false, err
	}
	var runtime storage.RuntimeRef
	if len(thread.RuntimeRefJSON) != 0 {
		if err := json.Unmarshal(thread.RuntimeRefJSON, &runtime); err != nil {
			return false, err
		}
	}
	return runtime.ExecutionMode == "local_acp", nil
}

func (s *Service) StartLocalTurn(ctx context.Context, workspace, threadID string, req StartLocalTurnRequest) (StartLocalTurnResponse, int, error) {
	ref := LocalTurnRef{WorkspaceID: workspace, ThreadID: threadID}
	resp, code, err := postLocalTurn[StartLocalTurnResponse](ctx, s, ref, "", req)
	if err != nil {
		return resp, code, err
	}
	if req.ClaimNext && resp.Turn.ID == "" {
		return resp, code, nil
	}
	if resp.Turn.ThreadID != threadID || (!resp.Waiting && !resp.Replayed && resp.TurnEpoch <= 0) || validatePathSegment(resp.Turn.ID) != nil || (req.ClaimNext && resp.Input == nil) {
		return resp, code, errors.New("invalid Cloud local turn receipt")
	}
	if !resp.Replayed && !resp.Waiting && s.ActiveWorkspaceID() == workspace {
		_ = s.store.UpdateCloudThreadStatus(ctx, workspace, threadID, storage.StatusRunning, time.Now().UTC())
	}
	return resp, code, nil
}

func (s *Service) AppendLocalTurnEvents(ctx context.Context, ref LocalTurnRef, events []protocol.LocalTurnEvent) (time.Time, error) {
	request := protocol.AppendLocalTurnEventsRequest{TurnEpoch: ref.Epoch, Events: events}
	type receipt struct {
		LeaseUntil time.Time `json:"lease_until"`
	}
	resp, _, err := postLocalTurn[receipt](ctx, s, ref, "events", request)
	return resp.LeaseUntil, err
}

func (s *Service) CompleteLocalTurn(ctx context.Context, ref LocalTurnRef, req protocol.CompleteLocalTurnRequest) error {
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
